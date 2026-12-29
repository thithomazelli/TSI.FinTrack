import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const PLUGGY_CLIENT_ID     = Deno.env.get('MEUPLY_CLIENT_ID') ?? Deno.env.get('PLUGGY_CLIENT_ID')!;
const PLUGGY_CLIENT_SECRET = Deno.env.get('MEUPLY_CLIENT_SECRET') ?? Deno.env.get('PLUGGY_CLIENT_SECRET')!;
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET          = Deno.env.get('PLUGGY_SYNC_CRON_TOKEN') ?? '';
const PLUGGY_API           = 'https://api.pluggy.ai';

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

async function getPluggyToken(): Promise<string> {
  const res = await fetch(`${PLUGGY_API}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: PLUGGY_CLIENT_ID, clientSecret: PLUGGY_CLIENT_SECRET }),
  });
  if (!res.ok) throw new Error(`Pluggy auth failed: ${res.status}`);
  const data = await res.json();
  return data.apiKey as string;
}

async function refreshItem(apiKey: string, itemId: string): Promise<void> {
  const patch = await fetch(`${PLUGGY_API}/items/${itemId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({}),
  });
  if (!patch.ok) {
    console.error(`[pluggy-sync] PATCH item ${itemId} failed: ${patch.status}`);
    return;
  }
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const r = await fetch(`${PLUGGY_API}/items/${itemId}`, { headers: { 'X-API-KEY': apiKey } });
    if (!r.ok) break;
    const item = await r.json();
    console.log(`[pluggy-sync] item ${itemId} status=${item.status}`);
    if (item.status === 'UPDATED' || item.status === 'PARTIAL_SUCCESS') break;
    if (item.status === 'ERROR' || item.status === 'LOGIN_ERROR') break;
  }
}

