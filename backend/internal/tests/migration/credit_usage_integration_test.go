package migration_test

import (
	"context"
	"testing"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/migration"
)

func TestCreditUsageMigrationUpgradeAllowsSettlements(t *testing.T) {
	db := isolatedDB(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	db = db.WithContext(ctx)
	before := migrationsExcept(t)
	for name := range before {
		if name >= "0087_" {
			delete(before, name)
		}
	}
	if err := migration.Run(ctx, db, migration.Options{FS: before}); err != nil {
		t.Fatal(err)
	}
	seedCreditUsageUpgrade(t, db)

	gate := db.Begin()
	if gate.Error != nil {
		t.Fatal(gate.Error)
	}
	defer func() { _ = gate.Rollback().Error }()
	if err := gate.Exec(`SELECT pg_advisory_xact_lock('credit_ledger'::regclass::integer, 16087)`).Error; err != nil {
		t.Fatal(err)
	}

	migrationDone := make(chan error, 1)
	go func() {
		migrationDone <- migration.Run(ctx, db, migration.Options{})
	}()
	waitForCreditBackfill(t, db)

	writeCtx, stopWrite := context.WithTimeout(ctx, time.Second)
	defer stopWrite()
	if err := db.WithContext(writeCtx).Exec(`INSERT INTO credit_ledger (user_id, type, amount, created_at)
		VALUES (702, 'settle', 4, now())`).Error; err != nil {
		t.Fatalf("等待历史回补期间，旧版结算仍应能写入流水：%v", err)
	}
	if err := gate.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := <-migrationDone; err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	assertMigratedCreditUsage(t, db)
}

func seedCreditUsageUpgrade(t *testing.T, db *gorm.DB) {
	t.Helper()
	for _, statement := range []string{
		`INSERT INTO generation_tasks (id, user_id, canvas_project_id, kind, model_id, provider, status, input_json, config_snapshot, next_poll_at, deadline_at)
		 VALUES (703, 701, 704, 'image', 'fixture-model', 'fixture', 'success', '{}', '{}', now(), now())`,
		`INSERT INTO credit_ledger (user_id, task_id, type, amount, created_at) VALUES (701, 703, 'settle', 9, now())`,
		`CREATE FUNCTION pause_credit_usage_backfill() RETURNS trigger LANGUAGE plpgsql AS $$
		 BEGIN PERFORM pg_advisory_xact_lock(TG_RELID::integer, 16087); RETURN NEW; END; $$`,
		`CREATE TRIGGER pause_credit_usage_backfill BEFORE UPDATE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION pause_credit_usage_backfill()`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func waitForCreditBackfill(t *testing.T, db *gorm.DB) {
	t.Helper()
	ctx, cancel := context.WithTimeout(db.Statement.Context, 5*time.Second)
	defer cancel()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		var waiting bool
		err := db.WithContext(ctx).Raw(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory'
			AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
			AND classid = 'credit_ledger'::regclass AND objid = 16087 AND objsubid = 2 AND NOT granted)`).Scan(&waiting).Error
		if err != nil {
			t.Fatal(err)
		}
		if waiting {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("回补未到达测试触发器")
		case <-ticker.C:
		}
	}
}

func assertMigratedCreditUsage(t *testing.T, db *gorm.DB) {
	t.Helper()
	var history struct {
		CanvasID      int
		UsageKind     string
		UsageModelKey string
	}
	if err := db.Raw(`SELECT canvas_id, usage_kind, usage_model_key FROM credit_ledger WHERE task_id = 703`).Scan(&history).Error; err != nil {
		t.Fatal(err)
	}
	if history.CanvasID != 704 || history.UsageKind != "image" || history.UsageModelKey != "fixture-model" {
		t.Fatalf("历史结算归属回补结果不正确：%+v", history)
	}
	var settled int
	if err := db.Raw(`SELECT sum(amount) FROM credit_ledger WHERE user_id = 702 AND type = 'settle'`).Scan(&settled).Error; err != nil || settled != 4 {
		t.Fatalf("升级期间提交的结算应保留：%d (%v)", settled, err)
	}

	for _, name := range []string{"idx_ledger_usage_canvas", "idx_ledger_usage_drama", "idx_ledger_user_settled_at"} {
		var valid bool
		err := db.Raw(`SELECT EXISTS (SELECT 1 FROM pg_index WHERE indrelid = 'credit_ledger'::regclass
			AND indexrelid = to_regclass(?) AND indisvalid AND indpred IS NOT NULL)`, name).Scan(&valid).Error
		if err != nil || !valid {
			t.Fatalf("应创建可用的部分索引 %s：%v", name, err)
		}
	}
}
