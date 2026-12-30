import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { guestGuard } from './core/guards/guest.guard';

export const routes: Routes = [
  {
    path: 'auth',
    canActivate: [guestGuard],
    children: [
      {
        path: 'login',
        loadComponent: () =>
          import('./features/auth/login/login.component').then(m => m.LoginComponent),
      },
    ],
  },
  {
    path: '',
    canActivate: [authGuard],
    children: [
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./features/dashboard/dashboard.component').then(m => m.DashboardComponent),
      },
      {
        path: 'movimentos',
        loadComponent: () =>
          import('./features/movimentos/movimentos.component').then(m => m.MovimentosComponent),
      },
      { path: 'entries', redirectTo: 'movimentos', pathMatch: 'full' },
      { path: 'transactions', redirectTo: 'movimentos', pathMatch: 'full' },
      {
        path: 'credit-cards',
        loadComponent: () =>
          import('./features/credit-cards/credit-cards.component').then(m => m.CreditCardsComponent),
      },
      {
        path: 'savings',
        loadComponent: () =>
          import('./features/savings/savings.component').then(m => m.SavingsComponent),
      },
      {
        path: 'goals',
        loadComponent: () =>
          import('./features/goals/goals.component').then(m => m.GoalsComponent),
      },
      {
        path: 'recurring',
        loadComponent: () =>
          import('./features/recurring/recurring.component').then(m => m.RecurringComponent),
      },
      {
        path: 'bills',
        loadComponent: () =>
          import('./features/bills/bills.component').then(m => m.BillsComponent),
      },
      {
        path: 'reports',
        loadComponent: () =>
          import('./features/reports/reports.component').then(m => m.ReportsComponent),
      },
      {
        path: 'open-finance',
        loadComponent: () =>
          import('./features/open-finance/open-finance.component').then(m => m.OpenFinanceComponent),
      },
      {
        path: 'import',
        loadComponent: () =>
          import('./features/import/import.component').then(m => m.ImportComponent),
      },
      {
        path: 'simulations',
        loadComponent: () =>
          import('./features/simulations/simulations.component').then(m => m.SimulationsComponent),
      },
      {
        path: 'installments',
        loadComponent: () =>
          import('./features/installments/installments.component').then(m => m.InstallmentsComponent),
      },
      {
        path: 'assign-pessoas',
        loadComponent: () =>
          import('./features/assign-pessoas/assign-pessoas.component').then(m => m.AssignPessoasComponent),
      },
      {
        path: 'notifications',
        loadComponent: () =>
          import('./features/notifications/notifications.component').then(m => m.NotificationsComponent),
      },
      {
        path: 'settings',
        loadComponent: () =>
          import('./features/settings/settings-shell.component').then(m => m.SettingsShellComponent),
        children: [
          { path: 'profile', loadComponent: () => import('./features/settings/profile/profile-settings.component').then(m => m.ProfileSettingsComponent) },
          { path: 'family', loadComponent: () => import('./features/settings/family/family-settings.component').then(m => m.FamilySettingsComponent) },
          { path: 'accounts', loadComponent: () => import('./features/settings/accounts/accounts-settings.component').then(m => m.AccountsSettingsComponent) },
          { path: 'credit-cards', loadComponent: () => import('./features/settings/credit-cards/credit-cards-settings.component').then(m => m.CreditCardsSettingsComponent) },
          { path: 'categories', loadComponent: () => import('./features/settings/categories/categories-settings.component').then(m => m.CategoriesSettingsComponent) },
          { path: 'domains', loadComponent: () => import('./features/settings/domains/domains-settings.component').then(m => m.DomainsSettingsComponent) },
          { path: 'people', loadComponent: () => import('./features/settings/people/people-settings.component').then(m => m.PeopleSettingsComponent) },
          { path: '', redirectTo: 'profile', pathMatch: 'full' },
        ],
      },
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
    ],
  },
  { path: '**', redirectTo: '/dashboard' },
];
