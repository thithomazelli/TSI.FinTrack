import {
  ChangeDetectionStrategy, Component, OnInit, inject,
  signal, computed,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { Chart, registerables, ChartConfiguration } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';

import { GoalService } from '../../core/services/goal.service';
import { CategoryService } from '../../core/services/category.service';
import { PeopleService } from '../../core/services/people.service';
import { TransactionService } from '../../core/services/transaction.service';
import { EntryService } from '../../core/services/entry.service';
import { LoggingService } from '../../core/services/logging.service';
import { ToastService } from '../../shared/services/toast.service';

import { Goal, GoalMonth } from '../../core/models/interfaces/goal.interface';
import { Category } from '../../core/models/interfaces/category.interface';
import { People } from '../../core/models/interfaces/people.interface';
import { ModalKeyDirective } from '../../shared/directives/modal-key.directive';

Chart.register(...registerables);

const MONTHS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

interface MonthCell {
  year: number;
  month: number;
  amount: number;
  spent: number;
  progress: number;
  exceeded: boolean;
  label: string;
  monthId: string | null;
}

interface GoalCard {
  goal: Goal;
  categoryName: string;
  personName: string;
  cells: MonthCell[];
  // period mode aggregates
  totalAmount: number;
  totalSpent: number;
  totalProgress: number;
  totalExceeded: boolean;
  chartConfig: ChartConfiguration<'bar'>;
}

@Component({
  selector: 'tsi-goals',
  imports: [DecimalPipe, FormsModule, TranslatePipe, BaseChartDirective, ModalKeyDirective],
  templateUrl: './goals.component.html',
  styleUrls: ['./goals.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalsComponent implements OnInit {
  private readonly goalService      = inject(GoalService);
  private readonly categoryService  = inject(CategoryService);
  private readonly peopleService    = inject(PeopleService);
  private readonly transactionService = inject(TransactionService);
  private readonly entryService     = inject(EntryService);
  private readonly logger           = inject(LoggingService);
  private readonly toast            = inject(ToastService);

  // ── data ─────────────────────────────────────────────────────────────────
  readonly goals      = signal<Goal[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly people     = signal<People[]>([]);
  readonly spentMap   = signal<Record<string, Record<string, number>>>({});

  readonly loading = signal(false);
  readonly saving  = signal(false);

  // ── UI state ──────────────────────────────────────────────────────────────
  readonly showForm       = signal(false);
  readonly editingId      = signal<string | null>(null);
  readonly deletingId     = signal<string | null>(null);
  readonly expandedGoalId = signal<string | null>(null);

  // ── header month navigator ────────────────────────────────────────────────
  readonly navYear  = signal(new Date().getFullYear());
  readonly navMonth = signal(new Date().getMonth() + 1);

  prevMonth(): void {
    if (this.navMonth() === 1) { this.navYear.update(y => y - 1); this.navMonth.set(12); }
    else this.navMonth.update(m => m - 1);
  }
  nextMonth(): void {
    if (this.navMonth() === 12) { this.navYear.update(y => y + 1); this.navMonth.set(1); }
    else this.navMonth.update(m => m + 1);
  }
  readonly navLabel = computed(() => `${MONTHS_PT[this.navMonth() - 1]}/${this.navYear()}`);

  // ── form fields ──────────────────────────────────────────────────────────
  readonly formName         = signal('');
  readonly formType         = signal<'category' | 'person'>('category');
  readonly formMode         = signal<'monthly' | 'period'>('monthly');
  readonly formCategoryId   = signal('');
  readonly formPersonId     = signal('');
  readonly formStartYear    = signal(new Date().getFullYear());
  readonly formStartMonth   = signal(new Date().getMonth() + 1);
  readonly formEndYear      = signal(new Date().getFullYear());
  readonly formEndMonth     = signal(new Date().getMonth() + 1);
  readonly formDefaultLimit = signal<number | null>(null);
  readonly saveAttempted    = signal(false);

  readonly monthCount = computed(() => {
    let y = this.formStartYear(), m = this.formStartMonth();
    const endY = this.formEndYear(), endM = this.formEndMonth();
    let count = 0;
    while ((y < endY || (y === endY && m <= endM)) && count < 600) { count++; m++; if (m > 12) { m = 1; y++; } }
    return count;
  });

  // ── computed cards ───────────────────────────────────────────────────────
  readonly goalCards = computed<GoalCard[]>(() => {
    const spent = this.spentMap();
    const cats  = this.categories();
    const ppl   = this.people();

    return this.goals().map(goal => {
      const months = (goal.months ?? []).slice().sort((a, b) =>
        a.year !== b.year ? a.year - b.year : a.month - b.month);

      const ref = goal.type === 'category' ? (goal.categoryId ?? '') : (goal.personId ?? '');

      const cells: MonthCell[] = months.map(m => {
        const key = `${m.year}-${m.month}`;
        const s = (spent[key] ?? {})[ref] ?? 0;
        const progress = m.amount > 0 ? Math.min((s / m.amount) * 100, 100) : 0;
        return {
          year: m.year, month: m.month, amount: m.amount,
          spent: s, progress, exceeded: s > m.amount,
          label: `${MONTHS_PT[m.month - 1]}/${String(m.year).slice(2)}`,
          monthId: m.id,
        };
      });

      const totalAmount   = cells.reduce((acc, c) => acc + c.amount, 0);
      const totalSpent    = cells.reduce((acc, c) => acc + c.spent, 0);
      const totalProgress = totalAmount > 0 ? Math.min((totalSpent / totalAmount) * 100, 100) : 0;
      const totalExceeded = totalSpent > totalAmount;

      const categoryName = cats.find(c => c.id === goal.categoryId)?.name ?? '';
      const personName   = ppl.find(p => p.id === goal.personId)?.name ?? '';

      const chartConfig: ChartConfiguration<'bar'> = {
        type: 'bar',
        data: {
          labels: cells.map(c => c.label),
          datasets: [
            {
              label: 'Gasto',
              data: cells.map(c => c.spent),
              backgroundColor: cells.map(c => c.exceeded ? 'rgba(239,68,68,0.7)' : 'rgba(99,102,241,0.7)'),
              borderRadius: 4,
            },
            {
              label: 'Limite',
              data: cells.map(c => c.amount),
              type: 'line' as any,
              borderColor: 'rgba(234,179,8,0.9)',
              backgroundColor: 'transparent',
              tension: 0,
            } as any,
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: { y: { beginAtZero: true, ticks: { callback: v => `R$ ${Number(v).toLocaleString('pt-BR')}` } } },
        },
      };

      return { goal, categoryName, personName, cells, totalAmount, totalSpent, totalProgress, totalExceeded, chartConfig };
    });
  });

  // cards filtered for the selected nav month (monthly mode only)
  readonly navMonthCards = computed(() => {
    const y = this.navYear(), m = this.navMonth();
    return this.goalCards()
      .filter(card => card.goal.mode === 'monthly')
      .map(card => ({
        ...card,
        cell: card.cells.find(c => c.year === y && c.month === m) ?? null,
      }))
      .filter(item => item.cell !== null);
  });

  // ── lifecycle ────────────────────────────────────────────────────────────
  ngOnInit(): void {
    Promise.all([
      this.categoryService.getAll(),
      this.peopleService.getAll(),
    ]).then(([cats, ppl]) => {
      this.categories.set(cats);
      this.people.set(ppl);
    }).catch(err => this.logger.error('Failed to load lookups', err));

    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.goalService.getAll()
      .then(goals => {
        this.goals.set(goals);
        this.loading.set(false);
        this.loadSpent(goals);
      })
      .catch(err => { this.logger.error('Failed to load goals', err); this.loading.set(false); });
  }

  private async loadSpent(goals: Goal[]): Promise<void> {
    const pairs = new Set<string>();
    for (const g of goals) {
      for (const m of g.months ?? []) pairs.add(`${m.year}-${m.month}`);
    }
    if (!pairs.size) return;

    const map: Record<string, Record<string, number>> = {};

    for (const key of pairs) {
      const [y, mo] = key.split('-').map(Number);
      const [txs, entries] = await Promise.all([
        this.transactionService.getByMonth({ year: y, month: mo }),
        this.entryService.getByMonth({ year: y, month: mo }).catch(() => [] as any[]),
      ]);

      map[key] = {};
      for (const t of [...(txs ?? []), ...(entries ?? [])]) {
        if (t.categoryId) map[key][t.categoryId] = (map[key][t.categoryId] ?? 0) + (t.amount ?? 0);
        if (t.personId)   map[key][t.personId]   = (map[key][t.personId]   ?? 0) + (t.amount ?? 0);
      }
    }

    this.spentMap.set(map);
  }

  // ── form helpers ─────────────────────────────────────────────────────────
  openAdd(): void {
    this.editingId.set(null);
    this.formName.set('');
    this.formType.set('category');
    this.formMode.set('monthly');
    this.formCategoryId.set('');
    this.formPersonId.set('');
    const now = new Date();
    this.formStartYear.set(now.getFullYear());
    this.formStartMonth.set(now.getMonth() + 1);
    this.formEndYear.set(now.getFullYear());
    this.formEndMonth.set(now.getMonth() + 1);
    this.formDefaultLimit.set(null);
    this.saveAttempted.set(false);
    this.showForm.set(true);
  }

  openEdit(card: GoalCard): void {
    const g = card.goal;
    const sorted = (g.months ?? []).slice().sort((a, b) => a.year !== b.year ? a.year - b.year : a.month - b.month);
    const first = sorted[0];
    const last  = sorted[sorted.length - 1];

    this.editingId.set(g.id);
    this.formName.set(g.name);
    this.formType.set(g.type);
    this.formMode.set(g.mode);
    this.formCategoryId.set(g.categoryId ?? '');
    this.formPersonId.set(g.personId ?? '');
    this.formStartYear.set(first?.year ?? new Date().getFullYear());
    this.formStartMonth.set(first?.month ?? 1);
    this.formEndYear.set(last?.year ?? new Date().getFullYear());
    this.formEndMonth.set(last?.month ?? 12);
    this.formDefaultLimit.set(first?.amount ?? null);
    this.saveAttempted.set(false);
    this.showForm.set(true);
  }

  closeForm(): void { this.showForm.set(false); this.editingId.set(null); }

  get isFormValid(): boolean {
    return !!this.formName().trim()
      && (this.formType() === 'category' ? !!this.formCategoryId() : !!this.formPersonId())
      && (this.formDefaultLimit() ?? 0) > 0;
  }

  private buildMonthRange(): { year: number; month: number; amount: number }[] {
    const months: { year: number; month: number; amount: number }[] = [];
    let y = this.formStartYear(), m = this.formStartMonth();
    const endY = this.formEndYear(), endM = this.formEndMonth();
    const amount = this.formDefaultLimit()!;

    while (y < endY || (y === endY && m <= endM)) {
      months.push({ year: y, month: m, amount });
      m++;
      if (m > 12) { m = 1; y++; }
    }
    return months;
  }

  async saveGoal(): Promise<void> {
    this.saveAttempted.set(true);
    if (!this.isFormValid) return;

    this.saving.set(true);
    try {
      const id = this.editingId();
      let goalId: string;

      if (id) {
        await this.goalService.update(id, {
          name: this.formName().trim(),
          type: this.formType(),
          mode: this.formMode(),
          categoryId: this.formType() === 'category' ? this.formCategoryId() : null,
          personId:   this.formType() === 'person'   ? this.formPersonId()   : null,
        });
        goalId = id;
      } else {
        const created = await this.goalService.create({
          name:       this.formName().trim(),
          type:       this.formType(),
          mode:       this.formMode(),
          categoryId: this.formCategoryId() || undefined,
          personId:   this.formPersonId()   || undefined,
        });
        goalId = created.id;
      }

      await this.goalService.upsertMonthsBulk(goalId, this.buildMonthRange());
      this.toast.success(id ? 'Meta atualizada!' : 'Meta criada!');
      this.closeForm();
      this.load();
    } catch (err) {
      this.logger.error('Failed to save goal', err);
      this.toast.error('Erro ao salvar meta.');
    } finally {
      this.saving.set(false);
    }
  }

  cellForNav(card: GoalCard): MonthCell | null {
    return card.cells.find(c => c.year === this.navYear() && c.month === this.navMonth()) ?? null;
  }

  // ── delete ────────────────────────────────────────────────────────────────
  requestDelete(id: string): void { this.deletingId.set(id); }
  cancelDelete(): void { this.deletingId.set(null); }

  async confirmDelete(): Promise<void> {
    const id = this.deletingId();
    if (!id) return;
    try {
      await this.goalService.delete(id);
      this.goals.update(list => list.filter(g => g.id !== id));
      this.deletingId.set(null);
      this.toast.success('Meta excluída.');
    } catch (err) {
      this.logger.error('Failed to delete goal', err);
      this.toast.error('Erro ao excluir meta.');
      this.deletingId.set(null);
    }
  }

  // ── utilities ────────────────────────────────────────────────────────────
  toggleExpand(id: string): void {
    this.expandedGoalId.update(curr => curr === id ? null : id);
  }

  progressColor(p: number, exceeded: boolean): string {
    if (exceeded) return '#ef4444';
    if (p >= 80)  return '#f59e0b';
    return '#6366f1';
  }

  trackByGoalId(_: number, card: GoalCard): string { return card.goal.id; }
}
