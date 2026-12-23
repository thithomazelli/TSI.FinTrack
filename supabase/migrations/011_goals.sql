-- Migration 011: goals and goal_months tables
-- Metas por categoria ou por pessoa, com limite mensal independente por período.

CREATE TABLE IF NOT EXISTS goals (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('category', 'person')),
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  person_id   UUID REFERENCES persons(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cada mês do período da meta é um registro independente,
-- permitindo ajustar o limite de um mês sem afetar os demais.
CREATE TABLE IF NOT EXISTS goal_months (
  id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id  UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  year     INT  NOT NULL,
  month    INT  NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount   NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  UNIQUE (goal_id, year, month)
);

-- RLS
ALTER TABLE goals       ENABLE ROW LEVEL SECURITY;
ALTER TABLE goal_months ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_goals" ON goals
  USING (owner_id = auth.uid());

CREATE POLICY "owner_goal_months" ON goal_months
  USING (goal_id IN (SELECT id FROM goals WHERE owner_id = auth.uid()));

-- Trigger para updated_at em goals
CREATE OR REPLACE FUNCTION update_goals_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

CREATE TRIGGER goals_updated_at
  BEFORE UPDATE ON goals
  FOR EACH ROW EXECUTE FUNCTION update_goals_updated_at();
