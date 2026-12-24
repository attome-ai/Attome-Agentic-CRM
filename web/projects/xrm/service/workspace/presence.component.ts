import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';

/** The person's presence on the service desk (`service.presence`). */
export type Presence = 'available' | 'busy' | 'away';

export const PRESENCES: readonly Presence[] = ['available', 'busy', 'away'];

interface MySetting {
  key:   string;
  value: unknown;
}

/** The presence a stored value means; anything unknown is available. Pure. */
export function toPresence(value: unknown): Presence {
  return value === 'busy' || value === 'away' ? value : 'available';
}

/**
 * G5-T3: whether I take new work: available, busy or away. Round-robin and
 * least-loaded queues give new work only to people who are available. It is
 * the person's own setting.
 */
@Component({
  selector: 'xrm-service-presence',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="presence-dot" [attr.data-presence]="presence()" aria-hidden="true"></span>
    <select data-testid="presence-select" [value]="presence()" [disabled]="saving()" [attr.aria-label]="'servicePresence.label' | translate"
            [attr.title]="'servicePresence.' + presence() + 'Hint' | translate" (change)="setPresence($any($event.target).value)">
      @for (p of presences; track p) { <option [value]="p" [selected]="p === presence()">{{ 'servicePresence.' + p | translate }}</option> }
    </select>
    @if (error(); as text) { <span class="field-error" role="alert">{{ text }}</span> }
  `,
  styles: `
    :host { display: inline-flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .presence-dot { flex: none; inline-size: .625rem; block-size: .625rem; border-radius: 50%; background: var(--color-success); }
    .presence-dot[data-presence='busy'] { background: var(--color-danger); }
    .presence-dot[data-presence='away'] { background: var(--color-warning); }
  `,
})
export class PresenceComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly presences = PRESENCES;
  readonly presence = signal<Presence>('available');
  readonly saving = signal(false);
  readonly error = signal('');

  ngOnInit(): void {
    this.sdk.get<{ items: MySetting[] }>('/api/v1/settings/me').subscribe({
      next: res => this.presence.set(toPresence(res.items.find(s => s.key === 'service.presence')?.value)),
      error: () => this.presence.set('available'),
    });
  }

  setPresence(value: string): void {
    const next = toPresence(value);
    const before = this.presence();
    this.presence.set(next);
    this.saving.set(true);
    this.error.set('');
    this.sdk.put('/api/v1/settings/me/service.presence', { body: { value: next } }).subscribe({
      next: () => this.saving.set(false),
      error: (e: ApiError) => {
        this.presence.set(before);
        this.saving.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
