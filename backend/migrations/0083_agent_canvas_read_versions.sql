ALTER TABLE agent_canvas_reads
    ADD COLUMN read_revision bigint NOT NULL DEFAULT 0,
    ADD COLUMN own_field_versions jsonb NOT NULL DEFAULT '{}';
