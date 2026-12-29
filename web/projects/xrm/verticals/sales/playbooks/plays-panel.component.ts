import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { SdkService, LangService, TranslatePipe } from '@attome/base';

/** `attome_sales::plays::SalesPlayStep`. */
export interface SalesPlayStep {
  id: string;
  title: string | null;
  guidance: string | null;
  step_order: number | null;
  due_after_days: number | null;
  activity_kind: string | null;
}

/** `attome_sales::plays::SalesPlay`. */
export interface SalesPlay {
  playbook_id: string;
  name: string | null;
  name_ar: string | null;
  steps: SalesPlayStep[];
}

/**
 * The plays panel on a deal (roadmap D26-T2): the playbooks whose condition
 * holds for this deal right now (the server evaluates each playbook's
 * `trigger_condition` against the deal as the user reads it, so a play for
 * the proposal stage shows while the deal is in proposal), each with its
 * steps in order. It stays hidden when no play applies or playbooks are not
 * installed (the route answers 404). Text comes from the catalogue, a
 * playbook's Arabic name is used in Arabic, and layout uses logical
 * properties only.
 */
@Component({
  selector: 'xrm-plays-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (plays().length) {
      <section class="card">
        <div class="section-header"><h2>{{ 'plays.title' | translate }}</h2></div>
        @for (play of plays(); track play.playbook_id) {
          <article [attr.data-play]="play.playbook_id">
            <h3 dir="auto">{{ name(play) }}</h3>
            @if (play.steps.length) {
              <ol [attr.aria-label]="'plays.steps' | translate">
                @for (step of play.steps; track step.id) {
                  <li [attr.data-step]="step.id">
                    <span class="step">
                      <strong dir="auto">{{ step.title }}</strong>
                      @if (step.activity_kind) { <span class="chip">{{ 'plays.activity.' + step.activity_kind | translate }}</span> }
                      @if (step.due_after_days !== null) { <span class="hint">{{ 'plays.dueAfter' | translate: { days: step.due_after_days } }}</span> }
                    </span>
                    @if (step.guidance) { <p class="guidance" dir="auto">{{ step.guidance }}</p> }
                  </li>
                }
              </ol>
            } @else {
              <p class="muted">{{ 'plays.noSteps' | translate }}</p>
            }
          </article>
        }
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    article + article { margin-block-start: 1rem; padding-block-start: 1rem; border-block-start: 1px solid var(--color-line); }
    h3 { margin: 0 0 .5rem; font-size: var(--text-body); font-weight: 600; }
    ol { display: grid; gap: .625rem; margin: 0; padding-inline-start: 1.25rem; }
    .step { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; }
    p { margin: 0; }
    .guidance { margin-block-start: .125rem; color: var(--color-text-secondary); white-space: pre-wrap; }
  `,
})
export class PlaysPanelComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly opportunityId = input<string | null>(null);
  /** The deal's stage, so the panel reloads when the stage changes. */
  readonly stage = input<string | null>(null);

  readonly plays = signal<SalesPlay[]>([]);

  constructor() {
    // Only the deal and its stage are tracked: loading writes the panel's
    // own signal, which must not re-run this effect.
    effect(() => {
      const id = this.opportunityId();
      this.stage();
      untracked(() => {
        this.plays.set([]);
        if (id) this.load(id);
      });
    });
  }

  /** The playbook's name in the reader's language. */
  name(play: SalesPlay): string {
    const arabic = this.lang.current() === 'ar' && play.name_ar ? play.name_ar : null;
    return arabic ?? play.name ?? '';
  }

  private load(id: string): void {
    // A 404 means playbooks are not installed: the panel stays hidden.
    this.sdk.get<{ items: SalesPlay[] }>(`/api/v1/sales/opportunities/${encodeURIComponent(id)}/plays`).subscribe({
      next: page => { if (this.opportunityId() === id) this.plays.set(page.items); },
      error: () => this.plays.set([]),
    });
  }
}
