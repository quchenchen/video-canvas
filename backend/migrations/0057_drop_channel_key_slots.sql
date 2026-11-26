-- 移除渠道多 Key：本地曾经给渠道配多把 Key 并按槽位轮转，上游只有一个渠道一把 Key
-- （ai_secrets 里固定名 channel:<渠道 key>），这套结构属于本地冗余，整体删掉。
--
-- 数据说明：这里只删元信息表 ai_channel_keys（槽位、末四位提示、备注、启停）。
-- 各把 Key 的密文在 ai_secrets 里（channel:<渠道 key>:key2 等），本迁移不动它们：
-- 主 Key（channel:<渠道 key>）继续被运行时使用；其余密文留作孤儿，需要时可以人工清掉。
DROP TABLE IF EXISTS ai_channel_keys;
