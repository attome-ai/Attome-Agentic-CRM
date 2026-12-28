import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { type PredictedRoute, predictRoute } from '../route-preview';
import { type SearchAnswer, type SearchHit, SearchPageService } from '../services/search-page.service';
import { CHECKS, type Check } from './checks';

/** How one search went. `passed` says only whether it was taken for the right kind of search: how much it finds depends on the records. */
interface Result { passed: boolean; expected: PredictedRoute; answer: SearchAnswer | null; error: string | null; ms: number }
type Hit = SearchHit & { why: string };

/** The kinds of search and the ways of finding a record there are words for. */
const ROUTES = new Set(['exact', 'phrase', 'name_lookup', 'aggregation', 'hybrid', 'fallback']);
const LEGS = new Set(['exact', 'phone', 'translit', 'prefix', 'lexical', 'synonym', 'word', 'vector', 'alike', 'fuzzy', 'pin', 'fallback', 'search_index']);

/**
 * The search as it really runs, taken apart: what a search is taken for, how
 * long it takes, and why each result is there. It asks as the signed-in
 * person, so it shows nothing they may not see. The checks compare what the
 * server takes a search for with the rules written down in `route-preview.ts`,
 * which hold for any text and whatever records there are.
 */
@Component({
  selector: 'attome-search-lab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  templateUrl: './lab.component.html',
})
export class SearchLabComponent {
  private readonly service = inject(SearchPageService);
  private readonly types = inject(EntityNames);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly checks = CHECKS;
  protected readonly query = signal('');
  protected readonly audience = signal<Check['audience']>('human');
  protected readonly busy = signal(false);
  protected readonly own = signal<Result | null>(null);
  protected readonly done = signal<ReadonlyMap<string, Result>>(new Map());

  protected readonly checkColumns = computed<DataColumn<Check>[]>(() => {
    const done = this.done();
    const of = ({ key }: Check): Result | undefined => done.get(key);
    return [
      { key: 'key', label: this.say('check'), value: ({ key }) => this.say(`checks.${key}.name`), note: ({ key }) => this.say(`checks.${key}.proves`) },
      { key: 'query', label: this.say('query'), kind: 'code', value: ({ query }) => (query.length > 40 ? `${query.slice(0, 40)}…` : query) },
      {
        key: 'state', label: this.say('outcome'), kind: 'status', value: one => this.say(`state.${stateOf(of(one))}`),
        tone: one => ({ open: 'neutral', passed: 'good', failed: 'danger' } as const)[stateOf(of(one))], note: one => this.fault(of(one)),
      },
      { key: 'found', label: this.say('found'), kind: 'number', value: one => of(one)?.answer?.items.length ?? null },
      { key: 'ms', label: this.say('time'), kind: 'number', value: one => of(one)?.ms ?? null, written: one => this.time(of(one)?.ms ?? 0) },
    ];
  });

  protected readonly hits = computed<Hit[]>(() => this.own()?.answer?.items.map(hit => ({ ...hit, why: this.reasons(hit) })) ?? []);
  protected readonly hitColumns = computed<DataColumn<Hit>[]>(() => [
    { key: 'title', label: this.say('result'), value: hit => hit.title || this.lang.translate('names.unnamed'), note: hit => this.types.label(hit.entity_logicalname), link: hit => `/xrm/entity/${hit.entity_logicalname}/form?id=${hit.record_id}` },
    { key: 'matched_legs', label: this.say('foundBy'), value: hit => this.parts(hit.matched_legs) },
    { key: 'why', label: this.say('movedBy') },
    { key: 'score', label: this.say('score'), kind: 'number', written: hit => this.format.number(hit.score, { minimumFractionDigits: 4, maximumFractionDigits: 4 }) },
  ]);

  protected async look(): Promise<void> {
    if (!this.query().trim() || this.busy()) return;
    this.busy.set(true);
    this.own.set(await this.ask(this.query().trim(), this.audience()));
    this.busy.set(false);
  }

  /** One after the other: side by side they would only measure each other. */
  protected async run(checks: readonly Check[]): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    for (const one of checks) {
      const result = await this.ask(one.query, one.audience, one.refused);
      this.done.update(done => new Map(done).set(one.key, result));
    }
    this.busy.set(false);
  }

  protected route(route: string): string { return ROUTES.has(route) ? this.say(`route.${route}`) : route; }
  protected time(ms: number): string { return this.format.number(Math.round(ms), { style: 'unit', unit: 'millisecond', unitDisplay: 'short' }); }
  protected foundText({ total }: SearchAnswer): string { return this.say(total.kind === 'at_least' ? 'atLeast' : 'exactly', { count: total.value, n: this.format.number(total.value) }); }
  protected parts(legs: readonly string[]): string { return this.format.list([...new Set(legs.map(leg => this.leg(leg)))]); }

  private async ask(query: string, audience: Check['audience'], refused?: number): Promise<Result> {
    const expected = predictRoute(query, audience);
    const from = performance.now();
    const result = await firstValueFrom(this.service.find(query, { audience, explain: true, pageSize: 10 })).then(
      answer => ({ answer, error: null, passed: !refused && answer.route === expected }),
      (error: ApiError) => ({ answer: null, error: this.lang.errorText(error), passed: !!refused && error.status === refused }),
    );
    return { ...result, expected, ms: performance.now() - from };
  }

  private fault(result: Result | undefined): string | null {
    if (!result || result.passed) return null;
    if (result.error) return result.error;
    const { answer, expected } = result;
    return answer && answer.route !== expected ? this.say('takenWrongly', { route: this.route(answer.route), expected: this.route(expected) }) : this.say('notRefused');
  }

  /** What moved a result up beside its words; empty for whoever may not see it. */
  private reasons({ explain }: SearchHit): string {
    if (!explain) return '';
    const number = (value: number): string => this.format.number(value);
    return this.format.list([
      ...(explain.pinned ? [this.say('why.pinned')] : []),
      ...(explain.boost !== 1 ? [this.say('why.boost', { n: number(explain.boost) })] : []),
      ...(explain.owner ? [this.say('why.owner')] : []),
      ...(explain.team ? [this.say('why.team')] : []),
      ...(explain.opened ? [this.say('why.opened')] : []),
      ...(explain.synonyms.length ? [this.say('why.synonyms', { words: this.format.list(explain.synonyms) })] : []),
    ]);
  }

  /** `R3.lexical` in words. `R4.word2.timeline` is one of the words, found in a note or an email about the record. */
  private leg(leg: string): string {
    const [step, name = step, from] = leg.split('.');
    const way = /^word\d+$/.test(name) ? (step === 'R5' ? 'alike' : 'word') : name;
    if (!LEGS.has(way)) return leg;
    const said = this.say(`leg.${way}`);
    return from === 'timeline' ? this.say('leg.timeline', { way: said }) : said;
  }
  private say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`searchLab.${key}`, values); }
}

function stateOf(result: Result | undefined): 'open' | 'passed' | 'failed' { return result ? (result.passed ? 'passed' : 'failed') : 'open'; }
