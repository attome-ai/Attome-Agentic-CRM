import {
  ChangeDetectionStrategy, Component, Directive, ElementRef, TemplateRef, computed, contentChild, effect, inject, input,
  output, signal, untracked, viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslatePipe } from '@attome/base';

import { CommandStack } from './command-stack';
import { EditCommand, escapeSegment, valueAt } from './commands';

/** A node of the tree under edit: an object, with its children in `childrenKey`. */
export type CanvasNode = Record<string, unknown>;

/** One node where it sits. */
export interface PlacedNode {
  path: string;
  node: CanvasNode;
  depth: number;
  /** The array holding it (`<parent>/<childrenKey>`), `null` for the root. */
  listPath: string | null;
  index: number;
  container: boolean;
}

/** Another editor, and the node they have selected. */
export interface CanvasPresence { name: string; path: string | null; }

/** The tree in reading order, each node with its pointer. Pure. */
export function flatten(doc: unknown, rootPath: string, childrenKey: string): PlacedNode[] {
  const out: PlacedNode[] = [];
  let root: unknown;
  try {
    root = rootPath === '' ? doc : valueAt(doc, rootPath);
  } catch {
    return out;
  }
  const walk = (node: unknown, path: string, depth: number, listPath: string | null, index: number) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const children = (node as CanvasNode)[childrenKey];
    out.push({ path, node: node as CanvasNode, depth, listPath, index, container: Array.isArray(children) });
    if (Array.isArray(children)) {
      const list = `${path}/${childrenKey}`;
      children.forEach((child, i) => walk(child, `${list}/${i}`, depth + 1, list, i));
    }
  };
  walk(root, rootPath, 0, null, 0);
  return out;
}

/**
 * `path` as it reads once the item at `fromList/fromIndex` is removed: a
 * later sibling, or anything under one, moves up by one. Pure.
 */
export function afterRemoval(path: string, fromList: string, fromIndex: number): string {
  const prefix = `${fromList}/`;
  if (!path.startsWith(prefix)) return path;
  const rest = path.slice(prefix.length);
  const cut = rest.indexOf('/');
  const segment = cut === -1 ? rest : rest.slice(0, cut);
  const k = Number(segment);
  if (!Number.isInteger(k) || k <= fromIndex) return path;
  return `${prefix}${k - 1}${cut === -1 ? '' : rest.slice(cut)}`;
}

/**
 * The move command that puts the node at `from` into `list` at `index`
 * (before the node there), both named as the tree stands now. The server
 * reads the destination after the removal (RFC 6902), so it is rewritten
 * for that. Pure.
 */
export function moveCommand(from: string, fromList: string | null, fromIndex: number, list: string, index: number): EditCommand {
  if (fromList === null) return { op: 'move', from, to: `${list}/${index}` };
  const to = fromList === list && fromIndex < index ? index - 1 : index;
  return { op: 'move', from, to: `${afterRemoval(list, fromList, fromIndex)}/${to}` };
}

/** What a node is called when the designer has no better word: its title, label or text, else its id. Pure. */
export function plainName(node: CanvasNode): string {
  const props = node['props'] as Record<string, unknown> | undefined;
  const title = props?.['title_en'] ?? props?.['label_en'] ?? props?.['text_en'] ?? props?.['label'] ?? props?.['name'] ?? node['id'];
  return typeof title === 'string' ? title : '';
}

/** Where a dragged part would land, and how that is shown on the part under the pointer. */
interface Spot { list: string; index: number; path: string; edge: 'before' | 'after' | 'inside'; inline: boolean }

/** What is being dragged: a part of the tree, or a new one from the palette. */
export interface Dragged { node: CanvasNode; from: PlacedNode | null }

/** Alt and an arrow on a part that stands freely: a step in reading order (`across`) or down; with Shift, its size. */
export interface Nudge { part: PlacedNode; across: -1 | 0 | 1; down: -1 | 0 | 1; size: boolean }

