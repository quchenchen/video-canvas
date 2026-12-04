CREATE TABLE IF NOT EXISTS canvas_agent_suggestions (
    id varchar(64) PRIMARY KEY,
    canvas_id bigint NOT NULL,
    actor_id bigint NOT NULL,
    epoch bigint NOT NULL,
    changes jsonb NOT NULL,
    status varchar(16) NOT NULL,
    result_revision bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL,
    CONSTRAINT fk_canvas_agent_suggestions_canvas FOREIGN KEY (canvas_id) REFERENCES canvas_projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_canvas_agent_suggestion_scope ON canvas_agent_suggestions (canvas_id, actor_id, epoch, created_at);
CREATE INDEX IF NOT EXISTS idx_canvas_agent_suggestion_created ON canvas_agent_suggestions (created_at);
