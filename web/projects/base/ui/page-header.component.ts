import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AddressPipe } from './address.pipe';

/**
 * The top of every page: where it is, its title (the page's one `<h1>`), one
 * line that says what the page is for, and its buttons as content.
 */
@Component({
  selector: 'base-page-header',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, RouterLink],
  template: `
    <header class="page-header">
      <div>
        @if (crumb(); as text) {
          <p class="page-crumb">
            @if (crumbLink(); as link) { <a [routerLink]="link | address">{{ text }}</a> } @else { {{ text }} }
          </p>
        }
        <h1 class="page-title">{{ heading() }}<ng-content select="[titleNote]" /></h1>
        @if (lead(); as line) { <p class="page-lead">{{ line }}</p> }
      </div>
      <div class="page-actions"><ng-content /></div>
    </header>
  `,
})
export class PageHeaderComponent {
  readonly heading = input.required<string>();
  readonly lead = input<string | null | undefined>('');
  readonly crumb = input<string | null | undefined>('');
  readonly crumbLink = input<string | readonly unknown[] | null | undefined>(null);
}