const NONE: readonly PlacedNode[] = [];
/** The arrow keys, as a step to the right and a step down. */
const ARROWS: Readonly<Record<string, readonly [-1 | 0 | 1, -1 | 0 | 1]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** How close to an edge of a part (in px) the pointer must be to drop beside it, not in it. */
const EDGE = 10;

/** Whether a part's siblings sit next to it rather than under it. */
function sideBySide(element: HTMLElement | null): boolean {
  const list = element?.parentElement;
  if (!list) return false;
  const style = getComputedStyle(list);
  if (style.display.includes('grid')) return style.gridTemplateColumns.split(' ').filter(Boolean).length > 1;
  return style.display.includes('flex') && !style.flexDirection.startsWith('column');
}

/** Whether the pointer is past the middle of `element`, in reading order. */
function pastMiddle(event: DragEvent, element: HTMLElement | null, inline: boolean): boolean {
  if (!element) return false;
  const box = element.getBoundingClientRect();
  if (!inline) return event.clientY > box.top + box.height / 2;
  const past = event.clientX > box.left + box.width / 2;
  return getComputedStyle(element).direction === 'rtl' ? !past : past;
}

/** Whether the pointer is at the start or the end edge of `element`. */
function nearEdge(event: DragEvent, element: HTMLElement | null): boolean {
  if (!element) return false;
  const box = element.getBoundingClientRect();
  return event.clientY - box.top < EDGE || box.bottom - event.clientY < EDGE;
}

/**
 * How a designer draws one part, given inside `<xrm-canvas>`:
 * `<ng-template [xrmPart]="doc.root" let-node let-part="part">`. The input is
 * only there so the template knows the node's type. Where the part's own
 * parts go, the drawing puts `<xrm-parts [of]="part" />`.
 */
@Directive({ selector: 'ng-template[xrmPart]', standalone: true })
export class PartDirective<T> {
  readonly xrmPart = input.required<T | null | undefined>();
  readonly template = inject<TemplateRef<{ $implicit: T; part: PlacedNode }>>(TemplateRef);
  static ngTemplateContextGuard<T>(_dir: PartDirective<T>, _ctx: unknown): _ctx is { $implicit: T; part: PlacedNode } { return true; }
}

/**
 * Y14-T1 — the canvas every designer edits on: the thing itself, drawn by
 * the designer (`xrmPart`), each part of which can be chosen, dragged and
 * changed. Every change is an edit command (`commands.ts`), so undo and redo
 * are unlimited and what changed since the last save is exactly the command
 * list the server takes.
 *
 * - A click chooses a part; Ctrl or Cmd adds to the choice. The chosen part
 *   shows buttons to move it up or down and to remove it.
 * - Drag a part, or a new one from the palette (`dragNew`), to where a line
 *   shows; `allows` says what may go into what, so nothing lands where it
 *   cannot be saved.
 * - Keyboard: arrows move the choice; Alt and an arrow moves the part among
 *   its neighbours; Delete removes all that is chosen; Ctrl+Z undoes; Ctrl+Y
 *   or Ctrl+Shift+Z redoes; Escape clears the choice.
 * - Parts that stand freely, like the widgets of a grid, are not `ordered`:
 *   the designer moves them itself, by pointer or when the canvas says a key
 *   asks for it (`nudged`).
 * - Other editors' choices show as named badges (`presence`).
 *
 * What a part is set to is changed beside the canvas (`xrm-part-settings`).
 */
