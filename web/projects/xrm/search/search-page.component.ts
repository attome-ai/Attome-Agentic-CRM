import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import {
  MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, PagerComponent, type PickChoice, PickListComponent, pageWork,
} from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { ConditionWords } from '@attome/xrm/core/entity/list';
import { viewConditions } from '@attome/xrm/core/entity/shared';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { SearchPassageComponent, groupHits } from '@attome/xrm/search/omni';
import { map } from 'rxjs';

import { forgetSearches, recentSearches, rememberSearch } from './recent-searches';
import { type FacetCount, type SearchAnswer, type SearchHit, SearchPageService } from './services/search-page.service';

/** How many results one page shows. */
const EACH = 50;
/** Files are found by their own text; they open at the page it stands on. */
const DOCUMENT = 'attome_document';

/** One search: the words, the record type they are narrowed to, and how they are read. */
interface Question { words: string; type: string; ask: boolean; page: number; turn: number }
interface Found extends Question { answer: SearchAnswer }

/** `words` narrowed to one record type; a type written in the words gives way to the chosen one. */
export function inType(words: string, type: string): string {
  if (!type) return words;
  return `${words.split(/\s+/).filter(word => word && !/^(entity|type):/i.test(word)).join(' ')} entity:${type}`;
}

/**
 * Every result of a search, by record type. The quick search in the top bar
 * shows the best ten and leads here for the rest. The words, the record type
 * and how the words are read stand in the address.
 */
@Component({
  selector: 'xrm-search-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, PagerComponent, PickListComponent, RouterLink, SearchPassageComponent, TranslatePipe],
  templateUrl: './search-page.component.html',
})
export class SearchPageComponent {
  private readonly service = inject(SearchPageService);
  private readonly entities = inject(EntityService);
  private readonly menu = inject(MenuService);
  private readonly names = inject(EntityNames);
  private readonly conditions = inject(ConditionWords);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly q = input<string>();
  readonly type = input<string>();
  readonly ask = input<string>();

  protected readonly each = EACH;
  protected readonly work = pageWork();
  protected readonly recent = signal(recentSearches());
  protected readonly turn = signal(0);
  protected readonly words = computed(() => (this.q() ?? '').trim());
  protected readonly typed = linkedSignal(() => this.words());
  protected readonly asks = linkedSignal(() => this.ask() === '1');
  protected readonly page = linkedSignal<string, number>({ source: () => [this.words(), this.type(), this.ask()].join('\n'), computation: () => 1 });

  protected readonly found = answerTo<Question, Found>(
    () => (this.words() ? { words: this.words(), type: this.type() ?? '', ask: this.ask() === '1', page: this.page(), turn: this.turn() } : null),
    question => this.service.find(inType(question.words, question.type), { ask: question.ask, page: question.page, pageSize: EACH })
      .pipe(map(answer => ({ ...question, answer }))),
  );
  /** Searches kept under a name, offered while nothing is searched for. */
  protected readonly kept = answerTo(
    () => (this.words() ? null : { turn: this.turn() }),
    () => this.entities.list('saved_search', { limit: 20, sorts: [{ field: 'name', dir: 'asc' }] })
      .pipe(map(({ data }) => data.map(({ id, data: row }) => ({ id, name: String(row['name'] ?? ''), words: String(row['query_text'] ?? '') })))),
  );
  /** Whoever may not keep searches has none; that is not worth a word. */
  protected readonly keptFailed = computed(() => (this.kept.problem()?.kind === 'forbidden' ? null : this.kept.error()));

  /** The record types found. One of them chosen, the others stay on offer. */
  private readonly types = linkedSignal<Found | undefined, { words: string; counts: readonly FacetCount[] }>({
    source: () => this.found.value() ?? undefined,
    computation: (now, before) => {
      if (!now) return { words: '', counts: [] };
      if (now.type && before?.value.words === now.words) return before.value;
      return { words: now.words, counts: now.answer.facets?.entity ?? [] };
    },
  });
  protected readonly choices = computed<PickChoice[]>(() => {
    const { counts } = this.types();
    if (counts.length < 2 && !this.type()) return [];
    const all = counts.reduce((sum, { count }) => sum + count, 0);
    return [
      { id: '', name: this.lang.translate('searchPage.everything'), count: this.format.number(all) },
      ...counts.map(({ value, count }) => ({ id: value, name: this.typeName(value), count: this.format.number(count) })),
    ];
  });

