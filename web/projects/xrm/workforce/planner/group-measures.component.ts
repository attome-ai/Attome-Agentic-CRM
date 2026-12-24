import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Measure, WorkforceApiService } from '../workforce-api.service';

const PERIODS = [7, 14, 30] as const;

/** How a planning group did over the last days: each measure with what it says, its target and the way to what is behind it. */
@Component({
  selector: 'xrm-group-measures',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="seg" role="group" [attr.aria-label]="'xrm.workforce.measure.period' | translate">
      @for (days of periods; track days) { <button type="button" [attr.data-days]="days" [attr.aria-pressed]="length() === days" (click)="length.set(days)">{{ 'xrm.workforce.measure.days' | translate: { days: days } }}</button> }
    </div>
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else if (found.value()) {
      <div class="figures" data-testid="measures">
        @for (one of shown(); track one.key) {
          <button type="button" class="figure" [attr.data-measure]="one.key" (click)="opened.emit(one.tab)">
            <span class="figure-name">{{ one.name }}</span><span class="figure-value">{{ one.value }}</span>
            @if (one.target) { <span class="figure-note">{{ one.target }}</span> }
            <span class="figure-note">{{ one.note }}</span>
          </button>
        }
      </div>
    } @else { <base-message kind="loading" /> }
  `,
})
export class GroupMeasuresComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly group = input.required<string>();
  /** The tab that shows what is behind a measure. */
  readonly opened = output<string>();

  protected readonly periods = PERIODS;
  protected readonly length = signal<number>(PERIODS[0]);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => { const to = this.format.today(); return { group: this.group(), from: addDays(to, 1 - this.length()), to, turn: this.turn() }; },
    ({ group, from, to }) => this.api.measures(group, from, to),
  );
  protected readonly shown = computed(() => (this.found.value() ?? [])
    // Nothing on this server measures how fast calls are answered yet.
    .filter(one => one.key !== 'service_level' || one.value !== null)
    .map(one => ({
      key: one.key, tab: new URLSearchParams(one.drill.split('?')[1]).get('tab') ?? 'schedules',
      name: this.say(`name.${one.key}`), value: this.written(one, one.value) || '\u2014',
      target: one.target === null ? '' : this.say('target', { value: this.written(one, one.target) }),
      note: this.say(one.value === null ? 'nothing' : `note.${one.key}`),
    })));

  private written({ key }: Measure, value: number | null): string {
    return value === null ? '' : key === 'overtime' ? this.format.duration(value * 3_600_000) : this.format.percent(value / 100);
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.workforce.measure.${key}`, values); }
}
