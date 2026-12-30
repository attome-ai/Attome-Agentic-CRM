import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, StatusComponent } from '@attome/base/ui';
import { AnyRecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { JourneyService, type PersonRun } from './journey.service';

/** Why somebody was held back at a step, and why their journey ended, as far as there are words for it. */
const HELD = new Set(['no_consent', 'suppressed', 'sunset', 'frequency_cap']);
const ENDED = new Set(['goal', 'exit_condition', 'removed']);

/** One person's way through a journey, step by step; the page shows it in the drawing (`shown`). */
@Component({
  selector: 'xrm-person-path',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnyRecordPickerComponent, MessageComponent, StatusComponent, TranslatePipe],
  host: { class: 'field-stack', 'data-testid': 'person-path' },
  template: `
    <div class="field"><label for="path-person">{{ 'journeyEditor.person' | translate }}</label>
      <xrm-any-record-picker [among]="people" [(value)]="person" inputId="path-person" testId="path-person" /></div>
    @if (person()) {
      @if (found.error(); as error) {
        <base-message kind="error" [text]="error" (retry)="turn.set(turn() + 1)" />
      } @else if (run(); as one) {
        @if (runs().length > 1) {
          <label class="field"><span>{{ 'journeyEditor.which' | translate }}</span>
            <select data-testid="path-run" (change)="chosen.set($any($event.target).value)">
              @for (other of runs(); track other.enrolment_id) { <option [value]="other.enrolment_id" [selected]="other === one">{{ format.moment(other.entered_at) }}</option> }
            </select></label>
        }
        <p class="muted" data-testid="path-end">{{ course(one) }}</p>
        <ol class="row-list" data-testid="path-steps">
          @for (step of steps(); track $index) {
            <li>
              <span class="row-text">
                <button type="button" class="btn-text" dir="auto" [attr.data-step]="step.id" (click)="picked.emit(step.id)">{{ step.name }}</button>
                @if (step.at) { <span class="row-note">{{ step.at }}</span> }
                @for (reason of step.held; track $index) { <span class="field-error" data-held>{{ reason }}</span> }
              </span>
              <base-status [state]="step.status" />
            </li>
          } @empty { <li class="muted">{{ 'journeyEditor.noSteps' | translate }}</li> }
        </ol>
      } @else if (found.loading()) {
        <base-message kind="loading" />
      } @else {
        <base-message kind="empty" [heading]="'journeyEditor.noRuns' | translate" />
      }
    }
  `,
})
export class PersonPathComponent {
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  private readonly journeys = inject(JourneyService);

  /** The journey's record. */
  readonly journeyId = input.required<string>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  /** The run that is shown, or null. */
  readonly shown = output<PersonRun | null>();
  readonly picked = output<string>();

  protected readonly people = ['contact', 'lead'] as const;
  protected readonly person = signal<RecordRef | null>(null);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => { const [person, turn] = [this.person(), this.turn()]; return person ? { journey: this.journeyId(), person: person.id, turn } : null; },
    ({ journey, person }) => this.journeys.path(journey, person),
  );
  /** Their runs, the newest one first. */
  protected readonly runs = computed(() => [...this.found.value() ?? []].reverse());
  protected readonly chosen = linkedSignal(() => this.runs()[0]?.enrolment_id ?? '');
  protected readonly run = computed(() => this.runs().find(one => one.enrolment_id === this.chosen()) ?? null);

  protected readonly steps = computed(() => (this.run()?.steps ?? []).map(({ node_id: id, status, started_at }) => ({
    id, status, name: this.names().get(id) ?? this.lang.translate('journeyEditor.goneStep'), at: started_at ? this.format.moment(started_at) : '',
    held: (this.run()?.blocks ?? []).filter(block => block.node_id === id).map(({ reason, at }) => this.lang.translate('journeyEditor.heldBack', {
      why: HELD.has(reason) ? this.lang.translate(`journeyEditor.held.${reason}`) : reason, when: this.format.moment(at),
    })),
  })));

  constructor() { effect(() => this.shown.emit(this.run())); }

  /** "In the journey since 1 November 2026, 08:00", or since when and how it ended. */
  protected course({ entered_at, ended_at, end_reason: why }: PersonRun): string {
    const from = this.format.moment(entered_at);
    if (!ended_at) return this.lang.translate('journeyEditor.since', { from });
    return this.lang.translate(`journeyEditor.ended.${why && ENDED.has(why) ? why : 'done'}`, { from, to: this.format.moment(ended_at) });
  }
}
