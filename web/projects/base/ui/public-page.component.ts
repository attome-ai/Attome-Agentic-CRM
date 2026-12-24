import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { BrandService, LangService, initialsOf } from '@attome/base';

/**
 * The frame of every page without the menu: signing in, and what a customer
 * opens from a link. The company's own name and logo on top, a language
 * switch, and one card with the content.
 */
@Component({
  selector: 'base-public-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'public-page', '[attr.data-size]': 'size()' },
  template: `
    <header class="public-head">
      <span class="public-brand">
        @if (brand.logo(); as src) {
          <img class="public-logo" [src]="src" alt="" />
        } @else {
          <span class="public-mark" aria-hidden="true">{{ initials() }}</span>
        }
        <span class="public-name">{{ shownName() }}</span>
      </span>
      <button type="button" class="btn btn-sm" data-testid="public-language" [attr.lang]="other().code" (click)="lang.set(other().code)">{{ other().name }}</button>
    </header>
    <main class="public-card"><ng-content /></main>
    <footer class="public-foot"><ng-content select="[publicFoot]" /></footer>
  `,
})
export class PublicPageComponent {
  readonly lang = inject(LangService);
  readonly brand = inject(BrandService);

  /** `narrow` for a sign-in, `wide` for a document with a table. */
  readonly size = input<'narrow' | 'wide'>('narrow');
  /** The company's name when the page knows it better than the brand does. */
  readonly name = input<string | null | undefined>('');

  readonly shownName = computed(() => this.name() || this.brand.name());
  readonly initials = computed(() => initialsOf(this.shownName()));
  /** The language this page is not shown in. */
  readonly other = computed(() => this.lang.current() === 'ar' ? { code: 'en', name: 'English' } : { code: 'ar', name: 'العربية' });
}
