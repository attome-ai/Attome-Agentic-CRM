import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { SdkService, TranslatePipe } from '@attome/base';

/** A cited passage (`GET /api/v1/search/knowledge`, `KnowledgeCitation`). */
export interface ArticleSuggestion {
  item_id: string;
  title: string;
  passage: string;
}

type Feedback = 'useful' | 'not_useful' | 'unavailable';

/** Longest case text sent as the query. */
const MAX_QUERY = 500;

/** The query for a case: its title and description, trimmed. Pure. */
export function caseQuery(title: string | null | undefined, description: string | null | undefined): string {
  return [title, description]
    .map(s => (s ?? '').trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, MAX_QUERY);
}

/**
 * G11-T2: knowledge articles suggested for the case in front of an agent,
 * found by the case's own text (N15 knowledge search, under the agent's
 * permissions), each with "helpful" and "not helpful" which count on the
 * article (G11-T1). A suggestion that is not a published article takes no
 * feedback and says so.
 */
@Component({
  selector: 'xrm-article-suggest',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (suggestions().length) {
      <section class="card" data-testid="articles" aria-labelledby="articles-title">
        <h2 id="articles-title">{{ 'articleSuggest.title' | translate }}</h2>
        <ul class="row-list">
          @for (s of suggestions(); track s.item_id) {
            <li data-testid="article-suggestion">
              <div class="row-text">
                <strong dir="auto">{{ s.title }}</strong>
                <span class="row-note article-text" dir="auto">{{ s.passage }}</span>
                @switch (feedback()[s.item_id]) {
                  @case ('unavailable') { <span class="row-note" role="status" data-testid="article-no-feedback">{{ 'articleSuggest.noFeedback' | translate }}</span> }
                  @case (undefined) {
                    <div class="btn-row">
                      <button type="button" class="btn btn-sm" data-testid="article-useful" (click)="vote(s, true)">
                        <i class="las la-thumbs-up" aria-hidden="true"></i>{{ 'articleSuggest.helpful' | translate }}
                      </button>
                      <button type="button" class="btn btn-sm" data-testid="article-not-useful" (click)="vote(s, false)">
                        <i class="las la-thumbs-down" aria-hidden="true"></i>{{ 'articleSuggest.notHelpful' | translate }}
                      </button>
                    </div>
                  }
                  @default { <span class="row-note" role="status">{{ 'articleSuggest.thanks' | translate }}</span> }
                }
              </div>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    .row-list { margin: 0 -1rem -1rem; }
    .row-list > li:first-child { padding-block-start: 0; }
    .article-text { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 4; }
    .btn-row { margin-block-start: .5rem; }
  `,
})
export class ArticleSuggestComponent {
  private readonly sdk = inject(SdkService);

  /** The case text to suggest articles for. */
  readonly text = input<string>('');

  readonly suggestions = signal<ArticleSuggestion[]>([]);
  readonly feedback = signal<Partial<Record<string, Feedback>>>({});

  constructor() {
    effect(() => {
      const q = this.text().trim();
      this.feedback.set({});
      if (q.length < 3) {
        this.suggestions.set([]);
        return;
      }
      this.sdk.get<{ items: ArticleSuggestion[] }>('/api/v1/search/knowledge', { query: { q, limit: '3' } }).subscribe({
        next: page => this.suggestions.set(page.items),
        error: () => this.suggestions.set([]),
      });
    });
  }

  vote(s: ArticleSuggestion, useful: boolean): void {
    this.sdk.post<unknown>('/api/v1/content/knowledge-feedback', { body: { item_id: s.item_id, useful } }).subscribe({
      next: () => this.mark(s.item_id, useful ? 'useful' : 'not_useful'),
      // Only "not an article" is final; anything else leaves the buttons.
      error: (e: { kind?: string }) => {
        if (e?.kind === 'not_found') this.mark(s.item_id, 'unavailable');
      },
    });
  }

  private mark(itemId: string, value: Feedback): void {
    this.feedback.update(f => ({ ...f, [itemId]: value }));
  }
}
