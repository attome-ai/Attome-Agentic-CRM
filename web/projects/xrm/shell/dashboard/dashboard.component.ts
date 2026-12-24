import { ChangeDetectionStrategy, Component, TemplateRef, Type, computed, inject, signal, viewChild } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { DashboardEmbedComponent } from '@attome/xrm/dashboard/embed';
import { AppContextService } from '@attome/xrm/core/admin/data';
import { HomeStartComponent } from './home-start/home-start.component';

/**
 * The home page (`/xrm/dashboard`) — resolves the caller's currently
 * selected app (`AppContextService`, driven by `AppSwitcherComponent`) and
 * embeds that app's own `default_dashboard_ref` when one is set; falls back
 * to the platform-wide `general` tag when it isn't (no app selected, or the
 * selected app has no default configured) — R-10, replacing the previous
 * unconditional `tags: ['general']`.
 */
@Component({
  selector:   'attome-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [HomeStartComponent, MessageComponent, NgComponentOutlet, TranslatePipe],
  templateUrl: './dashboard.component.html',
  styles: ':host { display: block; }',
})
export class DashboardComponent {
  private readonly appContext = inject(AppContextService);

  readonly embedComponent = signal<Type<DashboardEmbedComponent> | null>(null);

  /** R-20 — set when the lazy `import('@attome/xrm/dashboard/embed')` rejects (deploy skew, offline, a
   * failed chunk load). Without it the template's `@else` spinner never resolved. Holds an i18n
   * key, translated in the template. */
  readonly loadError = signal<string | null>(null);

  readonly embedInputs = computed(() => {
    const ref = this.appContext.selectedApp()?.default_dashboard_ref;
    return ref
      ? { dashboardId: ref, embedded: false }
      : { tags: ['general'], embedded: false };
  });

  private readonly start = viewChild<TemplateRef<unknown>>('start');

  /** `embedInputs`, and the page to show where there is no home dashboard yet. */
  readonly outletInputs = computed(() => ({ ...this.embedInputs(), emptyTemplate: this.start() ?? null }));

  constructor() {
    import('@attome/xrm/dashboard/embed')
      .then(m => this.embedComponent.set(m.DashboardEmbedComponent))
      .catch(() => this.loadError.set('dashboard.shell.loadFailed'));
  }
}
