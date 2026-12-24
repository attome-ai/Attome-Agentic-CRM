import { Injectable, computed, inject, signal } from '@angular/core';
import { LangService } from '@attome/base';
import type { Nudge } from '@attome/xrm/canvas';

import { DashboardDesign } from './dashboard-design';
import type { BoardPage, BoardWidget } from './dashboard-doc';
import { type Grid, type Place, cellAt, cellsIn, gridOf, moved, settled, sized } from './layout';

/** How far a pointer travels before it moves something and does not just click it. */
const HOLD_PX = 4;
/** How near the edge of what scrolls a pointer has to be to scroll it, and by how much each time. */
const EDGE_PX = 48;
const SCROLL_PX = 16;
const NEW = 'new';

/** The nearest part of the screen around an element that scrolls. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * Moves widgets over their page's grid and makes them larger or smaller: by
 * pointer, by key, and a new one from the palette to where it is dropped.
 * What stands in the way makes room while it is still moving; letting go is
 * one step that undo takes back.
 */
@Injectable()
export class BoardPlacing {
  private readonly design = inject(DashboardDesign);
  private readonly lang = inject(LangService);

  /** Where everything stands while something is moved; null while nothing is. */
  private readonly live = signal<ReadonlyMap<string, Place> | null>(null);
  private readonly held = signal<ReadonlySet<string>>(new Set());
  /** Where a new widget would land. */
  readonly ghost = computed(() => this.live()?.get(NEW) ?? null);

  /** Where a widget stands right now. */
  placeOf({ id, props }: BoardWidget): Place { return this.live()?.get(id) ?? props.at; }
  holds(id: string): boolean { return this.held().has(id); }

  // ── By pointer ───────────────────────────────────────────────

  /** A pointer went down on a widget, or on the corner that changes its size. */
  grab(event: PointerEvent, widget: BoardWidget, sizing = false): void {
    const box = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-widget]');
    const [grid, page] = [box?.closest<HTMLElement>('[data-grid]'), this.design.page()];
    if (event.button !== 0 || !event.isPrimary || !box || !grid || !page) return;
    // The corner lies on the widget, which would hear of it too.
    event.stopPropagation();
    const chosen = this.design.chosen();
    const together = !sizing && chosen.some(({ id }) => id === widget.id) ? chosen : [widget];
    const from = this.pointIn(grid, event);
    const listening = new AbortController();
    const move = (now: PointerEvent): void => {
      if (now.pointerId !== event.pointerId) return;
      const to = this.pointIn(grid, now);
      if (!this.live()) {
        if (Math.hypot(to.x - from.x, to.y - from.y) < HOLD_PX) return;
        box.setPointerCapture?.(event.pointerId);
        if (together.length === 1) this.design.choose(widget.id);
        this.held.set(new Set(together.map(({ id }) => id)));
      }
      const { across, down } = cellsIn(to.x - from.x, to.y - from.y, this.gridIn(grid, page));
      this.live.set(this.stepped(page, together, across, down, sizing));
      this.scrollAt(grid, now.clientY);
    };
    const end = (done: boolean): void => {
      listening.abort();
      const places = this.live();
      this.letGo();
      if (!places) return;
      // The click that follows was the end of this, not a choice.
      box.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => box.removeEventListener('click', swallow, { capture: true }));
      if (done) this.put(page, places);
    };
    const on = { signal: listening.signal };
    window.addEventListener('pointermove', move, on);
    window.addEventListener('pointerup', () => end(true), on);
    window.addEventListener('pointercancel', () => end(false), on);
    // Escape lets everything stand where it stood.
    window.addEventListener('keydown', key => { if (key.key === 'Escape' && this.live()) { key.stopPropagation(); end(false); } }, { ...on, capture: true });
  }

  /** Where a pointer is on the grid, counted from the side a line begins. */
  private pointIn(grid: HTMLElement, { clientX, clientY }: MouseEvent): { x: number; y: number } {
    const { left, right, top } = grid.getBoundingClientRect();
    return { x: this.lang.isRtl() ? right - clientX : clientX - left, y: clientY - top };
  }
  private gridIn(grid: HTMLElement, page: BoardPage): Grid { return gridOf(grid.clientWidth, page.props.grid); }

  private scrollAt(grid: HTMLElement, y: number): void {
    const scroller = scrollerOf(grid);
    if (!scroller) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    if (y < top + EDGE_PX) scroller.scrollTop -= SCROLL_PX;
    else if (y > bottom - EDGE_PX) scroller.scrollTop += SCROLL_PX;
  }

  // ── By key ───────────────────────────────────────────────────

  nudge({ across, down, size }: Nudge): void {
    const [page, chosen, last] = [this.design.page(), this.design.chosen(), this.design.widget()];
    if (page && last) this.put(page, this.stepped(page, size ? [last] : chosen, across, down, size));
  }

  // ── A new one from the palette ───────────────────────────────

  over(event: DragEvent): void {
    const [page, widget, grid] = [this.design.page(), this.design.dragged(), event.currentTarget as HTMLElement];
    if (!page || !widget) return;
    event.preventDefault();
    event.stopPropagation();
    const { x, y } = this.pointIn(grid, event);
    const at = widget.props.at;
    const place: Place = { ...at, w: Math.min(at.w, page.props.grid.columns), ...cellAt(x, y, at.w, this.gridIn(grid, page)) };
    const ghost = this.ghost();
    if (ghost?.col === place.col && ghost.row === place.row) return;
    this.live.set(settled(new Map([...page.children.map(({ id, props }) => [id, props.at] as const), [NEW, place] as const]), new Set([NEW])));
  }

  drop(event: DragEvent): void {
    const [widget, place] = [this.design.dragged(), this.ghost()];
    event.preventDefault();
    event.stopPropagation();
    this.letGo();
    this.design.canvas()?.dragEnd();
    if (widget) this.design.add([widget], place ?? undefined);
  }

  /** Nothing is moved any more; everything stands where it is stored. */
  letGo(): void {
    this.live.set(null);
    this.held.set(new Set());
  }

  // ── What it comes to ─────────────────────────────────────────

  private stepped(page: BoardPage, widgets: readonly BoardWidget[], across: number, down: number, sizing: boolean): Map<string, Place> {
    const { columns } = page.props.grid;
    const from = widgets.map(({ props }) => props.at);
    const to = sizing ? from.map(at => sized(at, across, down, columns)) : moved(from, across, down, columns);
    const ids = widgets.map(({ id }) => id);
    return settled(new Map([...page.children.map(({ id, props }) => [id, props.at] as const), ...ids.map((id, n) => [id, to[n]] as const)]), new Set(ids));
  }

  private put(page: BoardPage, places: ReadonlyMap<string, Place>): void {
    const moves = this.design.moves(page, places);
    if (moves.length) this.design.exec(moves);
  }
}

function swallow(event: Event): void {
  event.stopPropagation();
  event.preventDefault();
}
