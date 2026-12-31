import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { OPERATIONS, auditAction } from '@attome/xrm/audit/words';
import { FieldPickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { type AuditSearchFilters, type AuditSearchRow, AuditSearchService } from '../data/audit-search.service';
import { EvidencePackComponent } from './evidence-pack.component';
import { SavedSearches } from './saved-searches';

const PAGE = 50;
/** Who acted when it was nobody: installing, scheduled work. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

/** Everything that was done here, by whom and when. What is looked for stands in the address, so a search can be passed on or kept under a name. */
@Component({
  selector: 'attome-audit-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, EvidencePackComponent, FieldPickerComponent, MenuComponent, ModalComponent, PageHeaderComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'auditSearch.title' | translate" [lead]="'auditSearch.lead' | translate">
        <base-menu icon="las la-download" [label]="'auditSearch.download' | translate" testId="audit-download">
          @for (one of formats; track one) { <a role="menuitem" [attr.data-format]="one" [href]="service.exportUrl(wanted(), one)" download>{{ 'auditSearch.format.' + one | translate }}</a> }
          <hr role="separator" />
          <button type="button" role="menuitem" data-evidence (click)="proving.set(true)">{{ 'auditSearch.evidence.menu' | translate }}</button>
        </base-menu>
      </base-page-header>

      <base-data-table testId="audit-events" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                       [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [label]="'auditSearch.title' | translate"
                       [emptyHeading]="'auditSearch.none' | translate" [emptyText]="narrowed() ? ('auditSearch.noneText' | translate) : ''">
        <ng-container tableFilter>
          <xrm-record-picker class="search" testId="audit-person" [placeholder]="'auditSearch.everyone' | translate" [label]="'auditSearch.who' | translate" [value]="person() ?? null" (valueChange)="narrow({ person: $event })" />
          <select [attr.aria-label]="'auditSearch.what' | translate" data-action (change)="narrow({ action: $any($event.target).value })">
            <option value="" [selected]="!action()">{{ 'auditSearch.anything' | translate }}</option>
            @for (one of actions(); track one.code) { <option [value]="one.code" [selected]="action() === one.code">{{ one.name }}</option> }
          </select>
          <xrm-type-picker class="search" testId="audit-type" [placeholder]="'auditSearch.everyType' | translate" [label]="'auditSearch.type' | translate" [value]="type() ?? null" (valueChange)="narrow({ type: $event, record: null, field: null })" />
          @if (type(); as one) {
            <xrm-record-picker class="search" testId="audit-record" [entity]="one" [placeholder]="'auditSearch.everyRecord' | translate" [label]="'auditSearch.record' | translate" [value]="record() ?? null" (valueChange)="narrow({ record: $event })" />
            <xrm-field-picker class="search" testId="audit-field" [entity]="one" [placeholder]="'auditSearch.everyField' | translate" [label]="'auditSearch.field' | translate" [value]="field() ?? null" (valueChange)="narrow({ field: $event })" />
          }
          <label class="inline-field"><span>{{ 'auditSearch.from' | translate }}</span><input type="date" data-from [value]="from() ?? ''" [max]="to() ?? ''" (change)="narrow({ from: $any($event.target).value })" /></label>
          <label class="inline-field"><span>{{ 'auditSearch.to' | translate }}</span><input type="date" data-to [value]="to() ?? ''" [min]="from() ?? ''" (change)="narrow({ to: $any($event.target).value })" /></label>
          @if (narrowed()) { <button type="button" class="btn-text" data-clear (click)="open({})">{{ 'auditSearch.clear' | translate }}</button> }
        </ng-container>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            @if (row.user_id !== nobody) { <button type="button" role="menuitem" [attr.data-by]="row.user_id" (click)="open({ person: row.user_id })">{{ 'auditSearch.allBy' | translate }}</button> }
            @if (row.entity_name && row.record_id) { <button type="button" role="menuitem" [attr.data-about]="row.record_id" (click)="open({ type: row.entity_name, record: row.record_id })">{{ 'auditSearch.allAbout' | translate }}</button> }
            @if (row.entity_name) { <button type="button" role="menuitem" (click)="open({ type: row.entity_name })">{{ 'auditSearch.allOfType' | translate }}</button> }
          </base-menu>
        </ng-template>
      </base-data-table>

      @if (saved.all().length || narrowed()) {
        <section class="saved" [attr.aria-label]="'auditSearch.saved.title' | translate">
          <h2 class="hint">{{ 'auditSearch.saved.title' | translate }}</h2>
          <ul class="chip-list">
            @for (one of saved.all(); track one.name) {
              <li class="chip"><button type="button" class="btn-link" [attr.data-saved]="one.name" (click)="open(one.wanted)">{{ one.name }}</button>
                <button type="button" class="chip-remove" [attr.data-forget]="one.name" [attr.aria-label]="'auditSearch.saved.remove' | translate: { name: one.name }" (click)="saved.remove(one.name)"><i class="las la-times" aria-hidden="true"></i></button></li>
            }
          </ul>
          @if (narrowed()) { <button type="button" class="btn-text" data-keep (click)="keeping.set(true)">{{ 'auditSearch.saved.keep' | translate }}</button> }
        </section>
      }
    </section>

    @if (keeping()) {
      <base-modal testId="keep-search" [open]="true" [heading]="'auditSearch.saved.keep' | translate" [lead]="'auditSearch.saved.lead' | translate" (closed)="keeping.set(false)">
        <form id="keep-search" class="field-stack" (submit)="$event.preventDefault(); keep(name.value)">
          <label class="field"><span>{{ 'auditSearch.saved.name' | translate }}</span><input #name required maxlength="80" dir="auto" autocomplete="off" data-name /></label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="keeping.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="keep-search" class="btn btn-primary">{{ 'auditSearch.saved.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
    @if (proving()) { <xrm-evidence-pack [filters]="wanted()" [covers]="covers()" (closed)="proving.set(false)" /> }
  `,
  styles: `
    .saved { align-items: center; display: flex; flex-wrap: wrap; gap: .5rem; }
    .saved h2 { margin: 0; }
  `,
})
export class AuditSearchComponent {
  protected readonly service = inject(AuditSearchService);
  protected readonly saved = inject(SavedSearches);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** The person's account. */
  readonly person = input<string>();
  /** A record type or one of the platform's own tables, by its API name. */
  readonly type = input<string>();
  readonly record = input<string>();
  readonly field = input<string>();
  /** The name of an operation, as in `create`. */
  readonly action = input<string>();
  /** Whole days on the reader's own clock. */
  readonly from = input<string>();
  readonly to = input<string>();

  protected readonly nobody = NOBODY;
  protected readonly formats = ['csv', 'jsonl', 'cef'] as const;
  protected readonly size = PAGE;
  protected readonly turn = signal(0);
  protected readonly keeping = signal(false);
  protected readonly proving = signal(false);

  protected readonly wanted = computed<AuditSearchFilters>(() => {
    const [action, from, to] = [OPERATIONS.findIndex(one => one === this.action()), this.from(), this.to()];
    return {
      user_id: this.person() || undefined, entity_name: this.type() || undefined, record_id: this.record() || undefined, field_name: this.field() || undefined,
      operation: action < 0 ? undefined : action,
      date_from: (from && this.format.fromInput(`${from}T00:00`)) || undefined,
      date_to: this.format.endOf(to) ?? undefined,
    };
  });
  protected readonly narrowed = computed(() => Object.values(this.wanted()).some(value => value !== undefined));
  protected readonly page = linkedSignal({ source: this.wanted, computation: () => 1 });
  protected readonly found = answerTo(() => ({ wanted: this.wanted(), page: this.page(), turn: this.turn() }), ({ wanted, page }) => this.service.search(wanted, page, PAGE));

  protected readonly actions = computed(() => OPERATIONS
    .map((code, at) => ({ code, name: auditAction(null, at, this.lang) }))
    .sort((a, b) => compareText(a.name, b.name)));

  /** What an evidence pack of this search would hold, in words; nothing when it would hold everything there is. */
  protected readonly covers = computed(() => {
    const [type, record, from, to] = [this.type(), this.record(), this.from(), this.to()];
    if (type && record) return this.lang.translate('auditSearch.evidence.record', { type: this.types.label(type), record: this.names.record(type, record) || this.lang.translate('names.record') });
    return from && to ? this.lang.translate('auditSearch.evidence.days', { from: this.format.day(from), to: this.format.day(to) }) : null;
  });

  protected readonly columns = computed<DataColumn<AuditSearchRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`auditSearch.${key}`);
    return [
      { key: 'created_at', label: say('when'), kind: 'moment' },
      { key: 'who', label: say('who'), value: row => this.who(row), note: row => (row.user_email === this.who(row) ? null : row.user_email), link: row => (this.known(row) ? `/xrm/entity/user_account/form?id=${row.user_id}` : null) },
      { key: 'what', label: say('what'), value: row => auditAction(row.event_name, row.operation, this.lang), codeName: row => row.event_name },
      { key: 'about', label: say('about'), value: row => this.about(row) || this.typeOf(row), note: row => (this.about(row) ? this.typeOf(row) : null), link: row => (this.about(row) ? `/xrm/entity/${row.entity_name}/form?id=${row.record_id}` : null) },
    ];
  });

  protected narrow(part: Record<string, string | null>): void { this.go(part, 'merge'); }
  /** Another search in place of this one. */
  protected open(wanted: Record<string, string | null>): void { this.go(wanted, 'replace'); }

  protected keep(name: string): void {
    if (!name.trim()) return;
    const { person, type, record, field, action, from, to } = this;
    this.saved.add(name.trim(), Object.fromEntries(Object.entries({ person, type, record, field, action, from, to }).flatMap(([key, value]) => { const now = value(); return now ? [[key, now]] : []; })));
    this.keeping.set(false);
  }

  private go(part: Record<string, string | null>, how: 'merge' | 'replace'): void {
    const queryParams = Object.fromEntries(Object.entries(part).map(([key, value]) => [key, value || null]));
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: how });
  }

  /** The account is still there, and the reader may see it. */
  private known({ user_id }: AuditSearchRow): string | null | undefined { return user_id === NOBODY ? null : this.names.record(PERSON, user_id); }
  /** What the event itself says stands before what the account is called today. */
  private who(row: AuditSearchRow): string {
    if (row.user_id === NOBODY) return row.user_name || this.lang.translate('auditSearch.system');
    return row.user_name || this.known(row) || row.user_email || this.lang.translate('names.person');
  }
  private about(row: AuditSearchRow): string | null { return (row.entity_name && row.record_id && this.types.of(row.entity_name) && this.names.record(row.entity_name, row.record_id)) || null; }
  private typeOf(row: AuditSearchRow): string { return row.entity_name ? this.types.label(row.entity_name) : ''; }
}
