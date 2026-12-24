import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, PageHeaderComponent } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer, OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { DomainPeopleComponent } from './domain-people.component';
import { DomainPoliciesComponent } from './domain-policies.component';
import { DomainPrivacyComponent } from './domain-privacy.component';
import { DomainTypesComponent } from './domain-types.component';
import { DomainWords } from './domain-words';
import { type DataDomain, DomainsService } from './domains.service';

const TABS = ['people', 'types', 'policies', 'privacy'] as const;
type Tab = (typeof TABS)[number];

/** One data domain: how it is doing, who looks after it, its record types, its policies and what privacy asks of it. */
@Component({
  selector: 'xrm-domain-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DomainPeopleComponent, DomainPoliciesComponent, DomainPrivacyComponent, DomainTypesComponent, MenuComponent, OwnerLayerBadgeComponent, PageHeaderComponent,
    RouterLink, TranslatePipe,
  ],
  host: { class: 'page-stack' },
  template: `
    <base-page-header [heading]="domain().name" [lead]="domain().description ?? ''" [crumb]="'governanceDomains.title' | translate" crumbLink="/xrm/admin/governance-domains">
      @if (parent(); as over) { <span titleNote class="chip" data-parent>{{ words.say('partOf', { name: over.name }) }}</span> }
      @if (locked()) { <xrm-owner-layer-badge titleNote [layer]="domain().owner_layer" /> }
      @if (!locked()) { <button type="button" class="btn" data-edit (click)="edit.emit()">{{ 'governanceDomains.settings' | translate }}</button> }
      <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="btn icon-btn" testId="domain-more" [label]="'ui.moreActions' | translate">
        <button type="button" role="menuitem" data-add-part (click)="addPart.emit()">{{ 'governanceDomains.addPart' | translate }}</button>
        @if (!locked()) { <button type="button" role="menuitem" class="danger" data-delete (click)="remove()">{{ 'governanceDomains.delete' | translate }}</button> }
      </base-menu>
    </base-page-header>
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (parts().length) {
      <p class="btn-row-inline" data-parts><span class="muted">{{ 'governanceDomains.parts' | translate }}</span>
        @for (part of parts(); track part.id) { <a routerLink="/xrm/admin/governance-domains" [queryParams]="{ id: part.id }">{{ part.name }}</a> }</p>
    }
    @if (score.value(); as now) {
      <div class="figures" data-figures>
        @for (one of figures(); track one.key) {
          <div class="figure" [attr.data-figure]="one.key"><span class="figure-name">{{ one.name }}</span><span class="figure-value">{{ one.value }}</span><span class="figure-note">{{ one.note }}</span></div>
        }
      </div>
    }
    <div role="tablist" [attr.aria-label]="domain().name">
      @for (one of tabs; track one) {
        <button type="button" role="tab" [id]="'domain-tab-' + one" aria-controls="domain-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="show(one)">{{ 'governanceDomains.tab.' + one | translate }}</button>
      }
    </div>
    <div role="tabpanel" id="domain-panel" [attr.aria-labelledby]="'domain-tab-' + shown()">
      @switch (shown()) {
        @case ('people') { <xrm-domain-people [domain]="domain()" (changed)="refresh()" /> }
        @case ('types') { <xrm-domain-types [domain]="domain()" [report]="report.value() ?? null" [error]="report.error()" (changed)="refresh()" (retry)="again()" /> }
        @case ('policies') { <xrm-domain-policies [domain]="domain()" (changed)="again()" /> }
        @case ('privacy') { <xrm-domain-privacy [report]="report.value() ?? null" [error]="report.error()" (retry)="again()" /> }
      }
    </div>
  `,
})
export class DomainDetailComponent {
  private readonly service = inject(DomainsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(DomainWords);

  readonly domain = input.required<DataDomain>();
  readonly domains = input.required<readonly DataDomain[]>();
  /** The part of the page the address names. */
  readonly tab = input<string>();
  readonly edit = output();
  readonly addPart = output();
  /** Its people or record types are others now. */
  readonly changed = output();
  readonly removed = output();

  private readonly turn = signal(0);
  protected readonly report = answerTo(() => `${this.domain().id} ${this.turn()}`, () => this.service.report(this.domain().id));
  protected readonly score = answerTo(() => `${this.domain().id} ${this.turn()}`, () => this.service.score(this.domain().id));

  protected readonly tabs = TABS;
  protected readonly shown = computed<Tab>(() => TABS.find(one => one === this.tab()) ?? 'people');
  protected readonly locked = computed(() => isLockedLayer(this.changesets, this.domain().owner_layer));
  protected readonly parent = computed(() => this.domains().find(one => one.id === this.domain().parent_ref) ?? null);
  protected readonly parts = computed(() => this.domains().filter(one => one.parent_ref === this.domain().id));
  protected readonly failed = signal<string | null>(null);

  protected readonly figures = computed(() => {
    const [score, fields] = [this.score.value(), this.report.value()?.classification_breakdown];
    if (!score) return [];
    const { words, format } = this;
    const count = (n: number) => format.number(n);
    const measured = score.quality_average !== null;
    return [
      { key: 'quality', value: measured ? format.percent(score.quality_average! / 100) : '—', note: words.say(measured ? 'figure.qualityNote' : 'figure.notMeasured') },
      { key: 'waiting', value: count(score.open_items), note: words.say('figure.waitingNote', { count: score.overdue_items, n: count(score.overdue_items) }) },
      {
        key: 'personal', value: fields ? count(fields.personal + fields.sensitive_special_category) : '—',
        note: fields ? words.say('figure.personalNote', { count: fields.sensitive_special_category, n: count(fields.sensitive_special_category) }) : '',
      },
      { key: 'policies', value: count(score.policies), note: words.say('figure.policiesNote', { count: score.policies, n: count(score.enforced_policies) }) },
    ].map(one => ({ ...one, name: words.say(`figure.${one.key}`) }));
  });

  protected show(tab: Tab): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'people' ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected again(): void { this.turn.update(turn => turn + 1); }
  protected refresh(): void { this.again(); this.changed.emit(); }

  protected async remove(): Promise<void> {
    const domain = this.domain();
    if (!await this.dialogs.confirm({
      title: this.words.say('deleteAsk', { name: domain.name }), message: this.words.say('deleteText'), confirmText: this.lang.translate('governanceDomains.delete'), variant: 'danger',
    })) return;
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.remove(domain), { defaultValue: undefined });
      this.removed.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'stillUsed', { name: domain.name }));
    }
  }
}
