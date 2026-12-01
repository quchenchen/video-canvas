-- 片场视频保留可编辑的 @ 节点引用，旧任务仍按片段原稿恢复。
ALTER TABLE generation_tasks ADD COLUMN editor_prompt text;
