import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { scheduleWords } from '@attome/xrm/core/jobs';

import { scheduleCode } from '../flow-words';
import { SpanInputComponent } from './span-input.component';

const WAYS = ['daily_at', 'every_minutes', 'cron'] as const;
type Way = (typeof WAYS)[number];
/** What each way starts with. */
const FIRST: Readonly<Record<Way, object>> = { daily_at: { daily_at: '09:00' }, every_minutes: { every_minutes: 60 }, cron: { cron: '0 9 * * 1' } };
/** Monday to Sunday, as the server counts them. */
const WEEK = [1, 2, 3, 4, 5, 6, 7];

/** When a flow starts by itself: at a time of day, every so often, or by a cron rule; in words as it is set. */
@Component({
  selector: 'xrm-schedule-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SpanInputComponent, TranslatePipe],
  template: `
    <select data-part="way" required [id]="inputId()" (change)="become($any($event.target).value)">
      @if (!way()) { <option value="" selected>{{ 'flowDesigner.schedule.choose' | translate }}</option> }
      @for (one of ways; track one) { <option [value]="one" [selected]="one === way()">{{ 'flowDesigner.schedule.' + one | translate }}</option> }
    </select>
    @switch (way()) {
      @case ('daily_at') {
        <input type="time" required data-part="time" [attr.aria-label]="'flowDesigner.schedule.time' | translate" [value]="time()" (change)="at($any($event.target).value)" />
        <div class="days" role="group" [attr.aria-label]="'flowDesigner.schedule.days' | translate">
          @for (day of week; track day) {
            <label class="checkbox-row"><input type="checkbox" [attr.data-day]="day" [checked]="days().includes(day)" (change)="toggle(day)" />{{ format.dayName(day % 7) }}</label>
          }
        </div>
      }
      @case ('every_minutes') { <xrm-span-input of="minute" [value]="now()['every_minutes']" (changed)="every($event)" /> }
      @case ('cron') { <input type="text" required class="mono-input" dir="ltr" autocomplete="off" spellcheck="false" data-part="cron" [attr.aria-label]="'flowDesigner.schedule.cron' | translate" [value]="now()['cron'] ?? ''" (input)="changed.emit({ cron: $any($event.target).value })" /> }
    }
    @if (words(); as said) { <span class="hint" data-part="words">{{ said }}</span> }
  `,
  styles: `
    :host { display: grid; gap: .5rem; min-inline-size: 0; }
    .days { display: grid; grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr)); gap: .25rem .5rem; }
  `,
})
export class ScheduleEditorComponent {
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly schedule = input<unknown>();
  readonly inputId = input('');
  readonly changed = output<Record<string, unknown> | undefined>();

  protected readonly ways = WAYS;
  protected readonly week = WEEK;
  protected readonly now = computed(() => { const now = this.schedule(); return (now && typeof now === 'object' ? now : {}) as Record<string, unknown>; });
  protected readonly way = computed(() => WAYS.find(way => way in this.now()) ?? null);
  protected readonly time = computed(() => { const at = String(this.now()['daily_at'] ?? ''); return /^\d:/.test(at) ? `0${at}` : at; });
  /** The days it runs on; without any, every day. */
  protected readonly days = computed(() => { const days = this.now()['weekdays']; return Array.isArray(days) && days.length ? days.map(Number) : WEEK; });
  protected readonly words = computed(() => { const code = scheduleCode(this.now()); return code ? scheduleWords(code, this.lang, this.format) : ''; });

  protected become(way: Way): void { if (way !== this.way()) this.changed.emit({ ...FIRST[way] }); }
  protected at(time: string): void { if (time) this.changed.emit({ ...this.now(), daily_at: time }); }
  protected every(minutes: number | undefined): void { if (minutes) this.changed.emit({ every_minutes: Math.min(1440, Math.max(1, minutes)) }); }

  protected toggle(day: number): void {
    const days = this.days().includes(day) ? this.days().filter(one => one !== day) : [...this.days(), day].sort((a, b) => a - b);
    if (!days.length) return;
    const { weekdays: _, ...rest } = this.now();
    this.changed.emit(days.length === WEEK.length ? rest : { ...rest, weekdays: days });
  }
}
