CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ledger_usage_canvas ON credit_ledger (canvas_id)
    WHERE type = 'settle' AND amount > 0 AND canvas_id IS NOT NULL;
