import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { AnyRecordPickerComponent, type RecordRef, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import { type SearchPin, SearchPageService, type SearchStopword, type SearchSynonym } from './services/search-page.service';
import { TypeSearchComponent } from './type-search.component';

const TABS = ['types', 'synonyms', 'ignored', 'fixed'] as const;

/** What a record type has in the index. */
interface TypeRow { entity: string; rows: number; bytes: number | null; searches: number | null }

/**
 * How search finds records: what counts for each record type, words that mean
 * the same, words that do not count, and records that always stand first.
 */
@Component({
  selector: 'xrm-search-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AnyRecordPickerComponent, DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe,
    TypePickerComponent, TypeSearchComponent,
  ],
  templateUrl: './search-settings.component.html',
})
export class SearchSettingsComponent {
  private readonly service = inject(SearchPageService);
  private readonly types = inject(EntityNames);
  private readonly records = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly tab = input<string>();
  readonly type = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'types');
  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());

  protected readonly size = answerTo(() => this.turn() + 1, () => this.service.size());
  private readonly status = answerTo(() => this.turn() + 1, () => this.service.status());
  private readonly quality = answerTo(() => 1, () => this.service.quality());
  protected readonly synonyms = answerTo(() => (this.shown() === 'synonyms' ? this.turn() + 1 : null), () => this.service.synonyms());
  protected readonly ignored = answerTo(() => (this.shown() === 'ignored' ? this.turn() + 1 : null), () => this.service.ignored());
  protected readonly pins = answerTo(() => (this.shown() === 'fixed' ? this.turn() + 1 : null), () => this.service.pins());

  protected readonly figures = computed(() => {
    const [size, backlog, quality] = [this.size.value(), this.status.value()?.backlog, this.quality.value()];
    const percent = (share: number): string => this.format.percent(share, 0);
    return [
      ...(size ? [{ name: 'records', value: this.format.number(size.rows), note: this.format.bytes(size.bytes) }] : []),
      ...(backlog ? [{
        name: 'waiting', value: this.format.number(backlog.events),
        note: backlog.events ? this.say('waitingSince', { time: this.format.duration(Math.max(60, backlog.lag_seconds) * 1000) }) : this.say('upToDate'),
      }] : []),
      ...(quality ? [
        { name: 'searches', value: this.format.number(quality.searches), note: this.say('inDays', { count: quality.days, n: this.format.number(quality.days) }) },
        ...(quality.searches ? [
          { name: 'nothing', value: percent(quality.zero_result_rate), note: this.say('nothingNote') },
          { name: 'again', value: percent(quality.refinement_rate), note: this.say('againNote') },
        ] : []),
      ] : []),
    ];
  });

  protected readonly rows = computed<TypeRow[] | undefined>(() => {
    const bytes = new Map(this.status.value()?.sizes.map(one => [one.entity_logicalname, one.bytes]));
    const searches = new Map(this.quality.value()?.by_entity.map(one => [one.entity, one.searches]));
    return this.size.value()?.entities.map(({ entity, rows }) => ({ entity, rows, bytes: bytes.get(entity) ?? null, searches: searches.get(entity) ?? null }));
  });
  protected readonly typeColumns = computed<DataColumn<TypeRow>[]>(() => [
    { key: 'entity', label: this.say('type'), value: ({ entity }) => this.types.label(entity), link: ({ entity }) => `/xrm/admin/search/settings?type=${entity}` },
    { key: 'rows', label: this.say('findable'), kind: 'number' },
    { key: 'searches', label: this.say('shownIn'), kind: 'number' },
    { key: 'bytes', label: this.say('size'), kind: 'number', written: ({ bytes }) => this.format.bytes(bytes ?? 0), wideOnly: true },
  ]);
  protected readonly synonymColumns = computed<DataColumn<SearchSynonym>[]>(() => [
    { key: 'terms', label: this.say('sameWords'), value: ({ terms }) => terms.join(this.lang.current() === 'ar' ? '، ' : ', ') },
  ]);
  protected readonly ignoredColumns = computed<DataColumn<SearchStopword>[]>(() => [{ key: 'word', label: this.say('word') }]);
  protected readonly pinColumns = computed<DataColumn<SearchPin>[]>(() => [
    { key: 'query_norm', label: this.say('searchedFor') },
    {
      key: 'record_id', label: this.say('shows'), note: pin => this.types.label(pin.entity_logicalname), link: pin => `/xrm/entity/${pin.entity_logicalname}/form?id=${pin.record_id}`,
      value: pin => { const name = this.records.record(pin.entity_logicalname, pin.record_id); return name === null ? this.lang.translate('names.record') : name || this.lang.translate('names.unnamed'); },
    },
    { key: 'position', label: this.say('place'), kind: 'number' },
  ]);

  /** What is being added, and what has been written so far. */
  protected readonly adding = signal<'synonyms' | 'ignored' | 'fixed' | null>(null);
  protected readonly words = signal('');
  protected readonly record = signal<RecordRef | null>(null);
  protected readonly place = signal(1);
  /** The words of a group, one between two commas or lines. */
  private readonly terms = computed(() => [...new Set(this.words().split(/[,،\n]/).map(word => word.trim()).filter(Boolean))]);
  protected readonly ready = computed(() => {
    switch (this.adding()) {
      case 'synonyms': return this.terms().length > 1;
      case 'fixed': return !!this.words().trim() && !!this.record() && this.place() >= 1 && this.place() <= 50;
      default: return !!this.words().trim();
    }
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected go(tab: string): void { this.at({ tab: tab === 'types' ? null : tab }); }
  protected open(type: string | null): void { this.at({ type }); }

  protected add(): void {
    const tab = this.shown();
    if (tab === 'types') return;
    this.words.set('');
    this.record.set(null);
    this.place.set(1);
    this.work.clear();
    this.adding.set(tab);
  }

  protected async save(): Promise<void> {
    const [what, record, words] = [this.adding(), this.record(), this.words().trim()];
    if (!what || !this.ready()) return;
    const sent: Observable<unknown> = what === 'synonyms' ? this.service.addSynonym(this.terms())
      : what === 'ignored' || !record ? this.service.ignore(words)
        : this.service.pin({ query: words, entity: record.entity, record_id: record.id, position: this.place() });
    if (await this.work.run(sent, this.say(`added.${what}`))) this.adding.set(null);
  }

  protected forget(group: SearchSynonym): void { void this.work.run(this.service.removeSynonym(group.id), this.say('removed.synonyms')); }
  protected count(word: SearchStopword): void { void this.work.run(this.service.removeIgnored(word.word), this.say('removed.ignored')); }
  protected loosen(pin: SearchPin): void { void this.work.run(this.service.removePin(pin.id), this.say('removed.fixed')); }

  private say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`searchSettings.${key}`, values); }
  private at(queryParams: Record<string, string | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }
}
