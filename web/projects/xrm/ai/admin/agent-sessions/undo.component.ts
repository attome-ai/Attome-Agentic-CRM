import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent, RecordNames, actionWords } from '@attome/xrm/core/shipped-names';
import { EMPTY, expand, last, map, switchMap, timer } from 'rxjs';

import { AdminAiService, type UndoRun, type UndoStep } from '../../services/admin-ai.service';

/** How each of the server's reasons begins (`undo.rs`), and its words here. */
export const NOT_UNDOABLE: readonly (readonly [string, string])[] = [
  ['the record is', 'gone'], ['the audit did not keep', 'notKept'], ['a hard delete', 'deleted'], ['the message was already sent', 'sent'], ['it reached a system outside', 'outside'],
];
const PUT_BACK = ['revert_fields', 'soft_delete', 'restore'];
const HOUR = 3_600_000;

/** Undoes what one session did, or, with `agent`, everything that agent did since a time. Shows what will happen before it does. */
@Component({
  selector: 'xrm-undo-session',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, OutcomeComponent, RecordNameComponent, TranslatePipe],
  template: `
    <base-modal wide testId="undo" [open]="true" [heading]="heading()" [lead]="agent() ? ('agentSessions.rollBack.lead' | translate) : ''" (closed)="closed.emit()">
      <div class="page-stack">
        <base-outcome [work]="work" />
        @if (run(); as now) {
          @if (going(now)) { <p role="status"><i class="las la-circle-notch spin" aria-hidden="true"></i> {{ 'agentSessions.undo.running' | translate }}</p> }
          @else { <p class="notice" [attr.data-tone]="count(now, 'failed') ? 'warning' : 'good'" role="status" data-ended>{{ 'agentSessions.undo.done' | translate: { back: written(now, 'restored'), left: written(now, 'skipped_changed'), failed: written(now, 'failed') } }}</p> }
        } @else {
          @if (agent()) {
            <label class="field since"><span>{{ 'agentSessions.rollBack.since' | translate }}</span><input type="datetime-local" required data-since [value]="since()" (change)="since.set($any($event.target).value)" /></label>
          }
          @if (plan.error(); as text) { <base-message kind="error" [text]="text" [canRetry]="false" /> }
          @else if (plan.value(); as all) {
            @if (agent()) { <p class="hint" data-sessions>{{ 'agentSessions.rollBack.count' | translate: { count: all.sessions, n: format.number(all.sessions) } }}</p> }
            @for (group of groups(); track group.key) {
              <section [attr.data-group]="group.key">
                <h3>{{ 'agentSessions.undo.' + group.key | translate }}</h3>
                <ul class="row-list">
                  @for (one of group.steps; track $index) {
                    <li><span class="row-text">
                      @if (one.action_id) { <strong>{{ words(one.action_id) }}</strong> } @else if (one.entity && one.record_id) { <strong><xrm-record-name link [entity]="one.entity" [id]="one.record_id" /></strong> }
                      <span class="row-note">{{ note(one) }}</span>
                    </span></li>
                  }
                </ul>
              </section>
            } @empty { <p class="muted" data-nothing>{{ 'agentSessions.undo.nothing' | translate }}</p> }
          } @else if (!agent() || since()) { <base-message kind="loading" [rows]="3" /> }
        }
      </div>
      <ng-container modalActions>
        @if (run()) { <button type="button" class="btn btn-primary" (click)="closed.emit()">{{ 'agentSessions.undo.close' | translate }}</button> }
        @else {
          <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
          <button type="button" class="btn btn-danger-fill" data-confirm [disabled]="work.busy() || !ready()" (click)="undo()">{{ (agent() ? 'agentSessions.rollBack.confirm' : 'agentSessions.undo.confirm') | translate }}</button>
        }
      </ng-container>
    </base-modal>
  `,
  styles: 'h3, p { margin: 0; } h3 { margin-block-end: .5rem; } .since { max-inline-size: 18rem; }',
})
export class UndoSessionComponent {
  private readonly service = inject(AdminAiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly gone = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);

  readonly session = input<string>();
  readonly agent = input<string>();
  readonly closed = output<void>();

  protected readonly words = actionWords;
  protected readonly work = pageWork();
  protected readonly run = signal<UndoRun | null>(null);
  /** From when on, for a whole agent: the last hour until another time is chosen. */
  protected readonly since = signal(this.format.toInput(new Date(Date.now() - HOUR).toISOString()));

  protected readonly heading = computed(() => {
    const agent = this.agent();
    return agent ? this.lang.translate('agentSessions.rollBack.title', { agent: this.names.record('ai_agent', agent) || this.lang.translate('aiWords.agentGone') }) : this.lang.translate('agentSessions.undo.title');
  });
  private readonly from = computed(() => this.format.fromInput(this.since()));
  protected readonly plan = answerTo(() => {
    const [session, agent, since] = [this.session(), this.agent(), this.from()];
    if (agent) return since ? { agent, since } : null;
    return session ? { session } : null;
  }, what => (what.agent === undefined
    ? this.service.undoPreview(what.session).pipe(map(page => ({ sessions: 1, steps: page.items })))
    : this.service.rollbackPreview(what.agent, what.since).pipe(map(found => ({ sessions: found.session_ids.length, steps: found.steps.items })))));

  /** What comes back, what a person has changed since, and what cannot be undone. */
  protected readonly groups = computed(() => {
    const steps = this.plan.value()?.steps ?? [];
    return [
      { key: 'back', steps: steps.filter(one => PUT_BACK.includes(one.step)) }, { key: 'left', steps: steps.filter(one => one.step === 'skip') }, { key: 'not', steps: steps.filter(one => one.step === 'not_undoable') },
    ].filter(group => group.steps.length);
  });
  /** An agent is stopped also when nothing can be undone; a session needs something to undo. */
  protected readonly ready = computed(() => {
    const plan = this.plan.value();
    return !!plan && !this.plan.loading() && (this.agent() ? plan.sessions > 0 : this.groups().some(group => group.key === 'back'));
  });

  protected note(step: UndoStep): string {
    const type = step.entity && !step.action_id ? this.types.label(step.entity) : '';
    const more = step.step === 'skip'
      ? this.format.list((step.changed_attributes ?? []).map(field => this.fields.of(step.entity ?? '', field)))
      : this.lang.translate(step.step === 'not_undoable' ? `agentSessions.undo.why.${NOT_UNDOABLE.find(([start]) => step.reason?.startsWith(start))?.[1] ?? 'other'}` : `agentSessions.undo.steps.${step.step}`);
    return [type, more].filter(Boolean).join(': ');
  }

  protected going(run: UndoRun): boolean { return run.status === 'planned' || run.status === 'running'; }
  protected count(run: UndoRun, outcome: string): number { return run.summary?.[outcome] ?? 0; }
  protected written(run: UndoRun, outcome: string): string { return this.format.number(this.count(run, outcome)); }

  /** Starts it and looks every two seconds until it has ended. */
  protected async undo(): Promise<void> {
    const [session, agent, since] = [this.session(), this.agent(), this.from()];
    const start = agent && since ? this.service.rollback(agent, since) : session ? this.service.startUndo(session) : null;
    const started = start && await this.work.run(start);
    if (!started) return;
    const look = () => this.service.undoRun(started.answer.undo_run_id).pipe(map(run => { this.run.set(run); return run; }));
    await this.work.run(look().pipe(expand(run => (this.going(run) ? timer(2_000).pipe(switchMap(look)) : EMPTY)), takeUntilDestroyed(this.gone), last(null, null)));
  }
}
