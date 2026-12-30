import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CurrencyPipe, DatePipe, DecimalPipe, NgClass, SlicePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { environment } from '../../../environments/environment';
import { SupabaseService } from '../../core/services/supabase.service';
import { ToastService } from '../../shared/services/toast.service';
import { CategoryService } from '../../core/services/category.service';
import { Category } from '../../core/models/interfaces/category.interface';
import { PeopleService } from '../../core/services/people.service';
import { People } from '../../core/models/interfaces/people.interface';
import { CurrencyMaskDirective } from '../../shared/directives/currency-mask.directive';

export interface FinTrackMatch {
  id: string;
  kind: 'tx' | 'entry';
  description: string;
  amount: number;
  date: string;
  billDate?: string;   // bill due_date for credit card transactions
  dateDiff: number;    // days from pluggy tx date
  amountDiff: number;  // percentage difference
  score: number;       // 0-1 overall match score
}

interface LocalRecord {
  id: string;
  kind: 'tx' | 'entry';
  description: string;
  amount: number;
  date: string;
}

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
  installment_number: number | null;
  installment_total: number | null;
  installment_group_pluggy_id: string | null;
  // joined
  account_name?: string;
  card_name?: string;
}

export interface InstallmentGroup {
  groupId: string;
  description: string;
  amountPerInstallment: number;
  totalInstallments: number;
  foundInstallments: number;
  status: 'PENDING' | 'MATCHED' | 'CONFIRMED' | 'IGNORED' | 'MIXED';
  type: 'DEBIT' | 'CREDIT';
  account_name?: string;
  card_name?: string;
  ids: string[];        // pluggy_transactions ids
  expanded: boolean;
  items: PluggyTx[];
}

type TabKey = 'pending' | 'matched' | 'confirmed' | 'ignored' | 'all';

export interface BulkLinkRow {
  pluggyTx: PluggyTx;
  match: FinTrackMatch | null;
  checked: boolean;
}

