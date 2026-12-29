import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

// ─── Telegram helpers ────────────────────────────────────────────────────────

async function send(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  await fetch(`${API}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', ...extra }),
  });
}

async function answerCallback(id: string, text?: string) {
  await fetch(`${API}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: id, text }),
  });
}

function removeKeyboard() {
  return { reply_markup: { remove_keyboard: true } };
}

// ─── DB helpers ──────────────────────────────────────────────────────────────

async function getUserIdFromChat(chatId: number): Promise<string | null> {
  const { data } = await supabase
    .from('telegram_subscriptions')
    .select('user_id')
    .eq('chat_id', chatId)
    .single();
  return data?.user_id ?? null;
}

function fmt(n: number): string {
  return `R$ ${n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

function currentYearMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

function monthDateRange(year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const end = new Date(year, month, 0).toISOString().split('T')[0];
  return { start, end };
}

// ─── Session ─────────────────────────────────────────────────────────────────

type SessionStep =
  | 'awaiting_description'
  | 'awaiting_amount'
  | 'awaiting_date'
  | 'awaiting_first_installment_date'
  | 'awaiting_category'
  | 'awaiting_payment_type'
  | 'awaiting_account'
  | 'awaiting_card'
  | 'awaiting_source_account'
  | 'awaiting_installments'
  | 'awaiting_people'
  | 'awaiting_status'
  | 'awaiting_confirm'
  | 'awaiting_pluggy_display'
  | 'awaiting_pluggy_desc'
  | 'awaiting_pluggy_cat'
  | 'awaiting_pluggy_person';

interface SessionData {
  description?: string;
  amount?: number;
  /** Data da compra (purchase_date no DB) */
  date?: string;
  /** Data da primeira parcela/fatura (date no DB) — só crédito parcelado */
  firstInstallmentDate?: string;
  categoryId?: string | null;
  categoryName?: string;
  paymentType?: 'debit' | 'credit';
  accountId?: string | null;
  accountName?: string;
  creditCardId?: string | null;
  creditCardName?: string;
  sourceAccountId?: string | null;
  sourceAccountName?: string;
  totalInstallments?: number | null;
  people?: string[];
  status?: string;
  // Pluggy classification flow
  pluggyTxId?: string;
  pluggyDisplay?: string | null;   // null = use original
  pluggyCatId?: string | null;
  pluggyCatName?: string;
  pluggyPersonId?: string | null;
  pluggyPersonName?: string;
}

async function getSession(chatId: number): Promise<{ step: SessionStep; data: SessionData } | null> {
  const { data } = await supabase
    .from('telegram_sessions')
    .select('step, data')
    .eq('chat_id', chatId)
    .maybeSingle();
  if (!data) return null;
  return { step: data.step as SessionStep, data: data.data as SessionData };
}

async function setSession(chatId: number, step: SessionStep, data: SessionData) {
  await supabase.from('telegram_sessions').upsert(
    { chat_id: chatId, step, data, updated_at: new Date().toISOString() },
    { onConflict: 'chat_id' }
  );
}

async function clearSession(chatId: number) {
  await supabase.from('telegram_sessions').delete().eq('chat_id', chatId);
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function todayStr()     { return new Date().toISOString().split('T')[0]; }
function yesterdayStr() { const d = new Date(); d.setDate(d.getDate() - 1); return d.toISOString().split('T')[0]; }
function tomorrowStr()  { const d = new Date(); d.setDate(d.getDate() + 1); return d.toISOString().split('T')[0]; }

function parseDate(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (t === 'hoje'    || t.startsWith('hoje '))    return todayStr();
  if (t === 'ontem'   || t.startsWith('ontem '))   return yesterdayStr();
  if (t === 'amanhã'  || t.startsWith('amanhã '))  return tomorrowStr();
  // strip "(YYYY-MM-DD)" suffix from keyboard buttons
  const stripped = t.replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, '').trim();
  if (stripped === 'hoje')   return todayStr();
  if (stripped === 'ontem')  return yesterdayStr();
  if (stripped === 'amanhã') return tomorrowStr();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  if (!m) return null;
  const year = m[3] ? parseInt(m[3]) : new Date().getFullYear();
  const month = String(m[2]).padStart(2, '0');
  const day   = String(m[1]).padStart(2, '0');
  const d = new Date(`${year}-${month}-${day}`);
  if (isNaN(d.getTime())) return null;
  return `${year}-${month}-${day}`;
}

function formatDateBR(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

// ─── Guided flow steps ────────────────────────────────────────────────────────

async function askDescription(chatId: number) {
  await setSession(chatId, 'awaiting_description', {});
  await send(chatId,
    '📝 <b>Novo lançamento</b>\n\n' +
    'Qual a <b>descrição</b> do gasto?\n\n' +
    '<i>Dica: envie tudo de uma vez:\n<code>/add ifood 45,90 alimentação</code></i>',
    removeKeyboard()
  );
}

async function askPaymentType(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_payment_type', data);
  await send(chatId,
    `✅ <b>${data.description}</b>\n\n💰 Forma de <b>pagamento</b>?`,
    {
      reply_markup: {
        keyboard: [[{ text: '🏦 Débito' }, { text: '💳 Crédito' }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function askInstallments(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_installments', data);
  await send(chatId,
    `✅ 💳 Crédito\n\n🔢 Quantas <b>parcelas</b>?`,
    {
      reply_markup: {
        keyboard: [
          [{ text: '1' }, { text: '2' }, { text: '3' }, { text: '4' }],
          [{ text: '5' }, { text: '6' }, { text: '7' }, { text: '8' }],
          [{ text: '9' }, { text: '10' }, { text: '11' }, { text: '12' }],
          [{ text: '🔢 Outro (digitar)' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function askCard(chatId: number, userId: string, data: SessionData) {
  await setSession(chatId, 'awaiting_card', data);
  const { data: cards } = await supabase
    .from('credit_cards')
    .select('id, name, last_four_digits')
    .eq('owner_id', userId)
    .order('name');

  const rows: { text: string }[][] = [];
  const items = (cards ?? []) as { id: string; name: string; last_four_digits: string }[];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(c => ({ text: `${c.name} ****${c.last_four_digits}` })));
  }
  rows.push([{ text: '➡️ Pular cartão' }]);

  const instLabel = data.totalInstallments ? ` · ${data.totalInstallments}x` : '';
  await send(chatId,
    `✅ 💳 Crédito${instLabel}\n\n💳 Em qual <b>cartão</b>?`,
    { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: true } }
  );
}

async function askAccount(chatId: number, userId: string, data: SessionData) {
  await setSession(chatId, 'awaiting_account', data);
  const { data: accounts } = await supabase
    .from('accounts')
    .select('id, name')
    .eq('owner_id', userId)
    .order('name');

  const rows: { text: string }[][] = [];
  const items = (accounts ?? []) as { id: string; name: string }[];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(a => ({ text: a.name })));
  }
  rows.push([{ text: '➡️ Sem conta' }]);

  await send(chatId,
    `✅ 🏦 Débito\n\n🏦 Em qual <b>conta</b>? (fonte pagadora)`,
    { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: true } }
  );
}

async function askSourceAccount(chatId: number, userId: string, data: SessionData) {
  await setSession(chatId, 'awaiting_source_account', data);
  const { data: accounts } = await supabase
    .from('accounts')
    .select('id, name')
    .eq('owner_id', userId)
    .order('name');

  const rows: { text: string }[][] = [];
  const items = (accounts ?? []) as { id: string; name: string }[];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(a => ({ text: a.name })));
  }
  rows.push([{ text: '➡️ Sem conta vinculada' }]);

  const cardLabel = data.creditCardName ? `💳 ${data.creditCardName}` : '💳 Cartão';
  await send(chatId,
    `✅ ${cardLabel}\n\n🏦 Qual <b>conta</b> paga a fatura? (fonte pagadora)`,
    { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: true } }
  );
}

async function askAmount(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_amount', data);
  const payerLabel = data.paymentType === 'credit'
    ? `💳 ${data.creditCardName ?? 'Cartão'}${data.sourceAccountName ? ` · 🏦 ${data.sourceAccountName}` : ''}`
    : `🏦 ${data.accountName ?? 'Débito'}`;
  await send(chatId,
    `✅ ${payerLabel}\n\n💰 Qual o <b>valor</b>? (ex: <code>45,90</code>)\n/cancelar para desistir`,
    removeKeyboard()
  );
}

async function askDate(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_date', data);
  await send(chatId,
    `✅ Valor: <b>${fmt(data.amount!)}</b>\n\n📅 Qual a <b>data</b>?`,
    {
      reply_markup: {
        keyboard: [
          [{ text: `Hoje (${todayStr()})` }, { text: `Ontem (${yesterdayStr()})` }],
          [{ text: `Amanhã (${tomorrowStr()})` }, { text: 'Outra (DD/MM)' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function askFirstInstallmentDate(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_first_installment_date', data);
  const now  = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const nextDate  = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const nextMonth = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-01`;
  const fmtMonth  = (iso: string) => {
    const [y, m] = iso.split('-');
    const MONTHS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
    return `${MONTHS[parseInt(m) - 1]}/${y}`;
  };
  await send(chatId,
    `✅ Data da compra: <b>${formatDateBR(data.date!)}</b>\n\n📅 Em qual mês cai a <b>1ª parcela</b>?`,
    {
      reply_markup: {
        keyboard: [
          [{ text: `Este mês (${fmtMonth(thisMonth)})` }, { text: `Próximo mês (${fmtMonth(nextMonth)})` }],
          [{ text: 'Outra (MM/AAAA)' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function askCategory(chatId: number, userId: string, data: SessionData) {
  await setSession(chatId, 'awaiting_category', data);
  const { data: cats } = await supabase
    .from('categories')
    .select('id, name')
    .eq('owner_id', userId)
    .order('name');

  const rows: { text: string }[][] = [];
  const items = (cats ?? []) as { id: string; name: string }[];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(c => ({ text: c.name })));
  }
  rows.push([{ text: '➡️ Pular categoria' }]);

  await send(chatId,
    `✅ Data: <b>${formatDateBR(data.date!)}</b>\n\n📁 Qual a <b>categoria</b>?`,
    { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: true } }
  );
}

async function buildPeopleKeyboard(userId: string, selected: string[]): Promise<{ text: string }[][]> {
  const { data: people } = await supabase
    .from('people')
    .select('name')
    .eq('owner_id', userId)
    .order('name');

  const items = (people ?? []) as { name: string }[];
  const rows: { text: string }[][] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(p => ({
      text: selected.includes(p.name) ? `✅ ${p.name}` : p.name,
    })));
  }
  rows.push([{ text: '✅ Confirmar pessoas' }]);
  rows.push([{ text: '➡️ Pular' }]);
  return rows;
}

async function askPeople(chatId: number, userId: string, data: SessionData) {
  const people: string[] = [];
  await setSession(chatId, 'awaiting_people', { ...data, people });

  const rows = await buildPeopleKeyboard(userId, people);
  const cardLabel = data.creditCardName
    ? `💳 ${data.creditCardName}${data.sourceAccountName ? ` · 🏦 ${data.sourceAccountName}` : ''}`
    : data.accountName
      ? `🏦 ${data.accountName}`
      : '—';
  await send(chatId,
    `✅ ${cardLabel}\n\n👥 Selecione as <b>pessoas</b> envolvidas (pode escolher várias):\n\n` +
    '<i>Toque nos nomes ou <b>digite um nome</b> e envie. Depois toque em "Confirmar pessoas".</i>',
    { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: false } }
  );
}

async function askStatus(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_status', data);
  await send(chatId,
    `✅ 👥 ${data.people?.length ? data.people.join(', ') : 'Sem pessoas'}\n\n📊 Qual o <b>status</b> do lançamento?`,
    {
      reply_markup: {
        keyboard: [
          [{ text: '✅ Realizado' }, { text: '📋 Projetado' }, { text: '🗓️ Agendado' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function askConfirm(chatId: number, data: SessionData) {
  await setSession(chatId, 'awaiting_confirm', data);

  const instLabel = (data.totalInstallments ?? 1) > 1 ? `${data.totalInstallments}x` : '1x';
  const paymentLines = data.paymentType === 'credit'
    ? `💳 ${data.creditCardName ?? 'Cartão'} · ${instLabel}\n🏦 ${data.sourceAccountName ?? '—'}`
    : `🏦 ${data.accountName ?? '—'}`;
  const isInstallment = (data.totalInstallments ?? 1) > 1 && data.paymentType === 'credit';
  const dateLines = isInstallment
    ? `🛒 ${formatDateBR(data.date!)}\n📅 1ª parcela: ${formatDateBR(data.firstInstallmentDate ?? data.date!)}`
    : `📅 ${formatDateBR(data.date!)}`;
  const statusLabels: Record<string, string> = { REALIZED: '✅ Realizado', PROJECTED: '📋 Projetado', SCHEDULED: '🗓️ Agendado' };
  const statusLine = statusLabels[data.status ?? ''] ?? data.status ?? '—';

  await send(chatId,
    `📋 <b>Confirmar lançamento?</b>\n\n` +
    `📌 <b>${data.description}</b>\n` +
    `${paymentLines}\n` +
    `💰 ${fmt(data.amount!)}\n` +
    `${dateLines}\n` +
    `📁 ${data.categoryName ?? '—'}\n` +
    `👥 ${data.people?.length ? data.people.join(', ') : '—'}\n` +
    `📊 ${statusLine}`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Confirmar', callback_data: 'flow_confirm' },
          { text: '❌ Cancelar',  callback_data: 'flow_cancel' },
        ]],
      },
    }
  );
}

async function finishFlow(chatId: number, userId: string, data: SessionData, status: string) {
  await clearSession(chatId);

  const accountIdToSave = data.paymentType === 'credit'
    ? (data.sourceAccountId ?? null)
    : (data.accountId ?? null);

  const total = data.totalInstallments ?? 1;
  const isInstallment = total > 1 && data.paymentType === 'credit';
  const pad = (n: number) => String(n).padStart(2, '0');

  let error: { message?: string } | null = null;

  if (isInstallment) {
    const groupId = crypto.randomUUID();
    const installmentAmount = Math.round((data.amount! / total) * 100) / 100;
    const baseDate = new Date((data.firstInstallmentDate ?? data.date ?? todayStr()) + 'T00:00:00');
    const purchaseDate = data.date ?? null;

    const rows = Array.from({ length: total }, (_, i) => {
      const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + i, 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(baseDate.getDate(), lastDay));
      const num = i + 1;
      return {
        owner_id:              userId,
        description:           `${data.description} - ${pad(num)}/${pad(total)}`,
        amount:                installmentAmount,
        date:                  d.toISOString().split('T')[0],
        purchase_date:         purchaseDate,
        category_id:           data.categoryId ?? null,
        credit_card_id:        data.creditCardId ?? null,
        account_id:            accountIdToSave,
        status,
        labels:                data.people ?? [],
        total_installments:    total,
        installment_number:    num,
        installment_group_id:  groupId,
      };
    });

    const result = await supabase.from('transactions').insert(rows);
    error = result.error;
  } else {
    const result = await supabase.from('transactions').insert({
      owner_id:           userId,
      description:        data.description,
      amount:             data.amount,
      date:               data.date ?? todayStr(),
      category_id:        data.categoryId ?? null,
      credit_card_id:     data.creditCardId ?? null,
      account_id:         accountIdToSave,
      status,
      labels:             data.people ?? [],
      total_installments: total === 1 ? 1 : null,
    });
    error = result.error;
  }

  if (error) {
    await send(chatId, '❌ Erro ao salvar lançamento. Tente novamente.', removeKeyboard());
    return;
  }

  const statusLabels: Record<string, string> = { REALIZED: 'Realizado ✅', PROJECTED: 'Projetado 📋', SCHEDULED: 'Agendado 🗓️' };
  const statusLabel = statusLabels[status] ?? status;
  const instLabel = total > 1 ? `${total}x` : '1x';
  const paymentLabel = data.paymentType === 'credit'
    ? `💳 ${data.creditCardName ?? 'Cartão'} · ${instLabel}\n🏦 ${data.sourceAccountName ?? '—'}`
    : `🏦 ${data.accountName ?? '—'}`;
  const dateLabel = isInstallment
    ? `🛒 Compra: ${formatDateBR(data.date ?? todayStr())}\n📅 1ª parcela: ${formatDateBR(data.firstInstallmentDate ?? todayStr())}`
    : `📅 ${formatDateBR(data.date ?? todayStr())}`;
  const peopleLabel = data.people?.length ? `\n👥 ${data.people.join(', ')}` : '';
  await send(chatId,
    `🎉 <b>Lançamento salvo!</b>\n\n` +
    `📌 ${data.description}\n` +
    `${paymentLabel}\n` +
    `💰 ${fmt(data.amount!)}\n` +
    `${dateLabel}\n` +
    `📁 ${data.categoryName ?? 'Sem categoria'}` +
    `${peopleLabel}\n` +
    `📊 ${statusLabel}`,
    removeKeyboard()
  );
}

// ─── Session message router ───────────────────────────────────────────────────

async function handleSessionMessage(
  chatId: number, userId: string, text: string,
  session: { step: SessionStep; data: SessionData }
) {
  const { step, data } = session;

  if (text === '/cancelar' || text === '/cancel') {
    await clearSession(chatId);
    await send(chatId, '🗑️ Lançamento cancelado.', removeKeyboard());
    return;
  }

  switch (step) {
    case 'awaiting_description': {
      const description = text.trim();
      if (!description) { await send(chatId, '❌ Descrição não pode ser vazia.'); return; }
      await askPaymentType(chatId, { ...data, description });
      break;
    }

    case 'awaiting_payment_type': {
      if (text === '🏦 Débito') {
        await askAccount(chatId, userId, { ...data, paymentType: 'debit' });
      } else if (text === '💳 Crédito') {
        await askInstallments(chatId, { ...data, paymentType: 'credit' });
      } else {
        await send(chatId, '❌ Escolha uma opção: <b>🏦 Débito</b> ou <b>💳 Crédito</b>.');
      }
      break;
    }

    case 'awaiting_installments': {
      if (text === '🔢 Outro (digitar)') {
        await send(chatId, '🔢 Digite o número de parcelas:', removeKeyboard());
        return;
      }
      const parsed = parseInt(text.trim(), 10);
      if (isNaN(parsed) || parsed < 1) {
        await send(chatId, '❌ Número inválido. Digite um número maior que zero.');
        return;
      }
      await askCard(chatId, userId, { ...data, totalInstallments: parsed });
      break;
    }

    case 'awaiting_card': {
      let creditCardId: string | null = null;
      let creditCardName: string | undefined;
      if (text !== '➡️ Pular cartão') {
        const { data: cards } = await supabase
          .from('credit_cards').select('id, name, last_four_digits').eq('owner_id', userId);
        const matched = (cards ?? [] as { id: string; name: string; last_four_digits: string }[]).find(
          (c: { name: string; last_four_digits: string }) =>
            text === `${c.name} ****${c.last_four_digits}`
        );
        if (matched) { creditCardId = matched.id; creditCardName = `${matched.name} ****${matched.last_four_digits}`; }
      }
      await askSourceAccount(chatId, userId, { ...data, creditCardId, creditCardName });
      break;
    }

    case 'awaiting_source_account': {
      let sourceAccountId: string | null = null;
      let sourceAccountName: string | undefined;
      if (text !== '➡️ Sem conta vinculada') {
        const { data: accounts } = await supabase
          .from('accounts').select('id, name').eq('owner_id', userId);
        const matched = (accounts ?? [] as { id: string; name: string }[]).find(
          (a: { name: string }) => a.name.toLowerCase() === text.trim().toLowerCase()
        );
        if (matched) { sourceAccountId = matched.id; sourceAccountName = matched.name; }
      }
      await askAmount(chatId, { ...data, sourceAccountId, sourceAccountName });
      break;
    }

    case 'awaiting_account': {
      let accountId: string | null = null;
      let accountName: string | undefined;
      if (text !== '➡️ Sem conta') {
        const { data: accounts } = await supabase
          .from('accounts').select('id, name').eq('owner_id', userId);
        const matched = (accounts ?? [] as { id: string; name: string }[]).find(
          (a: { name: string }) => a.name.toLowerCase() === text.trim().toLowerCase()
        );
        if (matched) { accountId = matched.id; accountName = matched.name; }
      }
      await askAmount(chatId, { ...data, accountId, accountName });
      break;
    }

    case 'awaiting_amount': {
      const amount = parseFloat(text.trim().replace(',', '.'));
      if (isNaN(amount) || amount === 0) {
        await send(chatId, '❌ Valor inválido. Ex: <code>45,90</code>');
        return;
      }
      await askDate(chatId, { ...data, amount });
      break;
    }

    case 'awaiting_date': {
      if (text === 'Outra (DD/MM)') {
        await send(chatId, '📅 Digite a data no formato <code>DD/MM</code> ou <code>DD/MM/AAAA</code>:',
          removeKeyboard());
        return;
      }
      const date = parseDate(text);
      if (!date) {
        await send(chatId, '❌ Data inválida. Use <code>DD/MM</code> ou <code>DD/MM/AAAA</code>.');
        return;
      }
      const newData = { ...data, date };
      if (newData.paymentType === 'credit' && (newData.totalInstallments ?? 1) > 1) {
        await askFirstInstallmentDate(chatId, newData);
      } else {
        await askCategory(chatId, userId, newData);
      }
      break;
    }

    case 'awaiting_first_installment_date': {
      if (text === 'Outra (MM/AAAA)') {
        await send(chatId, '📅 Digite o mês no formato <code>MM/AAAA</code>:', removeKeyboard());
        return;
      }
      let firstInstallmentDate: string | null = null;
      // "Este mês (Ago/2026)" or "Próximo mês (Set/2026)" — extract the ISO date from option or parse typed input
      const nowRef = new Date();
      if (text.startsWith('Este mês')) {
        firstInstallmentDate = `${nowRef.getFullYear()}-${String(nowRef.getMonth() + 1).padStart(2, '0')}-01`;
      } else if (text.startsWith('Próximo mês')) {
        const next = new Date(nowRef.getFullYear(), nowRef.getMonth() + 1, 1);
        firstInstallmentDate = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
      } else {
        // Parse MM/AAAA
        const m = text.trim().match(/^(\d{1,2})\/(\d{4})$/);
        if (!m) {
          await send(chatId, '❌ Formato inválido. Use <code>MM/AAAA</code> (ex: <code>09/2026</code>).');
          return;
        }
        firstInstallmentDate = `${m[2]}-${String(m[1]).padStart(2, '0')}-01`;
      }
      await askCategory(chatId, userId, { ...data, firstInstallmentDate });
      break;
    }

    case 'awaiting_category': {
      let categoryId: string | null = null;
      let categoryName: string | undefined;
      if (text !== '➡️ Pular categoria') {
        const { data: cats } = await supabase.from('categories').select('id, name').eq('owner_id', userId);
        const matched = (cats ?? [] as { id: string; name: string }[]).find(
          (c: { name: string }) => c.name.toLowerCase() === text.trim().toLowerCase()
        );
        if (matched) { categoryId = matched.id; categoryName = matched.name; }
      }
      await askPeople(chatId, userId, { ...data, categoryId, categoryName });
      break;
    }

    case 'awaiting_people': {
      if (text === '➡️ Pular' || text === '✅ Confirmar pessoas') {
        await askStatus(chatId, data);
        return;
      }
      // Strip leading checkmark if user tapped a selected name button (e.g. "✅ João")
      const personName = text.trim().replace(/^✅\s*/, '');
      const people = [...(data.people ?? [])];
      const idx = people.indexOf(personName);
      let msg: string;
      if (idx >= 0) {
        people.splice(idx, 1);
        msg = `➖ <b>${personName}</b> removido(a).`;
      } else {
        people.push(personName);
        msg = `➕ <b>${personName}</b> adicionado(a).`;
      }
      const newData = { ...data, people };
      await setSession(chatId, 'awaiting_people', newData);
      // Re-send keyboard so "Confirmar pessoas" stays visible
      const selectedLabel = people.length ? `\n👥 Selecionados: <b>${people.join(', ')}</b>` : '';
      const rows = await buildPeopleKeyboard(userId, people);
      await send(chatId, `${msg}${selectedLabel}`,
        { reply_markup: { keyboard: rows, resize_keyboard: true, one_time_keyboard: false } }
      );
      break;
    }

    case 'awaiting_status': {
      const statusMap: Record<string, string> = {
        '✅ Realizado': 'REALIZED',
        '📋 Projetado': 'PROJECTED',
        '🗓️ Agendado':  'SCHEDULED',
      };
      const status = statusMap[text];
      if (!status) {
        await send(chatId, '❌ Escolha uma das opções: <b>✅ Realizado</b>, <b>📋 Projetado</b> ou <b>🗓️ Agendado</b>.');
        return;
      }
      await askConfirm(chatId, { ...data, status });
      break;
    }

    case 'awaiting_confirm': {
      // Only reachable if user types instead of tapping inline button
      await send(chatId, '⚠️ Use os botões acima para confirmar ou cancelar o lançamento.');
      break;
    }

    case 'awaiting_pluggy_display': {
      const userId = await getUserIdFromChat(chatId);
      if (!userId) { await send(chatId, '⚠️ Conta não vinculada.'); break; }
      const txId = session.data.pluggyTxId;
      if (!txId) { await clearSession(chatId); break; }
      const display = text.trim() === '-' ? null : text.trim();
      await supabase.from('pluggy_transactions')
        .update({ display_description: display, status: 'CONFIRMED', updated_at: new Date().toISOString() })
        .eq('id', txId);
      await clearSession(chatId);
      await send(chatId, `✅ Transação salva${display ? ` como "<b>${display}</b>"` : ''}!`);
      await sendNextForClassification(chatId, userId);
      break;
    }

    case 'awaiting_pluggy_desc': {
      const userId = await getUserIdFromChat(chatId);
      if (!userId) { await send(chatId, '⚠️ Conta não vinculada.'); break; }
      const txId = session.data.pluggyTxId;
      if (!txId) { await clearSession(chatId); break; }
      const display = text.trim();
      await setSession(chatId, 'awaiting_pluggy_cat', { ...session.data, pluggyDisplay: display });
      await askPluggyCategory(chatId, userId, txId, display);
      break;
    }
  }
}

// ─── Command handlers ────────────────────────────────────────────────────────

async function handleStart(chatId: number, args: string) {
  const token = args.trim();
  if (!token) {
    await send(chatId,
      '👋 Olá! Sou o bot do <b>TSI FinTrack</b>.\n\n' +
      'Para vincular sua conta, acesse o app e vá em <b>Configurações → Perfil → Conectar Telegram</b>.\n\n' +
      'Após vincular, use /ajuda para ver os comandos disponíveis.'
    );
    return;
  }

  const { data: link, error } = await supabase
    .from('telegram_links').select('user_id, used').eq('token', token).single();

  if (error || !link) { await send(chatId, '❌ Token inválido ou expirado. Gere um novo link no app.'); return; }
  if (link.used)      { await send(chatId, '⚠️ Este token já foi utilizado. Gere um novo link no app.'); return; }

  await supabase.from('telegram_links').update({ used: true }).eq('token', token);
  await supabase.from('telegram_subscriptions').upsert(
    { user_id: link.user_id, chat_id: chatId, notifications_enabled: true },
    { onConflict: 'user_id' }
  );
  await send(chatId, '✅ <b>Conta vinculada com sucesso!</b>\n\nUse /ajuda para ver tudo que posso fazer por você.');
}

async function handleAjuda(chatId: number) {
  await send(chatId,
    '📖 <b>Comandos disponíveis</b>\n\n' +
    '💰 /saldo — saldo do mês atual\n\n' +
    '🏦 /poupanca — saldo da poupança\n\n' +
    '💳 /faturas — faturas de cartão do mês\n\n' +
    '🎯 /metas — progresso das metas de gasto\n\n' +
    '📊 /resumo — resumo completo (saldo + metas + faturas)\n\n' +
    '➕ /add — registrar um gasto\n' +
    '   • Sem argumentos: fluxo guiado passo a passo\n' +
    '   • Com argumentos: <code>/add ifood 45,90 alimentação</code>\n\n' +
    '📥 /pendentes — classificar transações importadas do banco\n\n' +
    '🔄 /sync — sincronizar agora com o banco (Pluggy)\n\n' +
    '🗑️ /cancelar — cancela um lançamento em andamento\n\n' +
    '❓ /ajuda — mostra esta mensagem'
  );
}

async function handleSaldo(chatId: number, userId: string) {
  const { year, month } = currentYearMonth();
  const { start, end } = monthDateRange(year, month);

  const [{ data: txs }, { data: entries }, { data: balRow }, projData] = await Promise.all([
    supabase.from('transactions').select('amount, status').eq('owner_id', userId).gte('date', start).lte('date', end).in('status', ['REALIZED', 'PROJECTED', 'ESTIMATED']),
    supabase.from('entries').select('amount').eq('owner_id', userId).gte('date', start).lte('date', end),
    supabase.from('v_available_balance').select('available').eq('owner_id', userId).maybeSingle(),
    supabase.rpc('get_balance_up_to_by_owner', { p_owner_id: userId, end_date: end }),
  ]);

  const totalIncome       = (entries ?? []).reduce((s: number, e: { amount: number }) => s + e.amount, 0);
  const spentRealized     = (txs ?? []).filter((t: { status: string }) => t.status === 'REALIZED').reduce((s: number, t: { amount: number }) => s + t.amount, 0);
  const spentPending      = (txs ?? []).filter((t: { status: string }) => t.status === 'PROJECTED' || t.status === 'ESTIMATED').reduce((s: number, t: { amount: number }) => s + t.amount, 0);
  const monthBalance      = totalIncome - spentRealized;
  const projectedMonth    = totalIncome - (spentRealized + spentPending);
  const available         = Number(balRow?.available ?? 0);
  const projectedBalance  = Number(projData.data ?? 0);

  let msg =
    `📊 <b>Saldo — ${String(month).padStart(2,'0')}/${year}</b>\n\n` +
    `${available >= 0 ? '🏦' : '🔴'} Saldo disponível (acumulado): <b>${fmt(available)}</b>\n` +
    `${projectedBalance >= 0 ? '📊' : '⚠️'} Saldo projetado (acumulado): <b>${fmt(projectedBalance)}</b>\n\n` +
    `<b>Este mês:</b>\n` +
    `💰 Receitas: <b>${fmt(totalIncome)}</b>\n` +
    `💸 Gastos realizados: <b>${fmt(spentRealized)}</b>\n`;
  if (spentPending > 0) {
    msg += `⏳ Pendente a pagar: <b>${fmt(spentPending)}</b>\n`;
  }
  msg +=
    `${monthBalance >= 0 ? '✅' : '❌'} Saldo atual: <b>${fmt(monthBalance)}</b>\n`;
  if (spentPending > 0) {
    msg += `${projectedMonth >= 0 ? '📊' : '⚠️'} Saldo projetado do mês: <b>${fmt(projectedMonth)}</b>`;
  }
  await send(chatId, msg);
}

async function handlePoupanca(chatId: number, userId: string) {
  const { data: movements } = await supabase.from('savings_movements').select('amount, type_id').eq('owner_id', userId);
  if (!movements?.length) { await send(chatId, '🏦 Nenhum movimento de poupança encontrado.'); return; }
  const { data: types } = await supabase.from('domain_lists').select('id, code').eq('owner_id', userId).eq('list_code', 'savings_movement_type');
  const withdrawalIds = new Set((types ?? []).filter((t: { code: string }) => t.code === 'WITHDRAWAL').map((t: { id: string }) => t.id));
  const balance = movements.reduce((s: number, m: { amount: number; type_id: string }) =>
    withdrawalIds.has(m.type_id) ? s - m.amount : s + m.amount, 0);
  await send(chatId, `🏦 <b>Saldo da Poupança</b>\n\n💰 Saldo atual: <b>${fmt(balance)}</b>\n📝 ${movements.length} movimentos registrados`);
}

async function handleFaturas(chatId: number, userId: string) {
  const { year, month } = currentYearMonth();
  const { data: bills } = await supabase
    .from('credit_card_bills').select('*, credit_cards(name, last_four_digits)')
    .eq('owner_id', userId).eq('year', year).eq('month', month);
  if (!bills?.length) { await send(chatId, `💳 Nenhuma fatura em ${String(month).padStart(2,'0')}/${year}.`); return; }
  const lines = bills.map((b: { credit_cards?: { name: string; last_four_digits: string }; total_amount: number; status: string; due_date?: string }) => {
    const card   = b.credit_cards;
    const status = ({ OPEN: '🟡 Aberta', CLOSED: '🟠 Fechada', PAID: '🟢 Paga' } as Record<string,string>)[b.status] ?? b.status;
    const due    = b.due_date ? ` | venc. ${b.due_date.slice(0, 10)}` : '';
    return `• ${card?.name ?? 'Cartão'} (****${card?.last_four_digits ?? '????'}): <b>${fmt(b.total_amount ?? 0)}</b> — ${status}${due}`;
  }).join('\n');
  await send(chatId, `💳 <b>Faturas — ${String(month).padStart(2,'0')}/${year}</b>\n\n${lines}`);
}

async function handleMetas(chatId: number, userId: string) {
  const { year, month } = currentYearMonth();
  const { start, end } = monthDateRange(year, month);
  // goal_months stores per-month limits; goals holds the category reference
  const [{ data: goalMonths }, { data: txs }, { data: cats }] = await Promise.all([
    supabase
      .from('goal_months')
      .select('id, amount, goal_id, goals!inner(category_id, owner_id)')
      .eq('year', year)
      .eq('month', month)
      .eq('goals.owner_id', userId),
    supabase.from('transactions').select('amount, category_id').eq('owner_id', userId).eq('status', 'REALIZED').gte('date', start).lte('date', end),
    supabase.from('categories').select('id, name').eq('owner_id', userId),
  ]);
  if (!goalMonths?.length) { await send(chatId, '🎯 Nenhuma meta definida para este mês.'); return; }
  const spentMap: Record<string, number> = {};
  for (const t of (txs ?? [])) {
    if (t.category_id) spentMap[t.category_id] = (spentMap[t.category_id] ?? 0) + t.amount;
  }
  const lines = goalMonths.map((gm: { amount: number; goals: { category_id: string } }) => {
    const catId = gm.goals?.category_id;
    const cat   = (cats ?? []).find((c: { id: string }) => c.id === catId) as { name: string } | undefined;
    const spent = spentMap[catId] ?? 0;
    const pct   = gm.amount > 0 ? (spent / gm.amount) * 100 : 0;
    const bar   = '█'.repeat(Math.round(pct / 10)).padEnd(10, '░');
    const icon  = spent > gm.amount ? '🔴' : pct >= 80 ? '🟡' : '🟢';
    return `${icon} <b>${cat?.name ?? catId}</b>\n   ${bar} ${pct.toFixed(0)}% — ${fmt(spent)} / ${fmt(gm.amount)}`;
  }).join('\n\n');
  await send(chatId, `🎯 <b>Metas — ${String(month).padStart(2,'0')}/${year}</b>\n\n${lines}`);
}

async function handleResumo(chatId: number, userId: string) {
  await handleSaldo(chatId, userId);
  await handleMetas(chatId, userId);
  await handleFaturas(chatId, userId);
}

// One-shot: /add descrição valor [categoria]
async function handleAddOneShot(chatId: number, userId: string, args: string) {
  const parts = args.trim().split(/\s+/);
  const amountStr = parts.find((p) => /^\d+([.,]\d{1,2})?$/.test(p));
  if (!amountStr) {
    await send(chatId, '❌ Não encontrei o valor. Ex: <code>/add ifood 45,90 alimentação</code>');
    return;
  }
  const amount    = parseFloat(amountStr.replace(',', '.'));
  const amountIdx = parts.indexOf(amountStr);
  const description  = parts.slice(0, amountIdx).join(' ') || 'Lançamento rápido';
  const categoryHint = parts.slice(amountIdx + 1).join(' ').toLowerCase();

  let categoryId: string | null = null;
  let categoryName = '';
  if (categoryHint) {
    const { data: cats } = await supabase.from('categories').select('id, name').eq('owner_id', userId);
    const matched = (cats ?? [] as { id: string; name: string }[]).find(
      (c: { name: string }) => c.name.toLowerCase().includes(categoryHint) || categoryHint.includes(c.name.toLowerCase())
    );
    if (matched) { categoryId = matched.id; categoryName = matched.name; }
  }

  const date = todayStr();
  // Store in session and show confirmation
  const sessionData: SessionData = { description, amount, date, categoryId, categoryName, creditCardId: null, accountId: null, people: [] };
  await askConfirm(chatId, sessionData);
}

// ─── Pluggy classification helpers ───────────────────────────────────────────

async function startPluggyClassification(chatId: number, userId: string, tx: any): Promise<void> {
  const { data: accRow } = await supabase
    .from('accounts').select('name').eq('id', tx.account_id).maybeSingle();
  const { data: ccRow } = await supabase
    .from('credit_cards').select('name').eq('id', tx.credit_card_id).maybeSingle();
  const accLabel = accRow?.name ?? ccRow?.name ?? '—';
  const txShort  = (tx.id as string).slice(0, 8);
  const dateFormatted = (tx.date as string).split('-').reverse().join('/');
  const installInfo   = tx.installment_number && tx.installment_total
    ? ` (${tx.installment_number}/${tx.installment_total})`
    : '';

  await setSession(chatId, 'awaiting_pluggy_desc', { pluggyTxId: tx.id });
  await send(chatId,
    `💳 <b>Nova transação importada</b>${installInfo}\n\n` +
    `📌 <code>${tx.description}</code>\n` +
    `💰 ${fmt(tx.amount)}  |  📅 ${dateFormatted}\n` +
    `🏦 ${accLabel}\n\n` +
    `📝 <b>Qual a descrição amigável?</b>\n` +
    `<i>Ex: "iFood - Jantar", "Uber - Trabalho"</i>`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Usar original', callback_data: `pdesc_orig:${txShort}` },
          { text: '❌ Cancelar',      callback_data: 'flow_cancel' },
        ]],
      },
    }
  );
}

