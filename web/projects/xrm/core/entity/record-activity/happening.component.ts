import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { AgoPipe, MomentPipe, TranslatePipe, initialsOf } from '@attome/base';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Happenings } from './happenings';
import type { TimelineEntry } from './timeline/record-timeline.service';

/**
 * One thing that happened to a record: what it was, who did it and when. In a
 * list of all kinds its sign says which kind it is, else it is the person's
 * first letters.
 */
@Component({
  selector: 'xrm-happening',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MomentPipe, RecordNameComponent, TranslatePipe],
  template: `
    <span class="avatar" aria-hidden="true">
      @if (letters(); as shown) { {{ shown }} } @else { <i [class]="icon()"></i> }
    </span>
    <div class="row-text">
      <span dir="auto">{{ text() }}</span>
      <span class="row-note">
        @if (kind(); as what) { {{ what }} · }
        @if (sender(); as from) { <bdi>{{ from }}</bdi> }
        @else if (person()) { <xrm-record-name [id]="entry().actor" /> }
        @else { {{ 'recordTimeline.actors.' + entry().actor_kind | translate }} }
        · <time [attr.datetime]="entry().occurred_at" [title]="entry().occurred_at | moment">{{ entry().occurred_at | ago }}</time>
      </span>
    </div>
  `,
  styles: ':host { display: flex; flex: 1; align-items: center; gap: .75rem; min-inline-size: 0; } i { font-size: 1rem; } time { white-space: nowrap; }',
})
export class HappeningComponent {
  private readonly names = inject(RecordNames);
  private readonly happenings = inject(Happenings);

  readonly entry = input.required<TimelineEntry>();
  /** What stands before it. */
  readonly sign = input<'person' | 'kind'>('kind');

  protected readonly text = computed(() => this.happenings.text(this.entry()));
  protected readonly kind = computed(() => this.happenings.kind(this.entry()));
  protected readonly sender = computed(() => this.happenings.sender(this.entry()));
  protected readonly person = computed(() => this.entry().actor_kind === 'person' && !!this.entry().actor && !this.sender());
  protected readonly icon = computed(() => this.happenings.icon(this.entry()));
  protected readonly letters = computed(() =>
    this.sign() === 'person' && this.person() ? initialsOf(this.names.record(PERSON, this.entry().actor) ?? '') : '');
}
