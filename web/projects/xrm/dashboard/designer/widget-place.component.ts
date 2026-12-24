import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { DashboardDesign } from './dashboard-design';
import { type Place, settled } from './layout';

const SIDES = ['col', 'row', 'w', 'h'] as const;

/**
 * Where a widget stands and how large it is, in numbers: the same that
 * dragging it and its corner do. It can also go to another page.
 */
@Component({
  selector: 'xrm-widget-place',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <details class="more" data-testid="widget-place">
      <summary>{{ 'dashboardDesigner.place' | translate }}</summary>
      <div class="sides">
        @for (side of sides; track side) {
          <label class="field"><span>{{ 'dashboardDesigner.sides.' + side | translate }}</span>
            <input type="number" min="1" step="1" [max]="most(side)" [attr.data-side]="side" [value]="shown(side)" (change)="set(side, $any($event.target))" /></label>
        }
      </div>
      @if (design.pages().length > 1) {
        <label class="field"><span>{{ 'dashboardDesigner.onPage' | translate }}</span>
          <select data-testid="widget-page" (change)="design.moveTo($any($event.target).value)">
            @for (page of design.pages(); track page.id) { <option [value]="page.id" [selected]="page.id === design.page()?.id">{{ design.nameOf(page) }}</option> }
          </select>
        </label>
      }
      <p class="hint">{{ 'dashboardDesigner.placeHint' | translate }}</p>
    </details>
  `,
  styles: `
    .more > summary { font-size: var(--text-label); }
    .sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; margin-block: .75rem; }
    .hint { margin: .75rem 0 0; }
  `,
})
export class WidgetPlaceComponent {
  protected readonly design = inject(DashboardDesign);
  protected readonly sides = SIDES;

  private readonly at = computed(() => this.design.widget()?.props.at ?? { col: 0, row: 0, w: 1, h: 1 });
  private readonly columns = computed(() => this.design.page()?.props.grid.columns ?? 1);

  /** A place counts from 1 for a person. */
  protected shown(side: keyof Place): number { return this.at()[side] + (side === 'col' || side === 'row' ? 1 : 0); }
  protected most(side: keyof Place): number | null { return side === 'col' ? this.columns() - this.at().w + 1 : side === 'w' ? this.columns() - this.at().col : null; }

  protected set(side: keyof Place, box: HTMLInputElement): void {
    const [page, widget, typed] = [this.design.page(), this.design.widget(), Math.round(box.valueAsNumber)];
    if (!page || !widget) return;
    if (Number.isFinite(typed)) {
      const value = Math.min(this.most(side) ?? Infinity, Math.max(1, typed)) - (side === 'col' || side === 'row' ? 1 : 0);
      const places = new Map(page.children.map(({ id, props }) => [id, id === widget.id ? { ...props.at, [side]: value } : props.at]));
      const moves = this.design.moves(page, settled(places, new Set([widget.id])));
      if (moves.length) this.design.exec(moves);
    }
    box.value = String(this.shown(side));
  }
}