async function askPluggyCategory(chatId: number, userId: string, txId: string, display: string | null | undefined): Promise<void> {
  const { data: cats } = await supabase
    .from('categories').select('id, name').eq('owner_id', userId).order('name').limit(12);
  const txShort = txId.slice(0, 8);

  const rows: { text: string; callback_data: string }[][] = [];
  const items = (cats ?? []) as { id: string; name: string }[];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(c => ({
      text: c.name,
      callback_data: `pcat2:${txShort}:${c.id.slice(0, 8)}`,
    })));
  }
  rows.push([{ text: '➡️ Sem categoria', callback_data: `pcat2sk:${txShort}` }]);

  const displayLabel = display ? `"<b>${display}</b>"` : 'original';
  await send(chatId,
    `✅ Descrição salva como ${displayLabel}!\n\n📁 <b>Qual a categoria?</b>`,
    { reply_markup: { inline_keyboard: rows } }
  );
}

async function askPluggyPerson(chatId: number, userId: string, txId: string, catName: string | undefined): Promise<void> {
  const { data: people } = await supabase
    .from('people').select('id, name').eq('owner_id', userId).order('name');
  const txShort = txId.slice(0, 8);

  const rows: { text: string; callback_data: string }[][] = (people ?? []).map(p => ([{
    text: p.name,
    callback_data: `pper:${txShort}:${p.id.slice(0, 8)}`,
  }]));
  rows.push([{ text: '👥 Nenhum', callback_data: `ppersk:${txShort}` }]);

  const catLabel = catName ? ` / <b>${catName}</b>` : '';
  await send(chatId,
    `✅ Categoria salva${catLabel}!\n\n👤 <b>Quem realizou essa transação?</b>`,
    { reply_markup: { inline_keyboard: rows } }
  );
}