@Component({
  selector: 'tsi-open-finance',
  templateUrl: './open-finance.component.html',
  styleUrls: ['./open-finance.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CurrencyPipe, DatePipe, DecimalPipe, NgClass, SlicePipe, FormsModule, CurrencyMaskDirective],
})
export class OpenFinanceComponent implements OnInit {
  private readonly supa            = inject(SupabaseService);
  private readonly toast           = inject(ToastService);
  private readonly categoryService = inject(CategoryService);
  private readonly peopleService   = inject(PeopleService);
  private readonly router          = inject(Router);
  private get db() { return this.supa.client; }

  readonly categories = signal<Category[]>([]);
  readonly people     = signal<People[]>([]);

  readonly loading   = signal(true);
  readonly syncing   = signal(false);
  readonly activeTab = signal<TabKey>('pending');
  readonly search    = signal('');
  readonly allTxs    = signal<PluggyTx[]>([]);
  readonly selected  = signal<Set<string>>(new Set());
  readonly actionLoading = signal<Set<string>>(new Set());

  // Local FinTrack records cache for suggestion scoring
  private localRecords: LocalRecord[] = [];
  // Map pluggy tx id → top suggestions (computed after load)
  readonly suggestions = signal<Map<string, FinTrackMatch[]>>(new Map());

  // Unified modal state
  readonly modalTx      = signal<PluggyTx | null>(null);
  readonly modalTab     = signal<'details' | 'link' | 'create'>('details');

  // Link tab state
  readonly linkResults      = signal<FinTrackMatch[]>([]);
  readonly linkLoading      = signal(false);
  readonly linkBillFilter   = signal<string>('');      // "YYYY-MM" of selected bill month
  readonly linkBillOptions  = signal<{ label: string; value: string }[]>([]);
  readonly linkSearch       = signal('');

  readonly linkResultsFiltered = computed(() => {
    const q = this.linkSearch().toLowerCase().trim();
    if (!q) return this.linkResults();
    // When searching, results may have been reloaded without month filter (see onSearchChange)
    return this.linkResults().filter(r => r.description.toLowerCase().includes(q));
  });

  private _searchDebounce: any = null;
  onSearchChange(value: string) {
    this.linkSearch.set(value);
    clearTimeout(this._searchDebounce);
    this._searchDebounce = setTimeout(async () => {
      const tx = this.modalTx();
      if (!tx) return;
      if (value.trim()) {
        await this._fetchLinkResults(tx, true);
      } else {
        await this._fetchLinkResults(tx, false);
      }
    }, 300);
  }

  // Bulk-link step: shown after user picks a match for an installment tx
  readonly bulkLinkRows    = signal<BulkLinkRow[]>([]);
  readonly bulkLinkLoading = signal(false);
  readonly bulkLinkSaving  = signal(false);
  readonly showBulkLink    = signal(false);
  // The match the user confirmed for the current (trigger) tx
  private pendingMatch: FinTrackMatch | null = null;

  // Create tab state
  readonly createLoading = signal(false);
  readonly createForm = signal<{
    description: string;
    amount: number;
    date: string;
    entryTypeId: string;
    categoryId: string;
    personIds: string[];
    billYear: number;
    billMonth: number;
  }>({ description: '', amount: 0, date: '', entryTypeId: '', categoryId: '', personIds: [], billYear: 0, billMonth: 0 });

  // Available open bills for the selected card (id=null means bill doesn't exist yet)
  readonly openBills = signal<{ id: string | null; year: number; month: number; label: string }[]>([]);

  // Sibling installments from Pluggy for the current installment transaction
  readonly siblingInstallments = signal<{ id: string; installmentNumber: number; description: string; amount: number; date: string; selected: boolean }[]>([]);
  readonly siblingInstallmentsLoading = signal(false);

  // Linked FinTrack record for CONFIRMED transactions (shown in Detalhes tab)
  readonly linkedRecord = signal<{ kind: 'tx' | 'entry'; id: string; description: string; amount: number; date: string; account?: string; creditCard?: string; category?: string } | null>(null);
  readonly linkedRecordLoading = signal(false);


  readonly entryTypes = [
    { id: '7522ac4d-8202-4178-8db5-a14791362375', label: 'Salário' },
    { id: '453e11f8-260e-4212-aac0-cf72949ce09d', label: 'Reembolso' },
    { id: '6b2ca237-b9bb-4658-ba28-fff1da0ead6e', label: 'Transferência' },
    { id: 'd294abe3-7697-4692-b50d-2ba321f907cb', label: 'Outro' },
  ];
  readonly selectedEntryTypeId = signal<string>(this.entryTypes[0].id);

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

  // Rows = installment groups collapsed + standalone transactions
  readonly rows = computed(() => {
    const tab = this.activeTab();
    const q   = this.search().toLowerCase();
    const txs = this.allTxs();

    // Separate installments from standalone
    const groups = new Map<string, PluggyTx[]>();
    const standalone: PluggyTx[] = [];

    for (const t of txs) {
      if (t.installment_group_pluggy_id && t.installment_total && t.installment_total > 1) {
        const g = groups.get(t.installment_group_pluggy_id) ?? [];
        g.push(t);
        groups.set(t.installment_group_pluggy_id, g);
      } else {
        standalone.push(t);
      }
    }

    // Build InstallmentGroup objects
    const groupRows: InstallmentGroup[] = [];
    for (const [groupId, items] of groups) {
      const first = items[0];
      const statuses = new Set(items.map(i => i.status));
      const status = statuses.size === 1 ? [...statuses][0] : 'MIXED';
      groupRows.push({
        groupId,
        description: first.description,
        amountPerInstallment: first.amount,
        totalInstallments: first.installment_total!,
        foundInstallments: items.length,
        status: status as any,
        type: first.type,
        account_name: first.account_name,
        card_name: first.card_name,
        ids: items.map(i => i.id),
        expanded: false,
        items: items.sort((a, b) => (a.installment_number ?? 0) - (b.installment_number ?? 0)),
      });
    }

    return { groupRows, standalone };
  });

  readonly filtered = computed(() => {
    const tab = this.activeTab();
    const q   = this.search().toLowerCase();
    const { groupRows, standalone } = this.rows();

    const matchesTab = (status: string) =>
      tab === 'all' || status.toLowerCase() === tab || (tab === 'pending' && status === 'MIXED');
    const matchesSearch = (desc: string, acct: string) =>
      !q || desc.toLowerCase().includes(q) || acct.toLowerCase().includes(q);

    return {
      groups: groupRows.filter(g =>
        matchesTab(g.status) &&
        matchesSearch(g.description, g.account_name ?? g.card_name ?? '')
      ),
      standalone: standalone.filter(t =>
        matchesTab(t.status) &&
        matchesSearch(t.description, t.account_name ?? t.card_name ?? '')
      ),
    };
  });

  readonly allSelectedOnPage = computed(() => {
    const { groups, standalone } = this.filtered();
    const allIds = [
      ...groups.flatMap(g => g.ids),
      ...standalone.map(t => t.id),
    ];
    if (!allIds.length) return false;
    const sel = this.selected();
    return allIds.every(id => sel.has(id));
  });

  async ngOnInit() {
    await this.load();
    this.categoryService.getAll().then(cats => this.categories.set(cats));
    this.peopleService.getPeopleWithGoals().then(p => this.people.set(p));
  }

  async load() {
    this.loading.set(true);
    try {
      const { data: txData } = await this.db
        .from('pluggy_transactions')
        .select('*')
        .order('date', { ascending: true });

      const [
        { data: accts },
        { data: cards },
        { data: localTxs },
        { data: localEntries },
      ] = await Promise.all([
        this.db.from('accounts').select('id, name'),
        this.db.from('credit_cards').select('id, name'),
        this.db.from('transactions').select('id, description, amount, date').order('date', { ascending: false }).limit(500),
        this.db.from('entries').select('id, description, amount, date').order('date', { ascending: false }).limit(500),
      ]);

      const acctMap = Object.fromEntries((accts ?? []).map(a => [a.id, a.name]));
      const cardMap = Object.fromEntries((cards ?? []).map(c => [c.id, c.name]));

      this.localRecords = [
        ...(localTxs    ?? []).map((t: any) => ({ ...t, kind: 'tx'    as const })),
        ...(localEntries ?? []).map((e: any) => ({ ...e, kind: 'entry' as const })),
      ];

      const mapped = (txData ?? []).map((t: any) => ({
        ...t,
        account_name: t.account_id    ? acctMap[t.account_id]    : undefined,
        card_name:    t.credit_card_id ? cardMap[t.credit_card_id] : undefined,
      }));
      this.allTxs.set(mapped);

      // Compute suggestions for all PENDING/MATCHED rows
      this.computeSuggestions(mapped);
    } finally {
      this.loading.set(false);
    }
  }

  private normalize(s: string): string {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '').trim();
  }

  private textScore(a: string, b: string): number {
    const na = this.normalize(a), nb = this.normalize(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.includes(nb) || nb.includes(na)) return 0.85;
    // word overlap
    const wa = new Set(na.split(' ').filter(w => w.length > 2));
    const wb = nb.split(' ').filter(w => w.length > 2);
    if (!wa.size || !wb.length) return 0;
    const hits = wb.filter(w => wa.has(w)).length;
    return hits / Math.max(wa.size, wb.length);
  }

  private scoreMatch(pluggy: PluggyTx, rec: LocalRecord): number {
    const pDate = new Date(pluggy.date).getTime();
    const rDate = new Date(rec.date).getTime();
    const daysDiff = Math.abs(pDate - rDate) / 86400000;
    if (daysDiff > 10) return 0; // too far away

    const amtDiffPct = Math.abs(pluggy.amount - rec.amount) / pluggy.amount;
    if (amtDiffPct > 0.35) return 0; // more than 35% off

    const dateScore = Math.max(0, 1 - daysDiff / 10);       // 0–1
    const amtScore  = Math.max(0, 1 - amtDiffPct / 0.35);   // 0–1
    const txtScore  = this.textScore(pluggy.description, rec.description);

    return dateScore * 0.25 + amtScore * 0.40 + txtScore * 0.35;
  }

  private computeSuggestions(txs: PluggyTx[]) {
    const map = new Map<string, FinTrackMatch[]>();
    for (const tx of txs) {
      if (tx.status !== 'PENDING' && tx.status !== 'MATCHED') continue;
      const scored: (FinTrackMatch & { score: number })[] = [];
      for (const rec of this.localRecords) {
        const s = this.scoreMatch(tx, rec);
        if (s > 0.25) {
          const pDate = new Date(tx.date).getTime();
          const rDate = new Date(rec.date).getTime();
          scored.push({
            id: rec.id, kind: rec.kind,
            description: rec.description,
            amount: rec.amount,
            date: rec.date,
            dateDiff: Math.abs(pDate - rDate) / 86400000,
            amountDiff: Math.abs(tx.amount - rec.amount) / tx.amount * 100,
            score: s,
          });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored.length) map.set(tx.id, scored.slice(0, 3));
    }
    this.suggestions.set(map);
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
      if (imported || matched || errors?.length) {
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
    if (this.allSelectedOnPage()) {
      this.selected.set(new Set());
    } else {
      const { groups, standalone } = this.filtered();
      const ids = [
        ...groups.flatMap(g => g.ids),
        ...standalone.map(t => t.id),
      ];
      this.selected.set(new Set(ids));
    }
  }

  toggleGroupExpand(group: InstallmentGroup) {
    group.expanded = !group.expanded;
    // trigger re-render via signal mutation
    this.allTxs.update(list => [...list]);
  }

  selectGroup(group: InstallmentGroup) {
    const s = new Set(this.selected());
    const allSelected = group.ids.every(id => s.has(id));
    if (allSelected) {
      group.ids.forEach(id => s.delete(id));
    } else {
      group.ids.forEach(id => s.add(id));
    }
    this.selected.set(s);
  }

  isGroupSelected(group: InstallmentGroup) {
    return group.ids.every(id => this.selected().has(id));
  }

  async confirmGroup(group: InstallmentGroup) { await this.setStatus(group.ids, 'CONFIRMED'); }
  async ignoreGroup(group: InstallmentGroup)  { await this.setStatus(group.ids, 'IGNORED'); }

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

  openModal(tx: PluggyTx, tab: 'details' | 'link' | 'create' = 'details') {
    this.modalTx.set(tx);
    this.modalTab.set(tab);
    if (tx.status === 'CONFIRMED') {
      this._loadLinkedRecord(tx);
    }
    if (tab === 'create') {
      const now = new Date();
      this.createForm.set({ description: tx.description, amount: tx.amount, date: tx.date, entryTypeId: this.entryTypes[0].id, categoryId: '', personIds: [], billYear: now.getFullYear(), billMonth: now.getMonth() + 1 });
      if (tx.credit_card_id) {
        this._loadOpenBills(tx.credit_card_id);
        if (this.parseInstallment(tx)) this._loadSiblingInstallments(tx);
      }
    }
    if (tab === 'link') {
      this._fetchLinkResults(tx);
    }
  }

  closeModal() {
    this.modalTx.set(null);
    this.linkResults.set([]);
    this.openBills.set([]);
    this.siblingInstallments.set([]);
    this.linkedRecord.set(null);
  }

  async _loadOpenBills(creditCardId: string) {
    this.openBills.set([]);
    const now = new Date();
    const nowY = now.getFullYear(), nowM = now.getMonth() + 1;

    // Fetch all bills by year/month (not closing_date) to reliably cover the current month
    const { data } = await this.db
      .from('credit_card_bills')
      .select('id, year, month, status')
      .eq('credit_card_id', creditCardId)
      .or(`year.gt.${nowY},and(year.eq.${nowY},month.gte.${nowM})`)
      .order('year').order('month')
      .limit(12);

    const MONTHS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
    type BillOption = { id: string | null; year: number; month: number; label: string };

    const allFetched: any[] = data ?? [];

    // Only OPEN/FUTURE bills are selectable
    const openBills: BillOption[] = allFetched
      .filter((b: any) => b.status === 'OPEN' || b.status === 'FUTURE')
      .map((b: any) => ({
        id: b.id as string,
        year: b.year as number,
        month: b.month as number,
        label: `${MONTHS[b.month - 1]}/${b.year}`,
      }));

    // Months that already have ANY bill — don't offer as "nova"
    const takenMonths = new Set(allFetched.map((b: any) => `${b.year}-${b.month}`));

    // Add future months without any bill (start from next month — never offer current if it's taken or closed)
    const extra: BillOption[] = [];
    for (let i = 1; i <= 6; i++) {
      const d = new Date(nowY, now.getMonth() + i, 1);
      const y = d.getFullYear(), m = d.getMonth() + 1;
      if (!takenMonths.has(`${y}-${m}`)) {
        extra.push({ id: null, year: y, month: m, label: `${MONTHS[m - 1]}/${y} (nova)` });
      }
    }

    // Also include current month if it's OPEN (not closed/paid)
    if (!takenMonths.has(`${nowY}-${nowM}`)) {
      extra.unshift({ id: null, year: nowY, month: nowM, label: `${MONTHS[nowM - 1]}/${nowY} (nova)` });
    }

    const all = [...openBills, ...extra].sort((a, b) => a.year - b.year || a.month - b.month);
    this.openBills.set(all);

    // Default: next open bill after today, never current month if it already has a bill
    const suggestion =
      all.find(b => b.year > nowY || (b.year === nowY && b.month > nowM)) ??
      all.find(b => b.year === nowY && b.month === nowM) ??
      all[0];
    if (suggestion) {
      this.patchCreateForm({ billYear: suggestion.year, billMonth: suggestion.month });
    }
  }

  async _loadLinkedRecord(tx: PluggyTx) {
    this.linkedRecord.set(null);
    this.linkedRecordLoading.set(true);
    try {
      // 1. Try direct link via matched_tx_id / matched_entry_id
      if (tx.matched_tx_id) {
        const { data } = await this.db
          .from('transactions')
          .select('id, description, amount, date, accounts(name), credit_cards(name), categories(name)')
          .eq('id', tx.matched_tx_id)
          .maybeSingle();
        if (data) {
          this.linkedRecord.set({
            kind: 'tx', id: data.id,
            description: data.description, amount: data.amount, date: data.date,
            account: (data.accounts as any)?.name,
            creditCard: (data.credit_cards as any)?.name,
            category: (data.categories as any)?.name,
          });
          return;
        }
      }
      if (tx.matched_entry_id) {
        const { data } = await this.db
          .from('entries')
          .select('id, description, amount, date, accounts(name)')
          .eq('id', tx.matched_entry_id)
          .maybeSingle();
        if (data) {
          this.linkedRecord.set({
            kind: 'entry', id: data.id,
            description: data.description, amount: data.amount, date: data.date,
            account: (data.accounts as any)?.name,
          });
          return;
        }
      }

      // 2. Fallback: search by same amount + same card/account + date ±7 days
      const txDate = new Date(tx.date);
      const dateFrom = new Date(txDate); dateFrom.setDate(txDate.getDate() - 7);
      const dateTo   = new Date(txDate); dateTo.setDate(txDate.getDate() + 7);
      const fmt = (d: Date) => d.toISOString().split('T')[0];

      if (tx.credit_card_id) {
        const { data } = await this.db
          .from('transactions')
          .select('id, description, amount, date, accounts(name), credit_cards(name), categories(name)')
          .eq('credit_card_id', tx.credit_card_id)
          .eq('amount', tx.amount)
          .gte('date', fmt(dateFrom))
          .lte('date', fmt(dateTo))
          .order('date', { ascending: false })
          .limit(1);
        const r = data?.[0];
        if (r) this.linkedRecord.set({
          kind: 'tx', id: r.id,
          description: r.description, amount: r.amount, date: r.date,
          account: (r.accounts as any)?.name,
          creditCard: (r.credit_cards as any)?.name,
          category: (r.categories as any)?.name,
        });
      } else if (tx.account_id) {
        const { data } = await this.db
          .from('entries')
          .select('id, description, amount, date, accounts(name)')
          .eq('account_id', tx.account_id)
          .eq('amount', tx.amount)
          .gte('date', fmt(dateFrom))
          .lte('date', fmt(dateTo))
          .order('date', { ascending: false })
          .limit(1);
        const r = data?.[0];
        if (r) this.linkedRecord.set({
          kind: 'entry', id: r.id,
          description: r.description, amount: r.amount, date: r.date,
          account: (r.accounts as any)?.name,
        });
      }
    } finally {
      this.linkedRecordLoading.set(false);
    }
  }

  goToMovimentos() {
    this.closeModal();
    this.router.navigate(['/movimentos']);
  }

  toggleSibling(id: string) {
    this.siblingInstallments.update(list =>
      list.map(s => s.id === id ? { ...s, selected: !s.selected } : s)
    );
  }

  async _loadSiblingInstallments(tx: PluggyTx) {
    this.siblingInstallmentsLoading.set(true);
    try {
      let query = this.db
        .from('pluggy_transactions')
        .select('id, installment_number, description, amount, date')
        .eq('credit_card_id', tx.credit_card_id)
        .eq('amount', tx.amount)
        .neq('id', tx.id)
        .in('status', ['PENDING', 'MATCHED', 'CONFIRMED']);

      if (tx.installment_total) {
        // structured installment fields available
        query = query.eq('installment_total', tx.installment_total);
      } else {
        // installment info only in description — match by description prefix (strip trailing "NN/NN")
        const prefix = tx.description.replace(/\s*\d{1,3}\/\d{1,3}$/, '').trim();
        query = query.ilike('description', `${prefix}%`);
      }

      const { data } = await query.order('date', { ascending: true });

      this.siblingInstallments.set(
        (data ?? []).map((r: any) => {
          const parsed = this.parseInstallment(r);
          return {
            id: r.id,
            installmentNumber: r.installment_number ?? parsed?.number ?? 0,
            description: r.description,
            amount: r.amount,
            date: r.date,
            selected: true,
          };
        })
      );
    } finally {
      this.siblingInstallmentsLoading.set(false);
    }
  }

  switchModalTab(tab: 'details' | 'link' | 'create') {
    const tx = this.modalTx();
    if (!tx) return;
    this.modalTab.set(tab);
    if (tab === 'link' && this.linkResults().length === 0 && !this.linkLoading()) {
      this._fetchLinkResults(tx);
    }
    if (tab === 'create') {
      const now = new Date();
      this.createForm.set({ description: tx.description, amount: tx.amount, date: tx.date, entryTypeId: this.entryTypes[0].id, categoryId: '', personIds: [], billYear: now.getFullYear(), billMonth: now.getMonth() + 1 });
      if (tx.credit_card_id) {
        this._loadOpenBills(tx.credit_card_id);
        this.siblingInstallments.set([]);
        if (this.parseInstallment(tx)) this._loadSiblingInstallments(tx);
      }
    }
  }

  async openLinkModal(tx: PluggyTx) {
    this.openModal(tx, 'link');
  }

  async changeBillFilter(value: string) {
    this.linkBillFilter.set(value);
    const tx = this.modalTx();
    if (tx) await this._fetchLinkResults(tx);
  }

  async _fetchLinkResults(tx: PluggyTx, ignoreMonthFilter = false) {
    this.linkResults.set([]);
    if (!ignoreMonthFilter) this.linkSearch.set('');
    this.linkLoading.set(true);

    try {
      const txDate = new Date(tx.date);
      const fmt    = (d: Date) => d.toISOString().split('T')[0];

      // Find pluggy_transaction ids already linked so we can exclude them
      const { data: linked } = await this.db
        .from('pluggy_transactions')
        .select('matched_tx_id, matched_entry_id')
        .not('status', 'eq', 'PENDING');
      const linkedTxIds    = new Set((linked ?? []).map((r: any) => r.matched_tx_id).filter(Boolean));
      const linkedEntryIds = new Set((linked ?? []).map((r: any) => r.matched_entry_id).filter(Boolean));

      let fintrackTxs:    any[] = [];
      let fintrackEntries: any[] = [];

      if (tx.credit_card_id) {
        // Load all available bill months for this card as filter options
        const { data: allTxs } = await this.db.from('transactions')
          .select('id, date')
          .eq('credit_card_id', tx.credit_card_id)
          .order('date', { ascending: false });

        const monthSet = new Map<string, string>(); // "YYYY-MM" → label
        for (const t of allTxs ?? []) {
          const d = new Date(t.date + 'T12:00:00');
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (!monthSet.has(key)) {
            const MPTS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
            monthSet.set(key, `${MPTS[d.getMonth()]}/${String(d.getFullYear()).slice(2)}`);
          }
        }
        const opts = Array.from(monthSet.entries())
          .sort((a, b) => b[0].localeCompare(a[0]))
          .map(([value, label]) => ({ label, value }));
        this.linkBillOptions.set(opts);

        // Default filter = same month/year as the Pluggy tx billing date
        const defaultBill = `${txDate.getFullYear()}-${String(txDate.getMonth() + 1).padStart(2, '0')}`;
        const activeBill  = this.linkBillFilter() || (opts.some(o => o.value === defaultBill) ? defaultBill : (opts[0]?.value ?? defaultBill));
        this.linkBillFilter.set(activeBill);

        // Fetch: transactions in the selected bill month (or all months when searching)
        let txQuery = this.db.from('transactions')
          .select('id, description, amount, date, purchase_date, credit_card_id')
          .eq('credit_card_id', tx.credit_card_id);
        if (!ignoreMonthFilter) {
          const [bY, bM] = activeBill.split('-').map(Number);
          const billStart = new Date(bY, bM - 1, 1);
          const billEnd   = new Date(bY, bM, 0);
          txQuery = txQuery.gte('date', fmt(billStart)).lte('date', fmt(billEnd));
        }
        const { data: byBill } = await txQuery.limit(500);

        fintrackTxs = (byBill ?? []).filter((t: any) => !linkedTxIds.has(t.id));

      } else if (tx.credit_card_id === null) {
        const MPTS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
        const toMonthKey = (d: string) => {
          const dt = new Date(d + 'T12:00:00');
          return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        };
        const toMonthLabel = (key: string) => {
          const [y, m] = key.split('-').map(Number);
          return `${MPTS[m - 1]}/${String(y).slice(2)}`;
        };
        const defaultMonth = `${txDate.getFullYear()}-${String(txDate.getMonth() + 1).padStart(2, '0')}`;

        if (tx.type === 'DEBIT' && tx.account_id) {
          // Build month options from all available debit transactions of this account
          const { data: allTxs } = await this.db.from('transactions')
            .select('id, date')
            .eq('account_id', tx.account_id)
            .is('credit_card_id', null)
            .order('date', { ascending: false });

          const monthSet = new Map<string, string>();
          for (const t of allTxs ?? []) {
            const key = toMonthKey(t.date);
            if (!monthSet.has(key)) monthSet.set(key, toMonthLabel(key));
          }
          const opts = Array.from(monthSet.entries())
            .sort((a, b) => b[0].localeCompare(a[0]))
            .map(([value, label]) => ({ label, value }));
          this.linkBillOptions.set(opts);

          const activeMonth = this.linkBillFilter() || (opts.some(o => o.value === defaultMonth) ? defaultMonth : (opts[0]?.value ?? defaultMonth));
          this.linkBillFilter.set(activeMonth);

          if (!ignoreMonthFilter) {
            const [bY, bM] = activeMonth.split('-').map(Number);
            const monthStart = fmt(new Date(bY, bM - 1, 1));
            const monthEnd   = fmt(new Date(bY, bM, 0));
            const { data } = await this.db.from('transactions')
              .select('id, description, amount, date, account_id')
              .eq('account_id', tx.account_id)
              .is('credit_card_id', null)
              .gte('date', monthStart).lte('date', monthEnd)
              .order('date', { ascending: false })
              .limit(200);
            fintrackTxs = (data ?? []).filter((t: any) => !linkedTxIds.has(t.id));
          } else {
            const { data } = await this.db.from('transactions')
              .select('id, description, amount, date, account_id')
              .eq('account_id', tx.account_id)
              .is('credit_card_id', null)
              .order('date', { ascending: false })
              .limit(500);
            fintrackTxs = (data ?? []).filter((t: any) => !linkedTxIds.has(t.id));
          }

        } else if (tx.type === 'CREDIT' && tx.account_id) {
          // Build month options from all available entries of this account
          const { data: allEntries } = await this.db.from('entries')
            .select('id, date')
            .eq('account_id', tx.account_id)
            .order('date', { ascending: false });

          const monthSet = new Map<string, string>();
          for (const e of allEntries ?? []) {
            const key = toMonthKey(e.date);
            if (!monthSet.has(key)) monthSet.set(key, toMonthLabel(key));
          }
          const opts = Array.from(monthSet.entries())
            .sort((a, b) => b[0].localeCompare(a[0]))
            .map(([value, label]) => ({ label, value }));
          this.linkBillOptions.set(opts);

          const activeMonth = this.linkBillFilter() || (opts.some(o => o.value === defaultMonth) ? defaultMonth : (opts[0]?.value ?? defaultMonth));
          this.linkBillFilter.set(activeMonth);

          if (!ignoreMonthFilter) {
            const [bY, bM] = activeMonth.split('-').map(Number);
            const monthStart = fmt(new Date(bY, bM - 1, 1));
            const monthEnd   = fmt(new Date(bY, bM, 0));
            const { data } = await this.db.from('entries')
              .select('id, description, amount, date, account_id')
              .eq('account_id', tx.account_id)
              .gte('date', monthStart).lte('date', monthEnd)
              .order('date', { ascending: false })
              .limit(200);
            fintrackEntries = (data ?? []).filter((e: any) => !linkedEntryIds.has(e.id));
          } else {
            const { data } = await this.db.from('entries')
              .select('id, description, amount, date, account_id')
              .eq('account_id', tx.account_id)
              .order('date', { ascending: false })
              .limit(500);
            fintrackEntries = (data ?? []).filter((e: any) => !linkedEntryIds.has(e.id));
          }
        } else {
          this.linkBillOptions.set([]);
          this.linkBillFilter.set('');
        }
      }

      // For installment txs, extract the installment number so we can boost exact matches
      const pluggyInst = this.parseInstallment(tx);
      const instNumOf = (desc: string): number | null => {
        const m = /(\d{1,3})\/(\d{1,3})$/.exec(desc?.trim() ?? '');
        return m ? parseInt(m[1], 10) : null;
      };

      const results: FinTrackMatch[] = [
        ...fintrackTxs.map((t: any) => {
          // For installment txs: use `date` (bill due_date) as reference, not purchase_date
          const refDate = pluggyInst ? t.date : (t.purchase_date ?? t.date);
          const displayDate = t.purchase_date ?? t.date;
          const instNum = instNumOf(t.description);
          const instMatch = pluggyInst && instNum === pluggyInst.number ? 0 : (pluggyInst ? 1 : 0);
          return {
            id: t.id, kind: 'tx' as const,
            description: t.description, amount: t.amount, date: displayDate,
            billDate: tx.credit_card_id ? t.date : undefined,
            dateDiff: Math.abs((new Date(refDate).getTime() - txDate.getTime()) / 86400000),
            amountDiff: Math.abs(t.amount - tx.amount) / tx.amount * 100,
            score: instMatch,
          };
        }),
        ...fintrackEntries.map((e: any) => ({
          id: e.id, kind: 'entry' as const,
          description: e.description, amount: e.amount, date: e.date,
          dateDiff: Math.abs((new Date(e.date).getTime() - txDate.getTime()) / 86400000),
          amountDiff: Math.abs(e.amount - tx.amount) / tx.amount * 100,
          score: 0,
        })),
      ];

      // Sort: installment number match first (0=exact), then amount proximity, then date diff
      results.sort((a, b) => a.score - b.score || a.amountDiff - b.amountDiff || a.dateDiff - b.dateDiff);
      this.linkResults.set(results);
    } catch {
      this.toast.error('Erro ao buscar transações');
    } finally {
      this.linkLoading.set(false);
    }
  }

  async confirmLink(match: FinTrackMatch) {
    const tx = this.modalTx();
    if (!tx) return;

    // If this is an installment tx, fetch siblings and show bulk-link step first
    const inst = this.parseInstallment(tx);
    if (inst) {
      this.pendingMatch = match;
      await this._startBulkLink(tx, match);
      return;
    }

    await this._doLink(tx, match);
    this.allTxs.update(list =>
      list.map(t => t.id === tx.id
        ? { ...t, status: 'CONFIRMED' as const,
            matched_tx_id:    match.kind === 'tx'    ? match.id : null,
            matched_entry_id: match.kind === 'entry' ? match.id : null }
        : t)
    );
    this.toast.success('Vínculo criado e valor atualizado!');
    this.closeModal();
  }

  private async _doLink(pluggyTx: PluggyTx, match: FinTrackMatch) {
    await this.db.from('pluggy_transactions').update({
      status:           'CONFIRMED',
      matched_tx_id:    match.kind === 'tx'    ? match.id : null,
      matched_entry_id: match.kind === 'entry' ? match.id : null,
    }).eq('id', pluggyTx.id);

    if (match.kind === 'tx') {
      // Only mark REALIZED if the bill is already PAID; otherwise keep PROJECTED
      const { data: txRow } = await this.db.from('transactions')
        .select('credit_card_bill_id')
        .eq('id', match.id)
        .single();
      let txStatus: 'REALIZED' | 'PROJECTED' = 'REALIZED';
      if (txRow?.credit_card_bill_id) {
        const { data: bill } = await this.db.from('credit_card_bills')
          .select('status')
          .eq('id', txRow.credit_card_bill_id)
          .single();
        if (bill?.status !== 'PAID') txStatus = 'PROJECTED';
      }
      await this.db.from('transactions').update({
        amount: pluggyTx.amount,
        date:   pluggyTx.date,
        status: txStatus,
      }).eq('id', match.id);
    } else {
      await this.db.from('entries').update({
        amount: pluggyTx.amount,
        date:   pluggyTx.date,
        status: 'REALIZED',
      }).eq('id', match.id);
    }
  }

  async _startBulkLink(currentTx: PluggyTx, currentMatch: FinTrackMatch) {
    this.bulkLinkLoading.set(true);
    this.showBulkLink.set(true);
    this.bulkLinkRows.set([]);

    try {
      // 1. Fetch pending sibling Pluggy txs (exclude current)
      let query = this.db.from('pluggy_transactions')
        .select('*')
        .eq('credit_card_id', currentTx.credit_card_id)
        .eq('amount', currentTx.amount)
        .neq('id', currentTx.id)
        .in('status', ['PENDING', 'MATCHED']);

      // Always match by description prefix to avoid false positives from same-amount txs
      const descPrefix = currentTx.description.replace(/\s*\d{1,3}\/\d{1,3}$/, '').trim();
      query = query.ilike('description', `${descPrefix}%`);
      if (currentTx.installment_total) {
        query = query.eq('installment_total', currentTx.installment_total);
      }

      const { data: siblings } = await query.order('date', { ascending: true });
      const siblingTxs: PluggyTx[] = (siblings ?? []) as PluggyTx[];

      // 2. Load all unlinked FinTrack candidates on this card with future bill dates.
      //    Use amount tolerance (±2%) instead of description prefix so that parallel purchase
      //    series (e.g. two groups of people) with the same amount are all included in the pool.
      //    The sequential scoring + claimedFinTrackIds deduplication then distributes them correctly.
      const amtMin = currentTx.amount * 0.98;
      const amtMax = currentTx.amount * 1.02;
      const { data: ftSeries } = await this.db.from('transactions')
        .select('id, description, amount, date, purchase_date')
        .eq('credit_card_id', currentTx.credit_card_id)
        .is('pluggy_transaction_id', null)
        .gte('date', currentTx.date)
        .gte('amount', amtMin)
        .lte('amount', amtMax)
        .limit(200);
      const ftPool: any[] = ftSeries ?? [];

      const instNumOf = (desc: string): number | null => {
        const m = /[\s\-–](\d{1,3})\/\d{1,3}$/.exec(desc?.trim() ?? '') ?? /(\d{1,3})\/\d{1,3}$/.exec(desc?.trim() ?? '');
        return m ? parseInt(m[1], 10) : null;
      };

      // 3. For each sibling, pick best FinTrack from the series pool — sequentially so
      //    already-claimed IDs are excluded from each next sibling.
      const claimedFinTrackIds = new Set<string>([currentMatch.id]);
      const rows: BulkLinkRow[] = [];

      for (const sib of siblingTxs) {
          const sibDate = new Date(sib.date);
          const sibInst = this.parseInstallment(sib);

          const candidates = ftPool.filter(t => !claimedFinTrackIds.has(t.id));

          let best: FinTrackMatch | null = null;
          for (const c of candidates) {
            const displayDate = c.purchase_date ?? c.date;
            const amountDiff = Math.abs(c.amount - sib.amount) / (sib.amount || 1) * 100;
            const dateDiff   = Math.abs((new Date(c.date).getTime() - sibDate.getTime()) / 86400000);
            const instNum    = instNumOf(c.description);
            const instScore  = sibInst && instNum === sibInst.number ? 0 : 1;
            const candidate: FinTrackMatch = { id: c.id, kind: 'tx', description: c.description, amount: c.amount, date: displayDate, dateDiff, amountDiff, score: instScore };
            if (!best || instScore < best.score
              || (instScore === best.score && amountDiff < best.amountDiff)
              || (instScore === best.score && amountDiff === best.amountDiff && dateDiff < best.dateDiff)) {
              best = candidate;
            }
          }

          if (best) claimedFinTrackIds.add(best.id);
          rows.push({ pluggyTx: sib, match: best, checked: best !== null });
      }

      // If no siblings found, skip the modal and link the current tx directly
      if (rows.length === 0) {
        this.showBulkLink.set(false);
        const tx = this.modalTx();
        if (tx && currentMatch) await this._doLink(tx, currentMatch);
        this.allTxs.update(list =>
          list.map(t => t.id === currentTx.id
            ? { ...t, status: 'CONFIRMED' as const,
                matched_tx_id:    currentMatch.kind === 'tx'    ? currentMatch.id : null,
                matched_entry_id: currentMatch.kind === 'entry' ? currentMatch.id : null }
            : t)
        );
        this.closeModal();
        return;
      }

      this.bulkLinkRows.set(rows);
    } finally {
      this.bulkLinkLoading.set(false);
    }
  }

  cancelBulkLink() {
    this.showBulkLink.set(false);
    this.bulkLinkRows.set([]);
    this.pendingMatch = null;
  }

  async confirmBulkLink() {
    const tx = this.modalTx();
    const currentMatch = this.pendingMatch;
    if (!tx || !currentMatch) return;

    this.bulkLinkSaving.set(true);
    try {
      // Link current tx
      await this._doLink(tx, currentMatch);
      this.allTxs.update(list =>
        list.map(t => t.id === tx.id
          ? { ...t, status: 'CONFIRMED' as const,
              matched_tx_id:    currentMatch.kind === 'tx'    ? currentMatch.id : null,
              matched_entry_id: currentMatch.kind === 'entry' ? currentMatch.id : null }
          : t)
      );

      // Link each checked sibling
      const checkedRows = this.bulkLinkRows().filter(r => r.checked && r.match);
      for (const row of checkedRows) {
        await this._doLink(row.pluggyTx, row.match!);
        this.allTxs.update(list =>
          list.map(t => t.id === row.pluggyTx.id
            ? { ...t, status: 'CONFIRMED' as const,
                matched_tx_id:    row.match!.kind === 'tx'    ? row.match!.id : null,
                matched_entry_id: row.match!.kind === 'entry' ? row.match!.id : null }
            : t)
        );
      }

      const total = 1 + checkedRows.length;
      this.toast.success(`${total} vínculo${total > 1 ? 's' : ''} criado${total > 1 ? 's' : ''}!`);
      this.showBulkLink.set(false);
      this.bulkLinkRows.set([]);
      this.pendingMatch = null;
      this.closeModal();
    } catch {
      this.toast.error('Erro ao vincular parcelas');
    } finally {
      this.bulkLinkSaving.set(false);
    }
  }

  skipBulkLink() {
    // Link only the current tx, skip siblings
    const tx = this.modalTx();
    const currentMatch = this.pendingMatch;
    if (!tx || !currentMatch) return;
    this._doLink(tx, currentMatch).then(() => {
      this.allTxs.update(list =>
        list.map(t => t.id === tx.id
          ? { ...t, status: 'CONFIRMED' as const,
              matched_tx_id:    currentMatch.kind === 'tx'    ? currentMatch.id : null,
              matched_entry_id: currentMatch.kind === 'entry' ? currentMatch.id : null }
          : t)
      );
      this.toast.success('Vínculo criado!');
      this.showBulkLink.set(false);
      this.pendingMatch = null;
      this.closeModal();
    }).catch(() => this.toast.error('Erro ao vincular'));
  }

  setBulkRowMatch(rowIndex: number, match: FinTrackMatch | null) {
    this.bulkLinkRows.update(rows => rows.map((r, i) => i === rowIndex ? { ...r, match } : r));
  }

  toggleBulkRow(rowIndex: number, checked: boolean) {
    this.bulkLinkRows.update(rows => rows.map((r, i) => i === rowIndex ? { ...r, checked } : r));
  }

  openCreateModal(tx: PluggyTx) { this.openModal(tx, 'create'); }

  closeCreateModal() { this.closeModal(); }

  patchCreateForm(patch: Partial<{ description: string; amount: number; date: string; entryTypeId: string; categoryId: string; personIds: string[]; billYear: number; billMonth: number }>) {
    this.createForm.update(f => ({ ...f, ...patch }));
  }

  togglePerson(id: string) {
    this.createForm.update(f => {
      const ids = f.personIds.includes(id)
        ? f.personIds.filter(p => p !== id)
        : [...f.personIds, id];
      return { ...f, personIds: ids };
    });
  }

  needsEntryTypeSelect(tx: PluggyTx): boolean {
    return !!tx.account_id && tx.type === 'CREDIT';
  }

  async createLancamento(tx: PluggyTx) {
    const form = this.createForm();
    this.createLoading.set(true);
    try {
      const ownerId = (await this.db.auth.getUser()).data.user?.id;
      if (!ownerId) throw new Error('Usuário não autenticado');

      const categoryId = form.categoryId || null;
      const personIds  = form.personIds ?? [];

      if (tx.credit_card_id) {
        const parsed = this.parseInstallment(tx);
        const totalInstallments = parsed?.total ?? tx.installment_total ?? 1;
        const currentInstallmentNumber = parsed?.number ?? tx.installment_number ?? 1;
        const groupId = totalInstallments > 1 ? crypto.randomUUID() : undefined;

        // createdTxIds[i] = FinTrack transaction ID for installment (i+1)
        const createdTxIds: string[] = [];
        for (let i = 0; i < totalInstallments; i++) {
          let billMonth = form.billMonth + i;
          let billYear  = form.billYear + Math.floor((billMonth - 1) / 12);
          billMonth     = ((billMonth - 1) % 12) + 1;
          const edited: PluggyTx = { ...tx, description: form.description, amount: form.amount, date: form.date };
          const txId = await this.createTransaction(edited, ownerId, categoryId, personIds, billYear, billMonth, i + 1, totalInstallments, groupId);
          createdTxIds.push(txId);
        }

        // Link the clicked Pluggy tx to its own installment slot
        await this.db.from('pluggy_transactions')
          .update({ status: 'CONFIRMED', matched_tx_id: createdTxIds[currentInstallmentNumber - 1] ?? createdTxIds[0] })
          .eq('id', tx.id);
        this.allTxs.update(list =>
          list.map(t => t.id === tx.id ? { ...t, status: 'CONFIRMED' as const } : t)
        );

        // Auto-link ALL sibling Pluggy installments (PENDING or MATCHED) for other installment slots
        {
          let sibQuery = this.db
            .from('pluggy_transactions')
            .select('id, installment_number, description')
            .eq('credit_card_id', tx.credit_card_id)
            .eq('amount', tx.amount)
            .neq('id', tx.id)
            .in('status', ['PENDING', 'MATCHED']);

          if (tx.installment_total) {
            sibQuery = sibQuery.eq('installment_total', tx.installment_total);
          } else {
            const prefix = tx.description.replace(/\s*\d{1,3}\/\d{1,3}$/, '').trim();
            sibQuery = sibQuery.ilike('description', `${prefix}%`);
          }

          const { data: sibs } = await sibQuery;
          const linkedIds: string[] = [];
          for (const sib of sibs ?? []) {
            const parsed = this.parseInstallment(sib as any);
            const installNum = sib.installment_number ?? parsed?.number ?? 0;
            const fintrackTxId = createdTxIds[installNum - 1];
            if (fintrackTxId && installNum > 0) {
              await this.db.from('pluggy_transactions').update({
                status: 'CONFIRMED',
                matched_tx_id: fintrackTxId,
              }).eq('id', sib.id);
              linkedIds.push(sib.id);
            }
          }
          if (linkedIds.length > 0) {
            const sibIds = new Set(linkedIds);
            this.allTxs.update(list =>
              list.map(t => sibIds.has(t.id) ? { ...t, status: 'CONFIRMED' as const } : t)
            );
          }
        }
      } else {
        const edited: PluggyTx = { ...tx, description: form.description, amount: form.amount, date: form.date };
        if (tx.type === 'DEBIT') {
          await this.createAccountTransaction(edited, ownerId, categoryId, personIds);
        } else {
          await this.createEntry(edited, ownerId, form.entryTypeId || null, categoryId, personIds);
        }

        await this.db.from('pluggy_transactions')
          .update({ status: 'CONFIRMED' })
          .eq('id', tx.id);
        this.allTxs.update(list =>
          list.map(t => t.id === tx.id ? { ...t, status: 'CONFIRMED' as const } : t)
        );
      }
      this.toast.success('Lançamento criado!');
      this.closeModal();
    } catch (e: any) {
      this.toast.error(e.message ?? 'Erro ao criar lançamento');
    } finally {
      this.createLoading.set(false);
    }
  }

  private async createAccountTransaction(tx: PluggyTx, ownerId: string, categoryId: string | null = null, personIds: string[] = []) {
    const { error } = await this.db.from('transactions').insert({
      owner_id:               ownerId,
      description:            tx.description,
      amount:                 tx.amount,
      date:                   tx.date,
      account_id:             tx.account_id,
      category_id:            categoryId,
      person_id:              personIds[0] ?? null,
      person_ids:             personIds,
      labels:                 [],
      status:                 'REALIZED',
      pluggy_transaction_id:  tx.id,
    });
    if (error) throw new Error(error.message);
  }

  private async createEntry(tx: PluggyTx, ownerId: string, typeId: string | null, categoryId: string | null = null, personIds: string[] = []) {
    const { error } = await this.db.from('entries').insert({
      owner_id:              ownerId,
      description:           tx.description,
      amount:                tx.amount,
      date:                  tx.date,
      account_id:            tx.account_id,
      type_id:               typeId,
      person_id:             personIds[0] ?? null,
      person_ids:            personIds,
      labels:                [],
      pluggy_transaction_id: tx.id,
    });
    if (error) throw new Error(error.message);
  }

  private async createTransaction(
    tx: PluggyTx, ownerId: string,
    categoryId: string | null = null,
    personIds: string[] = [],
    billYear?: number, billMonth?: number,
    installmentNumber?: number, totalInstallments?: number,
    installmentGroupId?: string,
  ) {
    const year  = billYear  ?? new Date(tx.date).getFullYear();
    const month = billMonth ?? (new Date(tx.date).getMonth() + 1);

    // Find or create the bill for this year/month
    const { data: bill, error: billErr } = await this.db
      .from('credit_card_bills')
      .select('id, due_date')
      .eq('credit_card_id', tx.credit_card_id)
      .eq('year', year)
      .eq('month', month)
      .maybeSingle();
    if (billErr) throw new Error(billErr.message);

    let billId   = bill?.id;
    let billDueDate = bill?.due_date as string | null;
    if (!billId) {
      const { data: newBill, error: createErr } = await this.db
        .from('credit_card_bills')
        .insert({ owner_id: ownerId, credit_card_id: tx.credit_card_id, year, month, status: 'OPEN', total_amount: 0 })
        .select('id, due_date')
        .single();
      if (createErr) throw new Error(createErr.message);
      billId      = newBill.id;
      billDueDate = newBill.due_date as string | null;
    }

    // date = due_date of the bill (payment date), so tx appears in the correct month in Movimentos
    // purchase_date = actual purchase date from Pluggy
    const purchaseDate = tx.date;
    const lastDayOfMonth = new Date(year, month, 0).getDate();
    const fallbackDate = `${year}-${String(month).padStart(2,'0')}-${String(lastDayOfMonth).padStart(2,'0')}`;
    const txDate = billDueDate ?? fallbackDate;

    const isInstallment = totalInstallments && totalInstallments > 1;
    const description = isInstallment
      ? `${tx.description} - ${installmentNumber}/${totalInstallments}`
      : tx.description;

    const payload: any = {
      owner_id:               ownerId,
      description,
      amount:                 tx.amount,
      date:                   txDate,
      purchase_date:          purchaseDate,
      credit_card_id:         tx.credit_card_id,
      credit_card_bill_id:    billId,
      category_id:            categoryId,
      person_id:              personIds[0] ?? null,
      person_ids:             personIds,
      status:                 'PROJECTED',
      labels:                 [],
      pluggy_transaction_id:  tx.id,
    };
    if (isInstallment) {
      payload.installment_number   = installmentNumber;
      payload.total_installments   = totalInstallments;
      payload.installment_group_id = installmentGroupId;
    }

    const { data: created, error } = await this.db.from('transactions').insert(payload).select('id').single();
    if (error) throw new Error(error.message);
    return created.id as string;
  }

  /** Extracts installment info from Pluggy tx — uses field if set, else parses description ("MERCA01/03" → {number:1, total:3}) */
  parseInstallment(tx: PluggyTx): { number: number; total: number } | null {
    if (tx.installment_number && tx.installment_total && tx.installment_total > 1) {
      return { number: tx.installment_number, total: tx.installment_total };
    }
    const m = /(\d{1,3})\/(\d{1,3})$/.exec(tx.description?.trim() ?? '');
    if (m) {
      const num = parseInt(m[1], 10), tot = parseInt(m[2], 10);
      if (tot > 1 && num <= tot) return { number: num, total: tot };
    }
    return null;
  }

  readonly bulkCheckedCount = computed(() => this.bulkLinkRows().filter(r => r.checked).length);

  private static readonly MONTHS_PT_OF = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  fmtBill(dateStr: string | undefined | null): string {
    if (!dateStr) return '—';
    const d = new Date(dateStr + 'T12:00:00');
    return `${OpenFinanceComponent.MONTHS_PT_OF[d.getMonth()]}/${String(d.getFullYear()).slice(2)}`;
  }

  readonly selectedBillLabel = computed(() => {
    const f = this.createForm();
    return this.openBills().find(b => b.year === f.billYear && b.month === f.billMonth)?.label
      ?? `${f.billMonth}/${f.billYear}`;
  });

  trackById(_: number, t: PluggyTx) { return t.id; }

  get selectedCount() { return this.selected().size; }
}
