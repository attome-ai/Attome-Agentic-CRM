import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';
import { HappeningComponent } from '../happening.component';
import { withoutEchoes } from '../happenings';
import { RecordTimelineService } from '../timeline/record-timeline.service';

/** Entries shown; a few more are asked for, as some say the same twice. */
const SHOWN = 5;

/** The last few things that happened to a record, for the side of its page. */
@Component({
  selector: 'xrm-record-latest',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HappeningComponent, MessageComponent, TranslatePipe],
  template: `
    <section class="card" data-testid="record-latest">
      <div class="section-header">
        <h2>{{ 'recordTimeline.latest' | translate }}</h2>
        @if (entries.value()?.length) { <button type="button" class="btn-text" (click)="all.emit()">{{ 'recordTimeline.seeAll' | translate }}</button> }
      </div>
      @if (entries.error(); as wrong) { <base-message kind="error" [text]="wrong" (retry)="turn.set(turn() + 1)" /> }
      @else if (entries.value(); as list) {
        <ul>
          @for (entry of list; track entry.kind + entry.source_id) { <li><xrm-happening sign="person" [entry]="entry" /></li> }
          @empty { <li class="muted">{{ 'recordTimeline.empty' | translate }}</li> }
        </ul>
      } @else { <base-message kind="loading" [rows]="3" /> }
    </section>
  `,
  styles: 'ul { display: grid; gap: .875rem; margin: 0; padding: 0; list-style: none; }',
})
export class RecordLatestComponent {
  private readonly timeline = inject(RecordTimelineService);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();
  /** The record's version: another one means that something happened. */
  readonly version = input<number | null>(null);
  /** Somebody wants to see the rest. */
  readonly all = output<void>();

  protected readonly turn = signal(0);
  protected readonly entries = answerTo(
    () => ({ entity: this.entityName(), id: this.recordId(), version: this.version(), turn: this.turn() }),
    ({ entity, id }) => this.timeline.timeline(entity, id, { pageSize: SHOWN * 2 }).pipe(map(page => withoutEchoes(page.items).slice(0, SHOWN))),
  );
}