async function finishPluggyClassification(
  chatId: number, userId: string,
  txId: string, display: string | null | undefined,
  catId: string | null | undefined, catName: string | undefined,
  personId: string | null | undefined, personName: string | undefined,
): Promise<void> {
  await supabase.from('pluggy_transactions').update({
    display_description: display ?? null,
    category_id:         catId   ?? null,
    person_id:           personId ?? null,
    status:              'CONFIRMED',
    updated_at:          new Date().toISOString(),
  }).eq('id', txId);
  await clearSession(chatId);

  const descLabel   = display ?? '(original)';
  const catLabel    = catName    ? `📁 ${catName}` : '';
  const personLabel = personName ? `👤 ${personName}` : '';
  const meta = [catLabel, personLabel].filter(Boolean).join('  ');

  await send(chatId,
    `✅ <b>Transação classificada!</b>\n\n` +
    `📌 ${descLabel}\n` +
    `${meta ? meta + '\n' : ''}` +
    `\nPróxima →`
  );
  await sendNextForClassification(chatId, userId);
}

async function sendMatchedTx(chatId: number, tx: any) {
  const matchedDesc   = tx.matched_desc   ?? tx.description;
  const matchedAmount = tx.matched_amount ?? tx.amount;
  const matchedDate   = tx.matched_date   ?? tx.date;
  const txShort = (tx.id as string).slice(0, 8);
  await send(chatId,
    `❓ <b>Possível duplicata encontrada</b>\n\n` +
    `📌 <b>Importado do banco:</b>\n` +
    `   ${fmt(tx.amount)} · ${formatDateBR(tx.date)} · <code>${tx.description}</code>\n\n` +
    `📋 <b>Lançamento manual similar:</b>\n` +
    `   ${fmt(matchedAmount)} · ${formatDateBR(matchedDate)} · <code>${matchedDesc}</code>\n\n` +
    `São a mesma transação?`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Sim, vincular',     callback_data: `pmy:${txShort}` },
          { text: '➕ Não, criar separado', callback_data: `pmn:${txShort}` },
        ]],
      },
    }
  );
}

