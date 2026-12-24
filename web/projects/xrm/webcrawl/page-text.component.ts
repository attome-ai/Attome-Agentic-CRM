import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type Site, SitesService } from './sites.service';
import { TextChangesComponent } from './text-changes.component';

/** The text the crawler kept of a page, and how the knowledge item it became differs. */
@Component({
  selector: 'xrm-page-text',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, RouterLink, TextChangesComponent, TranslatePipe],
  template: `
    <base-modal side wide testId="page-text" [open]="true" [heading]="found.value()?.title || found.value()?.url_path || ('webcrawl.page' | translate)" [lead]="found.value()?.url_path ?? ''" (closed)="closed.emit()">
      @if (found.value(); as page) {
        @if (page.item && (page.item.added.length || page.item.removed.length)) {
          <h2>{{ 'webcrawl.differs' | translate }}</h2>
          <xrm-text-changes [changes]="page.item" />
          <h2>{{ 'webcrawl.pageSays' | translate }}</h2>
        }
        <p class="cell-body" dir="auto" data-text>{{ page.text }}</p>
        @if (page.cut) { <p class="muted">{{ 'webcrawl.cut' | translate }}</p> }
      } @else { <base-message [kind]="found.error() ? 'error' : 'loading'" [text]="found.error() ?? ''" (retry)="turn.set(turn() + 1)" /> }
      <ng-container modalActions>
        @if (found.value()?.item; as item) { <a class="btn" routerLink="/xrm/entity/knowledge_data_item/form" [queryParams]="{ id: item.id }">{{ 'webcrawl.openItem' | translate }}</a> }
        <a class="btn" target="_blank" rel="noopener" [href]="address()">{{ 'webcrawl.openPage' | translate }}</a>
      </ng-container>
    </base-modal>
  `,
  styles: 'h2, p { margin: 0; } [data-text] { white-space: pre-line; overflow-wrap: anywhere; }',
})
export class PageTextComponent {
  private readonly service = inject(SitesService);
  readonly site = input.required<Site>();
  readonly page = input.required<string>();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ site: this.site().id, page: this.page(), turn: this.turn() }), ({ site, page }) => this.service.page(site, page));
  protected readonly address = computed(() => URL.parse(this.found.value()?.url_path ?? '', this.site().url)?.href ?? this.site().url);
}
