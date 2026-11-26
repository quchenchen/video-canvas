-- 回滚「模型 × Key」的授权矩阵。
--
-- 轮转的单位是渠道 Key，不是某个模型的 Key：一个渠道的启用 Key 服务这个渠道的全部模型，
-- 不存在「这个模型只能用这几把 Key」这种维度。上一版给 ai_channel_keys 加的 allowed_model_keys
-- 就是想表达那个维度，属于自造的复杂度，这里连列一起删掉（0056 在测试环境已应用，不能直接删文件）。
ALTER TABLE ai_channel_keys
    DROP COLUMN IF EXISTS allowed_model_keys;
