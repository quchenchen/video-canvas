-- 渠道级 Key 轮转开关：默认允许轮转；关掉之后这个渠道只使用槽位最小的一把启用 Key，
-- 其它 Key 待命但不参与，并发额度也按一把算。
--
-- 为什么需要：有些渠道的 API Key 与外部资源绑定，换一把 Key 就等于换了一套资源。
-- 现在已知的是方舟（seedance）——Key 和虚拟人像库的 AK/SK 是锚定关系，
-- 轮转到另一把 Key 会让人像库对不上，所以这类渠道不能轮转。产品侧还没建模这个约束，
-- 先用渠道开关挡住，等产品把「一把 Key 对应一套人像库」做出来再回收。
ALTER TABLE ai_channels
    ADD COLUMN key_rotation boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN ai_channels.key_rotation IS
    '渠道的启用 Key 是否参与轮转；false 时只用槽位最小的一把（Key 与外部资源绑定的渠道必须关掉）';

-- 方舟（seedance）渠道：Key 与人像库 AK/SK 锚定，先关掉轮转。
-- 按 base_url 域名匹配，不依赖渠道 key（每个环境生成的 key 都不一样）。
UPDATE ai_channels
SET key_rotation = false,
    updated_at   = now()
WHERE base_url LIKE '%ark.%.volces.com%'
   OR base_url LIKE '%ark.%.bytepluses.com%';
