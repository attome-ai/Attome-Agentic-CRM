import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork, newId } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';

import { ACTIVITY, Activities, type MadeCall, PLANS, type Plan, USUAL_MINUTES, VIDEO_SERVICES, type VideoService, activityIcon } from './activities';

const BLANK = { subject: '', at: '', video: '', minutes: '', direction: 'outbound', outcome: '', notes: '', next: '', nextDue: '' };

/** Plans a task, a call or a meeting on a record, or writes down a call that was made. */
@Component({
  selector: 'xrm-activity-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, TranslatePipe],
  template: `
    <form class="card field-stack" data-testid="activity-form" (submit)="$event.preventDefault(); save()">
      <h3>{{ (made() ? 'activitiesPanel.logCall' : 'activitiesPanel.plan') | translate }}</h3>
      @if (!made()) {
        <div class="seg" role="group" [attr.aria-label]="'activitiesPanel.kind' | translate">
          @for (one of plans; track one) {
            <button type="button" [attr.data-kind]="one" [attr.aria-pressed]="one === kind()" (click)="kind.set(one)">
              <i [class]="icon(one)" aria-hidden="true"></i>{{ names.choice(type, 'activity_type', one) }}
            </button>
          }
        </div>
      }
      <label class="field"><span>{{ 'activitiesPanel.about.' + (made() ? 'made' : kind()) | translate }}</span>
        <input type="text" dir="auto" maxlength="250" data-subject [required]="!made()" [value]="draft().subject" (input)="put('subject', $event)" /></label>
      <div class="fields">
        <label class="field"><span>{{ (made() ? 'activitiesPanel.at' : meeting() ? 'activitiesPanel.starts' : 'activitiesPanel.due') | translate }}</span>
          <input type="datetime-local" data-at [required]="meeting()" [value]="draft().at" (input)="put('at', $event)" /></label>
        @if (made()) {
          <label class="field"><span>{{ 'activitiesPanel.direction' | translate }}</span>
            <select data-direction (change)="put('direction', $event)">
              <option value="outbound" [selected]="draft().direction === 'outbound'">{{ 'activitiesPanel.outbound' | translate }}</option>
              <option value="inbound" [selected]="draft().direction === 'inbound'">{{ 'activitiesPanel.inbound' | translate }}</option>
            </select></label>
          @if (outcomes(); as all) {
            <label class="field"><span>{{ 'activitiesPanel.outcome' | translate }}</span>
              <select data-outcome (change)="put('outcome', $event)">
                <option value="" [selected]="!draft().outcome">{{ 'activitiesPanel.notSaid' | translate }}</option>
                @for (one of all; track one) { <option [value]="one" [selected]="one === draft().outcome">{{ names.choice(type, 'outcome', one) }}</option> }
              </select></label>
          }
        }
        @if (made() || meeting()) {
          <label class="field"><span>{{ 'activitiesPanel.minutes' | translate }}</span>
            <input type="number" min="1" max="1440" inputmode="numeric" data-minutes [placeholder]="meeting() ? usual : ''" [value]="draft().minutes" (input)="put('minutes', $event)" /></label>
        }
        @if (meeting()) {
          <label class="field"><span>{{ 'activitiesPanel.video' | translate }}</span>
            <select data-video (change)="put('video', $event)">
              <option value="" [selected]="!draft().video">{{ 'activitiesPanel.noVideo' | translate }}</option>
              @for (one of services; track one) { <option [value]="one" [selected]="one === draft().video">{{ 'activitiesPanel.services.' + one | translate }}</option> }
            </select></label>
        }
      </div>
      @if (made()) {
        <label class="field"><span>{{ 'activitiesPanel.notes' | translate }}</span>
          <textarea rows="3" dir="auto" data-notes [value]="draft().notes" (input)="put('notes', $event)"></textarea></label>
        <div class="fields">
          <label class="field"><span>{{ 'activitiesPanel.next' | translate }}</span>
            <input type="text" dir="auto" maxlength="250" data-next [value]="draft().next" (input)="put('next', $event)" />
            <span class="hint">{{ 'activitiesPanel.nextHint' | translate }}</span></label>
          @if (draft().next.trim()) {
            <label class="field"><span>{{ 'activitiesPanel.due' | translate }}</span>
              <input type="datetime-local" data-next-due [value]="draft().nextDue" (input)="put('nextDue', $event)" /></label>
          }
        </div>
      }
      <base-outcome [work]="work" />
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'activitiesPanel.save' | translate }}</button>
        <button type="button" class="btn" data-cancel (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
      </div>
    </form>
  `,
  styles: ':host { display: block; } h3 { margin: 0; } .seg { justify-self: start; } .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: .75rem 1rem; }',
})
export class ActivityFormComponent {
  private readonly activities = inject(Activities);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  protected readonly names = inject(FieldNames);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  /** A call that was made; else something still to be done. */
  readonly made = input(false);
  /** It is written down, in words. */
  readonly saved = output<string>();
  readonly closed = output();

  protected readonly type = ACTIVITY;
  protected readonly plans = PLANS;
  protected readonly services = VIDEO_SERVICES;
  protected readonly usual = String(USUAL_MINUTES);
  protected readonly icon = activityIcon;
  protected readonly work = pageWork();

  protected readonly kind = signal<Plan>('task');
  protected readonly draft = signal({ ...BLANK });
  protected readonly meeting = computed(() => !this.made() && this.kind() === 'meeting');
  /** How a call can end, where the record type knows about it. */
  protected readonly outcomes = computed(() => this.names.choices(ACTIVITY, 'outcome'));
  protected readonly ready = computed(() => this.made() || (!!this.draft().subject.trim() && (!this.meeting() || !!this.draft().at)));

  /** Marks this saving and any second try of it, and says when it was; another one as soon as anything in the form changes. */
  private readonly attempt = computed(() => {
    this.draft();
    this.kind();
    return { key: newId(), now: new Date().toISOString() };
  });

  constructor() {
    inject(UnsavedWork).watch(() => (['subject', 'notes', 'next'] as const).some(name => this.draft()[name].trim()));
  }

  protected put(name: keyof typeof BLANK, { target }: Event): void {
    this.draft.update(draft => ({ ...draft, [name]: (target as HTMLInputElement).value }));
  }

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const about = { entity: this.entity(), id: this.recordId() };
    const { subject, at, video, minutes, direction, outcome, notes, next, nextDue } = this.draft();
    const moment = this.format.fromInput(at);
    const { key, now } = this.attempt();
    const what = this.made()
      ? this.activities.logCall(about, {
        subject: subject.trim() || this.names.choice(ACTIVITY, 'activity_type', 'phone_call'), at: moment ?? now,
        direction: direction as MadeCall['direction'], minutes: Number(minutes) || null, outcome, notes: notes.trim(), next: next.trim(), nextDue: this.format.fromInput(nextDue), key,
      })
      : this.activities.plan(about, {
        kind: this.kind(), subject: subject.trim(), due: moment, key,
        ...(this.meeting() && { minutes: Number(minutes) || USUAL_MINUTES, video: (video || null) as VideoService | null }),
      });
    if (!await this.work.run(what)) return;
    this.draft.set({ ...BLANK });
    this.saved.emit(this.lang.translate(this.made() ? 'activitiesPanel.logged' : 'activitiesPanel.planned'));
  }
}
