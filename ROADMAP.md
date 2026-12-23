# TSI.FinTrack — Roadmap de Melhorias

> Última atualização: Dezembro/2026 (rev 3 — status real pós-implementação)

---

## Status Legend

| Símbolo | Significado |
|---------|-------------|
| ✅ | Implementado e deployado |
| 🔄 | Parcialmente implementado |
| ⏳ | Pendente / próxima fila |
| 🔒 | Estratégia / princípio (não é feature) |

---

## 1. Infraestrutura e Dados

| Item | Status | Detalhe |
|------|--------|---------|
| Migrations aditivas (nunca DROP/RENAME) | ✅ | Política aplicada em todas as 13 migrations |
| Backup diário via pg_cron (06h, 7 dias) | ✅ | `backup.take_snapshot(7)` |
| Snapshot manual pré-migração (30 dias) | ✅ | Executado antes das migrations desta sessão |
| Branch `v1-stable` com deploy em `/v1/` | ✅ | peaceiris/actions-gh-pages, keep_files:true |
| CI/CD dual (main → raiz, v1-stable → /v1/) | ✅ | Dois workflows GitHub Actions independentes |
| Migration 009 — sufixo MM/YYYY em recorrentes | ✅ | Aplicada no Supabase |
| Migration 010 — `display_description` | ✅ | Coluna adicionada em `transactions` e `entries` |
| Migration 011/012 — Goals redesign | ✅ | Tabelas `goals` + `goal_months` com migração de dados |
| Migration 013 — Pluggy schema | ✅ | Colunas `pluggy_*` em `accounts` + tabela `pluggy_transactions` |

---

## 2. Correções e Melhorias de Interface (sessão anterior)

| Item | Status |
|------|--------|
| Bordas de linha corrigidas em grouped-table | ✅ |
| Cores verde/vermelho restauradas | ✅ |
| Sufixo MM/YYYY em projeções recorrentes | ✅ |
| Duplicação de sufixo de parcelas corrigida | ✅ |
| Seleção em massa respeita filtro de texto | ✅ |
| Ação em massa "Alterar conta" | ✅ |
| Status `ESTIMATED` em recorrentes de cartão | ✅ |

---

## 3. Módulo de Metas (Goals)

| Item | Status | Detalhe |
|------|--------|---------|
| Tipos de meta: por categoria e por pessoa | ✅ | Campo `type` + FK para `categories` ou `people` |
| Períodos independentes por mês | ✅ | Tabela `goal_months` com limite individual por mês |
| Formulário de criação com período e valor padrão | ✅ | Expande range → array de `{year, month, amount}` |
| Heatmap grid mês a mês (verde/amarelo/vermelho) | ✅ | Células coloridas por % consumida |
| Gráfico de barras + linha de tendência (Chart.js) | ✅ | Bar + line overlay, expandível por meta |
| Tabela de detalhe mês a mês | ✅ | Valor gasto, limite, % e status por mês |
| Resumo do mês atual no topo | ✅ | Cards de progresso para o mês corrente |
| Alertas no Dashboard (barra de progresso) | ✅ | Barra colorida por meta na home |
| Alertas via Telegram (80% e 100%) | ✅ | `alert.service.ts` integrado com `telegram-notify` |

---

## 4. Open Finance — Pluggy

| Item | Status | Detalhe |
|------|--------|---------|
| Conta Pluggy criada (dev) | ✅ | Usuário configurou |
| Credenciais no Supabase Secrets | ✅ | `PLUGGY_CLIENT_ID` + `PLUGGY_CLIENT_SECRET` |
| Edge Function `pluggy-connect-token` | ✅ | Gera token seguro para o widget (requer JWT) |
| Edge Function `pluggy-accounts` | ✅ | Lista contas de um item conectado |
| Edge Function `pluggy-sync` | ✅ | Autentica, importa, deduplica, notifica via Telegram |
| pg_cron nightly sync (03:00 UTC) | ✅ | Job #4 agendado |
| Tela de conexão no app (Settings → Contas) | ✅ | Coluna "Open Finance" com badge de status |
| Widget Pluggy Connect com etapa de data | ✅ | Modal com escolha de data de início antes do widget |
| Fluxo de mapeamento de contas | ✅ | Após widget: cada conta bancária mapeia para conta local |
| Suporte a Cofrinhos/sub-contas | ✅ | Cada sub-conta aparece como linha independente no mapeamento |
| Botão "Sincronizar Open Finance" manual | ✅ | Aparece no header quando há contas conectadas |
| Botão "Desconectar" por conta | ✅ | Desvincula sem apagar histórico importado |
| Deduplicação vs lançamentos manuais | 🔄 | Detecta e cria status MATCHED — falta confirmação interativa via Telegram |
| Conciliação automática (PROJECTED → REALIZED) | ⏳ | Lógica planejada, não implementada |
| Widget "Pendentes de confirmação" na Home | ⏳ | Card de transações MATCHED aguardando decisão |
| Tela de revisão de pendentes no app | ⏳ | Listar PENDING/MATCHED para classificar in-app |

