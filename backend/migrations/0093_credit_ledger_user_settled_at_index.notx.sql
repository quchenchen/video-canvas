CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ledger_user_settled_at ON credit_ledger (user_id, created_at)
    WHERE type = 'settle' AND amount > 0;
