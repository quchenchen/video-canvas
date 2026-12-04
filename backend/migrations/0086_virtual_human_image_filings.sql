CREATE TABLE virtual_human_image_filings (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL,
    image_id bigint NOT NULL,
    channel_key varchar(64) NOT NULL,
    ark_asset_id varchar(128) NOT NULL DEFAULT '',
    status varchar(16) NOT NULL DEFAULT 'pending',
    error varchar(500) NOT NULL DEFAULT '',
    created_at timestamptz,
    updated_at timestamptz,
    filing_phase text NOT NULL DEFAULT '',
    filing_batch_id bigint NOT NULL DEFAULT 0,
    filing_paused boolean NOT NULL DEFAULT false,
    filing_can_retry boolean NOT NULL DEFAULT false,
    filing_revision bigint NOT NULL DEFAULT 0,
    filing_next_at timestamptz,
    filing_started_at timestamptz,
    filing_finished_at timestamptz,
    filing_name text NOT NULL DEFAULT '',
    filing_base_url text NOT NULL DEFAULT '',
    filing_group_id text NOT NULL DEFAULT '',
    filing_group_type text NOT NULL DEFAULT '',
    filing_project text NOT NULL DEFAULT '',
    filing_attempts integer NOT NULL DEFAULT 0,
    filing_code text NOT NULL DEFAULT '',
    filing_request_id text NOT NULL DEFAULT '',
    filing_history jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE UNIQUE INDEX uk_vh_filings_image_channel ON virtual_human_image_filings (user_id, image_id, channel_key);
CREATE INDEX idx_vh_filings_due ON virtual_human_image_filings (filing_next_at, id) WHERE filing_next_at IS NOT NULL;
CREATE INDEX idx_vh_filings_batch ON virtual_human_image_filings (filing_batch_id) WHERE filing_batch_id <> 0;

-- 迁移已提交结果和后台任务，批次、诊断及恢复动作继续引用原图片编号。
INSERT INTO virtual_human_image_filings (
    user_id, image_id, channel_key, ark_asset_id, status, error, created_at, updated_at,
    filing_phase, filing_batch_id, filing_paused, filing_can_retry, filing_revision, filing_next_at,
    filing_started_at, filing_finished_at, filing_name, filing_base_url, filing_group_id, filing_group_type,
    filing_project, filing_attempts, filing_code, filing_request_id, filing_history
)
SELECT user_id, id, channel_key, ark_asset_id, status, error, created_at, updated_at,
    filing_phase, filing_batch_id, filing_paused, filing_can_retry, filing_revision, filing_next_at,
    filing_started_at, filing_finished_at, filing_name, filing_base_url, filing_group_id, filing_group_type,
    filing_project, filing_attempts, filing_code, filing_request_id, filing_history
FROM virtual_human_images
WHERE channel_key <> '';
