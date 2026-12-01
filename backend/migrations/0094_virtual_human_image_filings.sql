-- 真人图片的备案记录改为「每张图 × 每个渠道」一行：方舟国内站与 BytePlus 国际站可以同时启用，
-- 生成时按任务实际走的渠道取该渠道的 asset:// 素材（一张图在哪个渠道备案可用，就只在该渠道派上用场）。
CREATE TABLE virtual_human_image_filings (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL,
    image_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    -- 备案渠道 key（ai_channels.key），渠道被删后记录仍在，只是拿不到凭证
    channel_key varchar(64) NOT NULL,
    -- 提交时的站点快照：cn-beijing（方舟国内站）/ ap-southeast-1（BytePlus 国际站）
    site varchar(32) NOT NULL DEFAULT '',
    -- 该渠道的方舟素材 ID，生成时拼成 asset://<id>
    ark_asset_id varchar(128) NOT NULL DEFAULT '',
    -- 备案状态：pending / active / failed
    status varchar(16) NOT NULL DEFAULT 'pending',
    error varchar(500) NOT NULL DEFAULT '',
    created_at timestamp with time zone,
    updated_at timestamp with time zone
);

-- 生成时按 (用户, 素材, 渠道) 精确取一条；同一张图在同一渠道只有一条备案
CREATE UNIQUE INDEX uk_virtual_human_filings_user_asset_channel ON virtual_human_image_filings USING btree (user_id, asset_id, channel_key);

CREATE INDEX idx_virtual_human_filings_image ON virtual_human_image_filings USING btree (image_id);

-- 刷新审核状态：按用户 + 渠道筛审核中的记录
CREATE INDEX idx_virtual_human_filings_user_status ON virtual_human_image_filings USING btree (user_id, channel_key, status);

-- 把旧的单渠道备案结果搬进新表；channel_key 为空的旧行是没提交成功的，不迁
INSERT INTO virtual_human_image_filings (user_id, image_id, asset_id, channel_key, site, ark_asset_id, status, error, created_at, updated_at)
SELECT user_id, id, asset_id, channel_key, '', ark_asset_id, status, error, created_at, updated_at
FROM virtual_human_images
WHERE channel_key <> '';

-- 旧列保留一版：回滚到上一版代码时还能读到当时的备案结果，代码从 0094 起不再读写这四个列
COMMENT ON COLUMN virtual_human_images.channel_key IS '已迁移到 virtual_human_image_filings（0094），代码不再读写';
COMMENT ON COLUMN virtual_human_images.ark_asset_id IS '已迁移到 virtual_human_image_filings（0094），代码不再读写';
COMMENT ON COLUMN virtual_human_images.status IS '已迁移到 virtual_human_image_filings（0094），代码不再读写';
COMMENT ON COLUMN virtual_human_images.error IS '已迁移到 virtual_human_image_filings（0094），代码不再读写';