@Component({
  selector: 'xrm-canvas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslatePipe],
  template: `
    <div class="cv" role="tree" tabindex="0" aria-multiselectable="true" [attr.aria-label]="'canvas.tree' | translate"
         [attr.aria-activedescendant]="activeId()" (keydown)="onKey($event)" data-testid="canvas-tree">
      @if (root(); as r) { <ng-container [ngTemplateOutlet]="one" [ngTemplateOutletContext]="{ $implicit: r }" /> }
    </div>

    <ng-template #one let-p>
      <div role="treeitem" class="cv-part" data-testid="canvas-node" tabindex="-1"
           [id]="idOf(p.path)" [attr.aria-level]="p.depth + 1" [attr.aria-selected]="selected().includes(p.path)" [attr.aria-label]="nameOf()(p.node)"
           [class.cv-root]="!p.listPath" [class.cv-on]="selected().includes(p.path)" [style]="placeOf()(p.node)"
           [attr.data-path]="p.path" [attr.data-drop]="edgeAt(p.path)" [attr.data-inline]="spot()?.inline || null" [draggable]="!!p.listPath && ordered()(p.node)"
           (click)="pick(p, $event)" (keydown.enter)="pick(p, $event)"
           (dragstart)="dragStart(p, $event)" (dragover)="dragOver($event, p)" (drop)="drop($event, p)" (dragend)="dragEnd()">
        @if (drawing(); as d) {
          <ng-container [ngTemplateOutlet]="d.template" [ngTemplateOutletContext]="{ $implicit: p.node, part: p }" />
        } @else {
          <span dir="auto">{{ nameOf()(p.node) }}</span>
          @for (c of childrenOf(p.path); track c.path) { <ng-container [ngTemplateOutlet]="one" [ngTemplateOutletContext]="{ $implicit: c }" /> }
        }
        @for (o of presenceAt(p.path); track o.name) { <span class="cv-presence" data-testid="canvas-presence">{{ o.name }}</span> }
        @if (focus()?.path === p.path && p.listPath) {
          <span class="cv-tools" data-testid="canvas-tools">
            @if (ordered()(p.node)) {
              <button type="button" [disabled]="p.index === 0" [attr.aria-label]="'canvas.earlier' | translate" [attr.title]="'canvas.earlier' | translate"
                      (click)="step(p, -1, $event)"><i class="las la-arrow-up" aria-hidden="true"></i></button>
              <button type="button" [disabled]="p.index >= childCount(p) - 1" [attr.aria-label]="'canvas.later' | translate" [attr.title]="'canvas.later' | translate"
                      (click)="step(p, 1, $event)"><i class="las la-arrow-down" aria-hidden="true"></i></button>
            }
            <button type="button" class="danger" data-testid="canvas-remove" [attr.aria-label]="'canvas.remove' | translate" [attr.title]="'canvas.remove' | translate"
                    (click)="remove(p, $event)"><i class="las la-trash" aria-hidden="true"></i></button>
          </span>
        }
      </div>
    </ng-template>
  `,
  styles: [`
    :host { display: block; }
    .cv { border-radius: var(--radius); }
    .cv:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 6px; }
    .cv-part { position: relative; min-inline-size: 0; border-radius: var(--radius); outline: 2px solid transparent; outline-offset: 2px; }
    .cv-part[draggable='true'] { cursor: grab; }
    .cv-part:focus-visible { outline-color: var(--color-accent); }
    .cv-part:not(.cv-root, .cv-on):hover:not(:has(.cv-part:hover)) { outline-color: var(--color-border); }
    .cv-on:not(.cv-root) { outline-color: var(--color-accent); }
    .cv-tools { position: absolute; inset-block-start: -1rem; inset-inline-end: .5rem; z-index: 2; display: inline-flex; border-radius: var(--radius); background: var(--color-accent); color: var(--color-on-accent); box-shadow: var(--shadow-pop); cursor: default; }
    .cv-tools button { display: inline-grid; place-items: center; inline-size: 2rem; block-size: 1.75rem; padding: 0; border: 0; border-radius: var(--radius); background: none; color: inherit; font-size: 1rem; cursor: pointer; }
    .cv-tools button:hover:not(:disabled) { background: color-mix(in srgb, currentcolor 20%, transparent); }
    .cv-tools button:focus-visible { outline: 2px solid currentcolor; outline-offset: -3px; }
    .cv-tools button:disabled { opacity: .45; cursor: default; }
    .cv-presence { position: absolute; inset-block-start: -.625rem; inset-inline-start: .5rem; z-index: 2; padding-inline: .5rem; border-radius: var(--radius-round); background: var(--color-warning-soft); color: var(--color-text-primary); font-size: var(--text-note); }
    .cv-part[data-drop='inside'] { outline: 2px dashed var(--color-accent); background: var(--color-accent-soft); }
    .cv-part:is([data-drop='before'], [data-drop='after'])::after { content: ''; position: absolute; z-index: 3; border-radius: 2px; background: var(--color-accent); }
    .cv-part:is([data-drop='before'], [data-drop='after']):not([data-inline])::after { inset-inline: 0; block-size: 3px; }
    .cv-part[data-drop='before']:not([data-inline])::after { inset-block-start: -.375rem; }
    .cv-part[data-drop='after']:not([data-inline])::after { inset-block-end: -.375rem; }
    .cv-part[data-inline]:is([data-drop='before'], [data-drop='after'])::after { inset-block: 0; inline-size: 3px; }
    .cv-part[data-inline][data-drop='before']::after { inset-inline-start: -.375rem; }
    .cv-part[data-inline][data-drop='after']::after { inset-inline-end: -.375rem; }
  `],
})
export class CanvasComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The document to edit. */
  readonly doc = input.required<unknown>();
  /** Where the tree's root is in the document (a JSON Pointer; `''` for the document itself). */
  readonly rootPath = input('/root');
  /** The member holding a node's children. */
  readonly childrenKey = input('children');
  /** What a part is called, for the settings, for screen readers and where it can be moved to. */
  readonly nameOf = input<(node: CanvasNode) => string>(plainName);
  /** Whether `child` may sit in `parent`. */
  readonly allows = input<(child: CanvasNode, parent: CanvasNode) => boolean>(() => true);
  /** A style for the box around a part (its place in a grid). */
  readonly placeOf = input<(node: CanvasNode) => string>(() => '');
  /** Whether a part has a place among its neighbours, to be dragged from and moved along; one that stands freely has not. */
  readonly ordered = input<(node: CanvasNode) => boolean>(() => true);
  /** The part new ones go into while none is chosen (the open tab of a form). */
  readonly open = input<string | null>(null);
  /** Other editors and what they have selected. */
  readonly presence = input<readonly CanvasPresence[]>([]);

  /** The document after every change. */
  readonly changed = output<unknown>();
  /** The selection, by path. */
  readonly selectionChange = output<string[]>();
  /** A key asks for another place or size of a part that stands freely. */
  readonly nudged = output<Nudge>();

  protected readonly drawing = contentChild(PartDirective);
  /** Draws one part with its box; `xrm-parts` uses it. */
  readonly one = viewChild<TemplateRef<{ $implicit: PlacedNode }>>('one');

  readonly stack = signal(new CommandStack<unknown>(null));
  readonly selected = signal<string[]>([]);
  protected readonly spot = signal<Spot | null>(null);
  /** What is being dragged over the canvas right now. */
  readonly dragging = signal<Dragged | null>(null);

  readonly placed = computed(() => flatten(this.stack().doc(), this.rootPath(), this.childrenKey()));
  protected readonly root = computed(() => this.placed()[0] ?? null);
  private readonly byPath = computed(() => new Map(this.placed().map(p => [p.path, p] as const)));
  private readonly byList = computed(() => {
    const lists = new Map<string, PlacedNode[]>();
    for (const p of this.placed()) {
      if (!p.listPath) continue;
      const list = lists.get(p.listPath);
      if (list) list.push(p); else lists.set(p.listPath, [p]);
    }
    return lists;
  });
  /** The part whose settings show: the last one chosen. */
  readonly focus = computed(() => {
    const last = this.selected().at(-1);
    return last ? this.byPath().get(last) ?? null : null;
  });
  protected readonly activeId = computed(() => {
    const f = this.focus();
    return f ? this.idOf(f.path) : null;
  });

  constructor() {
    effect(() => {
      const doc = this.doc();
      untracked(() => {
        this.stack.set(new CommandStack(structuredClone(doc)));
        this.selected.set([]);
      });
    });
    effect(() => {
      const id = this.activeId();
      if (id) queueMicrotask(() => this.host.nativeElement.querySelector(`#${id}`)?.scrollIntoView?.({ block: 'nearest' }));
    });
  }

  idOf(path: string): string {
    return `cv${path.replace(/[^a-z0-9]/gi, '_')}`;
  }

  /** The parts of the part at `path`. */
  childrenOf(path: string): readonly PlacedNode[] {
    return this.byList().get(`${path}/${this.childrenKey()}`) ?? NONE;
  }

  /** The part holding `p`; none for the root. */
  parentOf(p: PlacedNode): PlacedNode | null {
    return p.listPath ? this.byPath().get(p.listPath.slice(0, -(this.childrenKey().length + 1))) ?? null : null;
  }

  protected childCount(p: PlacedNode): number {
    return p.listPath ? this.byList().get(p.listPath)?.length ?? 0 : 0;
  }

  protected presenceAt(path: string): CanvasPresence[] {
    return this.presence().filter(p => p.path === path);
  }

  protected edgeAt(path: string): string | null {
    const spot = this.spot();
    return spot?.path === path ? spot.edge : null;
  }

  // ── Choosing ─────────────────────────────────────────────────

  select(path: string | null, add = false): void {
    if (path === null) this.selected.set([]);
    else this.selected.update(s => (add ? (s.includes(path) ? s.filter(p => p !== path) : [...s, path]) : [path]));
    this.selectionChange.emit(this.selected());
  }

  /** A click on the background (the root) clears the choice. */
  protected pick(p: PlacedNode, event: Event): void {
    event.stopPropagation();
    const mod = event instanceof MouseEvent && (event.ctrlKey || event.metaKey);
    this.select(p.listPath ? p.path : null, mod);
  }

  // ── Changing ─────────────────────────────────────────────────

  /** Applies a command, or several as one step; the selection follows a moved node. `typing` joins it to the one before (`CommandStack.exec`). */
  exec(change: EditCommand | readonly EditCommand[], select?: string, typing = false): boolean {
    if (!this.stack().exec(change, typing)) return false;
    if (select !== undefined) this.selected.set(select ? [select] : []);
    // The new document first: whoever hears of the choice looks for it in there.
    this.changed.emit(this.stack().doc());
    if (select !== undefined) this.selectionChange.emit(this.selected());
    return true;
  }

  undo(): void {
    if (this.stack().undo()) this.afterHistory();
  }

  redo(): void {
    if (this.stack().redo()) this.afterHistory();
  }

  /** Sets one of a part's `props`. */
  setProp(path: string, key: string, value: unknown, typing = false): void {
    const node = this.byPath().get(path)?.node;
    if (!node) return;
    if (node['props'] === undefined) this.exec({ op: 'set', path: `${path}/props`, value: { [key]: value } });
    else this.exec({ op: 'set', path: `${path}/props/${escapeSegment(key)}`, value }, undefined, typing);
  }

  /**
   * Puts a new part where it fits: into the chosen part, else after it, else
   * at the end of the last part in it that takes one, else of the last part
   * anywhere that does. `false` when none does.
   */
  insert(node: CanvasNode): boolean {
    const takes = this.allows();
    const start = this.focus() ?? this.byPath().get(this.open() ?? '') ?? null;
    let spot: { list: string; index: number } | null = null;
    for (let at = start; at && !spot; at = this.parentOf(at)) {
      const parent = this.parentOf(at);
      if (at.container && takes(node, at.node)) spot = this.endOf(at);
      else if (parent && at.listPath && takes(node, parent.node)) spot = { list: at.listPath, index: at.index + 1 };
    }
    if (!spot) {
      const homes = this.placed().filter(p => p.container && takes(node, p.node)).reverse();
      const home = homes.find(p => !!start && within(p.path, start.path)) ?? homes.at(0);
      if (!home) return false;
      spot = this.endOf(home);
    }
    const path = `${spot.list}/${spot.index}`;
    return this.exec({ op: 'add', path, value: node }, path);
  }

  /** The parts `p` could move into, so dragging is never the only way. */
  homesOf(p: PlacedNode): PlacedNode[] {
    const takes = this.allows();
    return this.placed().filter(h => h.container && !within(h.path, p.path) && takes(p.node, h.node));
  }

  /** Moves `p` to the end of `home`. */
  moveInto(p: PlacedNode, home: PlacedNode): void {
    const end = this.endOf(home);
    this.move(p, end.list, end.index);
  }

  protected step(p: PlacedNode, by: 1 | -1, event?: Event): void {
    event?.stopPropagation();
    const to = p.index + by;
    if (!p.listPath || to < 0 || to >= this.childCount(p)) return;
    // Down past the next one: before the one after it.
    this.move(p, p.listPath, by > 0 ? to + 1 : to);
    if (event) this.keepFocus();
  }

  /** The chosen parts in reading order, without those that lie in another chosen one. */
  chosen(): PlacedNode[] {
    const paths = this.selected();
    return this.placed().filter(p => p.listPath && paths.includes(p.path) && !paths.some(other => other !== p.path && within(p.path, other)));
  }

  /** Takes a part out, and with it everything else that is chosen. */
  protected remove(p: PlacedNode, event?: Event): void {
    event?.stopPropagation();
    const gone = this.selected().includes(p.path) ? this.chosen() : [p];
    // The last one first: the places of the others still hold.
    const commands = gone.filter(one => one.listPath).map((one): EditCommand => ({ op: 'remove', path: one.path })).reverse();
    if (commands.length) this.exec(commands, '');
    if (event) this.keepFocus();
  }

  /** The button that was pressed goes with the part it sat on: the keyboard stays in the canvas. */
  private keepFocus(): void {
    this.host.nativeElement.querySelector<HTMLElement>('.cv')?.focus({ preventScroll: true });
  }

  // ── Dragging ─────────────────────────────────────────────────

  /** A new part is dragged in from the palette. */
  dragNew(node: CanvasNode, event?: DragEvent): void {
    event?.dataTransfer?.setData('text/plain', this.nameOf()(node));
    this.dragging.set({ node, from: null });
  }

  protected dragStart(p: PlacedNode, event: DragEvent): void {
    event.stopPropagation();
    // Firefox starts no drag without data.
    event.dataTransfer?.setData('text/plain', this.nameOf()(p.node));
    this.dragging.set({ node: p.node, from: p });
  }

  protected dragOver(event: DragEvent, p: PlacedNode): void {
    event.stopPropagation();
    const spot = this.spotAt(event, p);
    if (spot) event.preventDefault();
    const was = this.spot();
    if (was?.path !== spot?.path || was?.edge !== spot?.edge) this.spot.set(spot);
  }

  protected drop(event: DragEvent, p: PlacedNode): void {
    event.preventDefault();
    event.stopPropagation();
    const spot = this.spotAt(event, p);
    const dragged = this.dragging();
    this.dragEnd();
    if (!spot || !dragged) return;
    if (dragged.from) this.move(dragged.from, spot.list, spot.index);
    else this.exec({ op: 'add', path: `${spot.list}/${spot.index}`, value: dragged.node }, `${spot.list}/${spot.index}`);
  }

  dragEnd(): void {
    this.dragging.set(null);
    this.spot.set(null);
  }

  /** Where the dragged part would land with the pointer over `start`: in it, beside it, or the same for the part around it. */
  private spotAt(event: DragEvent, start: PlacedNode): Spot | null {
    const dragged = this.dragging();
    if (!dragged) return null;
    const takes = this.allows();
    let element = event.currentTarget as HTMLElement | null;
    for (let at: PlacedNode | null = start; at; at = this.parentOf(at)) {
      const parent = this.parentOf(at);
      if (!dragged.from || !within(at.path, dragged.from.path)) {
        const beside = !!parent && !!at.listPath && takes(dragged.node, parent.node);
        const into = at.container && takes(dragged.node, at.node);
        if (into && !(beside && nearEdge(event, element))) return { ...this.endOf(at), path: at.path, edge: 'inside', inline: false };
        if (beside && at.listPath) {
          const inline = sideBySide(element);
          const after = pastMiddle(event, element, inline);
          return { list: at.listPath, index: at.index + (after ? 1 : 0), path: at.path, edge: after ? 'after' : 'before', inline };
        }
      }
      element = element?.parentElement?.closest<HTMLElement>('.cv-part') ?? null;
    }
    return null;
  }

  private endOf(p: PlacedNode): { list: string; index: number } {
    return { list: `${p.path}/${this.childrenKey()}`, index: this.childrenOf(p.path).length };
  }

  private move(p: PlacedNode, list: string, index: number): void {
    // Dropped where it already is.
    if (!p.listPath || (p.listPath === list && (index === p.index || index === p.index + 1))) return;
    const command = moveCommand(p.path, p.listPath, p.index, list, index);
    if (command.op === 'move') this.exec(command, command.to);
  }

  // ── Keyboard ─────────────────────────────────────────────────

  onKey(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    if (mod && key.toLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); this.undo(); return; }
    if (mod && (key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && event.shiftKey))) { event.preventDefault(); this.redo(); return; }
    if (key === 'Escape') { this.select(null); return; }
    const focus = this.focus();
    const arrow = ARROWS[key];
    if (arrow && event.altKey && focus && !this.ordered()(focus.node)) {
      event.preventDefault();
      const [right, down] = arrow;
      const mirrored = getComputedStyle(this.host.nativeElement).direction === 'rtl';
      this.nudged.emit({ part: focus, across: (mirrored && right ? -right : right) as Nudge['across'], down, size: event.shiftKey });
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const by = key === 'ArrowDown' ? 1 : -1;
      if (event.altKey) {
        if (focus) this.step(focus, by);
        return;
      }
      const parts = this.placed().filter(p => p.listPath);
      const at = focus ? parts.findIndex(p => p.path === focus.path) : -1;
      const next = parts[Math.min(parts.length - 1, Math.max(0, at + by))];
      if (next) this.select(next.path);
      return;
    }
    if ((key === 'Delete' || key === 'Backspace') && focus) {
      event.preventDefault();
      this.remove(focus);
    }
  }

  private afterHistory(): void {
    const paths = this.byPath();
    this.selected.update(s => s.filter(p => paths.has(p)));
    this.selectionChange.emit(this.selected());
    this.changed.emit(this.stack().doc());
  }
}

