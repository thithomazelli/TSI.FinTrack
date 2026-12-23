import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DateLangDirective } from '../../../shared/directives/date-lang.directive';
import { ModalKeyDirective } from '../../../shared/directives/modal-key.directive';
import { CurrencyMaskDirective } from '../../../shared/directives/currency-mask.directive';
import { TranslatePipe } from '@ngx-translate/core';
import { AccountService } from '../../../core/services/account.service';
import { DomainListService } from '../../../core/services/domain-list.service';
import { LoggingService } from '../../../core/services/logging.service';
import { ToastService } from '../../../shared/services/toast.service';
import { Account, AccountKind } from '../../../core/models/interfaces/account.interface';
import { DomainList } from '../../../core/models/interfaces/domain-list.interface';

declare const PluggyConnect: (config: {
  connectToken: string;
  onSuccess: (data: { item: { id: string }; selectedAccountId?: string }) => void;
  onError: (err: unknown) => void;
  onClose: () => void;
}) => { init: () => void };

@Component({
    selector: 'tsi-accounts-settings',
    imports: [TranslatePipe, CurrencyPipe, DatePipe, FormsModule, DateLangDirective, ModalKeyDirective, CurrencyMaskDirective],
    templateUrl: './accounts-settings.component.html',
    styleUrls: ['./accounts-settings.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class AccountsSettingsComponent implements OnInit {
  private readonly accountService = inject(AccountService);
  private readonly domainListService = inject(DomainListService);
  private readonly logger = inject(LoggingService);
  private readonly toast = inject(ToastService);

  readonly accounts = signal<Account[]>([]);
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
  readonly pluggyLinkTarget = signal<Account | null>(null);
  readonly showPluggyModal = signal(false);
  pluggySyncSince = new Date(new Date().setMonth(new Date().getMonth() - 3)).toISOString().split('T')[0];

  formName = '';
  formTypeId = '';
  formKind: AccountKind = 'checking';
  formBalance = 0;
  formOpenedAt = '';

  ngOnInit(): void {
    this.domainListService.getByCode('account_type').then(types => this.accountTypes.set(types)).catch((err: unknown) => this.logger.error('Failed to load account types', err));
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
    this.pluggySyncSince = new Date(new Date().setMonth(new Date().getMonth() - 3)).toISOString().split('T')[0];
    this.showPluggyModal.set(true);
  }

  async startPluggyWidget(): Promise<void> {
    const account = this.pluggyLinkTarget();
    if (!account) return;
    this.pluggyConnecting.set(true);
    try {
      const accessToken = await this.accountService.getPluggyConnectToken();
      await this.loadPluggyScript();
      PluggyConnect({
        connectToken: accessToken,
        onSuccess: ({ item }) => {
          this.showPluggyModal.set(false);
          this.pluggyConnecting.set(false);
          this.linkAccount(account.id, item.id, this.pluggySyncSince);
        },
        onError: (err) => {
          this.logger.error('Pluggy widget error', err);
          this.toast.error('Erro ao conectar com o banco.');
          this.pluggyConnecting.set(false);
        },
        onClose: () => {
          this.pluggyConnecting.set(false);
        },
      }).init();
    } catch (err) {
      this.logger.error('Failed to start Pluggy widget', err);
      this.toast.error('Erro ao iniciar conexão Pluggy.');
      this.pluggyConnecting.set(false);
    }
  }

  private async linkAccount(accountId: string, itemId: string, syncSince: string): Promise<void> {
    // For now we use the itemId as pluggy_account_id placeholder;
    // the nightly sync fetches accounts for the item and updates the actual pluggy_account_id
    try {
      const updated = await this.accountService.linkPluggy(accountId, itemId, itemId, syncSince);
      this.accounts.update(list => list.map(a => a.id === accountId ? updated : a));
      this.toast.success('Conta bancária conectada! A primeira sincronização ocorrerá esta noite.');
    } catch (err) {
      this.logger.error('Failed to link account', err);
      this.toast.error('Erro ao vincular conta.');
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
    try {
      const session = await this.accountService['supabase'].client.auth.getSession();
      const token = session.data.session?.access_token;
      const res = await fetch(
        `${this.accountService['supabase'].url}/functions/v1/pluggy-sync`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' }
      );
      const result = await res.json();
      this.toast.success(`Sincronizado! ${result.imported ?? 0} novo(s), ${result.matched ?? 0} para confirmar.`);
      this.load();
    } catch (err) {
      this.logger.error('Manual sync failed', err);
      this.toast.error('Erro na sincronização.');
    } finally {
      this.pluggySyncing.set(false);
    }
  }

  private loadPluggyScript(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof PluggyConnect !== 'undefined') { resolve(); return; }
      const script = document.createElement('script');
      script.src = 'https://cdn.pluggy.ai/pluggy-connect/v2.0.0/pluggy-connect.js';
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Pluggy Connect script'));
      document.head.appendChild(script);
    });
  }
}
