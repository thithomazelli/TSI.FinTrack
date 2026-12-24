import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const PLUGGY_CLIENT_ID     = Deno.env.get('PLUGGY_CLIENT_ID')!;
const PLUGGY_CLIENT_SECRET = Deno.env.get('PLUGGY_CLIENT_SECRET')!;
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PLUGGY_API           = 'https://api.pluggy.ai';

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

// ── Pluggy auth ──────────────────────────────────────────────────────────────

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
  await fetch(`${PLUGGY_API}/items/${itemId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({}),
  });
  // Poll until UPDATED or timeout (max 30s)
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const r = await fetch(`${PLUGGY_API}/items/${itemId}`, { headers: { 'X-API-KEY': apiKey } });
    if (!r.ok) break;
    const item = await r.json();
    if (item.status === 'UPDATED' || item.status === 'PARTIAL_SUCCESS') break;
    if (item.status === 'ERROR' || item.status === 'LOGIN_ERROR') break;
  }
}

async function fetchTransactions(
  apiKey: string,
  accountId: string,
  from: string,
): Promise<any[]> {
  const url = `${PLUGGY_API}/transactions?accountId=${accountId}&from=${from}&pageSize=500`;
  console.log(`[pluggy-sync] fetching transactions: ${url}`);
  const res = await fetch(url, { headers: { 'X-API-KEY': apiKey } });
  if (!res.ok) {
    const body = await res.text();
    console.error(`[pluggy-sync] transactions error ${res.status}: ${body}`);
    throw new Error(`Pluggy transactions failed: ${res.status}`);
  }
  const data = await res.json();
  console.log(`[pluggy-sync] accountId=${accountId} from=${from} total=${data.total} results=${data.results?.length ?? 0}`);
  return data.results ?? [];
}

// ── Deduplication helpers ────────────────────────────────────────────────────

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

async function findManualMatch(
  ownerId: string,
  amount: number,
  date: string,
  description: string,
): Promise<{ kind: 'entry' | 'tx'; id: string } | null> {
  const dateObj = new Date(date);
  const from = new Date(dateObj); from.setDate(from.getDate() - 3);
  const to   = new Date(dateObj); to.setDate(to.getDate() + 3);
  const fmt  = (d: Date) => d.toISOString().split('T')[0];

  const [{ data: txs }, { data: entries }] = await Promise.all([
    supabase.from('transactions')
      .select('id, description, amount, date')
      .eq('owner_id', ownerId)
      .gte('date', fmt(from)).lte('date', fmt(to))
      .eq('amount', amount),
    supabase.from('entries')
      .select('id, description, amount, date')
      .eq('owner_id', ownerId)
      .gte('date', fmt(from)).lte('date', fmt(to))
      .eq('amount', amount),
  ]);

  for (const t of txs ?? []) {
    if (similarity(t.description, description) > 0.5) return { kind: 'tx', id: t.id };
  }
  for (const e of entries ?? []) {
    if (similarity(e.description, description) > 0.5) return { kind: 'entry', id: e.id };
  }
  return null;
}

// ── Main sync logic ──────────────────────────────────────────────────────────

async function syncAccount(
  apiKey: string,
  ownerId: string,
  localAccountId: string,
  pluggyAccountId: string,
  syncSince: string,
): Promise<{ imported: number; matched: number; duplicates: number }> {
  const rawTxs = await fetchTransactions(apiKey, pluggyAccountId, syncSince);

  let imported = 0, matched = 0, duplicates = 0;

  for (const raw of rawTxs) {
    const pluggyId    = raw.id as string;
    const description = (raw.description ?? raw.descriptionRaw ?? '') as string;
    const amount      = Math.abs(Number(raw.amount));
    const date        = (raw.date as string).split('T')[0];
    const type        = (raw.type as string)?.toUpperCase() === 'CREDIT' ? 'CREDIT' : 'DEBIT';

    // Skip already imported
    const { data: existing } = await supabase
      .from('pluggy_transactions')
      .select('id, status')
      .eq('pluggy_id', pluggyId)
      .maybeSingle();

    if (existing) { duplicates++; continue; }

    // Check for manual match
    const match = await findManualMatch(ownerId, amount, date, description);

    if (match) {
      // Insert as MATCHED — user will confirm via app/Telegram
      await supabase.from('pluggy_transactions').insert({
        owner_id:         ownerId,
        account_id:       localAccountId,
        pluggy_id:        pluggyId,
        description,
        amount,
        date,
        type,
        status:           'MATCHED',
        matched_entry_id: match.kind === 'entry' ? match.id : null,
        matched_tx_id:    match.kind === 'tx'    ? match.id : null,
      });
      matched++;
    } else {
      // New transaction — insert as PENDING for classification
      await supabase.from('pluggy_transactions').insert({
        owner_id:   ownerId,
        account_id: localAccountId,
        pluggy_id:  pluggyId,
        description,
        amount,
        date,
        type,
        status: 'PENDING',
      });
      imported++;
    }
  }

  return { imported, matched, duplicates };
}

// ── Telegram notification ────────────────────────────────────────────────────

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

// ── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  try {
    // Accept POST with optional { owner_id } to sync a specific user,
    // or no body to sync all connected users (called by pg_cron)
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const filterOwnerId = body.owner_id as string | undefined;

    const apiKey = await getPluggyToken();

    // Load all connected accounts
    let query = supabase
      .from('accounts')
      .select('id, owner_id, name, pluggy_item_id, pluggy_account_id, pluggy_sync_since')
      .not('pluggy_account_id', 'is', null)
      .not('pluggy_sync_since', 'is', null);

    if (filterOwnerId) query = query.eq('owner_id', filterOwnerId);

    const { data: accounts, error } = await query;
    if (error) throw error;

    // Refresh each unique Pluggy item before fetching transactions
    const refreshedItems = new Set<string>();
    for (const acc of accounts ?? []) {
      if (acc.pluggy_item_id && !refreshedItems.has(acc.pluggy_item_id)) {
        await refreshItem(apiKey, acc.pluggy_item_id);
        refreshedItems.add(acc.pluggy_item_id);
      }
    }

    const totals = { imported: 0, matched: 0, duplicates: 0 };
    const ownerSummaries: Record<string, { imported: number; matched: number }> = {};

    const errors: string[] = [];

    for (const acc of accounts ?? []) {
      let result = { imported: 0, matched: 0, duplicates: 0 };
      try {
        result = await syncAccount(
          apiKey,
          acc.owner_id,
          acc.id,
          acc.pluggy_account_id,
          acc.pluggy_sync_since,
        );
      } catch (accErr: any) {
        console.error(`[pluggy-sync] skipping account ${acc.id}: ${accErr.message}`);
        errors.push(`${acc.name}: ${accErr.message}`);
        continue;
      }

      // Update last sync timestamp
      await supabase.from('accounts')
        .update({ pluggy_last_sync_at: new Date().toISOString() })
        .eq('id', acc.id);

      totals.imported   += result.imported;
      totals.matched    += result.matched;
      totals.duplicates += result.duplicates;

      if (!ownerSummaries[acc.owner_id]) ownerSummaries[acc.owner_id] = { imported: 0, matched: 0 };
      ownerSummaries[acc.owner_id].imported += result.imported;
      ownerSummaries[acc.owner_id].matched  += result.matched;
    }

    // Notify each user via Telegram (invite to /pendentes instead of full summary)
    for (const [ownerId, counts] of Object.entries(ownerSummaries as Record<string, { imported: number; matched: number }>)) {
      if (!counts.imported && !counts.matched) continue;
      const lines: string[] = [];
      if (counts.imported > 0) lines.push(`📥 ${counts.imported} nova(s) transação(ões) importada(s)`);
      if (counts.matched  > 0) lines.push(`❓ ${counts.matched} transação(ões) aguardando confirmação de duplicata`);
      const msg = `🔄 <b>Sincronização concluída!</b>\n\n${lines.join('\n')}\n\nUse /pendentes para classificar.`;
      await notifyUser(ownerId, msg);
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
