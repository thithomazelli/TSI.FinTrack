import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const PLUGGY_CLIENT_ID     = Deno.env.get('MEUPLY_CLIENT_ID') ?? Deno.env.get('PLUGGY_CLIENT_ID')!;
const PLUGGY_CLIENT_SECRET = Deno.env.get('MEUPLY_CLIENT_SECRET') ?? Deno.env.get('PLUGGY_CLIENT_SECRET')!;
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PLUGGY_API           = 'https://api.pluggy.ai';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

async function getPluggyToken(): Promise<string> {
  const res = await fetch(`${PLUGGY_API}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: PLUGGY_CLIENT_ID, clientSecret: PLUGGY_CLIENT_SECRET }),
  });
  if (!res.ok) throw new Error(`Pluggy auth failed: ${res.status}`);
  const { apiKey } = await res.json();
  return apiKey as string;
}

export interface PluggyAccount {
  id: string;
  name: string;
  number: string;
  balance: number;
  currencyCode: string;
  type: string;       // BANK, CREDIT, INVESTMENT
  subtype: string;    // CHECKING_ACCOUNT, SAVINGS_ACCOUNT, etc.
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  // Auth check
  const authHeader = req.headers.get('Authorization') ?? '';
  const { data: { user }, error: authErr } = await supabase.auth.getUser(
    authHeader.replace('Bearer ', '')
  );
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: CORS });
  }

  const url = new URL(req.url);
  const itemId = url.searchParams.get('itemId');
  if (!itemId) {
    return new Response(JSON.stringify({ error: 'itemId required' }), { status: 400, headers: CORS });
  }

  try {
    const apiKey = await getPluggyToken();

    const res = await fetch(`${PLUGGY_API}/accounts?itemId=${itemId}`, {
      headers: { 'X-API-KEY': apiKey },
    });
    if (!res.ok) throw new Error(`Pluggy accounts failed: ${res.status}`);
    const data = await res.json();
    const accounts: PluggyAccount[] = (data.results ?? []).map((a: any) => ({
      id:           a.id,
      name:         a.name,
      number:       a.number ?? '',
      balance:      a.balance ?? 0,
      currencyCode: a.currencyCode ?? 'BRL',
      type:         a.type ?? '',
      subtype:      a.subtype ?? '',
    }));

    return new Response(
      JSON.stringify({ accounts }),
      { headers: { ...CORS, 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    console.error('pluggy-accounts error:', err);
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } }
    );
  }
});