async function sendPendingTx(chatId: number, userId: string, tx: any) {
  // Use new 3-step flow
  await startPluggyClassification(chatId, userId, tx);
}

async function sendNextForClassification(chatId: number, userId: string) {
  // Priority 1: MATCHED (potential duplicates)
  const { data: matchedTxs } = await supabase
    .from('pluggy_transactions')
    .select('*, entries!matched_entry_id(description, amount, date)')
    .eq('owner_id', userId)
    .eq('status', 'MATCHED')
    .order('date', { ascending: false })
    .limit(1);

  if (matchedTxs?.length) {
    const tx  = matchedTxs[0];
    const ent = (tx as any).entries;
    const enriched = {
      ...tx,
      matched_desc:   ent?.description ?? null,
      matched_amount: ent?.amount      ?? null,
      matched_date:   ent?.date        ?? null,
    };
    await sendMatchedTx(chatId, enriched);
    return;
  }

  // Priority 2: PENDING (new transactions to classify)
  const { data: pendingTxs } = await supabase
    .from('pluggy_transactions')
    .select('*')
    .eq('owner_id', userId)
    .eq('status', 'PENDING')
    .order('date', { ascending: false })
    .limit(1);

  if (pendingTxs?.length) {
    await sendPendingTx(chatId, userId, pendingTxs[0]);
    return;
  }

  await send(chatId, '✅ <b>Tudo classificado!</b> Nenhuma transação pendente.');
}

