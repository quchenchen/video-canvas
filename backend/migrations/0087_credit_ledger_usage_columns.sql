ALTER TABLE credit_ledger
    ADD COLUMN usage_drama_id bigint,
    ADD COLUMN usage_kind varchar(16) NOT NULL DEFAULT '',
    ADD COLUMN usage_model_key varchar(128) NOT NULL DEFAULT '';
