import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import type { CanvasNode } from './canvas.component';

/** A small drawing of one colour, on a field of 48 by 28: what is filled, what is filled lightly, and lines. SVG path data. */
export interface ToolPicture { readonly solid?: string; readonly soft?: string; readonly line?: string }

/** Where a tool goes: pressed, it is put where it belongs; dragged, where it is let go. */
export interface ToolHome {
  insert(part: CanvasNode): boolean;
  dragNew(part: CanvasNode, event?: DragEvent): void;
  dragEnd(): void;
}

/** Something a designer can add: its name in words, its icon, and the part it makes. */
export interface Tool {
  key: string;
  label: string;
  icon: string;
  /** What it looks like, in place of the icon. */
  picture?: ToolPicture;
  /** A second line under the name. */
  note?: string;
  make: () => CanvasNode;
  /** Adds it another way than at the chosen place; `false` when it cannot go anywhere. */
  add?: () => boolean;
}

/** From this many on, a list of tools has a search box. */
const SEARCH_FROM = 9;
/** How many show at once; the search finds the others. */
const MOST = 60;

/**
 * What can be added in a designer: click to put it into (or after) what is
 * chosen, or drag it to its place. When there is nowhere for it to go, the
 * list says what is missing (`refusal`). `tiles` sets things that are known
 * by their looks two to a row, each under its picture.
 */
@Component({
  selector: 'xrm-tool-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (tools().length >= searchFrom) {
      <input type="search" [attr.aria-label]="searchLabel()" [placeholder]="searchLabel()" [value]="search()" (input)="search.set(typed($event))" />
    }
    @if (refused()) { <p class="notice" data-tone="warning" role="alert">{{ refusal() }}</p> }
    <ul class="tools" [class.tiles]="tiles()">
      @for (t of shown(); track t.key) {
        <li>
          <button type="button" class="tool" draggable="true" [attr.data-add]="t.key" [attr.title]="tiles() && t.note ? t.note : null" (click)="add(t)"
                  (dragstart)="canvas()?.dragNew(t.make(), $event)" (dragend)="canvas()?.dragEnd()">
            @if (t.picture; as p) {
              <svg viewBox="0 0 48 28" aria-hidden="true">
                @if (p.soft) { <path class="soft" [attr.d]="p.soft" /> }
                @if (p.solid) { <path [attr.d]="p.solid" /> }
                @if (p.line) { <path class="line" [attr.d]="p.line" /> }
              </svg>
            } @else { <i [class]="t.icon" aria-hidden="true"></i> }
            <span class="tool-text"><span dir="auto">{{ t.label }}</span>@if (t.note && !tiles()) { <small dir="auto">{{ t.note }}</small> }</span>
            @if (!tiles()) { <i class="las la-grip-lines" aria-hidden="true"></i> }
          </button>
        </li>
      } @empty {
        <li class="muted">{{ search() ? ('ui.nothingFound' | translate) : empty() }}</li>
      }
      @if (found().length > shown().length) { <li class="muted">{{ 'ui.more' | translate: { n: found().length - shown().length } }}</li> }
    </ul>
  `,
  styles: [`
    :host { display: grid; gap: .5rem; }
    input { inline-size: 100%; }
    .tools { display: grid; gap: .375rem; margin: 0; padding: 0; list-style: none; }
    .tool { display: flex; align-items: center; gap: .625rem; inline-size: 100%; min-block-size: var(--control-height); padding: .25rem .625rem; border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-bg-alt); color: var(--color-text-primary); font-weight: 500; text-align: start; cursor: grab; }
    .tool:hover { border-color: var(--color-accent); }
    .tool > i { flex: none; color: var(--color-text-secondary); font-size: 1.0625rem; }
    .tool-text { display: grid; flex: 1; min-inline-size: 0; overflow-wrap: anywhere; }
    small { color: var(--color-text-secondary); font-size: var(--text-note); font-weight: 400; }
    svg { flex: none; inline-size: 3rem; block-size: 1.75rem; color: var(--color-accent); fill: currentcolor; }
    .soft { opacity: .4; }
    .line { fill: none; stroke: currentcolor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .tiles > li { display: grid; }
    .tiles > .muted { grid-column: 1 / -1; }
    .tiles .tool { flex-direction: column; justify-content: center; gap: .375rem; padding: .625rem .375rem .5rem; font-size: var(--text-label); text-align: center; }
    .tiles .tool-text { flex: none; }
    .tiles .tool > i { font-size: 1.5rem; }
  `],
})
export class ToolListComponent {
  readonly tools = input.required<readonly Tool[]>();
  readonly canvas = input<ToolHome | undefined>();
  readonly searchLabel = input('');
  /** What to say while there is nothing to add. */
  readonly empty = input('');
  /** What to say when the chosen tool has nowhere to go. */
  readonly refusal = input('');
  /** Two to a row, each under its picture. */
  readonly tiles = input(false, { transform: booleanAttribute });

  protected readonly searchFrom = SEARCH_FROM;
  protected readonly search = signal('');
  protected readonly refused = signal(false);
  protected readonly shown = computed(() => this.found().slice(0, MOST));
  protected readonly found = computed(() => {
    const text = this.search().trim().toLocaleLowerCase();
    return text ? this.tools().filter(t => `${t.label} ${t.note ?? ''}`.toLocaleLowerCase().includes(text)) : this.tools();
  });

  add(tool: Tool): void {
    this.refused.set((tool.add ? tool.add() : this.canvas()?.insert(tool.make())) === false);
  }

  protected typed(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }
}
