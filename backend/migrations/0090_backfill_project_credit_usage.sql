UPDATE credit_ledger AS ledger
SET canvas_id = task.canvas_project_id, usage_kind = task.kind, usage_model_key = task.model_id
FROM generation_tasks AS task
WHERE ledger.type = 'settle' AND ledger.task_id = task.id AND ledger.user_id = task.user_id
  AND task.canvas_project_id IS NOT NULL;

UPDATE credit_ledger AS ledger
SET usage_drama_id = job.drama_id, usage_kind = 'text',
    usage_model_key = COALESCE(NULLIF(job.config_snapshot #>> '{model,key}', ''), revision.target_key, '')
FROM drama_jobs AS job
LEFT JOIN ai_config_revisions AS revision ON revision.id = job.model_id AND revision.target = 'model'
WHERE ledger.type = 'settle' AND ledger.drama_job_id = job.id AND ledger.user_id = job.user_id;

UPDATE credit_ledger AS ledger
SET usage_drama_id = episode.drama_id, usage_kind = 'text'
FROM drama_segments AS segment
JOIN drama_episodes AS episode ON episode.id = segment.episode_id AND episode.user_id = segment.user_id
WHERE ledger.type = 'settle' AND ledger.drama_segment_id = segment.id AND ledger.user_id = segment.user_id;

UPDATE credit_ledger AS ledger
SET canvas_id = run.canvas_id, usage_kind = 'text', usage_model_key = call.model_key
FROM agent_model_calls AS call
JOIN agent_runs AS run ON run.id = call.run_id AND run.user_id = call.user_id
WHERE ledger.type = 'settle' AND ledger.agent_call_id = call.id AND ledger.user_id = call.user_id
  AND run.canvas_id > 0 AND run.created_at <= call.created_at;

UPDATE credit_ledger SET usage_kind = 'text'
WHERE type = 'settle' AND canvas_id IS NOT NULL AND usage_kind = ''
  AND task_id IS NULL AND agent_call_id IS NULL AND note = '分镜表拆分镜';
