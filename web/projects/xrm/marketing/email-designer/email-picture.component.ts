import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { EmailBlock } from './email-design';

/** The field a design is drawn small on. */
const [WIDTH, HEIGHT, EDGE] = [60, 72, 6];

/** A design drawn small: SVG path data for its headings, its texts and pictures, its buttons and links. Pure. */
export function pictureOf(blocks: readonly EmailBlock[]): Readonly<Record<'ink' | 'soft' | 'accent', string>> {
  const drawn = { ink: '', soft: '', accent: '' };
  const box = (kind: keyof typeof drawn, x: number, y: number, width: number, height: number): void => {
    if (y + height <= HEIGHT - EDGE) drawn[kind] += `M${x} ${y}h${width.toFixed(1)}v${height}h-${width.toFixed(1)}z`;
  };
  const draw = (block: EmailBlock, x: number, y: number, width: number): number => {
    switch (block.type) {
      case 'heading': { const height = (block.level ?? 1) > 1 ? 2.5 : 4; box('ink', x, y, width * 0.75, height); return y + height + 3; }
      case 'text': [1, 0.95, 0.6].forEach((part, at) => box('soft', x, y + at * 3.5, width * part, 1.5)); return y + 13;
      case 'image': box('soft', x, y, width, 16); return y + 19;
      case 'button': box('accent', x, y, width * (block.plain ? 0.35 : 0.45), block.plain ? 1.5 : 6); return y + (block.plain ? 4.5 : 9);
      case 'divider': box('soft', x, y, width, 0.75); return y + 4;
      case 'columns': {
        const each = (width - 4 * (block.columns.length - 1)) / Math.max(1, block.columns.length);
        return Math.max(y, ...block.columns.map((column, at) => column.reduce((from, inner) => draw(inner, x + at * (each + 4), from, each), y)));
      }
      default: return y;
    }
  };
  blocks.reduce((from, block) => draw(block, EDGE, from, WIDTH - 2 * EDGE), EDGE);
  return drawn;
}

/** A design as a small picture of itself: `<xrm-email-picture [blocks]="…" />`. */
@Component({
  selector: 'xrm-email-picture',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let drawn = picture();
    <svg viewBox="0 0 60 72" aria-hidden="true"><path class="soft" [attr.d]="drawn.soft" /><path class="ink" [attr.d]="drawn.ink" /><path [attr.d]="drawn.accent" /></svg>
  `,
  styles: `
    :host { display: grid; place-items: center; padding: .75rem; border-radius: var(--radius); background: var(--color-surface-muted); }
    svg { inline-size: 5.625rem; block-size: 6.75rem; border: 1px solid var(--color-border); border-radius: .25rem; background: var(--color-bg-alt); fill: var(--color-accent); }
    .ink { fill: var(--color-text-primary); }
    .soft { fill: var(--color-border); }
  `,
})
export class EmailPictureComponent {
  readonly blocks = input.required<readonly EmailBlock[]>();
  protected readonly picture = computed(() => pictureOf(this.blocks()));
}
