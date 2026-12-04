ALTER TABLE virtual_human_images
    ADD COLUMN filing_phase text NOT NULL DEFAULT '',
    ADD COLUMN filing_revision bigint NOT NULL DEFAULT 0,
    ADD COLUMN filing_next_at timestamptz,
    ADD COLUMN filing_started_at timestamptz,
    ADD COLUMN filing_name text NOT NULL DEFAULT '',
    ADD COLUMN filing_base_url text NOT NULL DEFAULT '',
    ADD COLUMN filing_group_id text NOT NULL DEFAULT '',
    ADD COLUMN filing_group_type text NOT NULL DEFAULT '',
    ADD COLUMN filing_project text NOT NULL DEFAULT '',
    ADD COLUMN filing_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN filing_code text NOT NULL DEFAULT '',
    ADD COLUMN filing_request_id text NOT NULL DEFAULT '',
    ADD COLUMN filing_history jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX idx_virtual_human_images_filing_due ON virtual_human_images (filing_next_at, id)
    WHERE filing_next_at IS NOT NULL;
