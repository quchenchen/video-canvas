-- 渠道 Key 声明自己允许哪些模型使用：空数组 = 所有模型（默认，向后兼容），
-- 非空 = 只有列出的模型 key 能轮到这把 Key。
--
-- 为什么放在 Key 侧而不是模型侧：同一把 Key 的权限由申请资格决定（如企业 Key 没有某模型的权限），
-- 是这把 Key 自身的属性。放在模型侧会让每个模型都重复列一遍渠道的全部 Key，配置压力全压在模型上。
-- 模型 key 是稳定标识（改名 = 新建 + 删除），用它做引用不会因为显示名变化而失效。
ALTER TABLE ai_channel_keys
    ADD COLUMN allowed_model_keys jsonb NOT NULL DEFAULT '[]'::jsonb;
