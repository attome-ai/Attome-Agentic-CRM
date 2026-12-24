import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { type EmailBlock, piecesOf } from './email-design';

/**
 * One part of an email, drawn as the server writes it into the message
 * (`attome_marketing::email_render`): its fonts, sizes and spaces are the
 * same, and its colours come from `--mail-*`. A value of the reader shows by
 * its name. A picture from another site is not fetched here; what it shows
 * is said in its place.
 */
@Component({
  selector: 'xrm-email-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslatePipe],
  template: `
    @let part = block();
    @switch (part.type) {
      @case ('heading') { <p class="mail-heading" [attr.data-level]="part.level ?? 1"><ng-container [ngTemplateOutlet]="said" [ngTemplateOutletContext]="{ $implicit: part.text, type: 'heading' }" /></p> }
      @case ('text') {
        @for (paragraph of part.text.split('\\n\\n'); track $index) {
          <p><ng-container [ngTemplateOutlet]="said" [ngTemplateOutletContext]="{ $implicit: paragraph, type: 'text' }" /></p>
        }
      }
      @case ('image') {
        @if (isHere(part.src)) { <img [src]="part.src" [alt]="part.alt" [style.inline-size.px]="part.width || null" /> }
        @else {
          <span class="mail-picture" [style.inline-size.px]="part.width || null">
            <i class="las la-image" aria-hidden="true"></i>
            <span dir="auto">{{ part.alt || ('emailDesigner.blocks.image' | translate) }}</span>
            @if (siteOf(part.src); as site) { <small>{{ 'emailDesigner.pictureFrom' | translate: { site } }}</small> }
          </span>
        }
      }
      @case ('button') {
        <span [class]="part.plain ? 'mail-link' : 'mail-button'"><ng-container [ngTemplateOutlet]="said" [ngTemplateOutletContext]="{ $implicit: part.label, type: 'button' }" /></span>
      }
      @case ('divider') { <hr /> }
      @case ('spacer') { <div [style.block-size.px]="part.height ?? 16"></div> }
      @case ('columns') {
        <div class="mail-columns">
          @for (column of part.columns; track $index) { <div>@for (inner of column; track $index) { <xrm-email-block [block]="inner" [names]="names()" /> }</div> }
        </div>
      }
      @case ('dynamic') { @for (inner of part.default ?? []; track $index) { <xrm-email-block [block]="inner" [names]="names()" /> } }
    }

    <ng-template #said let-text let-type="type">
      @for (piece of piecesOf(text); track $index) {
        @if (piece.value === undefined) { <span>{{ piece.text }}</span> } @else { <span class="mail-value" [attr.title]="piece.text">{{ names()[piece.value] || piece.value }}</span> }
      } @empty { <span class="mail-empty">{{ 'emailDesigner.blocks.' + type | translate }}</span> }
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; padding: 8px 24px; color: var(--mail-text); font: 15px/1.6 Tahoma, Arial, sans-serif; overflow-wrap: anywhere; }
    /* A space and a row of columns take their own room. */
    :host:has(> div) { padding: 0; }
    p { margin: 0 0 12px; white-space: pre-line; }
    .mail-heading { margin: 0; color: var(--mail-ink); font-size: 26px; font-weight: 700; line-height: 1.3; }
    .mail-heading[data-level='2'] { font-size: 21px; }
    .mail-heading[data-level='3'] { font-size: 17px; }
    img { display: block; max-inline-size: 100%; block-size: auto; }
    .mail-picture { display: grid; justify-items: center; align-content: center; gap: .25rem; min-block-size: 8rem; max-inline-size: 100%; padding: 1rem; border-radius: 4px; background: var(--mail-ground); text-align: center; }
    .mail-picture > i { font-size: 1.75rem; }
    .mail-button { display: inline-block; padding: 12px 24px; border-radius: 6px; background: var(--mail-colour); color: var(--mail-paper); font-weight: 700; line-height: 1.2; }
    .mail-link { color: var(--mail-colour); font-size: 14px; text-decoration: underline; }
    hr { margin: 8px 0; border: 0; border-block-start: 1px solid var(--mail-line); }
    .mail-columns { display: grid; grid-auto-columns: minmax(0, 1fr); grid-auto-flow: column; align-items: start; }
    .mail-value { padding-inline: .25em; border-radius: 4px; background: color-mix(in srgb, var(--mail-colour) 14%, transparent); }
    .mail-button .mail-value { background: color-mix(in srgb, var(--mail-paper) 25%, transparent); }
    .mail-empty { opacity: .6; }
  `,
})
export class EmailBlockComponent {
  private readonly document = inject(DOCUMENT);

  readonly block = input.required<EmailBlock>();
  /** What the values of a reader are called, by their names in the design. */
  readonly names = input<Readonly<Record<string, string>>>({});

  protected readonly piecesOf = piecesOf;

  /** Whether this page may fetch a picture: only one of this deployment's own. */
  protected isHere(address: string): boolean { return address.startsWith('data:image/') || this.address(address)?.origin === this.document.location.origin; }

  protected siteOf(address: string): string { return this.address(address)?.host ?? ''; }

  private address(text: string): URL | null {
    try { return new URL(text); } catch { return null; }
  }
}
