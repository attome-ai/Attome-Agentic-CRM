import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { ContentBlockViewComponent } from './content-block-view.component';
import { ContentPublicService } from './services/content-public.service';

/**
 * A published web page at its own address (`/guide/templates`), or the word
 * that nothing is there: the app's last route, so every address no other page
 * has comes here. No session (`GET /api/v1/content/view`, D-367).
 */
@Component({
  selector: 'attome-content-page-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContentBlockViewComponent, MessageComponent, PublicPageComponent, RouterLink, TranslatePipe],
  template: `
    <base-public-page size="wide">
      @if (page.problem()?.status === 404) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'pageNotFound.title' | translate" [text]="'pageNotFound.text' | translate" data-testid="page-missing">
          @if (auth.isLoggedIn()) {
            <a class="btn" routerLink="/xrm/dashboard">{{ 'pageNotFound.home' | translate }}</a>
          } @else {
            <a class="btn" routerLink="/xrm/login">{{ 'webPage.signIn' | translate }}</a>
          }
        </base-message>
      } @else if (page.error(); as message) {
        <base-message kind="error" [text]="message" (retry)="turn.set(turn() + 1)" />
      } @else if (page.value(); as shown) {
        <article data-testid="web-page">
          @for (block of shown.blocks; track block.id) { <attome-content-block-view isPublic [block]="block" /> }
        </article>
        <footer class="btn-row">
          @if (voted() === 'sent') {
            <span role="status" data-testid="page-thanks">{{ 'webPage.thanks' | translate }}</span>
          } @else {
            <span id="useful">{{ (voted() === 'failed' ? 'webPage.voteFailed' : 'webPage.useful') | translate }}</span>
            <button type="button" class="btn btn-sm" aria-describedby="useful" data-testid="page-useful" (click)="vote(true)">{{ 'ui.yes' | translate }}</button>
            <button type="button" class="btn btn-sm" aria-describedby="useful" data-testid="page-useless" (click)="vote(false)">{{ 'ui.no' | translate }}</button>
          }
        </footer>
      } @else {
        <base-message kind="loading" [rows]="6" />
      }
    </base-public-page>
  `,
  styles: `
    article { display: grid; gap: 1rem; font-size: 1rem; line-height: 1.625; }
    footer { margin-block-start: 2rem; padding-block-start: 1rem; border-block-start: 1px solid var(--color-line); color: var(--color-text-secondary); }
  `,
})
export class ContentPageViewComponent {
  private readonly api = inject(ContentPublicService);
  private readonly doc = inject(DOCUMENT);
  protected readonly auth = inject(AuthService);

  /** The visited address: this route has no parameters, its own segments are the page's. */
  private readonly path = toSignal(inject(ActivatedRoute).url.pipe(map(parts => `/${parts.map(part => part.path).join('/')}`)), { initialValue: '/' });
  protected readonly turn = signal(0);
  protected readonly page = answerTo(() => ({ path: this.path(), turn: this.turn() }), ({ path }) => this.api.view(path));

  /** M37 Phase 2 (D-452): what became of the visitor's vote; it can be cast again only when it did not arrive. */
  protected readonly voted = signal<'sent' | 'failed' | null>(null);

  constructor() {
    effect(() => {
      const page = this.page.value();
      if (!page) return;
      untracked(() => this.voted.set(null));
      this.doc.title = page.seo_title || page.title;
      this.describe(page.seo_description);
    });
  }

  protected vote(useful: boolean): void {
    this.api.vote(this.path(), useful).subscribe({
      next: () => this.voted.set('sent'),
      error: () => this.voted.set('failed'),
    });
  }

  private describe(description: string | null): void {
    if (!description) return;
    let tag = this.doc.querySelector('meta[name="description"]');
    if (!tag) {
      tag = this.doc.createElement('meta');
      tag.setAttribute('name', 'description');
      this.doc.head.appendChild(tag);
    }
    tag.setAttribute('content', description);
  }
}
