import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LangService, SdkService, TranslatePipe } from '@attome/base';

/** One colleague viewing the same record. */
export interface Viewer {
  user_id: string;
  name:    string;
}

/** How often this record is said to be open here. */
const BEAT_MS = 30_000;

/**
 * G5-T3: the colleagues who have the same record open now, so two people do
 * not answer the same customer. Nothing while nobody else does. Says every 30
 * seconds that the record is open here (`POST /api/v1/service/viewing`).
 */
@Component({
  selector: 'xrm-record-viewers',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-live': 'polite' },
  template: `
    @if (names(); as others) {
      <p class="notice" data-tone="info" data-testid="record-viewers">
        <i class="las la-eye" aria-hidden="true"></i>{{ 'servicePresence.alsoViewing' | translate: { names: others, count: viewers().length } }}
      </p>
    }
  `,
  styles: ':host { display: contents; }',
})
export class RecordViewersComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();

  readonly viewers = signal<Viewer[]>([]);
  protected readonly names = computed(() =>
    new Intl.ListFormat(this.lang.intlLocale(), { type: 'conjunction' }).format(this.viewers().map(viewer => viewer.name)));

  constructor() {
    // Another record restarts the beat.
    effect(onCleanup => {
      const body = { entity: this.entity(), record_id: this.recordId() };
      this.viewers.set([]);
      this.beat(body);
      const timer = setInterval(() => this.beat(body), BEAT_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  private beat(body: { entity: string; record_id: string }): void {
    this.sdk.post<{ viewers?: Viewer[] }>('/api/v1/service/viewing', { body }).subscribe({
      next: ({ viewers }) => { if (body.record_id === this.recordId()) this.viewers.set(viewers ?? []); },
      // Who else is here is a courtesy: on failure, show nobody.
      error: () => this.viewers.set([]),
    });
  }
}
