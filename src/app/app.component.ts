import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AuthService } from './core/auth/auth.service';
import { ThemeService } from './core/services/theme.service';
import { SidebarComponent } from './layout/sidebar/sidebar.component';
import { HeaderComponent } from './layout/header/header.component';
import { ToastComponent } from './shared/components/toast/toast.component';
import { trigger, transition, style, animate, query, group } from '@angular/animations';

export const routeAnimations = trigger('routeAnimations', [
  transition('* <=> *', [
    query(':enter', [
      style({ opacity: 0, transform: 'translateY(14px)' }),
    ], { optional: true }),
    group([
      query(':leave', [
        animate('180ms cubic-bezier(0.4, 0, 1, 1)',
          style({ opacity: 0, transform: 'translateY(-8px)' }))
      ], { optional: true }),
      query(':enter', [
        animate('300ms 80ms cubic-bezier(0.0, 0, 0.2, 1)',
          style({ opacity: 1, transform: 'translateY(0)' }))
      ], { optional: true }),
    ]),
  ])
]);

@Component({
    selector: 'app-root',
    imports: [RouterOutlet, SidebarComponent, HeaderComponent, ToastComponent],
    templateUrl: './app.component.html',
    styleUrl: './app.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
    animations: [routeAnimations],
})
export class AppComponent {
  private readonly authService = inject(AuthService);
  readonly _theme = inject(ThemeService);
  readonly session = this.authService.session;
  readonly menuOpen = signal(false);

  getRouteAnimationData(outlet: RouterOutlet) {
    return outlet?.activatedRouteData?.['animation'] ?? outlet?.activatedRoute?.snapshot?.url?.[0]?.path ?? '';
  }
}
