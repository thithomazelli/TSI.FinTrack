-- Migration 014: classification fields on pluggy_transactions

ALTER TABLE pluggy_transactions ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE SET NULL;
ALTER TABLE pluggy_transactions ADD COLUMN IF NOT EXISTS display_description TEXT;
