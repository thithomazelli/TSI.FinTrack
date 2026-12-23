# TSI.FinTrack — Roadmap de Melhorias

> Última atualização: Dezembro/2026 (rev 2)

---

## ✅ Concluído (esta sessão)

- Bordas de linha corrigidas em todas as colunas da grouped-table (`::ng-deep`)
- Cores de valor restauradas (verde/vermelho) após regressão
- Projeção recorrente agora adiciona sufixo `MM/YYYY` na descrição (ex: `RDI - Salário - 01/2027`)
- Duplicação de sufixo de parcelas corrigida (`01/10 - 01/10` → `01/10`)
- Seleção em massa respeita o filtro de texto da tabela
- Ação em massa "Alterar conta" adicionada
- Status do grupo corrigido para incluir `ESTIMATED` além de `PROJECTED`
- Lançamentos recorrentes de cartão de crédito projetados com status `ESTIMATED`
- Migration `009_project_append_month_year.sql` criada (aplicar manualmente no Supabase SQL Editor)

---

## 🔵 Integração Open Finance (Pluggy)

### Pré-requisitos
- [ ] Criar conta em pluggy.ai e obter `clientId` / `clientSecret`
- [ ] Armazenar credenciais no Supabase Vault (não em variáveis de ambiente em texto plano)

### Schema — migrations aditivas
```sql
-- Vinculação de contas ao Pluggy
ALTER TABLE accounts ADD COLUMN pluggy_item_id       TEXT;
ALTER TABLE accounts ADD COLUMN pluggy_account_id    TEXT;
ALTER TABLE accounts ADD COLUMN pluggy_sync_since    DATE;  -- data de corte: sync só age após esta data

-- Descrição amigável (separada da original do extrato)
ALTER TABLE transactions ADD COLUMN display_description TEXT;
ALTER TABLE entries      ADD COLUMN display_description TEXT;
```

### Regras de negócio
- **Data de corte por conta** — `pluggy_sync_since` define a partir de quando o sync age; lançamentos anteriores nunca são tocados
- **Dados de 2027 já cadastrados** estão protegidos: o sync só concilia `status = PROJECTED | ESTIMATED` com `date >= pluggy_sync_since`
- **`description`** = descrição original do extrato (imutável, usada para deduplicação)
- **`display_description`** = apelido legível definido pelo usuário; a UI exibe este quando preenchido, caso contrário exibe `description`

### Componentes a implementar
- [ ] Tela de configuração de contas — conectar via widget Pluggy, definir data de corte
- [ ] Edge Function `sync-pluggy` — importa transações novas, deduplica, concilia com projetados
- [ ] pg_cron — disparar `sync-pluggy` toda noite
- [ ] Botão "Sincronizar agora" no app
- [ ] Deduplicação inteligente — cruzar por `valor + data + descrição aproximada` antes de inserir
- [ ] Conciliação automática — quando transação importada bate com projetada, marcar como `REALIZED`

### Deduplicação com lançamentos manuais

Lançamentos manuais **não são substituídos automaticamente**. O fluxo é:

1. Sync encontra transação importada que bate com um lançamento manual existente (mesmo valor + data próxima + descrição similar)
2. Usuário é **notificado via Telegram**: "Encontrei uma transação de R$ 500 em 15/01 (Supermercado Extra) que pode ser o mesmo que seu lançamento manual 'Feira semanal'. São a mesma coisa?"
   - Botões: **[✅ Sim, vincular]** / **[➕ Não, criar nova]** / **[🔍 Ver detalhes]**
3. Se confirmar: lançamento manual recebe `pluggy_transaction_id` e status `REALIZED`; transação importada não é criada como duplicata
4. Se negar: ambos coexistem; a transação importada entra normalmente

**Widget "Pendentes de confirmação"** na Home — card separado do "sem categoria", listando pares aguardando decisão do usuário.

### Classificação via Telegram
- [ ] Transações importadas sem categoria disparam mensagem no Telegram com botões inline de categorias
- [ ] Na **mesma operação** de categorização, perguntar pela `display_description`: "Quer dar um nome mais claro? (ex: 'Supermercado Pão de Açúcar')" — responder ou `/pular`
- [ ] Resposta atualiza `category_id` + `display_description` no banco imediatamente
- [ ] Comando `/sync` para disparar sincronização manual pelo Telegram

### Widget "Pendentes" na Home
- [ ] Card listando transações importadas sem categoria
- [ ] Clique abre o lançamento para classificar

---

## 🟡 Revisão Geral dos Módulos

> Objetivo: simplificar a interface, reduzir dependência de inputs manuais diários.

Aguardando feedback do usuário tela a tela. Telas identificadas:

