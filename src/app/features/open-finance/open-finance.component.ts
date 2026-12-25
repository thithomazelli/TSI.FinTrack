import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CurrencyPipe, DatePipe, NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../environments/environment';
import { SupabaseService } from '../../core/services/supabase.service';
import { ToastService } from '../../shared/services/toast.service';

export interface PluggyTx {
  id: string;
  pluggy_id: string;
  date: string;
  description: string;
  amount: number;
  type: 'DEBIT' | 'CREDIT';
  status: 'PENDING' | 'MATCHED' | 'CONFIRMED' | 'IGNORED';
  account_id: string | null;
  credit_card_id: string | null;
  matched_entry_id: string | null;
  matched_tx_id: string | null;
  // joined
  account_name?: string;
  card_name?: string;
}

type TabKey = 'pending' | 'matched' | 'confirmed' | 'ignored' | 'all';

@Component({
  selector: 'tsi-open-finance',
  templateUrl: './open-finance.component.html',
  styleUrls: ['./open-finance.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CurrencyPipe, DatePipe, NgClass, FormsModule],
})
export class OpenFinanceComponent implements OnInit {
  private readonly supa  = inject(SupabaseService);
  private readonly toast = inject(ToastService);
  private get db() { return this.supa.client; }

  readonly loading   = signal(true);
  readonly syncing   = signal(false);
  readonly activeTab = signal<TabKey>('pending');
  readonly search    = signal('');
  readonly allTxs    = signal<PluggyTx[]>([]);
  readonly selected  = signal<Set<string>>(new Set());
  readonly actionLoading = signal<Set<string>>(new Set());

  readonly tabs: { key: TabKey; label: string }[] = [
    { key: 'pending',   label: 'Pendentes' },
    { key: 'matched',   label: 'Duplicatas' },
    { key: 'confirmed', label: 'Confirmadas' },
    { key: 'ignored',   label: 'Ignoradas' },
    { key: 'all',       label: 'Todas' },
  ];

  readonly counts = computed(() => {
    const txs = this.allTxs();
    return {
      pending:   txs.filter(t => t.status === 'PENDING').length,
      matched:   txs.filter(t => t.status === 'MATCHED').length,
      confirmed: txs.filter(t => t.status === 'CONFIRMED').length,
      ignored:   txs.filter(t => t.status === 'IGNORED').length,
      all:       txs.length,
    };
  });

  readonly filtered = computed(() => {
    const tab = this.activeTab();
    const q   = this.search().toLowerCase();
    return this.allTxs().filter(t => {
      const tabMatch = tab === 'all' || t.status.toLowerCase() === tab;
      const searchMatch = !q ||
        t.description.toLowerCase().includes(q) ||
        (t.account_name ?? '').toLowerCase().includes(q) ||
        (t.card_name ?? '').toLowerCase().includes(q);
      return tabMatch && searchMatch;
    });
  });

  readonly allSelectedOnPage = computed(() => {
    const f = this.filtered();
    if (!f.length) return false;
    const sel = this.selected();
    return f.every(t => sel.has(t.id));
  });

  async ngOnInit() {
    await this.load();
  }

  async load() {
    this.loading.set(true);
    try {
      const { data: txData } = await this.db
        .from('pluggy_transactions')
        .select('*')
        .order('date', { ascending: false });

      const { data: accts } = await this.db.from('accounts').select('id, name');
      const { data: cards } = await this.db.from('credit_cards').select('id, name');
      const acctMap = Object.fromEntries((accts ?? []).map(a => [a.id, a.name]));
      const cardMap = Object.fromEntries((cards ?? []).map(c => [c.id, c.name]));

      this.allTxs.set((txData ?? []).map((t: any) => ({
        ...t,
        account_name: t.account_id ? acctMap[t.account_id] : undefined,
        card_name:    t.credit_card_id ? cardMap[t.credit_card_id] : undefined,
      })));
    } finally {
      this.loading.set(false);
    }
  }

  async sync() {
    this.syncing.set(true);
    try {
      const session = await this.supa.client.auth.getSession();
      const token   = session.data.session?.access_token;
      const res     = await fetch(
        `${environment.supabaseUrl}/functions/v1/pluggy-sync`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' }
      );
      const result  = await res.json();
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`);
      const { imported = 0, matched = 0, errors } = result;
      if (imported || matched) {
        this.toast.success(`Sync: ${imported} nova(s), ${matched} duplicata(s)`);
        await this.load();
      } else {
        this.toast.info('Nenhuma transação nova');
      }
      if (errors?.length) this.toast.error(errors.join(' | '));
    } catch (e: any) {
      this.toast.error(e.message);
    } finally {
      this.syncing.set(false);
    }
  }

  setTab(tab: TabKey) {
    this.activeTab.set(tab);
    this.selected.set(new Set());
  }

  toggleSearch(val: string) { this.search.set(val); }

  toggleSelect(id: string) {
    const s = new Set(this.selected());
    s.has(id) ? s.delete(id) : s.add(id);
    this.selected.set(s);
  }

  toggleSelectAll() {
    const f = this.filtered();
    if (this.allSelectedOnPage()) {
      this.selected.set(new Set());
    } else {
      this.selected.set(new Set(f.map(t => t.id)));
    }
  }

  async setStatus(ids: string[], status: 'CONFIRMED' | 'IGNORED' | 'PENDING') {
    const loading = new Set(this.actionLoading());
    ids.forEach(id => loading.add(id));
    this.actionLoading.set(loading);
    try {
      await this.db.from('pluggy_transactions').update({ status }).in('id', ids);
      this.allTxs.update(list =>
        list.map(t => ids.includes(t.id) ? { ...t, status } : t)
      );
      this.selected.set(new Set());
    } catch {
      this.toast.error('Erro ao atualizar');
    } finally {
      const l2 = new Set(this.actionLoading());
      ids.forEach(id => l2.delete(id));
      this.actionLoading.set(l2);
    }
  }

  async confirmSelected()  { await this.setStatus([...this.selected()], 'CONFIRMED'); }
  async ignoreSelected()   { await this.setStatus([...this.selected()], 'IGNORED'); }
  async confirmOne(id: string) { await this.setStatus([id], 'CONFIRMED'); }
  async ignoreOne(id: string)  { await this.setStatus([id], 'IGNORED'); }
  async restoreOne(id: string) { await this.setStatus([id], 'PENDING'); }

  trackById(_: number, t: PluggyTx) { return t.id; }

  get selectedCount() { return this.selected().size; }
}
