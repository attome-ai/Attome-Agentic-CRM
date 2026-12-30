import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type JourneyPublishResult, JourneyService, type NodeWaiting, type VersionMode } from './journey.service';

const WAYS: readonly VersionMode[] = ['finish_on_old', 'move_matching'];

/**
 * Publishing another version of a journey while people are in it: who waits
 * at which step, and whether they finish the version they started or go on in
 * the new one from the same step.
 */
@Component({
  selector: 'xrm-version-move-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" wide testId="publish-journey" [heading]="'journeyEditor.publishTitle' | translate" [lead]="'journeyEditor.publishLead' | translate" (closed)="closed.emit()">
      @if (waiting.value(); as rows) {
        <div class="field-stack">
          @if (rows.length) {
            <base-data-table testId="journey-waiting" rowKey="node_id" [label]="'journeyEditor.waitingNow' | translate" [columns]="columns()" [rows]="rows" />
          } @else { <p class="muted" data-testid="journey-nobody">{{ 'journeyEditor.nobodyWaiting' | translate }}</p> }
          <fieldset class="choice-cards">
            <legend>{{ 'journeyEditor.inIt' | translate }}</legend>
            @for (way of ways; track way) {
              <label><input type="radio" name="journey-version" [value]="way" [checked]="mode() === way" (change)="mode.set(way)" />
                <strong>{{ 'journeyEditor.way.' + way | translate }}</strong>
                <small class="muted">{{ 'journeyEditor.wayHint.' + way | translate: { count: movable(), n: format.number(movable()) } }}</small></label>
            }
          </fieldset>
          <base-outcome [work]="work" />
        </div>
      } @else if (waiting.error(); as error) {
        <base-message kind="error" [text]="error" (retry)="turn.set(turn() + 1)" />
      } @else { <base-message kind="loading" /> }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="button" class="btn-primary" data-testid="journey-publish" [disabled]="!waiting.value() || work.busy()" (click)="publish()">{{ 'canvas.publish' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class VersionMoveDialogComponent {
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  private readonly journeys = inject(JourneyService);

  /** The journey's record. */
  readonly journeyId = input.required<string>();
  /** The draft to publish. */
  readonly versionId = input.required<string>();
  /** The name of every step of the draft. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  readonly published = output<JourneyPublishResult>();
  readonly closed = output<void>();

  protected readonly ways = WAYS;
  protected readonly mode = signal<VersionMode>('finish_on_old');
  protected readonly work = pageWork();
  protected readonly turn = signal(0);
  protected readonly waiting = answerTo(
    () => ({ journey: this.journeyId(), version: this.versionId(), turn: this.turn() }),
    ({ journey, version }) => this.journeys.preview(journey, version),
  );
  /** How many people could go on in the new version. */
  protected readonly movable = computed(() => (this.waiting.value() ?? []).reduce((sum, row) => sum + row.movable_count, 0));
  protected readonly columns = computed<DataColumn<NodeWaiting>[]>(() => {
    const words = (key: string, params?: Record<string, string>) => this.lang.translate(`journeyEditor.${key}`, params);
    return [
      { key: 'node_id', label: words('step'), value: row => this.names().get(row.node_id) ?? words('goneStep') },
      { key: 'waiting_count', label: words('waiting'), kind: 'number' },
      { key: 'movable_count', label: words('canMove'), kind: 'number', written: row => (row.exists_in_new ? this.format.number(row.movable_count) : words('notInNew')) },
    ];
  });

  protected async publish(): Promise<void> {
    const done = await this.work.run(this.journeys.publish(this.journeyId(), this.versionId(), this.mode()), '');
    if (done) this.published.emit(done.answer);
  }
}
