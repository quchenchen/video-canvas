ALTER TABLE filing_batch_events
    ADD COLUMN action text NOT NULL DEFAULT '',
    ADD COLUMN duration_ms bigint NOT NULL DEFAULT 0,
    ADD COLUMN http_status integer NOT NULL DEFAULT 0,
    ADD COLUMN next_at timestamptz;

ALTER TABLE virtual_human_images ADD COLUMN filing_finished_at timestamptz;
CREATE INDEX idx_filing_provider_call_time ON filing_batch_events (created_at) WHERE action <> '';
