-- Migration 010: add display_description to transactions and entries
-- Campo para apelido legível separado da descrição original do extrato (imutável).
-- A UI exibe display_description quando preenchido; caso contrário, exibe description.

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS display_description TEXT;
ALTER TABLE entries      ADD COLUMN IF NOT EXISTS display_description TEXT;
