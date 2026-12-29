import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, LocalFormat, TranslatePipe, inRow } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { ChoiceOptions, choiceText } from '@attome/xrm';
import { MY_WORK_ROUTE, MenuService, listedType } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { WorkItem, WorkListComponent, WorkService, isForToday } from '@attome/xrm/shell/my-work';
import { Observable, catchError, combineLatest, map, of } from 'rxjs';
import { FavouritesService } from '../../favourites/favourites.service';
import {
  Figure, ListFigure, HomeFigure, MAX_FIGURES, STAGE_SPEC, StageBar, Writer, figuresFor, listSpec, stageBars,
} from './home-figures';

/** The list of dashboards; one of them can take the place of this page. */
const DASHBOARDS_ROUTE = '/xrm/entity/attome_dashboard/list';
/** The rows "Today" shows. */
const SHOWN = 6;
/** The records "Opened recently" shows. */
const RECENT = 5;

/** A figure's place on the page: still on its way, there, not to be had, or refused (no place at all). */
type Answer = Figure | 'loading' | 'failed' | 'refused';

interface Card {
  id: string;
  name: string;
  route: string;
  answer: Exclude<Answer, 'refused'>;
}

/**
 * The home page until somebody builds a dashboard for it: what the day looks
 * like in up to four figures, what waits for this person, their open deals by
 * stage, and what they had open last. Every figure is asked for under the
 * person's own rights, and only where their menu holds the list behind it.
 */