/** Whether `path` is `of` or lies in it. */
function within(path: string, of: string): boolean {
  return path === of || path.startsWith(`${of}/`);
}

/**
 * The parts of one part, where its drawing wants them:
 * `<xrm-parts class="grid" [of]="part" [empty]="'…' | translate" />`.
 */
@Component({
  selector: 'xrm-parts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { role: 'group' },
  template: `
    @for (p of shown(); track p.path) {
      <ng-container [ngTemplateOutlet]="canvas.one()" [ngTemplateOutletContext]="{ $implicit: p }" />
    } @empty {
      <p class="cv-empty">{{ empty() }}</p>
    }
  `,
  styles: [`
    :host { display: grid; gap: .75rem; min-inline-size: 0; }
    .cv-empty { grid-column: 1 / -1; margin: 0; padding: 1rem; border: 1px dashed var(--color-border); border-radius: var(--radius); color: var(--color-text-secondary); font-size: var(--text-label); text-align: center; }
  `],
})
export class PartsComponent {
  protected readonly canvas = inject(CanvasComponent);
  readonly of = input.required<PlacedNode>();
  /** Only this one of them (the open tab). */
  readonly at = input<number | null>(null);
  /** What to say while there are none. */
  readonly empty = input('');

  protected readonly shown = computed(() => {
    const parts = this.canvas.childrenOf(this.of().path);
    const at = this.at();
    return at === null ? parts : parts.slice(at, at + 1);
  });
}