---

## 5. Integração Telegram

| Item | Status | Detalhe |
|------|--------|---------|
| Bot configurado e webhook ativo | ✅ | Edge Function `telegram-webhook` |
| Vinculação de conta via `/start <token>` | ✅ | Fluxo de link por token |
| Alertas de metas (80% e 100%) | ✅ | `telegram-notify` disparado pelo `alert.service` |
| Notificação pós-sync do Pluggy | ✅ | Resumo por conta após cada sync |
| Comando `/sync` para disparar sync manual | ⏳ | Não implementado no bot |
| Classificação interativa de PENDING | ⏳ | Maior feature pendente — bot pergunta categoria + display_description quando transação entra |
| Botões inline: confirmar MATCHED vs duplicata | ⏳ | Resposta a "Esta transação é o mesmo que seu lançamento manual?" |
| `display_description` via Telegram | ⏳ | Perguntar apelido legível na mesma operação de categorização |

---

## 6. Campo `display_description`

| Item | Status | Detalhe |
|------|--------|---------|
| Coluna criada em `transactions` e `entries` | ✅ | Migration 010 |
| UI de edição in-app | ⏳ | Campo de edição na tela de movimentos/lançamentos |
| Uso na exibição (mostrar display se preenchido) | ⏳ | Substituir descrição original pela amigável nas listagens |
| Preenchimento via Telegram (classificação) | ⏳ | Junto com a classificação interativa |

---

## 7. Painel de Controle Inteligente (novo módulo)

| Item | Status | Detalhe |
|------|--------|---------|
| "Quanto posso gastar hoje" | ⏳ | Saldo - compromissos fixos não pagos do mês |
| Gastos acima do padrão (vs média 3 meses) | ⏳ | Comparação por categoria com destaque visual |
| Sugestões de economia por categoria | ⏳ | Baseadas em histórico + metas |
| Projeção de fechamento do mês | ⏳ | Ritmo atual → estimativa de fechamento |
| Alertas inteligentes configuráveis | ⏳ | Limiares por categoria/pessoa via módulo de Metas |

---

## 8. Revisão Geral dos Módulos

> Aguardando feedback tela a tela do usuário.

| # | Tela | Status |
|---|------|--------|
| 1 | Home / Dashboard | ⏳ Aguardando revisão |
| 2 | Movimentos | ⏳ Aguardando revisão |
| 3 | Cartão de Crédito | ⏳ Aguardando revisão |
| 4 | Poupança | ⏳ Aguardando revisão |
| 5 | Contas | 🔄 Atualizada (Open Finance), revisão geral pendente |
| 6 | Categorias | ⏳ Aguardando revisão |
| 7 | Recorrentes | ⏳ Aguardando revisão |
| 8 | Relatórios | ⏳ Aguardando revisão |
| 9 | Metas | 🔄 Módulo reescrito, revisão de UX pendente |
| 10 | Orçamento | ⏳ Aguardando revisão |
| 11 | Configurações | 🔄 Contas com Open Finance, resto pendente |
| 12 | Importação | ⏳ Aguardando revisão |
| 13 | Telegram / Integrações | ⏳ Aguardando revisão |

---

## Próxima fila sugerida (por prioridade)

1. **Classificação via Telegram** — maior impacto no fluxo diário com Pluggy conectado
2. **`display_description` na UI** — editar apelido nos movimentos e usá-lo nas listagens
3. **Conciliação PROJECTED → REALIZED** — fechar o ciclo do Open Finance
4. **Widget "Pendentes" na Home** — visibilidade das transações esperando classificação
5. **Painel de Controle Inteligente** — novo módulo de análise
6. **Revisão de módulos** — passar tela a tela com o usuário

---

## Estratégia de preservação de dados

- Apenas `ADD COLUMN` com `NULL` default — nunca `DROP COLUMN` ou `RENAME` em colunas existentes
- Dados históricos (desde 2008) nunca são modificados por migrations
- Novas features usam tabelas próprias quando possível (`pluggy_transactions` antes de virar `transactions`)
- Backup manual antes de qualquer migration relevante: `SELECT backup.take_snapshot(30);`
