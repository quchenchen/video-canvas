package repository_test

import (
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestUserRepository_PeriodCountsAndUsage(t *testing.T) {
	db := isolatedDB(t, &model.GenerationTask{}, &model.CreditLedger{}, &model.AgentModelCall{}, &model.AIModel{}, &model.AIConfigRevision{}, &model.MarketingStepRun{}, &model.StepTrial{})
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	midnight := time.Date(2026, 10, 9, 0, 0, 0, 0, loc)
	start, end := midnight.Add(-time.Hour), midnight.Add(time.Hour)
	mkMeTask(t, db, 1, "image", start, false)
	mkMeTask(t, db, 1, "video", midnight, true)
	mkMeTask(t, db, 2, "image", midnight, false)
	var task model.GenerationTask
	if err := db.First(&task, "user_id = ? AND is_test = false", 1).Error; err != nil {
		t.Fatal(err)
	}
	call := model.AgentModelCall{UserID: 1, RunID: 1, ModelKey: "legacy-chat", Status: "settled"}
	if err := db.Create(&call).Error; err != nil {
		t.Fatal(err)
	}
	settled := model.LedgerSettle
	entries := []model.CreditLedger{
		{UserID: 1, Type: settled, Amount: 470, CreatedAt: midnight, TaskID: &task.ID},
		{UserID: 1, Type: settled, Amount: 30, CreatedAt: midnight, UsageKind: "text", UsageModelKey: "plan"},
		{UserID: 1, Type: settled, Amount: 20, CreatedAt: midnight, AgentCallID: &call.ID},
		{UserID: 1, Type: settled, Amount: 5, CreatedAt: midnight},
		{UserID: 1, Type: settled, Amount: -200, CreatedAt: midnight},
		{UserID: 1, Type: settled, Amount: 100, CreatedAt: end},
		{UserID: 1, Type: model.LedgerFreeze, Amount: 200, CreatedAt: midnight},
		{UserID: 2, Type: settled, Amount: 300, CreatedAt: midnight},
	}
	if err := db.Create(&entries).Error; err != nil {
		t.Fatal(err)
	}
	config := model.AIConfigRevision{Target: "model", TargetKey: "m", RevisionNo: 1,
		Status: model.RevisionPublished, BodyJSON: model.JSONText(`{"label":"模型 M","vendor":"openai"}`)}
	if err := db.Create(&config).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AIModel{Key: "m", Kind: "image", PublishedRevisionID: &config.ID}).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.NewUserRepository(db)
	buckets := []model.MePeriodBucket{{Start: start, End: midnight}, {Start: midnight, End: end}}
	counts, err := repo.PeriodCounts(t.Context(), 1, buckets)
	if err != nil || len(counts) != 2 || counts[0] != (model.MePeriodCounts{Count: 1, Image: 1}) || counts[1] != (model.MePeriodCounts{Credits: 525}) {
		t.Fatalf("counts = %+v, err = %v", counts, err)
	}
	usage, err := repo.PeriodUsage(t.Context(), 1, midnight, end)
	if err != nil || usage.TotalCredits != counts[1].Credits || len(usage.Models) != 4 || len(usage.Categories) != 3 {
		t.Fatalf("usage = %+v, err = %v", usage, err)
	}
	want := []model.ProjectCreditModel{
		{Kind: "image", ModelKey: "m", ModelName: "模型 M", ModelVendor: "openai", Credits: 470},
		{Kind: "text", ModelKey: "plan", ModelName: "plan", Credits: 30},
		{Kind: "text", ModelKey: "legacy-chat", ModelName: "legacy-chat", Credits: 20},
		{Kind: "other", Credits: 5},
	}
	for index, entry := range usage.Models {
		if entry != want[index] {
			t.Fatalf("models = %+v", usage.Models)
		}
	}
}

func TestUserRepository_PeriodUsageFindsTextModels(t *testing.T) {
	db := isolatedDB(t, &model.GenerationTask{}, &model.CreditLedger{}, &model.AgentModelCall{}, &model.AIModel{}, &model.AIConfigRevision{}, &model.MarketingStepRun{}, &model.StepTrial{})
	at := time.Date(2026, 10, 9, 0, 0, 0, 0, time.UTC)
	run := model.MarketingStepRun{UserID: 1, RoundID: 1, TextModelID: "marketing-text"}
	foreignRun := model.MarketingStepRun{UserID: 2, RoundID: 1, TextModelID: "foreign-text"}
	trial := model.StepTrial{CreatedBy: 1, TextModelID: "trial-text"}
	for _, row := range []any{&run, &foreignRun, &trial} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	entries := []model.CreditLedger{
		{UserID: 1, Type: model.LedgerSettle, Amount: 38, CreatedAt: at, MarketingRunID: &run.ID},
		{UserID: 1, Type: model.LedgerSettle, Amount: 17, CreatedAt: at, StepTrialID: &trial.ID},
		{UserID: 1, Type: model.LedgerSettle, Amount: 5, CreatedAt: at, MarketingRunID: &foreignRun.ID},
	}
	if err := db.Create(&entries).Error; err != nil {
		t.Fatal(err)
	}
	usage, err := repository.NewUserRepository(db).PeriodUsage(t.Context(), 1, at, at.Add(time.Hour))
	if err != nil || usage.TotalCredits != 60 || len(usage.Models) != 3 || usage.Models[0].Kind != "text" || usage.Models[0].ModelKey != "marketing-text" || usage.Models[1].Kind != "text" || usage.Models[1].ModelKey != "trial-text" || usage.Models[2].ModelKey != "" {
		t.Fatalf("usage = %+v, err = %v", usage, err)
	}
}

