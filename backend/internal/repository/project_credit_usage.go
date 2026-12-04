package repository

import (
	"context"
	"slices"
	"strings"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ProjectCreditUsageRepository aggregates settlement rows for authorized projects.
type ProjectCreditUsageRepository struct {
	db                   *gorm.DB
	collaborationEnabled bool
}

// NewProjectCreditUsageRepository constructs the read-only aggregate repository.
func NewProjectCreditUsageRepository(db *gorm.DB, collaborationEnabled bool) *ProjectCreditUsageRepository {
	return &ProjectCreditUsageRepository{db: db, collaborationEnabled: collaborationEnabled}
}

const canvasUsageQuery = `
WITH request AS (
    SELECT ?::bigint AS canvas_id, ?::bigint AS actor_id, ?::boolean AS personal, ?::boolean AS collaboration_enabled
), target AS (
    SELECT canvas.id, canvas.created_at, request.actor_id, request.personal
    FROM canvas_projects AS canvas JOIN request ON canvas.id = request.canvas_id
    WHERE canvas.deleted_at IS NULL AND (
        canvas.user_id = request.actor_id OR (
            request.collaboration_enabled AND canvas.collaboration_active AND canvas.drama_id IS NULL AND EXISTS (
                SELECT 1 FROM canvas_viewers AS member
                WHERE member.canvas_id = canvas.id AND member.user_id = request.actor_id AND member.role = 'editor'
            )
        )
    )
), entries AS (
    SELECT usage_kind, usage_model_key, amount
    FROM target JOIN credit_ledger AS ledger ON ledger.canvas_id = target.id
    WHERE ledger.type = 'settle' AND ledger.amount > 0 AND (NOT target.personal OR ledger.user_id = target.actor_id)
)`

const dramaUsageQuery = `
WITH target AS (
    SELECT id, user_id, canvas_project_id, created_at FROM drama_projects
    WHERE id = ? AND user_id = ? AND deleted_at IS NULL
), related_canvas AS (
    SELECT canvas.id FROM target JOIN canvas_projects AS canvas ON canvas.drama_id = target.id AND canvas.user_id = target.user_id
    UNION
    SELECT canvas.id FROM target JOIN canvas_projects AS canvas ON canvas.id = target.canvas_project_id AND canvas.user_id = target.user_id
), entries AS (
    SELECT usage_kind, usage_model_key, amount
    FROM target JOIN credit_ledger AS ledger ON ledger.usage_drama_id = target.id
    WHERE ledger.type = 'settle' AND ledger.amount > 0
    UNION ALL
    SELECT usage_kind, usage_model_key, amount
    FROM related_canvas JOIN credit_ledger AS ledger ON ledger.canvas_id = related_canvas.id
    WHERE ledger.type = 'settle' AND ledger.amount > 0 AND ledger.usage_drama_id IS NULL
)`

const projectUsageGroups = `
, grouped AS (
    SELECT CASE WHEN usage_kind IN ('image', 'video', 'text', 'audio') THEN usage_kind ELSE 'other' END AS kind,
           usage_model_key AS model_key, SUM(amount)::bigint AS credits
    FROM entries GROUP BY 1, 2
)
SELECT COALESCE(target.created_at < migration.applied_at, TRUE) AS partial_history,
       COALESCE(grouped.kind, '') AS kind, COALESCE(grouped.model_key, '') AS model_key,
       COALESCE(NULLIF(config.body_json ->> 'label', ''), grouped.model_key, '') AS model_name,
       COALESCE(config.body_json ->> 'vendor', '') AS model_vendor,
       COALESCE(grouped.credits, 0) AS credits
FROM target
LEFT JOIN schema_migrations AS migration ON migration.filename = '0090_backfill_project_credit_usage.sql'
LEFT JOIN grouped ON TRUE
LEFT JOIN ai_models AS catalog ON catalog.key = grouped.model_key
LEFT JOIN ai_config_revisions AS config ON config.id = catalog.published_revision_id
ORDER BY credits DESC, kind, model_key`

// Canvas authorizes the caller and aggregates spending from one database snapshot.
func (r *ProjectCreditUsageRepository) Canvas(ctx context.Context, userID, canvasID uint64, personal bool) (*model.ProjectCreditUsage, error) {
	return r.projectUsage(ctx, canvasUsageQuery, canvasID, userID, personal, r.collaborationEnabled)
}

// Drama returns spending attributed to the owned drama and its canvases.
func (r *ProjectCreditUsageRepository) Drama(ctx context.Context, userID, dramaID uint64) (*model.ProjectCreditUsage, error) {
	return r.projectUsage(ctx, dramaUsageQuery, dramaID, userID)
}

func (r *ProjectCreditUsageRepository) projectUsage(ctx context.Context, scopeQuery string, args ...any) (*model.ProjectCreditUsage, error) {
	var rows []struct {
		model.ProjectCreditModel
		PartialHistory bool
	}
	if err := r.db.WithContext(ctx).Raw(scopeQuery+projectUsageGroups, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	usage := &model.ProjectCreditUsage{
		PartialHistory: rows[0].PartialHistory,
		Categories:     []model.ProjectCreditKind{},
		Models:         []model.ProjectCreditModel{},
	}
	categories := make(map[string]int64)
	for _, row := range rows {
		if row.Credits == 0 {
			continue
		}
		usage.Models = append(usage.Models, row.ProjectCreditModel)
		usage.TotalCredits += row.Credits
		categories[row.Kind] += row.Credits
	}
	for kind, credits := range categories {
		usage.Categories = append(usage.Categories, model.ProjectCreditKind{Kind: kind, Credits: credits})
	}
	slices.SortFunc(usage.Categories, func(left, right model.ProjectCreditKind) int { return strings.Compare(left.Kind, right.Kind) })
	return usage, nil
}
