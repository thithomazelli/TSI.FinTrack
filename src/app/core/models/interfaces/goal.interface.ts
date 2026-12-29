export interface Goal {
  id: string;
  ownerId: string;
  name: string;
  type: 'category' | 'person';
  mode: 'monthly' | 'period';
  categoryId: string | null;
  personId: string | null;
  createdAt: string;
  updatedAt: string;
  months?: GoalMonth[];
}

export interface GoalMonth {
  id: string;
  goalId: string;
  year: number;
  month: number;
  amount: number;
}

export interface GoalMonthProgress {
  goal: Goal;
  month: GoalMonth;
  spent: number;
  remaining: number;
  progress: number; // 0–100
  exceeded: boolean;
}
