import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslatePipe, initialsOf, lookOf } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';

/** A small page of the product in a brand's colours, light and dark, before anybody else sees them. Nothing in it can be used. */
@Component({
  selector: 'xrm-brand-preview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusComponent, TranslatePipe],
  template: `
    <div class="seg" role="group" [attr.aria-label]="'brandingPage.preview' | translate">
      <button type="button" [attr.aria-pressed]="!dark()" (click)="dark.set(false)">{{ 'brandingPage.light' | translate }}</button>
      <button type="button" data-testid="dark" [attr.aria-pressed]="dark()" (click)="dark.set(true)">{{ 'brandingPage.dark' | translate }}</button>
    </div>
    <div class="page" data-testid="brand-preview" inert [style]="look()" [style.color-scheme]="dark() ? 'dark' : 'light'">
      <div class="bar">
        @if (picture(); as src) { <img [src]="src" alt="" /> } @else { <span class="mark">{{ initials() }}</span> }
        <strong>{{ name() }}</strong>
      </div>
      <div class="card">
        <h3>{{ 'brandingPage.sample.title' | translate }}</h3>
        <p>{{ 'brandingPage.sample.text' | translate }} <span class="btn-link">{{ 'brandingPage.sample.link' | translate }}</span></p>
        <p class="states">
          @for (tone of tones; track tone) { <base-status [state]="tone" [tone]="tone" [label]="'brandingPage.sample.' + tone | translate" /> }
        </p>
        <div class="btn-row"><span class="btn btn-primary">{{ 'brandingPage.sample.save' | translate }}</span><span class="btn">{{ 'work.keep' | translate }}</span></div>
      </div>
    </div>
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    .page { overflow: hidden; border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg); color: var(--color-text-primary); }
    .bar { display: flex; align-items: center; gap: .625rem; padding: .625rem .875rem; border-block-end: 1px solid var(--color-border); background: var(--color-bg-alt); }
    .bar img { max-block-size: 2rem; max-inline-size: 7rem; object-fit: contain; }
    .mark { display: grid; place-items: center; inline-size: 2rem; block-size: 2rem; border-radius: var(--radius); background: var(--color-accent); color: var(--color-on-accent); font-weight: 700; font-size: var(--text-note); }
    .card { margin: .875rem; }
    .states { display: flex; flex-wrap: wrap; gap: .375rem; }
  `,
})
export class BrandPreviewComponent {
  /** The CSS variables of the brand, see `variablesOf`. */
  readonly variables = input.required<Record<string, string>>();
  readonly name = input.required<string>();
  readonly logo = input<string | null>(null);
  readonly logoDark = input<string | null>(null);

  protected readonly dark = signal(false);
  protected readonly tones = ['good', 'warning', 'danger', 'info'] as const;
  protected readonly look = computed(() => lookOf(this.dark(), this.variables()));
  protected readonly picture = computed(() => (this.dark() && this.logoDark()) || this.logo());
  protected readonly initials = computed(() => initialsOf(this.name()));
}
