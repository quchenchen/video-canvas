CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ledger_usage_drama ON credit_ledger (usage_drama_id)
    WHERE type = 'settle' AND amount > 0 AND usage_drama_id IS NOT NULL;
