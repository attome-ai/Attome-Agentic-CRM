import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe, addDays, weekStart } from '@attome/base';
import { MessageComponent, PageHeaderComponent, PagerComponent, PeriodBarComponent, Tone } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { QueryService } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Subscription, catchError, forkJoin, of } from 'rxjs';

import { CapacityRow, ResourceCapacityService } from '../../services/resource-capacity.service';

/** The weeks side by side. */
const WEEKS = 6;
/** People on one page. */
const PAGE_SIZE = 50;

/** One person's week in words, and the tint that goes with it. */
interface Week {
  share: string;
  hours: string;
  tone: Tone | null;
}

/** 100% and more is too much, from 85% on (where the server warns too) the week is nearly full, from half on well used. Pure. */
export function loadTone(row: Pick<CapacityRow, 'utilization_pct' | 'over_allocated'>): Tone | null {
  if (row.over_allocated) return 'danger';
  if (row.utilization_pct >= 85) return 'warning';
  return row.utilization_pct >= 50 ? 'good' : null;
}

/**
 * How full everybody is, week by week: `GET /api/v1/resources/capacity`
 * (M72) once per week, a person per row. The tint is a status and never
 * stands alone: each week says its share and its hours, and what the tints
 * mean is written below.
 */
@Component({
  selector: 'xrm-resource-capacity-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, PagerComponent, PeriodBarComponent, RecordNameComponent, RecordPickerComponent, RouterLink, TranslatePipe],
  templateUrl: './resource-capacity-page.component.html',
  styles: `
    .rc-team { inline-size: 14rem; }
    :is(th, td).num { text-align: center; }
    td.num > span { display: block; }
  `,
})
export class ResourceCapacityPageComponent {
  private readonly capacity = inject(ResourceCapacityService);
  private readonly query = inject(QueryService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  protected readonly format = inject(LocalFormat);

  /** The first week shown, in the address (`?start=2026-10-25`); this week when there is none. */
  readonly start = input<string | undefined>(undefined);

  protected readonly thisWeek = weekStart(this.format.today());
  readonly from = linkedSignal(() => weekStart(this.start() ?? this.thisWeek));
  readonly weeks = computed(() => Array.from({ length: WEEKS }, (_, i) => addDays(this.from(), i * 7)));
  readonly to = computed(() => addDays(this.from(), WEEKS * 7 - 1));

  readonly team = signal<string | null>(null);
  readonly skill = signal('');
  /** The skills people have, for the filter. */
  readonly skills = signal<string[]>([]);
  readonly page = signal(1);
  readonly pageSize = PAGE_SIZE;
  readonly total = signal(0);
  /** The people of each week; `null` until they were fetched once. */
  readonly answers = signal<CapacityRow[][] | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  private request?: Subscription;

  protected readonly rows = computed(() => {
    const answers = this.answers() ?? [];
    const byWeek = answers.map(people => new Map(people.map(row => [row.resource_id, row])));
    return (answers[0] ?? []).map(person => ({
      id: person.resource_id,
      name: person.resource_name,
      weeks: byWeek.map(week => this.week(week.get(person.resource_id))),
    }));
  });

  constructor() {
    effect(() => {
      this.weeks();
      this.team();
      this.skill();
      this.page();
      untracked(() => this.load());
    });
    // Without the right to read skills the filter is left out.
    this.query.groups({ entity: 'resource_skill', group_by: [{ field: 'skill' }], aggregates: [{ func: 'count', alias: 'people' }], page_size: 200 })
      .pipe(catchError(() => of([])))
      .subscribe(groups => this.skills.set(groups.map(g => String(g.keys['skill'] ?? '')).filter(Boolean).sort((a, b) => a.localeCompare(b))));
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }

  /** Starts with another week and keeps it in the address. */
  show(week: string): void {
    this.from.set(week);
    void this.router.navigate([], { queryParams: { start: week }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  shift(weeks: number): void {
    this.show(addDays(this.from(), weeks * 7));
  }

  narrow(change: { team?: string | null; skill?: string }): void {
    this.page.set(1);
    if (change.team !== undefined) this.team.set(change.team);
    if (change.skill !== undefined) this.skill.set(change.skill);
  }

  load(): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.request = forkJoin(this.weeks().map(from => this.capacity.getCapacity({
      from, to: addDays(from, 6), team: this.team(), skill: this.skill(), page: this.page(), page_size: PAGE_SIZE,
    }))).subscribe({
      next: weeks => {
        this.loading.set(false);
        this.total.set(weeks[0].total);
        this.answers.set(weeks.map(week => week.items));
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** A week with no working hours and nothing booked stays empty. */
  private week(row: CapacityRow | undefined): Week | null {
    if (!row || (!row.capacity_hours && !row.allocated_hours)) return null;
    const hours = (value: number) => this.format.number(value, { maximumFractionDigits: 0 });
    return {
      share: row.capacity_hours ? this.format.percent(row.utilization_pct / 100) : this.lang.translate('resourceCapacity.away'),
      hours: this.lang.translate('resourceCapacity.hours', { booked: hours(row.allocated_hours), of: hours(row.capacity_hours) }),
      tone: loadTone(row),
    };
  }
}
