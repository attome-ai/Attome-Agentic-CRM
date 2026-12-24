import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { OpenablePages } from '../openable-pages';
import { CatalogWords, fieldOf } from './catalog-words';
import type { CatalogPage } from './data-catalog.service';

/** The short facts beside a thing of the catalogue: where it belongs, who looks after it, and whether somebody has checked it. */
@Component({
  selector: 'xrm-asset-about',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, RouterLink, TranslatePipe],
  template: `
    @let asset = page().asset;
    <article class="card" data-about>
      <h2>{{ 'dataCatalog.about' | translate }}</h2>
      <dl class="facts">
        @if (asset.parent_ref; as type) { <dt>{{ 'dataCatalog.kind.entity' | translate }}</dt><dd><a routerLink="/xrm/admin/data/catalog" [queryParams]="{ entity: type }">{{ types.label(type) }}</a></dd> }
        @if (holds(); as what) { <dt>{{ 'dataCatalog.holds' | translate }}</dt><dd>{{ what }}</dd> }
        @if (page().domain; as domain) {
          <dt>{{ 'dataCatalog.by.domain' | translate }}</dt>
          <dd>@if (domainLink(); as link) { <a [routerLink]="link | address" dir="auto">{{ domain.name }}</a> } @else { <span dir="auto">{{ domain.name }}</span> }</dd>
          <dt>{{ 'dataCatalog.stewards' | translate }}</dt>
          <dd data-stewards>{{ domain.stewards.length ? words.people(domain.stewards) : ('dataCatalog.nobody' | translate) }}</dd>
        }
        <dt>{{ 'dataCatalog.description' | translate }}</dt>
        <dd><span data-state>{{ 'dataCatalog.state.' + asset.description_status | translate }}</span>
          @if (canApprove() && asset.description_status === 'draft') {
            &ngsp;<button type="button" class="btn btn-sm" data-approve [disabled]="busy()" (click)="approve.emit()">{{ 'dataCatalog.approve' | translate }}</button>
          }</dd>
        @if (page().certification; as check) {
          <dt>{{ 'dataCatalog.checked' | translate }}</dt>
          <dd data-checked>{{ 'dataCatalog.check.' + check.status | translate: { day: format.day(check.certified_at), who: check.certified_by ? words.people([check.certified_by]) : '—' } }}</dd>
        }
        @if (page().history?.at(0); as last) { <dt>{{ 'dataCatalog.changed' | translate }}</dt><dd>{{ format.ago(last.created_at) }}</dd> }
      </dl>
    </article>
    @if (page().terms?.length) {
      <article class="card" data-terms>
        <h2>{{ 'dataCatalog.terms' | translate }}</h2>
        <dl>
          @for (one of page().terms; track one.id) { <dt dir="auto"><strong>{{ one.term }}</strong></dt><dd dir="auto">{{ one.definition || '—' }}</dd> }
        </dl>
      </article>
    }
  `,
  styles: '[data-terms] dl { margin: 0; } [data-terms] dd { margin: 0 0 .75rem; } [data-terms] dd:last-child { margin: 0; }',
})
export class AssetAboutComponent {
  private readonly lang = inject(LangService);
  private readonly fields = inject(FieldNames);
  private readonly pages = inject(OpenablePages);
  protected readonly format = inject(LocalFormat);
  protected readonly types = inject(EntityNames);
  protected readonly words = inject(CatalogWords);

  readonly page = input.required<CatalogPage>();
  /** This person says whether a description is right. */
  readonly canApprove = input(false);
  readonly busy = input(false);
  readonly approve = output();

  /** What kind of value a field holds. */
  protected readonly holds = computed(() => {
    const { kind, parent_ref, ref } = this.page().asset;
    const type = kind === 'attribute' && parent_ref ? this.fields.field(parent_ref, fieldOf(ref))?.field_type : null;
    return type ? this.lang.translate(`fieldTypes.${type}`) : null;
  });
  protected readonly domainLink = computed(() => this.pages.only(`/xrm/admin/governance-domains?id=${this.page().domain?.id}`));
}
