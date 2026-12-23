-- Migration 013: Pluggy Open Finance integration

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pluggy_item_id      TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pluggy_account_id   TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pluggy_sync_since   DATE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pluggy_last_sync_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS pluggy_transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id          UUID REFERENCES accounts(id) ON DELETE SET NULL,
  pluggy_id           TEXT NOT NULL UNIQUE,
  description         TEXT NOT NULL,
  amount              NUMERIC(12,2) NOT NULL,
  date                DATE NOT NULL,
  category            TEXT,
  type                TEXT,
  status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','MATCHED','CONFIRMED','IGNORED')),
  matched_entry_id    UUID REFERENCES entries(id) ON DELETE SET NULL,
  matched_tx_id       UUID REFERENCES transactions(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pluggy_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_pluggy_transactions" ON pluggy_transactions
  USING (owner_id = auth.uid());

CREATE INDEX IF NOT EXISTS idx_pluggy_tx_owner_status ON pluggy_transactions(owner_id, status);
CREATE INDEX IF NOT EXISTS idx_pluggy_tx_date ON pluggy_transactions(owner_id, date DESC);
