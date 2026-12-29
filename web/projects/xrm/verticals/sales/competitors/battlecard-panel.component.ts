import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { EntityService, logicalToUrlPath } from '@attome/xrm/core/entity';

/** `attome_sales::competitor_routes::SalesBattlecard`. */
export interface SalesBattlecard {
  competitor_id: string;
  name: string | null;
  status: string | null;
  threat_level: string | null;
  battlecard_ref: string | null;
}

/** `attome_sales::competitor_drafts::CompetitorCard`. */
export interface CompetitorCard {
  competitor_id: string;
  competitor: Record<string, unknown>;
  article: Record<string, unknown> | null;
}

/** A `competitor_mention` still waiting for a person. */
export interface ProposedMention {
  id: string;
  competitor_ref: string;
  snippet: string;
  row_version: number;
}

function text(record: Record<string, unknown> | null | undefined, field: string): string {
  const value = record?.[field];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The battle card panel on a deal (roadmap D25-T9). It stays hidden until
 * the deal has a competitor, a proposed mention or a review to finish, so a
 * deployment without the competitor part of the sales pack (the battle card
 * route answers 404) never sees it.
 *
 * - One tab per competitor on the deal; the open tab shows the competitor's
 *   strengths, weaknesses and price position and its knowledge article.
 * - Proposed mentions found in emails and notes, each with confirm (puts the
 *   competitor on the deal) and reject.
 * - When a closed deal's win-loss review is still empty, a banner that opens
 *   the review in its generic form.
 *
 * Text comes from the catalogue and layout uses logical properties only, so
 * the panel mirrors in Arabic.
 */
@Component({
  selector: 'xrm-battlecard-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TranslatePipe],
  template: `
    @if (visible()) {
      <section class="card">
        <div class="section-header"><h2>{{ 'battlecards.title' | translate }}</h2></div>
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

        @if (reviewLink(); as link) {
          <p class="notice" data-tone="info" role="status">
            <i class="las la-info-circle" aria-hidden="true"></i><span>{{ 'battlecards.reviewPending' | translate }}</span>
            <a [routerLink]="link.path" [queryParams]="link.query">{{ 'battlecards.openReview' | translate }}</a>
          </p>
        }

        @if (mentions().length) {
          <h3>{{ 'battlecards.proposed' | translate }}</h3>
          <ul class="mentions">
            @for (m of mentions(); track m.id) {
              <li [attr.data-mention]="m.id">
                <span class="mention"><strong dir="auto">{{ competitorName(m.competitor_ref) }}</strong><q dir="auto">{{ m.snippet }}</q></span>
                <span class="btn-row-inline">
                  <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="decide(m, true)">{{ 'battlecards.confirm' | translate }}</button>
                  <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="decide(m, false)">{{ 'battlecards.reject' | translate }}</button>
                </span>
              </li>
            }
          </ul>
        }

        @if (cards().length) {
          <div role="tablist" [attr.aria-label]="'battlecards.title' | translate">
            @for (c of cards(); track c.competitor_id) {
              <button type="button" role="tab" dir="auto" [attr.aria-selected]="c.competitor_id === active()"
                      [attr.data-competitor]="c.competitor_id" (click)="open(c.competitor_id)">
                {{ c.name || ('names.unnamed' | translate) }}
                @if (c.threat_level) { <span class="hint">{{ 'battlecards.threat.' + c.threat_level | translate }}</span> }
              </button>
            }
          </div>
          @if (card(); as k) {
            <div class="competitor" role="tabpanel">
              <dl class="facts">
                @if (field(k.competitor, 'strengths'); as v) { <dt>{{ 'battlecards.strengths' | translate }}</dt><dd dir="auto">{{ v }}</dd> }
                @if (field(k.competitor, 'weaknesses'); as v) { <dt>{{ 'battlecards.weaknesses' | translate }}</dt><dd dir="auto">{{ v }}</dd> }
                @if (field(k.competitor, 'price_position'); as v) {
                  <dt>{{ 'battlecards.price' | translate }}</dt><dd>{{ 'battlecards.priceValue.' + v | translate }}</dd>
                }
              </dl>
              @if (k.article; as a) {
                <article dir="auto">
                  <h3>{{ field(a, 'title') }}</h3>
                  <p>{{ field(a, 'body') }}</p>
                </article>
              } @else {
                <p class="muted">{{ 'battlecards.noArticle' | translate }}</p>
              }
            </div>
          }
        }
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    h3 { margin: 0 0 .375rem; font-size: var(--text-body); font-weight: 600; }
    .mentions { display: grid; gap: .5rem; margin: 0 0 1rem; padding: 0; list-style: none; }
    .mentions > li { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .mention { display: grid; flex: 1 1 14rem; min-inline-size: 0; }
    q { color: var(--color-text-secondary); }
    .competitor { display: grid; gap: .75rem; margin-block-start: .75rem; }
    dd, article p { margin: 0; white-space: pre-wrap; }
  `,
})
export class BattlecardPanelComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);

  readonly opportunityId = input<string | null>(null);

  readonly cards = signal<SalesBattlecard[]>([]);
  readonly mentions = signal<ProposedMention[]>([]);
  readonly pendingReview = signal<string | null>(null);
  readonly active = signal<string | null>(null);
  readonly card = signal<CompetitorCard | null>(null);
  readonly names = signal<Record<string, string>>({});
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  readonly visible = computed(
    () => this.cards().length > 0 || this.mentions().length > 0 || this.pendingReview() !== null,
  );

  readonly reviewLink = computed(() => {
    const id = this.pendingReview();
    return id ? { path: `/${logicalToUrlPath('win_loss_review')}/form`, query: { id } } : null;
  });

  readonly field = text;

  constructor() {
    // Only the deal id is tracked: loading reads and writes the panel's own
    // signals, which must not re-run this effect.
    effect(() => {
      const id = this.opportunityId();
      untracked(() => {
        this.cards.set([]);
        this.mentions.set([]);
        this.pendingReview.set(null);
        this.card.set(null);
        this.active.set(null);
        if (id) this.load(id);
      });
    });
  }

  competitorName(id: string): string {
    return this.cards().find(c => c.competitor_id === id)?.name ?? this.names()[id] ?? id;
  }

  load(id: string): void {
    // A 404 means competitors are not installed: the panel stays hidden.
    this.sdk.get<{ items: SalesBattlecard[] }>(`/api/v1/sales/opportunities/${encodeURIComponent(id)}/battlecards`).subscribe({
      next: page => {
        const cards = page.items;
        this.cards.set(cards);
        if (cards.length && !this.active()) this.open(cards[0].competitor_id);
        this.loadMentions(id);
        this.loadReview(id);
      },
      error: () => this.cards.set([]),
    });
  }

  open(competitorId: string): void {
    this.active.set(competitorId);
    this.card.set(null);
    this.sdk.get<CompetitorCard>(`/api/v1/sales/competitors/${encodeURIComponent(competitorId)}/card`).subscribe({
      next: card => { if (this.active() === competitorId) this.card.set(card); },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  decide(mention: ProposedMention, confirm: boolean): void {
    const id = this.opportunityId();
    this.busy.set(true);
    const verb = confirm ? 'confirm' : 'reject';
    this.sdk.post(
      `/api/v1/sales/competitor-mentions/${encodeURIComponent(mention.id)}/${verb}`,
      { body: {} },
      { ifMatch: mention.row_version },
    ).subscribe({
      next: () => { this.busy.set(false); if (id) this.load(id); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  private loadMentions(id: string): void {
    this.entities.list('competitor_mention', {
      filters: [
        { field: 'opportunity_ref', op: 'eq', value: id },
        { field: 'status', op: 'eq', value: 'proposed' },
      ],
      sorts: [{ field: 'created_at', dir: 'desc' }],
      limit: 20,
    }).subscribe({
      next: page => {
        const mentions = page.data.map(r => ({
          id: r.id,
          competitor_ref: String(r.data['competitor_ref'] ?? ''),
          snippet: String(r.data['snippet'] ?? ''),
          row_version: r.row_version,
        }));
        this.mentions.set(mentions);
        for (const ref of new Set(mentions.map(m => m.competitor_ref))) {
          if (ref && !this.cards().some(c => c.competitor_id === ref)) this.loadName(ref);
        }
      },
      error: () => this.mentions.set([]),
    });
  }

  private loadName(ref: string): void {
    this.entities.get('competitor', ref).subscribe({
      next: r => {
        const name = text((r as { data?: Record<string, unknown> }).data, 'name');
        if (name) this.names.update(n => ({ ...n, [ref]: name }));
      },
      error: () => undefined,
    });
  }

  /** The deal's review, when it exists and has no main reason yet. */
  private loadReview(id: string): void {
    this.entities.list('win_loss_review', {
      filters: [{ field: 'opportunity_ref', op: 'eq', value: id }],
      limit: 5,
    }).subscribe({
      next: page => {
        const open = page.data.find(r => !r.data['main_reason']);
        this.pendingReview.set(open ? open.id : null);
      },
      error: () => this.pendingReview.set(null),
    });
  }
}
