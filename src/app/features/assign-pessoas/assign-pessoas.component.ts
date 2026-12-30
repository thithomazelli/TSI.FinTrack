import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DecimalPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SupabaseService } from '../../core/services/supabase.service';
import { PeopleService } from '../../core/services/people.service';
import { ToastService } from '../../shared/services/toast.service';

interface AssignGroup {
  groupId: string | null;
  description: string;
  ids: string[];
  totalAmount: number;
  count: number;
  firstDate: string;
  suggestedPersonId: string | null;
  suggestedPersonName: string | null;
}

@Component({
  selector: 'tsi-assign-pessoas',
  imports: [DecimalPipe, DatePipe, FormsModule],
  templateUrl: './assign-pessoas.component.html',
  styleUrls: ['./assign-pessoas.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssignPessoasComponent implements OnInit {
  private readonly supabase   = inject(SupabaseService);
  private readonly peopleService = inject(PeopleService);
  private readonly toast      = inject(ToastService);

  readonly loading      = signal(true);
  readonly saving       = signal(false);
  readonly filterMonth  = signal<number | null>(null);
  readonly searchText   = signal('');
  readonly peopleWithGoals = signal<{ id: string; name: string }[]>([]);

  private _all: AssignGroup[] = [];
  readonly allGroups   = signal<AssignGroup[]>([]);

  readonly filteredGroups = computed(() => {
    const month  = this.filterMonth();
    const search = this._normalize(this.searchText());
    return this.allGroups().filter(g => {
      if (month !== null) {
        const m = new Date(g.firstDate + 'T00:00:00').getMonth() + 1;
        if (m !== month) return false;
      }
      if (search) {
        const desc = this._normalize(g.description);
        if (!desc.includes(search)) return false;
      }
      return true;
    });
  });

  readonly autoCount = computed(() =>
    this.filteredGroups().filter(g => g.suggestedPersonId !== null).length
  );

  readonly months = [
    { value: 1, label: 'Janeiro' }, { value: 2, label: 'Fevereiro' },
    { value: 3, label: 'Março' },   { value: 4, label: 'Abril' },
    { value: 5, label: 'Maio' },    { value: 6, label: 'Junho' },
    { value: 7, label: 'Julho' },   { value: 8, label: 'Agosto' },
    { value: 9, label: 'Setembro' },{ value: 10, label: 'Outubro' },
    { value: 11, label: 'Novembro' },{ value: 12, label: 'Dezembro' },
  ];

  async ngOnInit(): Promise<void> {
    const people = await this.peopleService.getPeopleWithGoals();
    this.peopleWithGoals.set(people.map(p => ({ id: p.id, name: p.name })));
    await this._loadGroups();
  }

  private async _loadGroups(): Promise<void> {
    this.loading.set(true);
    try {
      const { data } = await this.supabase.client
        .from('transactions')
        .select('id, description, amount, installment_group_id, date')
        .gte('date', '2027-01-01')
        .or('person_ids.is.null,person_ids.eq.{}')
        .in('status', ['PROJECTED', 'ESTIMATED'])
        .order('date')
        .order('description');

      const people = this.peopleWithGoals();
      const map = new Map<string, AssignGroup>();
      for (const r of data ?? []) {
        const key = r.installment_group_id ?? r.id;
        const desc = (r.description as string).replace(/\s*-\s*\d{1,3}\/\d{1,3}$/, '').trim();
        if (!map.has(key)) {
          const normDesc = this._normalize(desc);
          const matched  = people.find(p => normDesc.includes(this._normalize(p.name)));
          map.set(key, {
            groupId: r.installment_group_id ?? null, description: desc,
            ids: [], totalAmount: 0, count: 0, firstDate: r.date,
            suggestedPersonId: matched?.id ?? null,
            suggestedPersonName: matched?.name ?? null,
          });
        }
        const g = map.get(key)!;
        g.ids.push(r.id);
        g.totalAmount += Number(r.amount);
        g.count++;
      }
      this._all = [...map.values()];
      this.allGroups.set(this._all);
    } finally {
      this.loading.set(false);
    }
  }

  private _normalize(s: string): string {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  private _removeGroup(group: AssignGroup): void {
    const key = group.groupId ?? group.ids[0];
    this._all = this._all.filter(g => (g.groupId ?? g.ids[0]) !== key);
    this.allGroups.set([...this._all]);
  }

  async assign(group: AssignGroup, personId: string): Promise<void> {
    this.saving.set(true);
    try {
      await this.supabase.client
        .from('transactions')
        .update({ person_ids: [personId], person_id: personId })
        .in('id', group.ids);
      this._removeGroup(group);
    } catch {
      this.toast.error('Erro ao salvar');
    } finally {
      this.saving.set(false);
    }
  }

  async autoAssign(): Promise<void> {
    const toProcess = this.filteredGroups().filter(g => g.suggestedPersonId !== null);
    if (!toProcess.length) return;
    this.saving.set(true);
    try {
      for (const g of toProcess) {
        const pid = g.suggestedPersonId!;
        await this.supabase.client
          .from('transactions')
          .update({ person_ids: [pid], person_id: pid })
          .in('id', g.ids);
      }
      const processed = new Set(toProcess.map(g => g.groupId ?? g.ids[0]));
      this._all = this._all.filter(g => !processed.has(g.groupId ?? g.ids[0]));
      this.allGroups.set([...this._all]);
      this.toast.success(`${toProcess.length} grupo(s) atribuídos automaticamente`);
    } catch {
      this.toast.error('Erro ao salvar');
    } finally {
      this.saving.set(false);
    }
  }

  setFilterMonth(val: string): void {
    this.filterMonth.set(val === '' ? null : +val);
  }
}
