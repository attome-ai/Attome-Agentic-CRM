import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { AuthService, TranslatePipe } from '@attome/base';
import { MessageComponent, Tone } from '@attome/base/ui';

import { ContentDataComponent } from './content-data.component';
import { ContentFormComponent } from './content-form.component';
import type { Block } from './services/content-public.service';

/**
 * The components a block may name, as `attome_content::blocks::ALLOWED_COMPONENTS`
 * has them. An editor only ever offers these; there is no way to name another.
 */
export const ALLOWED_COMPONENT_KEYS = [
  'cta-banner', 'pricing-table', 'testimonial-grid', 'newsletter-signup',
] as const;

const TONES: Readonly<Record<string, Tone>> = { warning: 'warning', danger: 'danger', success: 'good' };
const ICONS: Readonly<Record<string, string>> = { warning: 'la-exclamation-triangle', danger: 'la-times-circle', success: 'la-check-circle' };

/**
 * One block of a web page: the page's own view and its editor's canvas both
 * draw it, so what is edited is what is read.
 *
 * Records, charts and forms are read and written with the rights of whoever
 * is signed in. A visitor has none, so the page leaves those blocks out
 * instead of asking a customer to sign in where they have no account; the
 * editor says so beside the block.
 */
@Component({
  selector: 'attome-content-block-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Columns hold blocks, so the block view draws itself.
  imports: [ContentBlockViewComponent, ContentDataComponent, ContentFormComponent, MessageComponent, TranslatePipe],
  template: `
    @switch (block().kind) {
      @case ('heading') {
        @switch (level()) {
          @case (1) { <h1 dir="auto">{{ text('text') }}</h1> }
          @case (2) { <h2 dir="auto">{{ text('text') }}</h2> }
          @case (3) { <h3 dir="auto">{{ text('text') }}</h3> }
          @case (4) { <h4 dir="auto">{{ text('text') }}</h4> }
          @case (5) { <h5 dir="auto">{{ text('text') }}</h5> }
          @default  { <h6 dir="auto">{{ text('text') }}</h6> }
        }
      }
      @case ('rich_text') {
        <!-- Angular cleans what [innerHTML] is given; never bypass that here. -->
        <div class="rich-text" dir="auto" [innerHTML]="text('html')"></div>
      }
      @case ('alert') {
        <p class="notice" dir="auto" [attr.data-tone]="tones[text('variant')] ?? 'info'"><i class="las {{ icons[text('variant')] ?? 'la-info-circle' }}" aria-hidden="true"></i>{{ text('message') }}</p>
      }
      @case ('image') { <img loading="lazy" [src]="text('src')" [alt]="text('alt')" /> }
      @case ('columns') {
        <div class="columns" [style.--columns]="columns().length">
          @for (column of columns(); track $index) {
            <div>@for (inner of column; track inner.id) { <attome-content-block-view [block]="inner" [isPublic]="isPublic()" /> }</div>
          }
        </div>
      }
      @case ('component') {
        @switch (text('component_key')) {
          @case ('cta-banner') {
            <div class="banner">
              <h3 dir="auto">{{ text('heading') || ('webPage.ready' | translate) }}</h3>
              @if (text('body'); as body) { <p dir="auto">{{ body }}</p> }
              @if (text('href'); as href) { <a class="btn-primary" [href]="href">{{ text('button_label') || ('webPage.start' | translate) }}</a> }
            </div>
          }
          @case ('pricing-table') {
            <div class="plan">
              <h4 dir="auto">{{ text('plan_name') }}</h4>
              <p class="price" dir="auto">{{ text('price') }}</p>
              <p dir="auto">{{ text('description') }}</p>
            </div>
          }
          @case ('testimonial-grid') {
            <blockquote class="quoted" dir="auto">{{ text('quote') }}@if (text('author'); as author) { <cite>{{ author }}</cite> }</blockquote>
          }
          @default {
            @if (!isPublic()) { <p class="muted" data-unready>{{ 'webPage.notReady' | translate }}</p> }
          }
        }
      }
      @default {
        @if (signedIn()) {
          @if (block().kind === 'form') {
            <!-- Records and their fields load only where a block shows them, and never for a visitor. -->
            @defer (on immediate) { <xrm-content-form [entity]="text('entity')" [fields]="fields()" [label]="text('submit_label')" /> }
            @placeholder { <base-message kind="loading" [rows]="3" /> }
          } @else {
            @defer (on immediate) { <xrm-content-data [kind]="block().kind === 'chart' ? 'chart' : 'list'" [query]="text('query_id')" [rows]="rows()" /> }
            @placeholder { <base-message kind="loading" [rows]="3" /> }
          }
        }
        @if (!isPublic()) { <p class="hint" data-staff-only>{{ 'webPage.staffOnly' | translate }}</p> }
      }
    }
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    :host:empty { display: none; }
    h2 { margin-block-start: .5rem; font-size: 1.25rem; line-height: 1.75rem; }
    h3 { font-size: 1rem; line-height: 1.5rem; }
    .notice { margin: 0; }
    img { display: block; max-inline-size: 100%; block-size: auto; border-radius: var(--radius); }
    /* As many columns as the page asks for, fewer where they would get too narrow to read. */
    .columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 11rem), calc((100% - (var(--columns) - 1) * 1.5rem) / var(--columns))), 1fr)); gap: 1rem 1.5rem; }
    .columns > div { display: grid; align-content: start; gap: 1rem; min-inline-size: 0; }
    .banner { display: grid; justify-items: center; gap: .5rem; padding: 1.5rem; border-radius: var(--radius-card); background: var(--color-accent-soft); text-align: center; }
    .plan { padding: 1.25rem; border: 1px solid var(--color-border); border-radius: var(--radius-card); text-align: center; }
    .price { margin-block: .25rem; font-size: var(--text-title); font-weight: 700; }
    cite { display: block; margin-block-start: .25rem; color: var(--color-text-secondary); font-size: var(--text-label); font-style: normal; }
  `,
})
export class ContentBlockViewComponent {
  private readonly auth = inject(AuthService);

  readonly block = input.required<Block>();
  /** Drawn for whoever opens the page, not in its editor. */
  readonly isPublic = input(false, { transform: booleanAttribute });

  protected readonly tones = TONES;
  protected readonly icons = ICONS;
  protected readonly signedIn = this.auth.isLoggedIn;

  protected readonly level = computed(() => this.number('level') ?? 2);
  protected readonly rows = computed(() => this.number('page_size') ?? 10);
  protected readonly fields = computed(() => {
    const given = this.block().props['fields'];
    return Array.isArray(given) ? given.filter((name): name is string => typeof name === 'string') : [];
  });
  protected readonly columns = computed<Block[][]>(() => {
    const given = this.block().props['columns'];
    return Array.isArray(given) ? given.map((column: { blocks?: Block[] } | null) => (Array.isArray(column?.blocks) ? column.blocks : [])) : [];
  });

  protected text(name: string): string {
    const value = this.block().props[name];
    return typeof value === 'string' ? value : '';
  }

  private number(name: string): number | null {
    const value = this.block().props[name];
    return typeof value === 'number' ? value : null;
  }
}
