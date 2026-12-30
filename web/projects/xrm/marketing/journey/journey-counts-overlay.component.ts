import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { catchError, exhaustMap, of, timer } from 'rxjs';

import { type JourneyCounts, type JourneyNodeCount, JourneyService } from './journey.service';

/** A step as the drawing places it. */
export interface OverlayNode {
  readonly id: string;
  readonly ports?: { readonly x?: number; readonly y?: number } | null;
}

/** How often the counts are read again. */
export const COUNTS_POLL_MS = 10_000;

/** How far above its step a count stands. */
const ABOVE = 26;
/** What is counted at a step; the last two only where there are any. */
const COUNTED = [
  { key: 'entered', icon: 'las la-sign-in-alt', always: true },
  { key: 'waiting', icon: 'las la-hourglass-half', always: true },
  { key: 'blocked', icon: 'las la-ban', always: false },
  { key: 'exited', icon: 'las la-sign-out-alt', always: false },
] as const;

/** The counts of `version`, else of the newest version with any. Pure. */
export function countsFor(counts: JourneyCounts | null, version: string | null): Map<string, JourneyNodeCount> {
  const nodes = counts?.nodes ?? [];
  const own = nodes.filter(n => n.definition_version_id === version);
  const latest = nodes.at(-1)?.definition_version_id;
  const chosen = own.length > 0 ? own : nodes.filter(n => n.definition_version_id === latest);
  return new Map(chosen.map(n => [n.node_id, n]));
}

/**
 * How many people came to each step of a journey, wait there, were held back
 * and left, above the steps of its drawing and read again every ten seconds.
 * It lies in the drawing's own measures, so it moves with it.
 */
@Component({
  selector: 'xrm-journey-counts-overlay',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @for (one of placed(); track one.id) {
      <p class="count" data-testid="journey-count" [attr.data-step]="one.id" [title]="one.words" [style.inset-inline-start.px]="one.x" [style.inset-block-start.px]="one.y">
        <span class="sr-only">{{ one.words }}</span>
        @for (part of one.parts; track part.key) { <span aria-hidden="true" [attr.data-count]="part.key"><i [class]="part.icon"></i> {{ part.n }}</span> }
      </p>
    }
    @if (failed()) { <p class="notice" data-tone="warning" role="status">{{ 'journeyEditor.countsFailed' | translate }}</p> }
  `,
  styles: `
    :host { position: absolute; inset: 0; pointer-events: none; }
    p { position: absolute; margin: 0; }
    .count { display: flex; gap: .5rem; padding: .0625rem .5rem; border: 1px solid var(--color-border); border-radius: 999px; background: var(--color-bg-alt); color: var(--color-text-secondary); font-size: var(--text-note); line-height: 1.125rem; white-space: nowrap; pointer-events: auto; }
    .count [data-count='waiting'] { color: var(--color-accent); }
    .count [data-count='blocked'] { color: var(--color-warning); }
    .notice { inset-block-start: .5rem; inset-inline-start: .5rem; }
  `,
})
export class JourneyCountsOverlayComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly journeys = inject(JourneyService);

  /** The journey's record. */
  readonly journeyId = input.required<string>();
  /** The version that is drawn. */
  readonly versionId = input<string | null>(null);
  /** The steps, with their places. */
  readonly nodes = input<readonly OverlayNode[]>([]);

  private readonly counts = signal<JourneyCounts | null>(null);
  protected readonly failed = signal(false);

  protected readonly placed = computed(() => {
    const counted = countsFor(this.counts(), this.versionId());
    return this.nodes().flatMap(({ id, ports }) => {
      const count = counted.get(id);
      if (!count) return [];
      const parts = COUNTED.filter(one => one.always || count[one.key] > 0).map(({ key, icon }) => ({ key, icon, n: this.format.number(count[key]) }));
      return [{ id, parts, x: ports?.x ?? 0, y: Math.max(0, (ports?.y ?? 0) - ABOVE), words: this.format.list(parts.map(({ key, n }) => this.lang.translate(`journeyEditor.counts.${key}`, { n }))) }];
    });
  });

  constructor() {
    effect(onCleanup => {
      const journey = this.journeyId();
      const reading = timer(0, COUNTS_POLL_MS).pipe(exhaustMap(() => this.journeys.counts(journey).pipe(catchError(() => of(null))))).subscribe(counts => {
        this.failed.set(!counts);
        if (counts) this.counts.set(counts);
      });
      onCleanup(() => reading.unsubscribe());
    });
  }
}