// ─── Command handlers (Pluggy) ────────────────────────────────────────────────

async function handlePendentes(chatId: number, userId: string) {
  await sendNextForClassification(chatId, userId);
}

async function handleSync(chatId: number, userId: string) {
  await send(chatId, '🔄 Sincronização iniciada! Aguarde alguns instantes e use /pendentes para ver os resultados.');
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/pluggy-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner_id: userId }),
    });
  } catch (_) { /* fire and forget */ }
}

async function handleCallback(cq: { id: string; data: string; message: { chat: { id: number } } }) {
  const chatId = cq.message.chat.id;
  const cbData = cq.data;

  if (cbData === 'flow_cancel') {
    await clearSession(chatId);
    await answerCallback(cq.id, 'Cancelado');
    await send(chatId, '🗑️ Lançamento cancelado.', removeKeyboard());
    return;
  }

  if (cbData === 'flow_confirm' || cbData.startsWith('flow_status:')) {
    const userId = await getUserIdFromChat(chatId);
    if (!userId) { await answerCallback(cq.id, 'Conta não vinculada'); return; }
    const session = await getSession(chatId);
    if (!session) {
      await answerCallback(cq.id, 'Sessão expirada');
      await send(chatId, '⚠️ Sessão expirada. Use /add para começar novamente.');
      return;
    }
    // Legacy flow_status: kept for backward compat; new flow uses data.status
    const status = cbData.startsWith('flow_status:')
      ? cbData.split(':')[1]
      : (session.data.status ?? 'PROJECTED');
    await answerCallback(cq.id);
    await finishFlow(chatId, userId, session.data, status);
    return;
  }

  // Legacy one-shot confirm/cancel
  if (cbData.startsWith('confirm_tx:')) {
    const [, txId, status] = cbData.split(':');
    await supabase.from('transactions').update({ status, updated_at: new Date().toISOString() }).eq('id', txId);
    const label = status === 'REALIZED' ? 'Realizado ✅' : 'Projetado 📋';
    await answerCallback(cq.id, `Marcado como ${label}`);
    await send(chatId, `✅ Lançamento salvo como <b>${label}</b>.`);
  } else if (cbData.startsWith('cancel_tx:')) {
    const [, txId] = cbData.split(':');
    await supabase.from('transactions').delete().eq('id', txId);
    await answerCallback(cq.id, 'Cancelado');
    await send(chatId, '🗑️ Lançamento cancelado.');
  }

  // ── Pluggy classification callbacks ──────────────────────────────────────
  const userId = await getUserIdFromChat(chatId);
  if (!userId) { await answerCallback(cq.id, 'Conta não vinculada'); return; }

  if (cbData.startsWith('pcat:')) {
    // pcat:<txShort>:<catShort>
    const parts = cbData.split(':');
    const txShort  = parts[1];
    const catShort = parts[2];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    const { data: catRow } = await supabase
      .from('categories').select('id, name').like('id', `${catShort}%`).eq('owner_id', userId).maybeSingle();
    await supabase.from('pluggy_transactions')
      .update({ category_id: catRow?.id ?? null, updated_at: new Date().toISOString() })
      .eq('id', txRow.id);
    await answerCallback(cq.id, `Categoria: ${catRow?.name ?? '?'}`);
    // Ask for display_description
    await setSession(chatId, 'awaiting_pluggy_display', { pluggyTxId: txRow.id });
    await send(chatId, `✅ Categoria <b>${catRow?.name ?? '?'}</b> salva!\n\nQual o nome que quer exibir para essa transação?\n(Ou envie <code>-</code> para usar a descrição original)`);
    return;
  }

  if (cbData.startsWith('psk:')) {
    // Skip category
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    await setSession(chatId, 'awaiting_pluggy_display', { pluggyTxId: txRow.id });
    await answerCallback(cq.id, 'Categoria pulada');
    await send(chatId, `Qual o nome que quer exibir para essa transação?\n(Ou envie <code>-</code> para usar a descrição original)`);
    return;
  }

  if (cbData.startsWith('pdsk:')) {
    // Skip display_description (keep original)
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    await supabase.from('pluggy_transactions')
      .update({ status: 'CONFIRMED', updated_at: new Date().toISOString() })
      .eq('id', txRow.id);
    await clearSession(chatId);
    await answerCallback(cq.id, 'Salvo!');
    await send(chatId, '✅ Transação salva!');
    await sendNextForClassification(chatId, userId);
    return;
  }

  if (cbData.startsWith('pmy:')) {
    // Merge with matched entry (PROJECTED→REALIZED)
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id, matched_entry_id, amount, date').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    // Update the matched entry to REALIZED
    if (txRow.matched_entry_id) {
      await supabase.from('entries')
        .update({ status: 'REALIZED', amount: txRow.amount, date: txRow.date, updated_at: new Date().toISOString() })
        .eq('id', txRow.matched_entry_id);
    }
    await supabase.from('pluggy_transactions')
      .update({ status: 'CONFIRMED', updated_at: new Date().toISOString() })
      .eq('id', txRow.id);
    await answerCallback(cq.id, 'Vinculado!');
    await send(chatId, '✅ Lançamento vinculado e marcado como <b>Realizado</b>!');
    await sendNextForClassification(chatId, userId);
    return;
  }

  if (cbData.startsWith('pmn:')) {
    // Keep as new separate transaction (don't merge)
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('*').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    // Set to PENDING so user can classify via new flow
    await supabase.from('pluggy_transactions')
      .update({ status: 'PENDING', matched_entry_id: null, updated_at: new Date().toISOString() })
      .eq('id', txRow.id);
    await answerCallback(cq.id, 'Criando separado');
    await sendPendingTx(chatId, userId, txRow);
    return;
  }

  // ── New 3-step classification callbacks ──────────────────────────────────

  if (cbData.startsWith('pcls:')) {
    // Start classification flow for a specific tx
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('*').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    await answerCallback(cq.id);
    await startPluggyClassification(chatId, userId, txRow);
    return;
  }

  if (cbData.startsWith('pign:')) {
    // Ignore transaction
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    await supabase.from('pluggy_transactions')
      .update({ status: 'IGNORED', updated_at: new Date().toISOString() })
      .eq('id', txRow.id);
    await clearSession(chatId);
    await answerCallback(cq.id, 'Ignorado');
    await send(chatId, '🗑️ Transação ignorada.');
    await sendNextForClassification(chatId, userId);
    return;
  }

  if (cbData.startsWith('pdesc_orig:')) {
    // Use original description → go to category step
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    await setSession(chatId, 'awaiting_pluggy_cat', { pluggyTxId: txRow.id, pluggyDisplay: null });
    await answerCallback(cq.id, 'Descrição original mantida');
    await askPluggyCategory(chatId, userId, txRow.id, null);
    return;
  }

  if (cbData.startsWith('pcat2:')) {
    // pcat2:<txShort>:<catShort>
    const parts   = cbData.split(':');
    const txShort = parts[1];
    const catShort = parts[2];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    const { data: catRow } = await supabase
      .from('categories').select('id, name').like('id', `${catShort}%`).eq('owner_id', userId).maybeSingle();
    const session2 = await getSession(chatId);
    const display2 = session2?.data?.pluggyDisplay;
    await setSession(chatId, 'awaiting_pluggy_person', {
      pluggyTxId: txRow.id, pluggyDisplay: display2,
      pluggyCatId: catRow?.id ?? null, pluggyCatName: catRow?.name,
    });
    await answerCallback(cq.id, `Categoria: ${catRow?.name ?? '?'}`);
    await askPluggyPerson(chatId, userId, txRow.id, catRow?.name);
    return;
  }

  if (cbData.startsWith('pcat2sk:')) {
    // Skip category → go to person
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    const session2 = await getSession(chatId);
    const display2 = session2?.data?.pluggyDisplay;
    await setSession(chatId, 'awaiting_pluggy_person', {
      pluggyTxId: txRow.id, pluggyDisplay: display2,
      pluggyCatId: null, pluggyCatName: undefined,
    });
    await answerCallback(cq.id, 'Categoria pulada');
    await askPluggyPerson(chatId, userId, txRow.id, undefined);
    return;
  }

  if (cbData.startsWith('pper:')) {
    // pper:<txShort>:<personShort>
    const parts      = cbData.split(':');
    const txShort    = parts[1];
    const personShort = parts[2];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    const { data: personRow } = await supabase
      .from('people').select('id, name').like('id', `${personShort}%`).eq('owner_id', userId).maybeSingle();
    const session2 = await getSession(chatId);
    const d = session2?.data ?? {};
    await answerCallback(cq.id, `Pessoa: ${personRow?.name ?? '?'}`);
    await finishPluggyClassification(
      chatId, userId, txRow.id,
      d.pluggyDisplay, d.pluggyCatId, d.pluggyCatName,
      personRow?.id ?? null, personRow?.name,
    );
    return;
  }

  if (cbData.startsWith('ppersk:')) {
    // Skip person → finish
    const txShort = cbData.split(':')[1];
    const { data: txRow } = await supabase
      .from('pluggy_transactions').select('id').like('id', `${txShort}%`).eq('owner_id', userId).maybeSingle();
    if (!txRow) { await answerCallback(cq.id, 'Transação não encontrada'); return; }
    const session2 = await getSession(chatId);
    const d = session2?.data ?? {};
    await answerCallback(cq.id, 'Concluído');
    await finishPluggyClassification(
      chatId, userId, txRow.id,
      d.pluggyDisplay, d.pluggyCatId, d.pluggyCatName,
      null, undefined,
    );
    return;
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('OK');

  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return new Response('Bad Request', { status: 400 }); }

  if (body.callback_query) {
    await handleCallback(body.callback_query as { id: string; data: string; message: { chat: { id: number } } });
    return new Response('OK');
  }

  const message = body.message as { chat: { id: number }; text?: string } | undefined;
  if (!message?.text) return new Response('OK');

  const chatId = message.chat.id;
  const text   = message.text.trim();
  const [rawCmd, ...argParts] = text.split(/\s+/);
  const cmd  = rawCmd.toLowerCase().replace(/@\w+$/, '');
  const args = argParts.join(' ');

  if (cmd === '/start') { await handleStart(chatId, args); return new Response('OK'); }

  const userId = await getUserIdFromChat(chatId);
  if (!userId) {
    await send(chatId, '⚠️ Conta não vinculada. Use /start para ver as instruções.');
    return new Response('OK');
  }

  // /add and /lancamento (alias)
  if (cmd === '/add' || cmd === '/lancamento') {
    if (args.trim()) {
      await handleAddOneShot(chatId, userId, args);
    } else {
      await askDescription(chatId);
    }
    return new Response('OK');
  }

  // /cancelar clears active session
  if (cmd === '/cancelar' || cmd === '/cancel') {
    const session = await getSession(chatId);
    if (session) {
      await clearSession(chatId);
      await send(chatId, '🗑️ Lançamento cancelado.', removeKeyboard());
    } else {
      await send(chatId, 'Nenhum lançamento em andamento.');
    }
    return new Response('OK');
  }

  // Active session: route free-text
  const session = await getSession(chatId);
  if (session && !text.startsWith('/')) {
    await handleSessionMessage(chatId, userId, text, session);
    return new Response('OK');
  }

  switch (cmd) {
    case '/ajuda':
    case '/help':     await handleAjuda(chatId);            break;
    case '/saldo':    await handleSaldo(chatId, userId);     break;
    case '/poupanca': await handlePoupanca(chatId, userId);  break;
    case '/faturas':  await handleFaturas(chatId, userId);   break;
    case '/metas':      await handleMetas(chatId, userId);           break;
    case '/resumo':     await handleResumo(chatId, userId);          break;
    case '/pendentes':  await handlePendentes(chatId, userId);       break;
    case '/sync':       await handleSync(chatId, userId);            break;
    default:
      if (session) {
        await send(chatId, '⚠️ Você tem um lançamento em andamento.\nUse /cancelar para desistir, ou continue respondendo as perguntas.');
      } else {
        await send(chatId, '❓ Comando não reconhecido. Use /ajuda para ver os comandos disponíveis.');
      }
  }

  return new Response('OK');
});
