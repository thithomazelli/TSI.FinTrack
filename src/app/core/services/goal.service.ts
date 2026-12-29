import { Injectable, inject } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { LoggingService } from './logging.service';
import { AuthService } from '../auth/auth.service';
import { Goal, GoalMonth } from '../models/interfaces/goal.interface';

@Injectable({ providedIn: 'root' })
export class GoalService {
  private readonly supabase = inject(SupabaseService);
  private readonly logger = inject(LoggingService);
  private readonly auth = inject(AuthService);

  private get ownerId(): string { return this.auth.currentUser!.id; }

  async getAll(): Promise<Goal[]> {
    const { data, error } = await this.supabase.client
      .from('goals')
      .select('*, months:goal_months(*)')
      .eq('owner_id', this.ownerId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(this.mapGoal);
  }

  async getByMonth(year: number, month: number): Promise<Goal[]> {
    const { data, error } = await this.supabase.client
      .from('goals')
      .select('*, months:goal_months!inner(*)')
      .eq('owner_id', this.ownerId)
      .eq('goal_months.year', year)
      .eq('goal_months.month', month);
    if (error) throw error;
    return (data ?? []).map(this.mapGoal);
  }

  async create(payload: { name: string; type: 'category' | 'person'; mode: 'monthly' | 'period'; categoryId?: string; personId?: string }): Promise<Goal> {
    this.logger.info('Creating goal', payload.name);
    const { data, error } = await this.supabase.client
      .from('goals')
      .insert({
        owner_id: this.ownerId,
        name: payload.name,
        type: payload.type,
        mode: payload.mode,
        category_id: payload.categoryId ?? null,
        person_id: payload.personId ?? null,
      })
      .select()
      .single();
    if (error) throw error;
    return this.mapGoal(data);
  }

  async update(id: string, payload: Partial<{ name: string; type: string; mode: string; categoryId: string | null; personId: string | null }>): Promise<void> {
    const { error } = await this.supabase.client
      .from('goals')
      .update({
        ...(payload.name !== undefined && { name: payload.name }),
        ...(payload.type !== undefined && { type: payload.type }),
        ...(payload.mode !== undefined && { mode: payload.mode }),
        ...(payload.categoryId !== undefined && { category_id: payload.categoryId }),
        ...(payload.personId !== undefined && { person_id: payload.personId }),
      })
      .eq('id', id)
      .eq('owner_id', this.ownerId);
    if (error) throw error;
  }

  async delete(id: string): Promise<void> {
    const { error } = await this.supabase.client
      .from('goals')
      .delete()
      .eq('id', id)
      .eq('owner_id', this.ownerId);
    if (error) throw error;
  }

  // ── goal_months ──────────────────────────────────────────────────────────

  async upsertMonth(goalId: string, year: number, month: number, amount: number): Promise<GoalMonth> {
    const { data, error } = await this.supabase.client
      .from('goal_months')
      .upsert({ goal_id: goalId, year, month, amount }, { onConflict: 'goal_id,year,month' })
      .select()
      .single();
    if (error) throw error;
    return this.mapMonth(data);
  }

  async upsertMonthsBulk(goalId: string, months: { year: number; month: number; amount: number }[]): Promise<void> {
    const rows = months.map(m => ({ goal_id: goalId, year: m.year, month: m.month, amount: m.amount }));
    const { error } = await this.supabase.client
      .from('goal_months')
      .upsert(rows, { onConflict: 'goal_id,year,month' });
    if (error) throw error;
  }

  async deleteMonth(id: string): Promise<void> {
    const { error } = await this.supabase.client
      .from('goal_months')
      .delete()
      .eq('id', id);
    if (error) throw error;
  }

  // ── mappers ──────────────────────────────────────────────────────────────

  private mapGoal(raw: any): Goal {
    return {
      id: raw.id,
      ownerId: raw.owner_id,
      name: raw.name,
      type: raw.type,
      mode: raw.mode ?? 'monthly',
      categoryId: raw.category_id ?? null,
      personId: raw.person_id ?? null,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
      months: (raw.months ?? []).map((m: any) => ({
        id: m.id,
        goalId: m.goal_id,
        year: m.year,
        month: m.month,
        amount: Number(m.amount),
      })),
    };
  }

  private mapMonth(raw: any): GoalMonth {
    return { id: raw.id, goalId: raw.goal_id, year: raw.year, month: raw.month, amount: Number(raw.amount) };
  }
}
