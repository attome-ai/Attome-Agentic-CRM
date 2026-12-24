import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AgoPipe, ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';

/** `attome_service::oncall::pages::OnCallPage`. */
export interface OnCallPage {
  id: string;
  ticket_id: string;
  subject: string;
  paged_at: string;
  acknowledged_at?: string | null;
}

/**
 * H7-T2: the alerts that called me, the newest first; one nobody answered yet
 * has a button to say "I'm on it". The one a notification opened
 * (`/xrm/service/oncall?page=<id>`) is marked. Without an alert there is
 * nothing here.
 */
@Component({
  selector: 'xrm-oncall-pages',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, RouterLink, StatusComponent, TranslatePipe],
  template: `
    @if (error(); as message) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
    }
    @if (pages().length) {
      <section class="card" aria-labelledby="oncall-pages">
        <h2 id="oncall-pages">{{ 'oncallCalendar.pages.title' | translate }} @if (open(); as count) { <span class="count">{{ count }}</span> }</h2>
        <ul class="row-list" data-testid="op-list">
          @for (p of pages(); track p.id) {
            <li [attr.data-page]="p.id" [attr.aria-current]="p.id === focus() ? 'true' : null" [class.oncall-opened]="p.id === focus()">
              <div class="row-text">
                <a class="cell-link" dir="auto" [routerLink]="ticket" [queryParams]="{ id: p.ticket_id }">{{ p.subject }}</a>
                <span class="row-note">{{ p.paged_at | ago }}</span>
              </div>
              @if (p.acknowledged_at) {
                <base-status tone="good" [label]="'oncallCalendar.pages.acknowledged' | translate" />
              } @else {
                <base-status tone="danger" [label]="'oncallCalendar.pages.open' | translate" />
                <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="acknowledge(p)">{{ 'oncallCalendar.pages.acknowledge' | translate }}</button>
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    .row-list { margin: 0 -1rem -1rem; }
    .oncall-opened { background: var(--color-accent-soft); }
  `,
})
export class OncallPagesComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  /** The alert a notification opened, if any. */
  readonly focus = input<string | null>(null);

  readonly pages = signal<OnCallPage[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly open = computed(() => this.pages().filter(p => !p.acknowledged_at).length);
  protected readonly ticket = entityFormRoute('service_ticket');

  constructor() {
    this.sdk.get<{ items: OnCallPage[] }>('/api/v1/service/oncall/pages', { query: { page_size: '20' } }).subscribe({
      next: r => this.pages.set(r.items ?? []),
      error: (e: ApiError) => { if (e.status !== 404) this.error.set(this.lang.errorText(e)); },
    });
  }

  acknowledge(page: OnCallPage): void {
    this.busy.set(true);
    this.error.set('');
    this.sdk.post<OnCallPage>(`/api/v1/service/oncall/pages/${encodeURIComponent(page.id)}/acknowledge`, { body: {} }).subscribe({
      next: done => {
        this.busy.set(false);
        this.pages.update(ps => ps.map(p => (p.id === done.id ? done : p)));
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