func TestUserRepository_PeriodUsageClassifiesLegacyTextWithoutSource(t *testing.T) {
	db := isolatedDB(t, &model.GenerationTask{}, &model.CreditLedger{}, &model.AgentModelCall{}, &model.AIModel{}, &model.AIConfigRevision{}, &model.MarketingStepRun{}, &model.StepTrial{})
	start := time.Date(2026, time.December, 2, 0, 0, 0, 0, time.UTC)
	scriptID := uint64(101)
	segmentID := uint64(102)
	missingSource := uint64(103)
	entries := []model.CreditLedger{
		{UserID: 1, MarketingScriptID: &scriptID, Type: model.LedgerSettle, Amount: 27, CreatedAt: start},
		{UserID: 1, DramaSegmentID: &segmentID, Type: model.LedgerSettle, Amount: 13, CreatedAt: start},
		{UserID: 1, AgentCallID: &missingSource, Type: model.LedgerSettle, Amount: 4, CreatedAt: start},
		{UserID: 1, DramaJobID: &missingSource, Type: model.LedgerSettle, Amount: 3, CreatedAt: start},
		{UserID: 1, MarketingRunID: &missingSource, Type: model.LedgerSettle, Amount: 2, CreatedAt: start},
		{UserID: 1, StepTrialID: &missingSource, Type: model.LedgerSettle, Amount: 1, CreatedAt: start},
	}
	if err := db.Create(&entries).Error; err != nil {
		t.Fatal(err)
	}
	usage, err := repository.NewUserRepository(db).PeriodUsage(t.Context(), 1, start, start.Add(time.Hour))
	if err != nil || len(usage.Models) != 1 || usage.Models[0] != (model.ProjectCreditModel{Kind: "text", Credits: 50}) {
		t.Fatalf("usage = %+v, err = %v", usage, err)
	}
}

func TestUserRepository_PeriodUsageSnapshotKeepsCountsAndDetailsConsistent(t *testing.T) {
	db := isolatedDB(t, &model.GenerationTask{}, &model.CreditLedger{}, &model.AgentModelCall{}, &model.AIModel{}, &model.AIConfigRevision{}, &model.MarketingStepRun{}, &model.StepTrial{})
	start := time.Date(2026, 10, 9, 0, 0, 0, 0, time.UTC)
	end := start.Add(time.Hour)
	buckets := []model.MePeriodBucket{{Start: start, End: end}}
	repo := repository.NewUserRepository(db)
	counts, err := repo.PeriodCounts(t.Context(), 1, buckets)
	if err != nil || len(counts) != 0 {
		t.Fatalf("initial counts = %+v, err = %v", counts, err)
	}
	entry := model.CreditLedger{UserID: 1, Type: model.LedgerSettle, Amount: 470, CreatedAt: start}
	if err := db.Create(&entry).Error; err != nil {
		t.Fatal(err)
	}
	lateEntry := model.CreditLedger{UserID: 1, Type: model.LedgerSettle, Amount: 30, CreatedAt: start}
	err = db.Callback().Row().After("gorm:row").Register("test_commit_between_reads", func(query *gorm.DB) {
		if lateEntry.ID == 0 && strings.Contains(query.Statement.SQL.String(), "width_bucket(") {
			if err := db.WithContext(t.Context()).Create(&lateEntry).Error; err != nil {
				t.Error(err)
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	counts, usage, err := repo.PeriodUsageSnapshot(t.Context(), 1, buckets, start, end)
	if err != nil || lateEntry.ID == 0 || counts[0].Credits != 470 || usage.TotalCredits != 470 {
		t.Fatalf("counts = %+v, usage = %+v, late entry id = %d, err = %v", counts, usage, lateEntry.ID, err)
	}
	counts, usage, err = repo.PeriodUsageSnapshot(t.Context(), 1, buckets, start, end)
	if err != nil || counts[0].Credits != 500 || usage.TotalCredits != 500 {
		t.Fatalf("next counts = %+v, usage = %+v, err = %v", counts, usage, err)
	}
}
