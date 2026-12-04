UPDATE agent_model_calls AS call
SET canvas_id = run.canvas_id
FROM agent_runs AS run
WHERE call.status = 'pending' AND run.id = call.run_id AND run.user_id = call.user_id
  AND run.canvas_id > 0 AND run.created_at <= call.created_at;
