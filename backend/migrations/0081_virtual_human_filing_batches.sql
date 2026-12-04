CREATE TABLE filing_batches (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL,
    request_key varchar(80) NOT NULL,
    request_hash varchar(64) NOT NULL,
    mode varchar(16) NOT NULL,
    paused boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX uk_filing_batch_request ON filing_batches (user_id, request_key);
CREATE INDEX idx_filing_batch_user ON filing_batches (user_id, created_at DESC);

CREATE TABLE filing_batch_items (
    id bigserial PRIMARY KEY,
    batch_id bigint NOT NULL,
    user_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    image_id bigint NOT NULL DEFAULT 0,
    human_id bigint NOT NULL DEFAULT 0,
    name text NOT NULL DEFAULT '',
    reason text NOT NULL DEFAULT ''
);
CREATE INDEX idx_filing_batch_item_batch ON filing_batch_items (batch_id);

CREATE TABLE filing_batch_events (
    id bigserial PRIMARY KEY,
    batch_id bigint NOT NULL,
    user_id bigint NOT NULL,
    image_id bigint NOT NULL,
    channel varchar(64) NOT NULL DEFAULT '',
    phase text NOT NULL,
    attempt integer NOT NULL DEFAULT 0,
    code text NOT NULL DEFAULT '',
    request_id text NOT NULL DEFAULT '',
    message text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL
);
CREATE INDEX idx_filing_batch_event_image ON filing_batch_events (batch_id, image_id);

ALTER TABLE virtual_human_images
    ADD COLUMN filing_batch_id bigint NOT NULL DEFAULT 0,
    ADD COLUMN filing_paused boolean NOT NULL DEFAULT false,
    ADD COLUMN filing_can_retry boolean NOT NULL DEFAULT false;
CREATE INDEX idx_virtual_human_images_filing_batch ON virtual_human_images (filing_batch_id) WHERE filing_batch_id <> 0;
