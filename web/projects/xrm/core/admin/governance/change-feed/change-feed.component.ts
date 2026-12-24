import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { CHANGE_KINDS, type ChangeFeedEntry, ChangeFeedService, type ChangeKind, settingName } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { auditAction } from '@attome/xrm/audit/words';

const PAGE_SIZE = 50;

/**
 * M89: what was changed in how this system is set up, newest first: record
 * types, changesets, queries, flows, dashboards, web pages, modules, access,
 * AI models and settings. Each line says what, by whom, and leads to it.
 *
 * The server hands out one page and where the next one starts, so going back
 * follows the starts already seen.
 */
@Component({
  selector: 'xrm-change-feed',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'changeFeed.title' | translate" [lead]="'changeFeed.lead' | translate" />
      <base-data-table testId="changes" [columns]="columns()" [rows]="changes.value()?.items" [error]="changes.error()" [total]="total()" [at]="page()" [pageSize]="pageSize" (turned)="turn($event)"
                       [label]="'changeFeed.title' | translate" [emptyHeading]="'changeFeed.none' | translate" [emptyText]="'changeFeed.noneText' | translate" (retry)="again.set(again() + 1)">
        <select tableFilter [attr.aria-label]="'changeFeed.what' | translate" data-testid="kind" [value]="kind()" (change)="kind.set($any($event.target).value)">
          <option value="">{{ 'changeFeed.all' | translate }}</option>
          @for (one of kinds; track one) { <option [value]="one">{{ 'changeFeed.kinds.' + one | translate }}</option> }
        </select>
        <label tableFilter class="inline-field"><span>{{ 'changeFeed.from' | translate }}</span>
          <input type="date" data-testid="from" [value]="from()" [max]="to()" (change)="from.set($any($event.target).value)" /></label>
        <label tableFilter class="inline-field"><span>{{ 'changeFeed.to' | translate }}</span>
          <input type="date" data-testid="to" [value]="to()" [min]="from()" (change)="to.set($any($event.target).value)" /></label>
      </base-data-table>
    </section>
  `,
})
export class ChangeFeedComponent {
  private readonly svc = inject(ChangeFeedService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly names = inject(RecordNames);

  protected readonly kinds = CHANGE_KINDS;
  protected readonly pageSize = PAGE_SIZE;
  protected readonly kind = signal<ChangeKind | ''>('');
  /** Whole days on the person's own clock. */
  protected readonly to = signal(this.format.today());
  protected readonly from = signal(addDays(this.to(), -30));

  protected readonly again = signal(0);
  private readonly wanted = computed(() => ({
    kind: this.kind() || undefined,
    from: this.format.fromInput(`${this.from()}T00:00`) ?? undefined,
    to: this.format.fromInput(`${addDays(this.to() || this.format.today(), 1)}T00:00`) ?? undefined,
    turn: this.again(),
  }));
  /** Where each page seen so far starts; other wishes start over. */
  private readonly starts = linkedSignal<unknown, (string | undefined)[]>({ source: this.wanted, computation: () => [undefined] });
  protected readonly page = computed(() => this.starts().length);
  protected readonly changes = answerTo(() => ({ ...this.wanted(), start: this.starts().at(-1) }), ({ kind, from, to, start }) =>
    this.svc.listChanges({ kind, from, to }, start, PAGE_SIZE));
  /** Only a first page says how many there are. */
  protected readonly total = linkedSignal<number | null | undefined, number>({
    source: () => this.changes.value()?.total,
    computation: (total, before) => total ?? before?.value ?? 0,
  });

  protected readonly columns = computed<DataColumn<ChangeFeedEntry>[]>(() => {
    const say = (key: string, values?: Record<string, string>) => this.lang.translate(`changeFeed.${key}`, values);
    const amount = (change: ChangeFeedEntry) => change.version ? say('version', { n: this.format.number(change.version) })
      : change.changes ? say('changes', { count: String(change.changes), n: this.format.number(change.changes) }) : null;
    return [
      { key: 'occurred_at', label: say('when'), kind: 'moment' },
      { key: 'name', label: say('what'), value: change => this.nameOf(change) || say(`one.${change.kind}`), note: change => this.nameOf(change) ? say(`one.${change.kind}`) : null, link: change => this.linkTo(change) },
      { key: 'action', label: say('done'), value: change => auditAction(change.action, null, this.lang), note: amount },
      { key: 'actor_id', label: say('by'), value: change => change.actor_id ? this.names.record(PERSON, change.actor_id) : null },
    ];
  });

  protected turn(page: number): void {
    const next = this.changes.value()?.next_cursor;
    if (this.changes.loading()) return;
    this.starts.update(starts => page < starts.length ? starts.slice(0, page) : next ? [...starts, next] : starts);
  }

  /** What was changed, by name; empty when only its kind is known. */
  private nameOf(change: ChangeFeedEntry): string {
    if (change.kind === 'metadata') return this.types.label(change.name ?? '');
    if (change.kind === 'settings') return change.name ? settingName(change.name, this.lang.current()) : '';
    if (change.name) return this.types.shipped(change.name);
    return change.entity ? this.names.record(change.entity, change.reference) ?? '' : '';
  }

  /** Where it can be looked at; nothing for what is gone or has no page of its own. */
  private linkTo({ kind, action, entity, name, reference }: ChangeFeedEntry): string | null {
    if (/(^|[._])delete$/.test(action)) return null;
    switch (kind) {
      case 'metadata': return `/xrm/admin/entity?id=${reference}`;
      case 'query': return `/xrm/admin/queries/${reference}`;
      case 'workflow': return `/xrm/entity/workflow_definition/form?id=${reference}`;
      case 'dashboard': return `/xrm/dashboard/view?id=${reference}`;
      case 'content': return `/xrm/admin/content/pages/${reference}`;
      case 'modules': return '/xrm/admin/license/modules';
      case 'settings': return `/xrm/admin/settings?q=${encodeURIComponent(name ?? '')}`;
      // Of the platform's own tables only those that are record types have a page.
      default: return entity && this.types.of(entity) && this.names.record(entity, reference) ? `/xrm/entity/${entity}/form?id=${reference}` : null;
    }
  }
}
