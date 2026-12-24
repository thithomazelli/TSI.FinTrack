import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { CurrencyPipe, DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DateLangDirective } from '../../../shared/directives/date-lang.directive';
import { ModalKeyDirective } from '../../../shared/directives/modal-key.directive';
import { CurrencyMaskDirective } from '../../../shared/directives/currency-mask.directive';
import { TranslatePipe } from '@ngx-translate/core';
import { AccountService } from '../../../core/services/account.service';
import { CreditCardService } from '../../../core/services/credit-card.service';
import { DomainListService } from '../../../core/services/domain-list.service';
import { LoggingService } from '../../../core/services/logging.service';
import { ToastService } from '../../../shared/services/toast.service';
import { Account, AccountKind } from '../../../core/models/interfaces/account.interface';
import { CreditCard } from '../../../core/models/interfaces/credit-card.interface';
import { DomainList } from '../../../core/models/interfaces/domain-list.interface';

declare const PluggyConnect: (config: {
  connectToken: string;
  onSuccess: (data: { item: { id: string }; selectedAccountId?: string }) => void;
  onError: (err: unknown) => void;
  onClose: () => void;
}) => { init: () => void };

interface PluggyAccount {
  id: string;
  name: string;
  number: string;
  balance: number;
  type: string;
  subtype: string;
}

interface AccountMapping {
  pluggyAccount: PluggyAccount;
  localAccountId: string; // '' = skip
}

