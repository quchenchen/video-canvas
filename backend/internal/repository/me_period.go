package repository

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const mePeriodCountsQuery = `
WITH bounds AS (SELECT string_to_array(?, ',')::timestamptz[] AS edges), facts AS (
    SELECT width_bucket(created_at, edges) - 1 AS bucket, kind, 1 AS calls, 0 AS credits
    FROM generation_tasks CROSS JOIN bounds
    WHERE user_id = ? AND is_test = false AND created_at >= ? AND created_at < ?
    UNION ALL
    SELECT width_bucket(created_at, edges) - 1, '', 0, amount
    FROM credit_ledger CROSS JOIN bounds
    WHERE user_id = ? AND type = 'settle' AND amount > 0 AND created_at >= ? AND created_at < ?
)
SELECT bucket, SUM(calls) AS count, SUM(CASE WHEN kind = 'image' THEN calls ELSE 0 END) AS image,
       SUM(CASE WHEN kind = 'video' THEN calls ELSE 0 END) AS video,
       SUM(CASE WHEN kind = 'audio' THEN calls ELSE 0 END) AS audio,
       SUM(CASE WHEN kind = 'text' THEN calls ELSE 0 END) AS text, SUM(credits)::bigint AS credits
FROM facts GROUP BY bucket`

// PeriodCounts 按时间桶聚合本人任务提交次数和实际结算积分。
func (r *UserRepository) PeriodCounts(ctx context.Context, userID uint64, buckets []model.MePeriodBucket) (map[int]model.MePeriodCounts, error) {
	counts := make(map[int]model.MePeriodCounts)
	if len(buckets) == 0 {
		return counts, nil
	}
	edges := make([]string, len(buckets))
	for index, bucket := range buckets {
		edges[index] = bucket.Start.Format(time.RFC3339Nano)
	}
	from, to := buckets[0].Start, buckets[len(buckets)-1].End
	var rows []struct {
		Bucket int
		model.MePeriodCounts
	}
	if err := r.db.WithContext(ctx).Raw(mePeriodCountsQuery, strings.Join(edges, ","), userID, from, to, userID, from, to).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		counts[row.Bucket] = row.MePeriodCounts
	}
	return counts, nil
}

const mePeriodUsageQuery = `
WITH entries AS (
    SELECT COALESCE(NULLIF(ledger.usage_kind, ''), task.kind,
               CASE WHEN ledger.agent_call_id IS NOT NULL OR ledger.drama_job_id IS NOT NULL
                      OR ledger.drama_segment_id IS NOT NULL OR ledger.marketing_step_run_id IS NOT NULL
                      OR ledger.step_trial_id IS NOT NULL OR ledger.marketing_script_id IS NOT NULL
                    THEN 'text' END, '') AS kind,
           COALESCE(NULLIF(ledger.usage_model_key, ''), NULLIF(task.model_id, ''), NULLIF(call.model_key, ''),
               NULLIF(run.text_model_id, ''), NULLIF(trial.text_model_id, ''), '') AS model_key,
           ledger.amount
    FROM credit_ledger AS ledger
    LEFT JOIN generation_tasks AS task ON task.id = ledger.task_id AND task.user_id = ledger.user_id
    LEFT JOIN agent_model_calls AS call ON call.id = ledger.agent_call_id AND call.user_id = ledger.user_id
    LEFT JOIN marketing_step_runs AS run ON run.id = ledger.marketing_step_run_id AND run.user_id = ledger.user_id
    LEFT JOIN step_trials AS trial ON trial.id = ledger.step_trial_id AND trial.created_by = ledger.user_id
    WHERE ledger.user_id = ? AND ledger.type = 'settle' AND ledger.amount > 0
      AND ledger.created_at >= ? AND ledger.created_at < ?
), grouped AS (
    SELECT CASE WHEN kind IN ('image', 'video', 'text', 'audio') THEN kind ELSE 'other' END AS kind,
           model_key, SUM(amount)::bigint AS credits
    FROM entries GROUP BY 1, 2
)
SELECT grouped.kind, grouped.model_key, grouped.credits,
       COALESCE(NULLIF(config.body_json ->> 'label', ''), grouped.model_key) AS model_name,
       COALESCE(config.body_json ->> 'vendor', '') AS model_vendor
FROM grouped
LEFT JOIN ai_models AS catalog ON catalog.key = grouped.model_key
LEFT JOIN ai_config_revisions AS config ON config.id = catalog.published_revision_id
ORDER BY credits DESC, grouped.kind, grouped.model_key`

// PeriodUsageSnapshot 同时查询全周期的格子统计和所选范围的模型明细。
func (r *UserRepository) PeriodUsageSnapshot(ctx context.Context, userID uint64, buckets []model.MePeriodBucket, from, to time.Time) (map[int]model.MePeriodCounts, *model.ProjectCreditUsage, error) {
	var counts map[int]model.MePeriodCounts
	var usage *model.ProjectCreditUsage
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		repo := NewUserRepository(tx)
		var err error
		counts, err = repo.PeriodCounts(ctx, userID, buckets)
		if err != nil {
			return err
		}
		usage, err = repo.PeriodUsage(ctx, userID, from, to)
		return err
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return counts, usage, err
}

// PeriodUsage 按模型汇总本人在指定区间内的实际结算积分。
func (r *UserRepository) PeriodUsage(ctx context.Context, userID uint64, from, to time.Time) (*model.ProjectCreditUsage, error) {
	models := []model.ProjectCreditModel{}
	if err := r.db.WithContext(ctx).Raw(mePeriodUsageQuery, userID, from, to).Scan(&models).Error; err != nil {
		return nil, err
	}
	result := &model.ProjectCreditUsage{Models: models, Categories: []model.ProjectCreditKind{}}
	totals := make(map[string]int64)
	for _, entry := range models {
		result.TotalCredits += entry.Credits
		totals[entry.Kind] += entry.Credits
	}
	for kind, credits := range totals {
		result.Categories = append(result.Categories, model.ProjectCreditKind{Kind: kind, Credits: credits})
	}
	slices.SortFunc(result.Categories, func(left, right model.ProjectCreditKind) int { return strings.Compare(left.Kind, right.Kind) })
	return result, nil
}
