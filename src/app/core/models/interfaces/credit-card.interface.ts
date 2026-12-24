export interface CreditCard {
  id: string;
  ownerId: string;
  name: string;
  lastFourDigits: string;
  creditLimit: number;
  closingDay: number;
  dueDay: number;
  isArchived: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  pluggyItemId: string | null;
  pluggyAccountId: string | null;
  pluggySyncSince: string | null;
  pluggyLastSyncAt: string | null;
}