async function fetchTransactions(
  apiKey: string,
  accountId: string,
  from: string,
): Promise<any[]> {
  const all: any[] = [];
  let cursor: string | null = null;

  do {
    const params = new URLSearchParams({ accountId });
    if (cursor) params.set('cursor', cursor);
    const url = `${PLUGGY_API}/v2/transactions?${params}`;
    console.log(`[pluggy-sync] fetching: ${url}`);
    const res = await fetch(url, { headers: { 'X-API-KEY': apiKey } });
    if (!res.ok) {
      const body = await res.text();
      console.error(`[pluggy-sync] error ${res.status} for accountId=${accountId}: ${body}`);
      throw new Error(`Pluggy transactions failed: ${res.status}`);
    }
    const data = await res.json();
    const results: any[] = data.results ?? [];
    console.log(`[pluggy-sync] accountId=${accountId} results=${results.length} nextCursor=${data.nextCursor ?? 'null'}`);

    // Keep all transactions on/after sinceDate (including future installments)
    const sinceDate = from.split('T')[0];
    for (const r of results) {
      const txDate = (r.date as string)?.split('T')[0];
      if (txDate >= sinceDate) all.push(r);
    }

    // Results newest-first; stop when the last result is before sinceDate
    const lastDate = results[results.length - 1]?.date?.split('T')[0];
    if (!lastDate || lastDate < sinceDate) break;

    cursor = data.nextCursor ?? null;
  } while (cursor);

  return all;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function similarity(a: string, b: string): number {
  const na = normalize(a), nb = normalize(b);
  if (!na || !nb) return 0;
  const shorter = na.length < nb.length ? na : nb;
  const longer  = na.length < nb.length ? nb : na;
  if (longer.includes(shorter)) return 0.9;
  let matches = 0;
  for (const ch of shorter) if (longer.includes(ch)) matches++;
  return matches / longer.length;
}

interface MatchResult {
  kind: 'entry' | 'tx';
  id: string;
  installmentGroupId?: string | null;
}

async function findManualMatch(
  ownerId: string,
  amount: number,
  date: string,
  description: string,
  installmentNumber?: number | null,
): Promise<MatchResult | null> {
  const dateObj = new Date(date);
  // For installments, billing date can be far from purchase date — widen window to 45 days
  const windowDays = installmentNumber ? 45 : 3;
  const fromDate = new Date(dateObj); fromDate.setDate(fromDate.getDate() - windowDays);
  const toDate   = new Date(dateObj); toDate.setDate(toDate.getDate() + windowDays);
  const fmt = (d: Date) => d.toISOString().split('T')[0];

  // For installments, also try matching by installment_number within a group
  const txQuery = supabase.from('transactions')
    .select('id, description, amount, date, installment_number, installment_group_id')
    .eq('owner_id', ownerId)
    .eq('amount', amount);

  // Wider date window for installments, narrow for regular transactions
  const { data: txs } = await (installmentNumber
    ? txQuery.eq('installment_number', installmentNumber)
    : txQuery.gte('date', fmt(fromDate)).lte('date', fmt(toDate)));

  const { data: entries } = await supabase.from('entries')
    .select('id, description, amount, date')
    .eq('owner_id', ownerId)
    .gte('date', fmt(fromDate)).lte('date', fmt(toDate))
    .eq('amount', amount);

  for (const t of txs ?? []) {
    if (similarity(t.description, description) > 0.5)
      return { kind: 'tx', id: t.id, installmentGroupId: t.installment_group_id };
  }
  for (const e of entries ?? []) {
    if (similarity(e.description, description) > 0.5)
      return { kind: 'entry', id: e.id };
  }
  return null;
}

async function syncAccount(
  apiKey: string,
  ownerId: string,
  localId: string,
  pluggyAccountId: string,
  syncSince: string,
  tableToUpdate: 'accounts' | 'credit_cards',
): Promise<{ imported: number; matched: number; duplicates: number; newTxIds: string[] }> {
  const rawTxs = await fetchTransactions(apiKey, pluggyAccountId, syncSince);

  let imported = 0, matched = 0, duplicates = 0;
  const newTxIds: string[] = [];

  // Build a map of installment group pluggy_id -> already-seen pluggy group id
  // so all installments of same purchase link to the same group
  const installGroupMap = new Map<string, string>(); // pluggy_group_key -> local pluggy_group_id

  for (const raw of rawTxs) {
    const pluggyId    = raw.id as string;
    const description = (raw.description ?? raw.descriptionRaw ?? '') as string;
    const amount      = Math.abs(Number(raw.amount));
    const date        = (raw.date as string).split('T')[0];
    const type        = (raw.type as string)?.toUpperCase() === 'CREDIT' ? 'CREDIT' : 'DEBIT';

    // Extract installment info from Pluggy payload
    const installNum   = raw.installments?.number    ?? raw.paymentData?.installments?.number    ?? null;
    const installTotal = raw.installments?.total     ?? raw.paymentData?.installments?.total     ?? null;
    // Pluggy groups installments under a shared identifier (description + total acts as key)
    const installGroupKey = installNum && installTotal
      ? `${normalize(description)}_${installTotal}_${amount}`
      : null;

    // Determine installment_group_pluggy_id — reuse if already seen this purchase
    let installGroupPluggyId: string | null = null;
    if (installGroupKey) {
      if (installGroupMap.has(installGroupKey)) {
        installGroupPluggyId = installGroupMap.get(installGroupKey)!;
      } else {
        installGroupPluggyId = crypto.randomUUID();
        installGroupMap.set(installGroupKey, installGroupPluggyId);
      }
    }

    const { data: existing } = await supabase
      .from('pluggy_transactions')
      .select('id')
      .eq('pluggy_id', pluggyId)
      .maybeSingle();

    if (existing) { duplicates++; continue; }

    const match = await findManualMatch(ownerId, amount, date, description, installNum);

    if (match) {
      await supabase.from('pluggy_transactions').insert({
        owner_id:                   ownerId,
        account_id:                 tableToUpdate === 'accounts' ? localId : null,
        credit_card_id:             tableToUpdate === 'credit_cards' ? localId : null,
        pluggy_id:                  pluggyId,
        description,
        amount,
        date,
        type,
        status:                     'MATCHED',
        matched_entry_id:           match.kind === 'entry' ? match.id : null,
        matched_tx_id:              match.kind === 'tx'    ? match.id : null,
        installment_number:         installNum,
        installment_total:          installTotal,
        installment_group_pluggy_id: installGroupPluggyId,
      });
      matched++;
    } else {
      const { data: ins } = await supabase.from('pluggy_transactions').insert({
        owner_id:                   ownerId,
        account_id:                 tableToUpdate === 'accounts' ? localId : null,
        credit_card_id:             tableToUpdate === 'credit_cards' ? localId : null,
        pluggy_id:                  pluggyId,
        description,
        amount,
        date,
        type,
        status:                     'PENDING',
        installment_number:         installNum,
        installment_total:          installTotal,
        installment_group_pluggy_id: installGroupPluggyId,
      }).select('id').single();
      if (ins?.id) newTxIds.push(ins.id);
      imported++;
    }
  }

  await supabase.from(tableToUpdate)
    .update({ pluggy_last_sync_at: new Date().toISOString() })
    .eq('id', localId);

  return { imported, matched, duplicates, newTxIds };
}

async function notifyNewTransactions(
  ownerId: string,
  txIds: string[],
  accountNames: Record<string, string>,
): Promise<void> {
  if (!txIds.length) return;

  const { data: sub } = await supabase
    .from('telegram_subscriptions')
    .select('chat_id')
    .eq('user_id', ownerId)
    .eq('notifications_enabled', true)
    .maybeSingle();
  if (!sub?.chat_id) return;

  const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN');
  if (!BOT_TOKEN) return;

  const chatId = sub.chat_id;
  const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

  const { data: txs } = await supabase
    .from('pluggy_transactions')
    .select('id, description, amount, date, account_id, credit_card_id')
    .in('id', txIds);

  const toSend = (txs ?? []).slice(0, 10);
  const extra  = (txs ?? []).length - toSend.length;

  for (const tx of toSend) {
    const accName = accountNames[tx.account_id ?? tx.credit_card_id ?? ''] ?? '—';
    const txShort = (tx.id as string).slice(0, 8);
    const dateFormatted = (tx.date as string).split('-').reverse().join('/');
    const amtFormatted  = `R$ ${Number(tx.amount).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
    const text =
      `📥 <b>Nova transação importada</b>\n\n` +
      `📌 <code>${tx.description}</code>\n` +
      `💰 ${amtFormatted}\n` +
      `📅 ${dateFormatted}\n` +
      `🏦 ${accName}\n\n` +
      `Toque em <b>Classificar</b> para definir categoria, descrição e pessoa.`;
    await fetch(`${API}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId, text, parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: '🏷️ Classificar', callback_data: `pcls:${txShort}` },
            { text: '❌ Ignorar',      callback_data: `pign:${txShort}` },
          ]],
        },
      }),
    });
  }

  if (extra > 0) {
    await fetch(`${API}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: `... e mais <b>${extra}</b> transação(ões). Use /pendentes para classificar todas.`,
        parse_mode: 'HTML',
      }),
    });
  }
}

async function notifyUser(ownerId: string, summary: string): Promise<void> {
  const { data } = await supabase
    .from('telegram_subscriptions')
    .select('chat_id')
    .eq('user_id', ownerId)
    .eq('notifications_enabled', true)
    .maybeSingle();
  if (!data?.chat_id) return;

  const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN');
  if (!BOT_TOKEN) return;

  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: data.chat_id, text: summary, parse_mode: 'HTML' }),
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  try {
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

    // Auth: accept either a valid user JWT or a matching CRON_SECRET in body
    const authHeader = req.headers.get('Authorization') ?? '';
    const isCronCall = CRON_SECRET && body.cron_secret === CRON_SECRET;
    const isUserCall = authHeader.startsWith('Bearer ');
    if (!isCronCall && !isUserCall) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    // Diagnostic mode: ?diag=1
    if (new URL(req.url).searchParams.get('diag')) {
      const apiKey = await getPluggyToken();
      const ITEM_ID = '10d2a3b4-2ee8-4f5d-b0ef-b89e641a8af1'; // MeuPluggy Itaú
      const ACCT_ID = 'b545e58a-872f-423b-9d9e-4d0d49d097cd'; // Itaú checking
      const [itemRes, txRes] = await Promise.all([
        fetch(`${PLUGGY_API}/items/${ITEM_ID}`, { headers: { 'X-API-KEY': apiKey } }),
        fetch(`${PLUGGY_API}/v2/transactions?accountId=${ACCT_ID}`, { headers: { 'X-API-KEY': apiKey } }),
      ]);
      return new Response(JSON.stringify({
        apiKey: apiKey.slice(0, 8) + '...',
        item: { status: itemRes.status, body: await itemRes.json().catch(() => itemRes.text()) },
        tx:   { status: txRes.status,   body: await txRes.json().catch(() => txRes.text()) },
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
    }

    const filterOwnerId = body.owner_id as string | undefined;

    const apiKey = await getPluggyToken();

    let acctQuery = supabase
      .from('accounts')
      .select('id, owner_id, name, pluggy_item_id, pluggy_account_id, pluggy_sync_since')
      .not('pluggy_account_id', 'is', null)
      .not('pluggy_sync_since', 'is', null);
    if (filterOwnerId) acctQuery = acctQuery.eq('owner_id', filterOwnerId);

    let ccQuery = supabase
      .from('credit_cards')
      .select('id, owner_id, name, pluggy_item_id, pluggy_account_id, pluggy_sync_since')
      .not('pluggy_account_id', 'is', null)
      .not('pluggy_sync_since', 'is', null);
    if (filterOwnerId) ccQuery = ccQuery.eq('owner_id', filterOwnerId);

    const [{ data: accounts, error: e1 }, { data: cards, error: e2 }] = await Promise.all([acctQuery, ccQuery]);
    if (e1) throw e1;
    if (e2) throw e2;

    console.log(`[pluggy-sync] accounts=${accounts?.length ?? 0} credit_cards=${cards?.length ?? 0}`);

    // Refresh each unique MeuPluggy item before fetching transactions
    const refreshedItems = new Set<string>();
    const allRecords = [...(accounts ?? []), ...(cards ?? [])];
    for (const rec of allRecords) {
      if (rec.pluggy_item_id && !refreshedItems.has(rec.pluggy_item_id)) {
        await refreshItem(apiKey, rec.pluggy_item_id);
        refreshedItems.add(rec.pluggy_item_id);
      }
    }

    const totals = { imported: 0, matched: 0, duplicates: 0 };
    const ownerSummaries: Record<string, { imported: number; matched: number; newTxIds: string[]; accountNames: Record<string, string> }> = {};
    const errors: string[] = [];

    const allItems = [
      ...(accounts ?? []).map(a => ({ ...a, table: 'accounts' as const })),
      ...(cards ?? []).map(c => ({ ...c, table: 'credit_cards' as const })),
    ];

    for (const item of allItems) {
      let result = { imported: 0, matched: 0, duplicates: 0, newTxIds: [] as string[] };
      try {
        result = await syncAccount(
          apiKey,
          item.owner_id,
          item.id,
          item.pluggy_account_id,
          item.pluggy_sync_since,
          item.table,
        );
      } catch (err: any) {
        console.error(`[pluggy-sync] skipping ${item.table}/${item.id}: ${err.message}`);
        errors.push(`${item.name}: ${err.message}`);
        continue;
      }

      totals.imported   += result.imported;
      totals.matched    += result.matched;
      totals.duplicates += result.duplicates;

      if (!ownerSummaries[item.owner_id]) ownerSummaries[item.owner_id] = { imported: 0, matched: 0, newTxIds: [], accountNames: {} };
      ownerSummaries[item.owner_id].imported += result.imported;
      ownerSummaries[item.owner_id].matched  += result.matched;
      ownerSummaries[item.owner_id].newTxIds.push(...result.newTxIds);
      ownerSummaries[item.owner_id].accountNames[item.id] = item.name;
    }

    for (const [ownerId, counts] of Object.entries(ownerSummaries)) {
      if (!counts.imported && !counts.matched) {
        await notifyUser(ownerId, '🔄 <b>Sincronização concluída!</b>\n\nNenhum registro novo encontrado.');
        continue;
      }
      const lines: string[] = [];
      if (counts.matched  > 0) lines.push(`❓ ${counts.matched} possível(eis) duplicata(s) aguardando confirmação`);
      const msg = counts.imported > 0
        ? `🔄 <b>Sincronização concluída!</b>\n\n${lines.length ? lines.join('\n') + '\n\n' : ''}Use /pendentes para classificar.`
        : `🔄 <b>Sincronização concluída!</b>\n\n${lines.join('\n')}\n\nUse /pendentes para confirmar.`;
      if (counts.matched > 0) await notifyUser(ownerId, msg);
      // Send per-transaction notifications for new PENDING imports
      if (counts.newTxIds.length > 0) {
        await notifyNewTransactions(ownerId, counts.newTxIds, counts.accountNames);
      }
    }

    return new Response(
      JSON.stringify({ ok: true, ...totals, errors: errors.length ? errors : undefined }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    console.error('pluggy-sync error:', err);
    return new Response(
      JSON.stringify({ ok: false, error: err.message }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } }
    );
  }
});