  protected readonly groups = computed(() => {
    const answer = this.found.value()?.answer;
    const counts = new Map(answer?.facets?.entity.map(({ value, count }) => [value, count]));
    return groupHits(answer?.items ?? []).map(group => {
      const count = counts.get(group.entity) ?? group.hits.length;
      return { ...group, name: this.typeName(group.entity), icon: this.typeIcon(group.entity), count, written: this.format.number(count) };
    });
  });
  /** No record has every word, so these are only the closest ones. */
  protected readonly closest = computed(() => !!this.found.value()?.answer.relaxed);
  protected readonly incomplete = computed(() => !!this.found.value()?.answer.degraded.length);

  protected readonly asked = computed(() => this.found.value()?.answer.ask ?? null);
  private readonly fields = answerTo(() => this.asked()?.filter?.entity ?? null, entity => this.entities.getSchema(entity));
  /** The filter the question became, each condition as a person says it. */
  protected readonly readAs = computed(() => {
    const filter = this.asked()?.filter;
    if (!filter) return null;
    const fields = new Map(this.fields.value()?.fields.map(field => [field.name, field]));
    const { said, more } = conditionsOf(filter.where);
    return { type: this.typeName(filter.entity), more, said: said.map(condition => this.conditions.of(condition, fields.get(condition.field))) };
  });

  protected readonly saving = signal(false);
  protected readonly name = signal('');
  protected readonly tells = signal(false);

  constructor() {
    effect(() => {
      const found = this.found.value();
      if (found) untracked(() => this.recent.set(rememberSearch(found.words)));
    });
  }

  protected go(): void { this.at({ q: this.typed().trim() || null, type: null, ask: this.asks() ? '1' : null }); }
  protected narrow(type: string): void { this.at({ type: type || null }); }
  protected forget(): void { this.recent.set(forgetSearches()); }
  protected addressOf(hit: { entity: string }): string[] { return entityFormRoute(hit.entity); }
  protected hasPage(hit: SearchHit): boolean { return hit.entity_logicalname === DOCUMENT && !!hit.page; }

  protected async open(hit: SearchHit): Promise<void> {
    const file = await this.work.run(this.service.fileOf(hit.record_id));
    if (file) window.open(`${file.answer.split('#')[0]}#page=${hit.page}`, '_blank', 'noopener');
  }

  protected startSaving(): void {
    this.name.set(this.words());
    this.tells.set(false);
    this.work.clear();
    this.saving.set(true);
  }

  protected async save(): Promise<void> {
    if (await this.work.run(this.service.keep(this.name().trim(), inType(this.words(), this.type() ?? ''), this.tells()), this.lang.translate('searchPage.saved'))) this.saving.set(false);
  }

  private at(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  private typeName(entity: string): string { return this.menu.listName(entity) ?? this.names.label(entity); }
  private typeIcon(entity: string): string {
    return this.menu.pages().find(page => page.route === `/xrm/entity/${entity}/list`)?.icon ?? 'las la-file-alt';
  }
}

/** The conditions of a filter that all hold, and whether it says more than those. */
function conditionsOf(where: unknown): { said: ReturnType<typeof viewConditions>; more: boolean } {
  const tree = where as { kind?: string; all?: unknown[] } | null | undefined;
  if (!tree) return { said: [], more: false };
  const parts = (tree.kind === 'and' ? tree.all ?? [] : [tree]) as { kind?: string }[];
  const filters = parts.filter(({ kind }) => kind === 'compare');
  return { said: viewConditions({ filters }), more: filters.length < parts.length };
}
