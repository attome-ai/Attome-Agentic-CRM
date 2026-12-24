import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { BrandService, initialsOf } from '@attome/base';

/** The company's logo, or its initials, and its name beside it. */
@Component({
  selector: 'xrm-brand-mark',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (brand.logo(); as src) { <img [src]="src" [alt]="withName() ? '' : brand.name()" /> }
    @else { <span class="mark" aria-hidden="true">{{ initials() }}</span> }
    @if (withName()) { <span class="name">{{ brand.name() }}</span> }
  `,
  styles: [`
    :host { display: flex; align-items: center; gap: .625rem; min-inline-size: 0; }
    img { flex: none; max-inline-size: 7rem; max-block-size: 1.875rem; }
    .mark {
      display: grid; place-items: center; flex: none; inline-size: 1.875rem; block-size: 1.875rem;
      border-radius: var(--radius); background: var(--color-accent); color: var(--color-on-accent);
      font-size: var(--text-note); font-weight: 700;
    }
    .name { min-inline-size: 0; overflow: hidden; font-size: var(--text-section); font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }
  `],
})
export class BrandMarkComponent {
  protected readonly brand = inject(BrandService);
  readonly withName = input(false);
  protected readonly initials = computed(() => initialsOf(this.brand.name()));
}
