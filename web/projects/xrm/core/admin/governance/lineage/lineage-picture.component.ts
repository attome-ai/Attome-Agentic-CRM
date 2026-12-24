import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { CARD, type LineageRow, type Wire, lineagePicture } from './lineage-rows';
import { LineageWords } from './lineage-words';
import type { Direction } from './lineage.service';

let nextId = 0;

/** What uses what as a picture: a card for each thing, a line from what is used to what uses it. A card goes on from there. */
@Component({
  selector: 'xrm-lineage-picture',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="map" role="group" [attr.aria-label]="'lineage.picture' | translate">
      <div class="plane" [style.inline-size.px]="picture().width" [style.block-size.px]="picture().height">
        <svg [attr.width]="picture().width" [attr.height]="picture().height" aria-hidden="true">
          <defs><marker [attr.id]="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="head" d="M0,1 L9,5 L0,9 z" /></marker></defs>
          @for (line of picture().lines; track line.key) { <path class="line" [attr.d]="line.path" [attr.marker-end]="'url(#' + arrow + ')'" /> }
        </svg>
        @for (card of picture().cards; track card.key) {
          @if (card.row; as row) {
            <button type="button" class="thing" [attr.data-card]="card.key" [style.inset-inline-start.px]="card.x" [style.inset-block-start.px]="card.y" [style.inline-size.px]="size.width" [style.block-size.px]="size.height"
                    [title]="row.label" (click)="followed.emit(row)">
              <span class="name" dir="auto">{{ row.label }}</span><span class="kind">{{ words.kind(row) }}</span>
            </button>
          } @else {
            <div class="thing start" data-card="start" [style.inset-inline-start.px]="card.x" [style.inset-block-start.px]="card.y" [style.inline-size.px]="size.width" [style.block-size.px]="size.height" [title]="start()">
              <strong class="name" dir="auto">{{ start() }}</strong>
            </div>
          }
        }
      </div>
    </div>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .map { overflow: auto; max-block-size: 70vh; padding: 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg-alt); }
    .plane { position: relative; }
    svg { position: absolute; inset: 0; overflow: visible; }
    :host-context([dir='rtl']) svg { transform: scaleX(-1); }
    .line { fill: none; stroke: var(--color-text-secondary); stroke-width: 1.5; opacity: .5; }
    .head { fill: var(--color-text-secondary); }
    .thing { position: absolute; display: grid; align-content: center; justify-items: stretch; gap: 0; padding: .25rem .75rem; border: 1px solid var(--color-border); border-radius: var(--radius);
             background: var(--color-bg-alt); color: var(--color-text-primary); text-align: start; }
    button.thing:hover { border-color: var(--color-accent); background: var(--color-accent-soft); }
    .start { border-color: var(--color-accent); background: var(--color-accent-soft); }
    .name { overflow: hidden; font-size: var(--text-label); font-weight: 600; line-height: 1.25rem; text-overflow: ellipsis; white-space: nowrap; }
    .kind { color: var(--color-text-secondary); font-size: var(--text-note); font-weight: 400; line-height: 1rem; }
  `,
})
export class LineagePictureComponent {
  protected readonly words = inject(LineageWords);

  readonly rows = input.required<readonly LineageRow[]>();
  readonly wires = input.required<readonly Wire[]>();
  readonly direction = input.required<Direction>();
  /** What the walk began at. */
  readonly start = input.required<string>();
  readonly followed = output<LineageRow>();

  protected readonly size = CARD;
  protected readonly arrow = `lineage-arrow-${++nextId}`;
  protected readonly picture = computed(() => lineagePicture(this.rows(), this.wires(), this.direction()));
}
