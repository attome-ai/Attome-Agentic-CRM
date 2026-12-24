import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { AccessRequestsComponent } from './access-requests.component';
import { AssetPageComponent } from './asset-page.component';
import { CatalogListComponent } from './catalog-list.component';
import { ASSET_KINDS, type AssetAddress, type CatalogWanted, DataCatalogService } from './data-catalog.service';
import { PersonalDataComponent } from './personal-data.component';

const TABS = ['catalog', 'personal', 'requests'] as const;
type Tab = (typeof TABS)[number];

/**
 * What data there is, what it means and what uses it (docs/data-catalog.md).
 * `?id=` opens one thing, `?entity=` a record type by its API name, `?tab=`
 * the personal data or the requests for access; the rest is the search.
 */
@Component({
  selector: 'xrm-data-catalog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AccessRequestsComponent, AssetPageComponent, CatalogListComponent, MessageComponent, PageHeaderComponent, PersonalDataComponent, TranslatePipe],
  template: `
    @if (address(); as open) {
      <xrm-asset-page [address]="open" />
    } @else {
      <section class="page-stack">
        <base-page-header [heading]="'dataCatalog.title' | translate" [lead]="'dataCatalog.lead' | translate" />
        @if (tabs(); as offered) {
          @if (offered.length > 1) {
            <div role="tablist" [attr.aria-label]="'dataCatalog.title' | translate">
              @for (one of offered; track one) {
                <button type="button" role="tab" [id]="'catalog-tab-' + one" aria-controls="catalog-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="show(one)">{{ 'dataCatalog.tab.' + one | translate }}
                  @if (one === 'requests' && waiting(); as count) { <span class="count">{{ format.number(count) }}</span> }</button>
              }
            </div>
          }
          <div role="tabpanel" id="catalog-panel" [attr.aria-labelledby]="offered.length > 1 ? 'catalog-tab-' + shown() : null">
            @switch (shown()) {
              @case ('catalog') { <xrm-catalog-list [wanted]="wanted()" /> }
              @case ('personal') { <xrm-personal-data /> }
              @case ('requests') { <xrm-access-requests (answered)="turn.set(turn() + 1)" /> }
              @default { <div class="card"><base-message kind="empty" icon="las la-lock" [heading]="'dataCatalog.notYours' | translate" [text]="'dataCatalog.notYoursText' | translate" /></div> }
            }
          </div>
        } @else { <base-message kind="loading" /> }
      </section>
    }
  `,
})
export class DataCatalogComponent {
  private readonly service = inject(DataCatalogService);
  private readonly access = inject(AccessService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  /** The thing that is open. */
  readonly id = input<string>();
  readonly entity = input<string>();
  readonly tab = input<string>();
  readonly q = input<string>();
  readonly kind = input<string>();
  readonly domain = input<string>();
  readonly label = input<string>();

  protected readonly address = computed<AssetAddress | null>(() => {
    const [id, ref] = [this.id(), this.entity()];
    return id ? { id } : ref ? { kind: 'entity', ref } : null;
  });
  protected readonly wanted = computed<CatalogWanted>(() => ({ q: this.q() ?? null, kind: ASSET_KINDS.find(one => one === this.kind()) ?? null, domain: this.domain() ?? null, label: this.label() ?? null }));

  /** The person's rights are known. */
  private readonly known = signal(false);
  protected readonly turn = signal(0);
  /** The requests that wait for this person's answer; nobody else sees that there are any. */
  private readonly asked = answerTo(() => this.turn() + 1, () => this.service.requests('pending', 1, 1));
  protected readonly waiting = computed(() => this.asked.value()?.total ?? 0);
  /** Whoever had one to answer keeps the list after the last. */
  private readonly answers = linkedSignal<boolean, boolean>({ source: () => this.waiting() > 0, computation: (now, before) => now || (before?.value ?? false) });

  protected readonly tabs = computed<Tab[] | null>(() => {
    if (!this.known() || (!this.asked.value() && !this.asked.problem())) return null;
    const compliance = this.access.hasPrivilege('admin.compliance');
    const all = compliance || this.access.hasPrivilege('metadata.read');
    return TABS.filter(one => (one === 'requests' ? compliance || this.answers() || this.tab() === one : all));
  });
  protected readonly shown = computed<Tab | null>(() => { const tabs = this.tabs() ?? []; return tabs.find(one => one === this.tab()) ?? tabs.at(0) ?? null; });

  constructor() {
    this.access.ready().pipe(takeUntilDestroyed()).subscribe(() => this.known.set(true));
  }

  protected show(tab: Tab): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'catalog' ? null : tab }, queryParamsHandling: 'merge' });
  }
}
