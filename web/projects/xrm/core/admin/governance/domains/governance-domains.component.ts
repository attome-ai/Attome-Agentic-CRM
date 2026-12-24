import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { DomainDetailComponent } from './domain-detail.component';
import { DomainFormComponent } from './domain-form.component';
import { type DomainRow, DomainWords, domainTree } from './domain-words';
import { type DataDomain, DomainsService } from './domains.service';

/** The data domains with whoever answers for them (L3-T7); `?id=` opens one of them, `&tab=` one of its parts. */
@Component({
  selector: 'xrm-governance-domains',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, DomainDetailComponent, DomainFormComponent, MessageComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (said(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (id()) {
        @if (domain(); as open) {
          <xrm-domain-detail [domain]="open" [domains]="domains.value() ?? []" [tab]="tab()" (edit)="form.set({ domain: open })" (addPart)="form.set({ under: open.id })" (changed)="reload()" (removed)="gone(open)" />
        } @else {
          <base-page-header [heading]="'governanceDomains.title' | translate" [crumb]="'governanceDomains.title' | translate" crumbLink="/xrm/admin/governance-domains" />
          @if (domains.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
          @else if (!domains.value()) { <base-message kind="loading" /> }
          @else { <div class="card"><base-message kind="empty" icon="las la-sitemap" [heading]="'governanceDomains.missing' | translate" [text]="'governanceDomains.missingText' | translate" /></div> }
        }
      } @else {
        <base-page-header [heading]="'governanceDomains.title' | translate" [lead]="'governanceDomains.lead' | translate">
          @if (rows()?.length !== 0) { <button type="button" class="btn btn-primary" data-new (click)="form.set({})">{{ 'governanceDomains.add' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="domains" [columns]="columns()" [rows]="rows()" [error]="domains.error()" (retry)="reload()"
                         [label]="'governanceDomains.title' | translate" [emptyHeading]="'governanceDomains.none' | translate" [emptyText]="'governanceDomains.noneText' | translate">
          <ng-template [baseCell]="rows()" column="owner" let-row>
            @if (row.owners.length) { <span dir="auto">{{ words.people(row.owners) }}</span> } @else { <base-status tone="warning" [label]="'governanceDomains.nobody' | translate" /> }
          </ng-template>
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="form.set({})">{{ 'governanceDomains.add' | translate }}</button>
        </base-data-table>
      }
      @if (form(); as what) { <xrm-domain-form [domain]="what.domain ?? null" [under]="what.under ?? null" [domains]="domains.value() ?? []" (saved)="saved($event, !what.domain)" (closed)="form.set(null)" /> }
    </section>
  `,
})
export class GovernanceDomainsComponent {
  private readonly service = inject(DomainsService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  protected readonly words = inject(DomainWords);

  /** The domain that is open. */
  readonly id = input<string>();
  readonly tab = input<string>();

  private readonly turn = signal(0);
  protected readonly domains = answerTo(() => this.turn() + 1, () => this.service.list());
  protected readonly domain = computed(() => this.domains.value()?.find(one => one.id === this.id()) ?? null);
  protected readonly rows = computed(() => { const all = this.domains.value(); return all ? domainTree(all, this.lang.intlLocale()) : null; });
  /** The open form: of a domain to change, or of a new one, maybe under another. */
  protected readonly form = signal<{ domain?: DataDomain; under?: string } | null>(null);
  /** What was just done, said on the page it belongs to (a domain's, or the list) and nowhere after. */
  private readonly done = signal<{ at: string | null; words: string } | null>(null);
  protected readonly said = computed(() => (this.done()?.at === (this.id() ?? null) ? this.done()?.words ?? null : null));

  protected readonly columns = computed<DataColumn<DomainRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'name', label: words.say('name'), link: row => `/xrm/admin/governance-domains?id=${row.id}`, indent: row => row.depth },
      { key: 'owner', label: words.say('part.owner'), value: row => (row.owners.length ? words.people(row.owners) : words.say('nobody')) },
      { key: 'steward', label: words.say('part.steward'), value: row => words.people(row.stewards) },
      { key: 'entities', label: words.say('tab.types'), kind: 'number' },
      { key: 'governed_change', label: words.say('approval'), kind: 'yes-no', wideOnly: true },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected saved(domain: DataDomain, isNew: boolean): void {
    this.form.set(null);
    this.reload();
    this.done.set({ at: domain.id, words: isNew ? this.words.say('created', { name: domain.name }) : this.words.say('saved') });
    if (this.id() !== domain.id) void this.router.navigate(['/xrm/admin/governance-domains'], { queryParams: { id: domain.id } });
  }

  protected gone(domain: DataDomain): void {
    this.reload();
    this.done.set({ at: null, words: this.words.say('deleted', { name: domain.name }) });
    void this.router.navigate(['/xrm/admin/governance-domains']);
  }
}
