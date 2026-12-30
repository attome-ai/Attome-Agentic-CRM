import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, OutcomeComponent, StatusComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { DiscardQuestion, FieldNames, entityFormRoute } from '@attome/xrm/core/entity/data';
import { ACTIVITY, Activities, type Activity, ActivityFormComponent, activityIcon, isOverdue, joinLink, over, toDo } from '@attome/xrm/core/entity/record-activity';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

/** A record's Activities tab: what is still to be done, by when and by whom, and what was done. */
@Component({
  selector: 'xrm-activities-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivityFormComponent, MessageComponent, MomentPipe, NgTemplateOutlet, OutcomeComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (access.hasPrivilege('activity.create')) {
      <div class="btn-row">
        <button type="button" class="btn btn-primary" data-testid="activities-plan" [attr.aria-expanded]="writing() === 'plan'" (click)="write('plan')"><i class="las la-plus" aria-hidden="true"></i>{{ 'activitiesPanel.plan' | translate }}</button>
        <button type="button" class="btn" data-testid="activities-log-call" [attr.aria-expanded]="writing() === 'call'" (click)="write('call')"><i class="las la-phone" aria-hidden="true"></i>{{ 'activitiesPanel.logCall' | translate }}</button>
      </div>
    }
    @switch (writing()) {
      @case ('plan') { <xrm-activity-form [entity]="entityName()" [recordId]="recordId()" (saved)="wrote($event)" (closed)="write(null)" /> }
      @case ('call') { <xrm-activity-form [made]="true" [entity]="entityName()" [recordId]="recordId()" (saved)="wrote($event)" (closed)="write(null)" /> }
    }
    <base-outcome [work]="work" />
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? '' : asked.error()" (retry)="again()" />
    } @else if (!all()) {
      <base-message kind="loading" [rows]="3" />
    } @else if (!all()!.rows.length) {
      <base-message kind="empty" icon="las la-tasks" data-testid="activities-empty" [heading]="'activitiesPanel.empty' | translate" [text]="'activitiesPanel.emptyText' | translate" />
    } @else {
      <section class="card" aria-labelledby="activities-to-do">
        <h3 id="activities-to-do">{{ 'activitiesPanel.toDo' | translate }}</h3>
        @if (open().length) {
          <ul class="row-list">
            @for (row of open(); track row.id) {
              <li data-testid="activity" [attr.data-id]="row.id">
                <ng-container [ngTemplateOutlet]="line" [ngTemplateOutletContext]="{ $implicit: row }" />
                @if (late(row)) { <span class="badge" data-tone="danger" data-overdue><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'activitiesPanel.overdue' | translate }}</span> }
                @if (join(row); as address) { <a class="btn btn-sm btn-primary" data-join target="_blank" rel="noopener noreferrer" [href]="address"><i class="las la-video" aria-hidden="true"></i>{{ 'activitiesPanel.join' | translate }}</a> }
                @if (access.hasPrivilege('activity.update')) { <button type="button" class="btn btn-sm" data-finish [disabled]="work.busy()" (click)="finish(row)"><i class="las la-check" aria-hidden="true"></i>{{ 'activitiesPanel.finish' | translate }}</button> }
              </li>
            }
          </ul>
        } @else { <p class="hint">{{ 'activitiesPanel.nothingOpen' | translate }}</p> }
      </section>
      @if (finished().length) {
        <details class="card" data-testid="activities-over" [open]="!open().length">
          <summary>{{ 'activitiesPanel.over' | translate: { n: format.number(finished().length) } }}</summary>
          <ul class="row-list">
            @for (row of finished(); track row.id) {
              <li data-testid="activity" [attr.data-id]="row.id">
                <ng-container [ngTemplateOutlet]="line" [ngTemplateOutletContext]="{ $implicit: row }" />
                <base-status [state]="row.status" />
              </li>
            }
          </ul>
        </details>
      }
      @if (all()!.total > all()!.rows.length) {
        <p class="hint">{{ 'activitiesPanel.newest' | translate: { shown: format.number(all()!.rows.length), total: format.number(all()!.total) } }}</p>
      }
    }
    <ng-template #line let-row>
      <span class="avatar" aria-hidden="true"><i [class]="icon(row.kind)"></i></span>
      <div class="row-text">
        <a class="cell-link" dir="auto" [routerLink]="form" [queryParams]="{ id: row.id }">{{ row.subject || ('activitiesPanel.noSubject' | translate) }}</a>
        <span class="row-note">
          {{ names.choice(type, 'activity_type', row.kind) }}
          @if (row.finished || row.due; as moment) { · <time [attr.datetime]="moment">{{ moment | moment }}</time> }
          @if (row.owner) { · <xrm-record-name [id]="row.owner" /> }
        </span>
      </div>
    </ng-template>
  `,
  styles: '.avatar > i { font-size: 1rem; } details > .row-list { margin: .75rem -1rem -1rem; border-block-start: 1px solid var(--color-line); }',
})
export class ActivitiesPanelComponent {
  private readonly activities = inject(Activities);
  private readonly lang = inject(LangService);
  private readonly question = inject(DiscardQuestion);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly access = inject(AccessService);
  protected readonly format = inject(LocalFormat);
  protected readonly names = inject(FieldNames);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  protected readonly type = ACTIVITY;
  protected readonly form = entityFormRoute(ACTIVITY);
  protected readonly icon = activityIcon;
  protected readonly late = (row: Activity) => isOverdue(row);
  protected readonly join = (row: Activity) => joinLink(row);

  private readonly turn = signal(0);
  protected readonly asked = answerTo(
    () => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }),
    ({ entity, id }) => this.activities.of({ entity, id }).pipe(map(found => ({ id, ...found }))),
  );
  /** What this record has; nothing while the answer is still another's. */
  protected readonly all = computed(() => {
    const answer = this.asked.value();
    return answer?.id === this.recordId() ? answer : null;
  });
  protected readonly open = computed(() => toDo(this.all()?.rows ?? []));
  protected readonly finished = computed(() => over(this.all()?.rows ?? []));

  /** What is being written; another record's page starts without. */
  protected readonly writing = linkedSignal<string, 'plan' | 'call' | null>({ source: () => this.recordId(), computation: () => null });
  protected readonly work = pageWork(() => this.again());

  constructor() {
    this.access.ready().subscribe();
  }

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  /** Opens a form, or puts it away when it is open; what is half-written goes only when its writer agrees. */
  protected write(what: 'plan' | 'call' | null): void {
    this.question.before(this.host, () => {
      this.work.clear();
      this.writing.update(now => (now === what ? null : what));
    });
  }

  protected wrote(said: string): void {
    this.writing.set(null);
    this.work.done.set(said);
    this.again();
  }

  protected finish(row: Activity): void {
    void this.work.run(this.activities.finish(row), this.lang.translate('activitiesPanel.finished', { subject: row.subject }));
  }
}