| # | Tela | Status |
|---|------|--------|
| 1 | Home / Dashboard | Aguardando revisão |
| 2 | Movimentos | Aguardando revisão |
| 3 | Cartão de Crédito | Aguardando revisão |
| 4 | Poupança | Aguardando revisão |
| 5 | Contas | Aguardando revisão |
| 6 | Categorias | Aguardando revisão |
| 7 | Recorrentes | Aguardando revisão |
| 8 | Relatórios | Aguardando revisão |
| 9 | Metas | Aguardando revisão |
| 10 | Orçamento | Aguardando revisão |
| 11 | Configurações | Aguardando revisão |
| 12 | Importação | Aguardando revisão |
| 13 | Telegram / Integrações | Aguardando revisão |

---

## 🟣 Metas e Objetivos (módulo revisado)

### Tipos de meta

| Tipo | Descrição |
|------|-----------|
| **Por categoria** | Limite máximo de gasto em uma categoria no período |
| **Por pessoa** | Limite máximo que uma pessoa específica pode utilizar no período |

### Período e independência mensal

- Ao cadastrar, informar **mês/ano de início** e **mês/ano de término**
- O sistema expande a meta em **registros mensais independentes** — cada mês pode ter seu próprio valor limite
- Flexibilizar um mês (ex: férias em julho) não altera os demais
- Exemplo: meta "Alimentação — R$ 2.000/mês" de Jan/2027 a Dez/2027 → 12 registros; em julho pode ser ajustada para R$ 3.000 sem impactar os outros

### Schema sugerido
```sql
CREATE TABLE goals (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     UUID NOT NULL REFERENCES auth.users(id),
  name         TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('category', 'person')),
  category_id  UUID REFERENCES categories(id),  -- preenchido quando type = 'category'
  person_id    UUID REFERENCES persons(id),      -- preenchido quando type = 'person'
  created_at   TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE goal_months (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id    UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  year       INT NOT NULL,
  month      INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount     NUMERIC(12,2) NOT NULL,  -- limite para este mês específico
  UNIQUE (goal_id, year, month)
);
```

### Painel de metas (visualização mês a mês)

- **Visão geral** — grid com todos os meses do período da meta; cada célula mostra % consumida com cor (verde / amarelo / vermelho)
- **Detalhe por mês** — ao clicar em um mês: gráfico de barras com gasto real vs limite, discriminado por categoria ou por pessoa
- **Linha de tendência** — gráfico de evolução do gasto ao longo dos meses do período, comparado com o limite configurado em cada um
- **Resumo de desempenho** — quantos meses ficaram dentro da meta, quantos ultrapassaram, e por qual margem média

### Alertas e notificações

- **Dashboard** — barra de progresso por meta do mês atual; cor verde → amarelo → vermelho conforme consumo
- **Telegram** — alerta quando atingir 80% e 100% do limite: "⚠️ Alimentação: R$ 1.650 de R$ 2.000 usados (82%)"
- Alertas consideram ambos os tipos: categoria e pessoa

---

## 🟠 Painel de Controle Inteligente (novo módulo)

### Funcionalidades planejadas

**"Quanto posso gastar hoje"**
- Saldo atual menos compromissos fixos do mês ainda não pagos
- Atualizado em tempo real após cada sincronização

**Gastos acima do padrão**
- Compara gasto atual por categoria com média dos últimos 3 meses
- Destaque visual para categorias acima da média
- Integrado com alertas de metas quando configuradas

**Sugestões de economia**
- Baseadas no histórico: "Você gastou R$ 800 em delivery este mês, 60% acima da sua média"
- Configurável: o usuário define quais categorias quer monitorar

**Projeção de fechamento do mês**
- Com base no ritmo atual de gastos, como o mês vai fechar
- Comparação com mês anterior e metas definidas

**Alertas inteligentes**
- Limiar configurável por categoria e por pessoa (via módulo de Metas)
- Notificação via Telegram quando ultrapassado

---

## 🔒 Estratégia de preservação de dados

### Princípios das migrations
- Apenas `ADD COLUMN` com `NULL` default — nunca `DROP COLUMN` ou `RENAME COLUMN` em colunas existentes
- Dados históricos (desde 2008) nunca são modificados por migrations
- Novas features usam tabelas próprias quando possível (`pluggy_transactions` antes de virar `transactions`)

### Backup antes de migrations relevantes
```sql
-- Rodar antes de qualquer migration que toque tabelas com dados históricos
SELECT backup.take_snapshot(30); -- manter por 30 dias
```

### Backup diário existente
- `backup.take_snapshot(7)` — pg_cron, diariamente às 06h
- Tabelas: `backup.snapshots` e `backup.rows`
- Restauração completa possível a partir de qualquer snapshot

---

## 📋 Próximos passos imediatos

1. **Aplicar migration 009** no Supabase SQL Editor (sufixo MM/YYYY + ESTIMATED para cartão)
2. **Criar conta no Pluggy** (pluggy.ai) e obter `clientId` / `clientSecret`
3. **Revisar os módulos** — dizer o que manter/ajustar/remover em cada tela
4. A partir daí: implementar integração Pluggy + Painel Inteligente em paralelo com a revisão de módulos