@Component({
    selector: 'tsi-accounts-settings',
    imports: [TranslatePipe, CurrencyPipe, DatePipe, DecimalPipe, FormsModule, DateLangDirective, ModalKeyDirective, CurrencyMaskDirective],
    templateUrl: './accounts-settings.component.html',
    styleUrls: ['./accounts-settings.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class AccountsSettingsComponent implements OnInit {
  private readonly accountService = inject(AccountService);
  private readonly creditCardService = inject(CreditCardService);
  private readonly domainListService = inject(DomainListService);
  private readonly logger = inject(LoggingService);
  private readonly toast = inject(ToastService);

  readonly accounts = signal<Account[]>([]);
  readonly creditCards = signal<CreditCard[]>([]);
  readonly accountTypes = signal<DomainList[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly showArchived = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly showForm = signal(false);
  readonly deletingItem = signal<Account | null>(null);

  // Pluggy connect state
  readonly pluggyConnecting = signal(false);
  readonly pluggySyncing = signal(false);
  readonly syncResult = signal<{ ok: boolean; imported: number; matched: number; error?: string } | null>(null);
  readonly pluggyLinkTarget = signal<Account | null>(null);
  readonly showPluggyModal = signal(false);
  readonly showMappingModal = signal(false);
  readonly pluggyAccountsFound = signal<PluggyAccount[]>([]);
  readonly mappings = signal<AccountMapping[]>([]);
  readonly savingMappings = signal(false);
  pendingItemId = '';
  pluggySyncSince = new Date().toISOString().split('T')[0];

  formName = '';
  formTypeId = '';
  formKind: AccountKind = 'checking';
  formBalance = 0;
  formOpenedAt = '';

  ngOnInit(): void {
    this.domainListService.getByCode('account_type').then(types => this.accountTypes.set(types)).catch((err: unknown) => this.logger.error('Failed to load account types', err));
    this.creditCardService.getAll().then(cards => this.creditCards.set(cards)).catch((err: unknown) => this.logger.error('Failed to load credit cards', err));
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.accountService.getAll(this.showArchived()).then(data => {
      this.accounts.set(data);
      this.loading.set(false);
    }).catch((err: unknown) => {
      this.logger.error('Failed to load accounts', err);
      this.loading.set(false);
    });
  }

  toggleArchived(): void {
    this.showArchived.update(v => !v);
    this.load();
  }

  openCreate(): void {
    this.editingId.set(null);
    this.formName = '';
    this.formTypeId = this.accountTypes()[0]?.id ?? '';
    this.formKind = 'checking';
    this.formBalance = 0;
    this.formOpenedAt = '';
    this.showForm.set(true);
  }

  openEdit(account: Account): void {
    this.editingId.set(account.id);
    this.formName = account.name;
    this.formTypeId = account.typeId ?? '';
    this.formKind = account.kind ?? 'checking';
    this.formBalance = account.balance;
    this.formOpenedAt = account.openedAt ?? '';
    this.showForm.set(true);
  }

  readonly saveAttempted = signal(false);
  private readonly _touched = new Set<string>();
  readonly touchedTick = signal(0);
  markTouched(f: string): void { this._touched.add(f); this.touchedTick.update(n => n + 1); }
  fi(k: string, v: boolean): boolean { this.touchedTick(); return (this.saveAttempted() || this._touched.has(k)) && !v; }
  fv(k: string, v: boolean): boolean { this.touchedTick(); return (this.saveAttempted() || this._touched.has(k)) && v; }

  closeForm(): void {
    this.showForm.set(false);
    this.editingId.set(null);
    this.saveAttempted.set(false);
    this._touched.clear();
  }

  save(): void {
    if (!this.formName.trim()) { this.saveAttempted.set(true); return; }
    this.saving.set(true);
    const payload = { name: this.formName.trim(), typeId: this.formTypeId, kind: this.formKind, balance: this.formBalance, openedAt: this.formOpenedAt || null };
    const id = this.editingId();

    const op$ = id
      ? this.accountService.update(id, payload)
      : this.accountService.create(payload);

    op$.then(saved => {
      this.accounts.update(list =>
        id ? list.map(a => (a.id === id ? saved : a)) : [...list, saved]
      );
      this.toast.success(id ? 'Conta atualizada com sucesso!' : 'Conta criada com sucesso!');
      this.saving.set(false);
      this.closeForm();
    }).catch((err: unknown) => {
      this.logger.error('Failed to save account', err);
      this.toast.error('Erro ao salvar conta.');
      this.saving.set(false);
    });
  }

  confirmDelete(account: Account): void {
    this.deletingItem.set(account);
  }

  cancelDelete(): void {
    this.deletingItem.set(null);
  }

  archive(): void {
    const account = this.deletingItem();
    if (!account) return;
    this.saving.set(true);
    this.accountService.archive(account.id).then(() => {
      this.accounts.update(list => list.filter(a => a.id !== account.id));
      this.toast.success('Conta arquivada.');
      this.deletingItem.set(null);
      this.saving.set(false);
    }).catch((err: unknown) => {
      this.logger.error('Failed to archive account', err);
      this.toast.error('Erro ao arquivar conta.');
      this.saving.set(false);
    });
  }

  restore(account: Account): void {
    this.accountService.restore(account.id).then(() => {
      this.accounts.update(list => list.filter(a => a.id !== account.id));
      this.toast.success('Conta restaurada com sucesso!');
    }).catch((err: unknown) => {
      this.logger.error('Failed to restore account', err);
      this.toast.error('Erro ao restaurar conta.');
    });
  }

  typeName(typeId: string | null): string {
    return this.accountTypes().find(t => t.id === typeId)?.name ?? '';
  }

  // ── Pluggy Open Finance ──────────────────────────────────────────────────

  openPluggyConnect(account: Account): void {
    this.pluggyLinkTarget.set(account);
    this.pluggySyncSince = new Date().toISOString().split('T')[0];
    this.showPluggyModal.set(true);
  }

  async startPluggyWidget(): Promise<void> {
    this.pluggyConnecting.set(true);
    let accessToken: string;
    try {
      accessToken = await this.accountService.getPluggyConnectToken();
    } catch (err) {
      this.logger.error('Failed to get connect token', err);
      this.toast.error('Erro ao obter token Pluggy.');
      this.pluggyConnecting.set(false);
      return;
    }
    try {
      await this.loadPluggyScript();
    } catch (err) {
      this.logger.error('Failed to load Pluggy script', err);
      this.toast.error('Erro ao carregar script Pluggy (CDN).');
      this.pluggyConnecting.set(false);
      return;
    }
    try {
      const w = window as any;
      const PluggyConnectClass = w['PluggyConnect'] ?? w['pluggyConnect'] ?? w['Pluggy'] ?? w['PluggySDK'];
      if (!PluggyConnectClass) {
        const pluggyKeys = Object.keys(w).filter(k => k.toLowerCase().includes('pluggy'));
        throw new Error(`PluggyConnect not found. Keys: ${pluggyKeys.join(',') || 'none'}`);
      }
      new PluggyConnectClass({
        connectToken: accessToken,
        onSuccess: ({ item }: any) => {
          this.showPluggyModal.set(false);
          this.pluggyConnecting.set(false);
          this.openMappingStep(item.id);
        },
        onError: (err: any) => {
          this.logger.error('Pluggy widget error', err);
          this.toast.error('Erro ao conectar com o banco.');
          this.pluggyConnecting.set(false);
        },
        onClose: () => {
          this.pluggyConnecting.set(false);
        },
      }).init();
    } catch (err) {
      this.logger.error('Failed to init Pluggy widget', err);
      this.toast.error(`Erro ao abrir widget: ${(err as any)?.message ?? err}`);
      this.pluggyConnecting.set(false);
    }
  }

  private async openMappingStep(itemId: string): Promise<void> {
    this.pendingItemId = itemId;
    this.pluggyConnecting.set(true);
    try {
      const session = await this.accountService['supabase'].client.auth.getSession();
      const token = session.data.session?.access_token;
      const res = await fetch(
        `${this.accountService['supabase'].url}/functions/v1/pluggy-accounts?itemId=${itemId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error(`pluggy-accounts: ${res.status}`);
      const { accounts } = await res.json() as { accounts: PluggyAccount[] };

      this.pluggyAccountsFound.set(accounts);

      // Pre-fill: if only one local account was targeted, map first found to it
      const target = this.pluggyLinkTarget();
      const initial: AccountMapping[] = accounts.map((pa, i) => ({
        pluggyAccount: pa,
        localAccountId: i === 0 && target ? target.id : '',
      }));
      this.mappings.set(initial);
      this.showMappingModal.set(true);
    } catch (err) {
      this.logger.error('Failed to load Pluggy accounts', err);
      this.toast.error('Erro ao listar contas do banco. Tente novamente.');
    } finally {
      this.pluggyConnecting.set(false);
    }
  }

  isCreditCardPluggy(pa: PluggyAccount): boolean {
    return pa.type === 'CREDIT' || pa.type === 'CREDIT_CARD';
  }

  updateMapping(pluggyId: string, localAccountId: string): void {
    this.mappings.update(list =>
      list.map(m => m.pluggyAccount.id === pluggyId ? { ...m, localAccountId } : m)
    );
  }

  async saveMappings(): Promise<void> {
    const toSave = this.mappings().filter(m => m.localAccountId);
    if (!toSave.length) { this.toast.error('Selecione ao menos uma conta para vincular.'); return; }

    this.savingMappings.set(true);
    try {
      for (const m of toSave) {
        if (this.isCreditCardPluggy(m.pluggyAccount)) {
          const updated = await this.creditCardService.linkPluggy(
            m.localAccountId,
            this.pendingItemId,
            m.pluggyAccount.id,
            this.pluggySyncSince,
          );
          this.creditCards.update(list => list.map(c => c.id === m.localAccountId ? updated : c));
        } else {
          const updated = await this.accountService.linkPluggy(
            m.localAccountId,
            this.pendingItemId,
            m.pluggyAccount.id,
            this.pluggySyncSince,
          );
          this.accounts.update(list => list.map(a => a.id === m.localAccountId ? updated : a));
        }
      }
      this.showMappingModal.set(false);
      this.toast.success(`${toSave.length} conta(s) vinculada(s)! Sincronização iniciada.`);
      void this.manualSync();
    } catch (err) {
      this.logger.error('Failed to save mappings', err);
      this.toast.error('Erro ao salvar vínculos.');
    } finally {
      this.savingMappings.set(false);
    }
  }

  async unlinkPluggy(account: Account): Promise<void> {
    if (!confirm(`Desconectar "${account.name}" do Open Finance? O histórico importado será mantido.`)) return;
    try {
      await this.accountService.unlinkPluggy(account.id);
      this.accounts.update(list => list.map(a => a.id === account.id ? { ...a, pluggyItemId: null, pluggyAccountId: null, pluggySyncSince: null, pluggyLastSyncAt: null } : a));
      this.toast.success('Conta desconectada.');
    } catch (err) {
      this.logger.error('Failed to unlink', err);
      this.toast.error('Erro ao desconectar conta.');
    }
  }

  async manualSync(): Promise<void> {
    this.pluggySyncing.set(true);
    this.syncResult.set(null);
    try {
      const session = await this.accountService['supabase'].client.auth.getSession();
      const token = session.data.session?.access_token;
      const res = await fetch(
        `${this.accountService['supabase'].url}/functions/v1/pluggy-sync`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' }
      );
      const result = await res.json();
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`);
      const errMsg = result.errors?.length ? result.errors.join(' | ') : undefined;
      this.syncResult.set({ ok: true, imported: result.imported ?? 0, matched: result.matched ?? 0, error: errMsg });
      this.load();
    } catch (err) {
      this.logger.error('Manual sync failed', err);
      this.syncResult.set({ ok: false, imported: 0, matched: 0, error: (err as any)?.message ?? 'Erro na sincronização. Tente novamente.' });
    } finally {
      this.pluggySyncing.set(false);
    }
  }

  closeSyncModal(): void {
    this.syncResult.set(null);
  }

  private loadPluggyScript(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof PluggyConnect !== 'undefined') { resolve(); return; }
      const script = document.createElement('script');
      script.src = 'https://cdn.pluggy.ai/pluggy-connect/latest/pluggy-connect.js';
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Pluggy Connect script'));
      document.head.appendChild(script);
    });
  }
}