@Component({
  selector: 'xrm-home-start',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe, WorkListComponent],
  templateUrl: './home-start.component.html',
  styleUrl: './home-start.component.css',
})
export class HomeStartComponent {
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly query = inject(QueryService);
  private readonly entities = inject(EntityService);
  private readonly menu = inject(MenuService);
  private readonly work = inject(WorkService);
  private readonly favourites = inject(FavouritesService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly now = new Date();

  readonly myWork = MY_WORK_ROUTE;
  readonly dashboards = DASHBOARDS_ROUTE;

  /** What waits for this person; null until it is known. */
  readonly items = signal<WorkItem[] | null>(null);
  readonly waiting = signal(0);
  private readonly approvals = signal(0);
  readonly workFailed = signal(false);
  private readonly answers = signal<Readonly<Record<string, Answer>>>({});
  readonly stages = signal<{ currency: string; bars: StageBar[]; names: Readonly<Record<string, string>> } | null>(null);

  private readonly writer: Writer = {
    text: (key, params) => this.lang.translate(key, params),
    row: parts => inRow(parts, this.lang),
    format: this.format,
  };

  readonly greeting = computed(() => {
    const hour = this.now.getHours();
    const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
    const name = this.auth.profile()?.user_name?.trim() ?? '';
    // An account named after its e-mail address is not a name to greet somebody by.
    return name && !name.includes('@')
      ? this.lang.translate(`home.${part}Name`, { name })
      : this.lang.translate(`home.${part}`);
  });
  readonly today = computed(() => (this.items() ?? []).filter(item => isForToday(item, this.now)));
  readonly shownToday = computed(() => this.today().slice(0, SHOWN));
  readonly comingUp = computed(() => (this.items() ?? [])
    .filter(item => !isForToday(item, this.now))
    .slice(0, Math.max(0, SHOWN - this.today().length)));
  readonly lead = computed(() => {
    const day = this.format.fullDay(this.now);
    if (!this.items()) return day;
    const count = this.today().length;
    return `${day} · ${this.lang.translate('home.waitingToday', { count, n: this.format.number(count) })}`;
  });

  private readonly plan = computed(() => figuresFor(this.menu.state() === 'ready' ? this.menu.pages() : [], MAX_FIGURES - 1));
  readonly cards = computed<Card[]>(() => {
    const { figures, lists } = this.plan();
    const cards = [
      ...figures.map(figure => ({ id: figure.id, name: this.lang.translate(figure.name), route: `/xrm/entity/${figure.entity}/list` })),
      ...lists.map(list => ({ id: list.entity, name: list.name, route: list.route })),
    ];
    const shown = cards.flatMap(card => {
      const answer = this.answers()[card.id] ?? 'loading';
      return answer === 'refused' ? [] : [{ ...card, answer }];
    });
    return [...shown, { id: 'approvals', name: this.lang.translate('home.approvalsForYou'), route: '/xrm/my-work/approvals', answer: this.approvalsFigure() }];
  });
  readonly mayBuild = computed(() => this.menu.pages().some(page => page.route === DASHBOARDS_ROUTE));
  readonly recent = computed(() => {
    const icons = new Map(this.menu.pages().map(page => [listedType(page.route), page.icon]));
    return this.favourites.recent().filter(item => !item.deleted).slice(0, RECENT).map(item => ({
      ...item,
      name: item.label || this.menu.listName(item.entity) || choiceText(item.entity, null, this.lang.current()),
      icon: icons.get(item.entity) ?? 'las la-file-alt',
    }));
  });

  constructor() {
    this.loadWork();
    effect(() => {
      const { figures, lists } = this.plan();
      untracked(() => this.ask(figures, lists));
    });
  }

  loadWork(): void {
    this.workFailed.set(false);
    this.work.overview().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: overview => {
        this.items.set(overview.items);
        this.approvals.set(overview.counts['approvals'] ?? 0);
        this.waiting.set(Object.values(overview.counts).reduce((sum, count) => sum + count, 0));
      },
      error: () => this.workFailed.set(true),
    });
  }

  /** An item dealt with here leaves the list and the numbers. */
  dropped(item: WorkItem): void {
    this.items.update(items => (items ?? []).filter(i => i.record_id !== item.record_id));
    this.waiting.update(n => Math.max(0, n - 1));
    if (item.provider === 'approvals') this.approvals.update(n => Math.max(0, n - 1));
  }

  barText(bar: StageBar, currency: string): string {
    return this.lang.translate('home.stageBar', {
      count: bar.deals, n: this.format.number(bar.deals), amount: this.format.money(Math.round(bar.total), currency),
    });
  }

  short(total: number): string {
    return Math.abs(total) < 1000 ? this.format.number(Math.round(total)) : this.format.compact(total);
  }

  private approvalsFigure(): Exclude<Answer, 'refused'> {
    if (this.workFailed()) return 'failed';
    const items = this.items();
    if (!items) return 'loading';
    const waits = items.filter(item => item.provider === 'approvals').map(item => item.since ?? '').filter(Boolean).sort();
    return {
      value: this.format.number(this.approvals()),
      note: waits.length ? this.lang.translate('home.oldest', { when: this.format.ago(waits[0], this.now.getTime()) }) : this.lang.translate('home.noApprovals'),
      alarm: '',
    };
  }

  private ask(figures: readonly HomeFigure[], lists: readonly ListFigure[]): void {
    for (const figure of figures) {
      this.answer(figure.id, this.query.groups(figure.spec).pipe(map(groups => figure.read(groups, this.writer))));
    }
    for (const list of lists) {
      this.answer(list.entity, this.query.groups(listSpec(list.entity)).pipe(map(groups => ({
        value: this.format.number(Number(groups[0]?.values['n'] ?? 0)), note: this.lang.translate('home.records'), alarm: '',
      }))));
    }
    if (figures.some(figure => figure.entity === STAGE_SPEC.entity) && !this.stages()) this.askStages();
  }

  /** Keeps one figure's answer; asked once, and again only after it failed. */
  private answer(id: string, request: Observable<Figure>): void {
    const known = this.answers()[id];
    if (known && known !== 'failed') return;
    const keep = (answer: Answer): void => this.answers.update(answers => ({ ...answers, [id]: answer }));
    keep('loading');
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: keep,
      error: (error: ApiError) => keep(error.kind === 'forbidden' || error.kind === 'not_found' ? 'refused' : 'failed'),
    });
  }

  private askStages(): void {
    const labels = this.entities.getSchema(STAGE_SPEC.entity).pipe(
      map(schema => (schema.fields.find(field => field.name === 'stage')?.options ?? null) as ChoiceOptions | null),
      catchError(() => of(null)),
    );
    combineLatest([this.query.groups(STAGE_SPEC), labels]).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ([groups, options]) => {
        const { currency, bars } = stageBars(groups, options?.choices ?? []);
        const names = Object.fromEntries(bars.map(bar => [bar.stage, choiceText(bar.stage, options?.option_labels, this.lang.current())]));
        this.stages.set({ currency, bars, names });
      },
      // The figure card above already says when deals cannot be read.
      error: () => this.stages.set(null),
    });
  }
}
