import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { HoldPeopleComponent } from './hold-people.component';
import { HoldWords } from './hold-words';
import { type HoldsWanted, type LegalHold, LegalHoldsService, type PlacedHold } from './legal-holds.service';
import { NewHoldComponent } from './new-hold.component';

const PAGE = 50;
const STATES = ['active', 'released'] as const;
/** How long nothing is typed before a search starts, in milliseconds. */
const SETTLED = 300;

/** What nobody may delete while a legal matter runs, and who was asked to keep it; `?type=` narrows it to one record type. */
@Component({
  selector: 'xrm-legal-holds',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, HoldPeopleComponent, NewHoldComponent, PageHeaderComponent, RecordNameComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'legalHolds.title' | translate" [lead]="'legalHolds.lead' | translate">
        @if (!bare()) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'legalHolds.add' | translate }}</button> }
      </base-page-header>
      @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table testId="legal-holds" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()"
                       [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [label]="'legalHolds.title' | translate"
                       [emptyHeading]="(narrowed() ? 'legalHolds.noneSuch' : 'legalHolds.none') | translate" [emptyText]="narrowed() ? '' : ('legalHolds.noneText' | translate)">
        <ng-container tableFilter>
          <div class="seg" role="group" [attr.aria-label]="'legalHolds.state' | translate">
            @for (one of states; track one) {
              <button type="button" [attr.aria-pressed]="wanted().status === one" [attr.data-state]="one" (click)="narrow({ state: one === states[0] ? null : one })">{{ 'legalHolds.show.' + one | translate }}</button>
            }
          </div>
          <input type="search" class="search" data-matter [placeholder]="'legalHolds.find' | translate" [attr.aria-label]="'legalHolds.find' | translate" [value]="typed()" (input)="search($any($event.target).value)" />
          <xrm-type-picker class="search" testId="hold-type-filter" [placeholder]="'legalHolds.everyType' | translate" [label]="'legalHolds.type' | translate" [value]="type() ?? null" (valueChange)="narrow({ type: $event })" />
        </ng-container>
        <ng-template [baseCell]="found.value()?.items" column="held" let-row>
          <span class="cell-body">
            @if (row.record_id) { <xrm-record-name [entity]="row.entity_logicalname" [id]="row.record_id" link /> } @else { <span>{{ 'legalHolds.every' | translate }}</span> }
            <span class="cell-muted">{{ types.label(row.entity_logicalname) }}</span>
          </span>
        </ng-template>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          <button type="button" class="btn btn-sm" [attr.data-people]="row.id" (click)="showing.set(row)">{{ 'legalHolds.people' | translate }}</button>
          @if (!row.released_at) { <button type="button" class="btn-text" [attr.data-end]="row.id" [disabled]="busy()" (click)="end(row)">{{ 'legalHolds.end' | translate }}</button> }
        </ng-template>
        <button emptyAction type="button" class="btn" [class.btn-primary]="bare()" data-new (click)="adding.set(true)">{{ 'legalHolds.add' | translate }}</button>
      </base-data-table>
      @if (adding()) { <xrm-new-hold [type]="type() ?? null" (saved)="placed($event)" (closed)="adding.set(false)" /> }
      @if (showing(); as hold) { <xrm-hold-people [hold]="hold" (told)="reload()" (closed)="showing.set(null)" /> }
    </section>
  `,
})
export class LegalHoldsComponent {
  private readonly service = inject(LegalHoldsService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly words = inject(HoldWords);
  protected readonly types = inject(EntityNames);

  readonly state = input<string>();
  /** Only holds on this record type, by its API name. */
  readonly type = input<string>();
  /** Part of a matter's name. */
  readonly q = input<string>();

  protected readonly states = STATES;
  protected readonly size = PAGE;
  protected readonly wanted = computed<HoldsWanted>(() => ({
    status: this.state() === 'released' ? 'released' : 'active', entity_logicalname: this.type() || null, matter: this.q()?.trim() || null,
  }));
  /** Not simply everything in force. */
  protected readonly narrowed = computed(() => { const { status, entity_logicalname, matter } = this.wanted(); return status !== 'active' || !!entity_logicalname || !!matter; });
  protected readonly page = linkedSignal({ source: this.wanted, computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ wanted: this.wanted(), page: this.page(), turn: this.turn() }), ({ wanted, page }) => this.service.list(wanted, page, PAGE));
  /** Nothing to list: the page's one button stands in the empty table then. */
  protected readonly bare = computed(() => this.found.value()?.total === 0);

  /** The search the field last put into the address. */
  private sent = '';
  private waiting?: ReturnType<typeof setTimeout>;
  protected readonly typed = linkedSignal<string, string>({ source: () => this.q() ?? '', computation: (q, before) => (before && q === this.sent ? before.value : q) });

  protected readonly adding = signal(false);
  /** The hold whose people are shown. */
  protected readonly showing = signal<LegalHold | null>(null);
  protected readonly busy = signal(false);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<LegalHold>[]>(() => {
    const { words } = this;
    const columns: DataColumn<LegalHold>[] = [
      { key: 'matter_reference', label: words.say('matter') },
      { key: 'held', label: words.say('held') },
      { key: 'placed_at', label: words.say('since'), kind: 'day', note: row => words.say('by', { name: words.person(row.placed_by) }) },
    ];
    if (this.wanted().status === 'released') columns.push({ key: 'released_at', label: words.say('endedOn'), kind: 'day' });
    columns.push({ key: 'people_told', label: words.say('told'), value: row => words.people(row) });
    return columns;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.waiting));
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected narrow(queryParams: { state: string | null } | { type: string | null } | { q: string | null }, replaceUrl = false): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge', replaceUrl });
  }

  protected search(text: string): void {
    this.typed.set(text);
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => {
      this.sent = text.trim();
      this.narrow({ q: this.sent || null }, true);
    }, SETTLED);
  }

  protected placed(hold: PlacedHold): void {
    this.adding.set(false);
    const steward = hold.resolved_steward_ref;
    this.say([
      hold.people_told ? this.words.count('placedAndTold', hold.people_told) : this.words.say('placed'),
      ...(steward ? [this.words.say('steward', { name: this.words.person(steward) })] : []),
    ].join(' '));
  }

  protected async end(hold: LegalHold): Promise<void> {
    const message = [this.words.say('endText', { held: this.words.covers(hold) }), ...(hold.people_told ? [this.words.count('endTold', hold.people_told)] : [])].join(' ');
    if (this.busy() || !await this.dialogs.confirm({ title: this.words.say('endAsk'), message, confirmText: this.words.say('end'), variant: 'warning' })) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.service.release(hold.id));
      this.say(this.words.say('ended', { matter: hold.matter_reference }));
    } catch (error) {
      this.said.set(null);
      this.failed.set(this.words.fault(error));
      this.reload();
    } finally {
      this.busy.set(false);
    }
  }

  private say(text: string): void {
    this.failed.set(null);
    this.said.set(text);
    this.reload();
  }
}
