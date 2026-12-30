import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, booleanAttribute, computed, effect, inject, input, output, signal, untracked, viewChild,
} from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';

import type { CanvasNode } from './canvas.component';
import { CommandStack } from './command-stack';
import type { EditCommand } from './commands';
import {
  CARD, type GraphDoc, type GraphDocNode, type GraphNodeKind, type GraphNodeMark, type InsertAt, type NodeWords, type Point, type PortRef, type Refusal,
  cardHeight, checkConnection, connectCommand, edgeKey, ensureLists, freshId, groupBox, insertCommands, moveNodeCommand, onGrid, outputsOf, portPoint, refusalText,
  removeNodesCommands, wireMiddle, wirePath,
} from './graph';

/** What is being moved, by its places in the graph's list. */
interface Drag { list: 'nodes' | 'notes'; indexes: readonly number[]; startX: number; startY: number; dx: number; dy: number }
interface Pending { from: PortRef; x: number; y: number }
interface Pan { x: number; y: number; left: number; top: number }

const NOTE = { width: 200, height: 112 } as const;
/** The sizes the drawing can be shown in. */
const ZOOMS = [0.25, 0.4, 0.5, 0.67, 0.8, 0.9, 1, 1.25, 1.5] as const;
const SYMBOLS: Record<GraphNodeMark['tone'], string> = { problem: '!', ran: '✓', active: '…', failed: '✕', skipped: '–', uncovered: '○', initial: '▸' };

/**
 * M2-T1 — a drawing of steps and what connects them. Steps sit where the
 * builder puts them; each has its ways in at its start edge and its ways out
 * (the one for a failure last) at its end edge, as dots. Pulling a line from
 * a way out to a way in connects the two when `checkConnection` allows it;
 * meanwhile every way in shows whether it takes the line, and a refusal says
 * why. The same works by pressing one dot and then the other, so also from
 * the keyboard.
 *
 * - A new step from the palette is put where it belongs (`insert`): behind
 *   the pressed way out, into the chosen line, after the chosen step; or it
 *   is dragged to its place or onto a line.
 * - Drag a card by its head to move it, with the others that are chosen;
 *   arrows do the same, Alt with an arrow in larger steps. Ctrl or Cmd adds
 *   to the choice. Delete takes away what is chosen; a step that stood
 *   between two others leaves these connected.
 * - Steps can be framed as a group with a name, and notes put beside them.
 * - The background is dragged to look at another part of a large drawing,
 *   which can also be made smaller.
 * - A step whose type is in `subflowTypes` has a button that opens its flow.
 * - Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes; Escape drops a line that is
 *   being pulled and the choice.
 *
 * Every change is one step on the shared `CommandStack`. In Arabic the whole
 * drawing is mirrored: ways in on the right, the flow running to the left.
 *
 * What is around it can mark steps (`nodeMarks`: a problem, how a run went, a
 * gap in the tests, each with its note) and light lines (`litEdges`). A state
 * model (M8-T4) passes `allowCycles`, and `edgesOnly` when the cards are not
 * the builder's to add or remove. Lines named in `edgeNames` show their name,
 * which chooses the line and asks to open it (`edgeOpened`).
 */
@Component({
  selector: 'xrm-graph-canvas',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="gc-bar">
      @if (!readonly()) {
        @if (!framed() || !edgesOnly()) {
          <div class="btn-row-inline" role="toolbar" [attr.aria-label]="'canvas.toolbar' | translate">
            @if (!framed()) {
              <button type="button" class="icon-btn" data-testid="graph-undo" [disabled]="!stack().canUndo()" [attr.aria-label]="'canvas.undo' | translate" [attr.title]="'canvas.undo' | translate" (click)="undo()"><i class="las la-undo" aria-hidden="true"></i></button>
              <button type="button" class="icon-btn" data-testid="graph-redo" [disabled]="!stack().canRedo()" [attr.aria-label]="'canvas.redo' | translate" [attr.title]="'canvas.redo' | translate" (click)="redo()"><i class="las la-redo" aria-hidden="true"></i></button>
            }
            @if (!edgesOnly()) {
              <button type="button" class="btn btn-sm" data-testid="graph-group" [disabled]="!selectedNodes().length" (click)="groupSelection()"><i class="las la-object-group" aria-hidden="true"></i>{{ 'graphCanvas.group' | translate }}</button>
              <button type="button" class="btn btn-sm" data-testid="graph-note" (click)="addNote()"><i class="las la-sticky-note" aria-hidden="true"></i>{{ 'graphCanvas.note' | translate }}</button>
            }
          </div>
        }
        <p class="gc-status" role="status" data-testid="graph-status">{{ says() }}</p>
      }
      <div class="seg" role="group" [attr.aria-label]="'graphCanvas.size' | translate">
        <button type="button" data-zoom="out" [disabled]="zoom() <= smallest" [attr.aria-label]="'graphCanvas.smaller' | translate" [attr.title]="'graphCanvas.smaller' | translate" (click)="resize(-1)"><i class="las la-minus" aria-hidden="true"></i></button>
        <button type="button" data-zoom="full" [attr.title]="'graphCanvas.fullSize' | translate" (click)="zoom.set(1)">{{ percent() }}</button>
        <button type="button" data-zoom="in" [disabled]="zoom() >= largest" [attr.aria-label]="'graphCanvas.larger' | translate" [attr.title]="'graphCanvas.larger' | translate" (click)="resize(1)"><i class="las la-plus" aria-hidden="true"></i></button>
        <button type="button" data-zoom="fit" [attr.aria-label]="'graphCanvas.showAll' | translate" [attr.title]="'graphCanvas.showAll' | translate" (click)="showAll()"><i class="las la-expand" aria-hidden="true"></i></button>
      </div>
    </div>
    <div #surface class="gc-scroll" role="group" tabindex="0" data-testid="graph-surface" [attr.aria-label]="'graphCanvas.surface' | translate" [class.gc-panning]="pan()"
         (pointerdown)="startPan($event)" (pointermove)="onPointerMove($event)" (pointerup)="onPointerUp()" (pointercancel)="onPointerUp()" (click)="onBackground($event)"
         (dragover)="onDragOver($event)" (drop)="onDrop($event)" (keydown)="onKey($event)">
      <div class="gc-room" [style.inline-size.px]="extent().width * zoom()" [style.block-size.px]="extent().height * zoom()">
        <div #plane class="gc-plane" [style.inline-size.px]="extent().width" [style.block-size.px]="extent().height" [style.transform]="zoom() === 1 ? null : 'scale(' + zoom() + ')'">
          @for (g of groupBoxes(); track g.group.id) {
            <div class="gc-group" data-testid="graph-group-frame" [class.gc-group--selected]="selectedGroup() === g.group.id"
                 [style.inset-inline-start.px]="g.box.x" [style.inset-block-start.px]="g.box.y" [style.inline-size.px]="g.box.width" [style.block-size.px]="g.box.height">
              <button type="button" class="gc-group-label" dir="auto" (pointerdown)="startDrag($event, 'nodes', g.members)" (click)="selectGroup(g.group.id, $event)">{{ g.group.label }}</button>
            </div>
          }
          <svg class="gc-wires" [attr.width]="extent().width" [attr.height]="extent().height" aria-hidden="true">
            @for (w of wires(); track w.key) {
              <path class="gc-wire" [class.gc-wire--selected]="selectedEdge() === w.index || lineOver() === w.index" [class.gc-wire--lit]="litEdges().includes(w.key)" [attr.d]="w.d" data-testid="graph-wire" />
              <path class="gc-wire-reach" [attr.d]="w.d" [attr.data-line]="w.index" (click)="selectEdge(w.index, $event)" />
            }
            @if (pendingWire(); as d) { <path class="gc-wire gc-wire--pending" [attr.d]="d" /> }
          </svg>
          @for (w of namedWires(); track w.key) {
            <button type="button" class="gc-wire-name" data-testid="graph-wire-name" dir="auto" [attr.data-wire]="w.key" [title]="w.name" [class.gc-wire-name--selected]="selectedEdge() === w.index"
                    [style.inset-inline-start.px]="w.at.x" [style.inset-block-start.px]="w.at.y" (click)="openEdge(w.index, w.key, $event)">{{ w.name }}</button>
          }
          @for (n of cards(); track n.node.id) {
            <div class="gc-card" role="group" tabindex="0" data-testid="graph-node" [attr.data-node]="n.node.id" [attr.data-marks]="n.tones" [attr.aria-label]="n.label"
                 [class.gc-card--selected]="selectedNodes().includes(n.node.id)" [attr.aria-current]="selectedNodes().includes(n.node.id) ? 'true' : null"
                 [style.inset-inline-start.px]="n.x" [style.inset-block-start.px]="n.y" [style.inline-size.px]="cardWidth" [style.block-size.px]="n.height"
                 (click)="selectNode(n.node.id, $event)" (keydown.enter)="selectNode(n.node.id)">
              <div class="gc-card-head" (pointerdown)="startDrag($event, 'nodes', chosenWith(n.index))">
                @if (n.words.icon; as icon) { <i [class]="icon" aria-hidden="true"></i> }
                <span class="gc-words">
                  <strong dir="auto" [attr.title]="n.words.name">{{ n.words.name }}</strong>
                  @if (n.words.about; as about) { <small dir="auto" [attr.title]="about">{{ about }}</small> }
                </span>
                @for (m of n.marks; track m.tone) { <span [class]="'gc-mark gc-mark--' + m.tone" data-testid="graph-mark" [attr.data-tone]="m.tone" [title]="m.note" aria-hidden="true">{{ symbols[m.tone] }}</span> }
                @if (subflowTypes().includes(n.node.type)) {
                  <button type="button" class="icon-btn icon-btn-small" data-testid="graph-open-subflow" [attr.aria-label]="'graphCanvas.openSubflow' | translate" [attr.title]="'graphCanvas.openSubflow' | translate" (click)="openSub(n.node, $event)"><i class="las la-external-link-alt" aria-hidden="true"></i></button>
                }
              </div>
              <div class="gc-ports">
                <ul>
                  @for (p of n.kind?.inputs ?? []; track p.name) {
                    <li>
                      <button type="button" class="gc-port gc-port--in" data-testid="graph-port-in" [attr.data-port]="p.name" [disabled]="readonly()" [attr.aria-label]="p.title ?? p.name" [title]="p.title ?? p.name"
                              [class.gc-port--ok]="pending() && accepts(n.node.id, p.name)" [class.gc-port--no]="pending() && !accepts(n.node.id, p.name)"
                              (pointerenter)="hoverInput(n.node.id, p.name)" (pointerleave)="leaveInput()"
                              (pointerup)="finishAt(n.node.id, p.name, $event)" (click)="finishAt(n.node.id, p.name, $event)"><span class="gc-dot" aria-hidden="true"></span>{{ p.label }}</button>
                    </li>
                  }
                </ul>
                <ul class="gc-out">
                  @for (p of n.outputs; track p.name) {
                    <li>
                      <button type="button" class="gc-port gc-port--out" data-testid="graph-port-out" [attr.data-port]="p.name" [disabled]="readonly()" [attr.aria-label]="p.title ?? p.name" [title]="p.title ?? p.name"
                              [class.gc-port--armed]="isArmed(n.node.id, p.name)" (pointerdown)="arm(n.node.id, p.name, $event)" (click)="toggleArm(n.node.id, p.name, $event)">{{ p.label }}<span class="gc-dot" aria-hidden="true"></span></button>
                    </li>
                  }
                </ul>
              </div>
            </div>
          }
          @for (note of notes(); track note.id; let i = $index) {
            <div class="gc-note" [style.inset-inline-start.px]="note.x" [style.inset-block-start.px]="note.y">
              @if (!readonly()) {
                <div class="gc-note-head" (pointerdown)="startDrag($event, 'notes', [i])">
                  <i class="las la-grip-lines" aria-hidden="true"></i>
                  <button type="button" class="icon-btn icon-btn-small" data-testid="graph-note-remove" [attr.aria-label]="'graphCanvas.removeNote' | translate" [attr.title]="'graphCanvas.removeNote' | translate" (click)="removeNote(i)"><i class="las la-times" aria-hidden="true"></i></button>
                </div>
              }
              <textarea data-testid="graph-note-text" dir="auto" rows="3" [readOnly]="readonly()" [attr.aria-label]="'graphCanvas.noteLabel' | translate" [value]="note.text" (change)="setNote(i, $event)"></textarea>
            </div>
          }
          <ng-content />
        </div>
      </div>
    </div>
  `,
  styles: [`
    :host { display: grid; gap: .5rem; min-inline-size: 0; }
    .gc-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: .5rem; }
    .gc-status { flex: 1; min-inline-size: 10rem; margin: 0; color: var(--color-text-secondary); font-size: var(--text-label); }
    .gc-scroll { overflow: auto; max-block-size: var(--drawing-height, 70vh); border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg); }
    .gc-scroll:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
    .gc-panning { cursor: grabbing; }
    .gc-room { overflow: hidden; }
    .gc-plane { position: relative; transform-origin: 0 0; background: radial-gradient(circle, var(--color-border) 1px, transparent 1px) 0 0 / 24px 24px; }
    :host-context([dir=rtl]) .gc-plane { transform-origin: 100% 0; }
    .gc-wires { position: absolute; inset-block-start: 0; inset-inline-start: 0; overflow: visible; }
    :host-context([dir=rtl]) .gc-wires { transform: scaleX(-1); }
    .gc-wire { fill: none; stroke: var(--color-text-secondary); stroke-width: 2; pointer-events: none; }
    .gc-wire-reach { fill: none; stroke: transparent; stroke-width: 16; pointer-events: stroke; cursor: pointer; }
    .gc-wire:has(+ .gc-wire-reach:hover), .gc-wire--selected { stroke: var(--color-accent); stroke-width: 3; }
    .gc-wire--lit { stroke: var(--color-success); stroke-width: 3; }
    .gc-wire--pending { stroke: var(--color-accent); stroke-dasharray: 6 4; }
    .gc-wire-name { position: absolute; transform: translate(-50%, -50%); max-inline-size: 9rem; min-block-size: 0; padding: 0 .375rem; overflow: hidden; border: 0; border-radius: var(--radius); background: var(--color-bg); color: var(--color-text-secondary); font-size: var(--text-note); font-weight: 500; line-height: 1.25rem; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    :host-context([dir=rtl]) .gc-wire-name { transform: translate(50%, -50%); }
    .gc-wire-name:hover, .gc-wire-name--selected { background: var(--color-accent-soft); color: var(--color-accent); }
    .gc-card { position: absolute; box-sizing: border-box; border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-surface); box-shadow: 0 1px 2px color-mix(in srgb, var(--color-text-secondary) 15%, transparent); }
    .gc-card--selected { border-color: var(--color-accent); box-shadow: 0 0 0 3px var(--color-accent-soft); }
    .gc-card[data-marks~='problem'], .gc-card[data-marks~='failed'] { border-color: var(--color-danger); border-width: 2px; }
    .gc-card[data-marks~='ran'] { border-color: var(--color-success); border-width: 2px; }
    .gc-card[data-marks~='active'] { border-color: var(--color-warning); border-width: 2px; }
    .gc-card[data-marks~='initial'] { border-color: var(--color-accent); border-width: 2px; }
    .gc-card[data-marks~='skipped'] { opacity: .55; }
    .gc-card[data-marks~='uncovered'] { background: repeating-linear-gradient(45deg, var(--color-surface), var(--color-surface) 6px, var(--color-warning-soft) 6px, var(--color-warning-soft) 12px); }
    .gc-mark { flex: none; inline-size: 1rem; font-size: var(--text-note); font-weight: 700; text-align: center; }
    .gc-mark--problem, .gc-mark--failed { color: var(--color-danger); }
    .gc-mark--ran { color: var(--color-success); }
    .gc-mark--uncovered, .gc-mark--skipped { color: var(--color-text-secondary); }
    .gc-mark--active { color: var(--color-warning); }
    .gc-mark--initial { color: var(--color-accent); }
    .gc-card-head { display: flex; align-items: center; gap: .5rem; box-sizing: border-box; block-size: ${CARD.header}px; padding-inline: .625rem; border-block-end: 1px solid var(--color-border); cursor: grab; touch-action: none; }
    .gc-card-head > i { flex: none; color: var(--color-accent); font-size: 1.125rem; }
    .gc-words { display: grid; flex: 1; min-inline-size: 0; }
    .gc-words > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .gc-words strong { font-size: var(--text-label); font-weight: 600; line-height: 1.125rem; }
    .gc-words small { color: var(--color-text-secondary); font-size: var(--text-note); line-height: 1rem; }
    .gc-ports { display: grid; grid-template-columns: 1fr 1fr; padding-block: ${CARD.pad}px; }
    .gc-ports > ul { display: grid; grid-auto-rows: ${CARD.row}px; min-inline-size: 0; margin: 0; padding: 0; list-style: none; }
    .gc-ports li { display: grid; min-inline-size: 0; }
    .gc-out { justify-items: end; }
    .gc-port { display: inline-flex; align-items: center; gap: .375rem; min-inline-size: 1.75rem; min-block-size: 0; padding: 0; border: 0; background: none; color: var(--color-text-secondary); font-size: var(--text-note); font-weight: 400; white-space: nowrap; cursor: crosshair; }
    .gc-port:disabled { cursor: default; opacity: 1; }
    .gc-port--in { justify-self: start; margin-inline-start: -7px; }
    .gc-port--out { justify-content: flex-end; margin-inline-end: -7px; }
    .gc-dot { box-sizing: border-box; flex: none; inline-size: 12px; block-size: 12px; border: 2px solid var(--color-text-secondary); border-radius: 50%; background: var(--color-surface); }
    .gc-port[data-port='on_error'] .gc-dot { border-color: var(--color-danger); }
    .gc-port:hover:not(:disabled) .gc-dot { border-color: var(--color-accent); background: var(--color-accent-soft); }
    .gc-port--ok .gc-dot { border-color: var(--color-success); background: var(--color-success-soft); }
    .gc-port--no { opacity: .45; }
    .gc-port--armed .gc-dot { border-color: var(--color-accent); background: var(--color-accent); }
    .gc-group { position: absolute; box-sizing: border-box; border: 1px dashed var(--color-text-secondary); border-radius: var(--radius-card); background: color-mix(in srgb, var(--color-accent) 4%, transparent); }
    .gc-group--selected { border-style: solid; border-color: var(--color-accent); }
    .gc-group-label { position: absolute; inset-block-start: 2px; inset-inline-start: .5rem; min-block-size: 0; padding: 0; border: 0; background: none; color: inherit; font-size: var(--text-note); font-weight: 600; cursor: grab; touch-action: none; }
    .gc-note { position: absolute; box-sizing: border-box; inline-size: ${NOTE.width}px; padding: .25rem .5rem .5rem; border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent); border-radius: var(--radius); background: var(--color-warning-soft); }
    .gc-note-head { display: flex; align-items: center; justify-content: space-between; color: var(--color-text-secondary); cursor: grab; touch-action: none; }
    .gc-note textarea { display: block; box-sizing: border-box; inline-size: 100%; min-block-size: 3rem; padding: 0; border: 0; background: none; color: var(--color-text-primary); font-size: var(--text-label); field-sizing: content; resize: none; }
  `],
})
export class GraphCanvasComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly injector = inject(Injector);
  private readonly surface = viewChild.required<ElementRef<HTMLElement>>('surface');
  private readonly plane = viewChild.required<ElementRef<HTMLElement>>('plane');

  /** The graph to edit. */
  readonly doc = input.required<GraphDoc>();
  /** The node types and their ways in and out. */
  readonly kinds = input.required<readonly GraphNodeKind[]>();
  /** What a card says; without it, what its type is called. */
  readonly wordsOf = input<(node: GraphDocNode) => NodeWords>();
  /** Node types that stand for another flow; they get an open button. */
  readonly subflowTypes = input<readonly string[]>(['sub_workflow', 'for_each']);
  /** View only: no moves, connections or edits. */
  readonly readonly = input(false);
  /** Undo and redo stand in the frame around it. */
  readonly framed = input(false, { transform: booleanAttribute });
  /** Marks on node cards, by node id. */
  readonly nodeMarks = input<Readonly<Record<string, readonly GraphNodeMark[]>>>({});
  /** The edges to light (`edgeKey`), a simulated path. */
  readonly litEdges = input<readonly string[]>([]);
  /** What a line is called, by its `edgeKey`. */
  readonly edgeNames = input<Readonly<Record<string, string>>>({});
  /** Connections may go back to an earlier node (a state model). */
  readonly allowCycles = input(false);
  /** Only connections are edited: no adding or removing nodes, groups or notes. */
  readonly edgesOnly = input(false);

  /** The graph after every change. */
  readonly changed = output<GraphDoc>();
  /** The selected node, `null` when none. */
  readonly nodeSelected = output<string | null>();
  /** A sub-flow node's open button. */
  readonly openSubflow = output<GraphDocNode>();
  /** The name of a line was pressed: its `edgeKey`. */
  readonly edgeOpened = output<string>();

  protected readonly cardWidth = CARD.width;
  protected readonly symbols = SYMBOLS;
  protected readonly smallest = ZOOMS[0];
  protected readonly largest = ZOOMS[ZOOMS.length - 1];

  readonly stack = signal(new CommandStack<GraphDoc>({ nodes: [], edges: [] }));
  readonly selectedNodes = signal<string[]>([]);
  readonly selectedEdge = signal<number | null>(null);
  readonly selectedGroup = signal<string | null>(null);
  readonly pending = signal<Pending | null>(null);
  readonly refusal = signal<Refusal | null>(null);
  readonly zoom = signal<number>(1);
  private readonly drag = signal<Drag | null>(null);
  protected readonly pan = signal<Pan | null>(null);
  /** The background was dragged; the click that ends it chooses nothing. */
  private panned = false;
  /** The new step that is being dragged here, and the line it is held over. */
  private readonly dragged = signal<CanvasNode | null>(null);
  protected readonly lineOver = signal<number | null>(null);

  private readonly kindMap = computed(() => new Map(this.kinds().map(k => [k.type, k])));

  protected readonly cards = computed(() => {
    const drag = this.drag();
    return this.stack().doc().nodes.map((node, index) => {
      const kind = this.kindMap().get(node.type);
      const moving = drag?.list === 'nodes' && drag.indexes.includes(index) ? drag : null;
      const words = this.wordsOf()?.(node) ?? { name: kind?.label ?? node.type };
      const marks = this.nodeMarks()[node.id] ?? [];
      return {
        node, index, kind, words, marks,
        outputs: outputsOf(kind),
        // The tones as one attribute (`[data-marks~=…]`), and as words for who does not see them.
        tones: marks.map(mark => mark.tone).join(' ') || null,
        label: [words.about ? `${words.name}, ${words.about}` : words.name, ...marks.map(mark => mark.note)].join('. '),
        x: node.ports.x + (moving?.dx ?? 0), y: node.ports.y + (moving?.dy ?? 0),
        height: cardHeight(kind),
      };
    });
  });

  /** Where each node is drawn (a dragged node at its moving place). */
  private readonly drawn = computed(() => new Map(this.cards().map(c => [
    c.node.id, { ...c.node, ports: { ...c.node.ports, x: c.x, y: c.y } } as GraphDocNode,
  ])));

  protected readonly wires = computed(() => {
    const drawn = this.drawn();
    return this.stack().doc().edges.flatMap((e, index) => {
      const a = drawn.get(e.from_node);
      const b = drawn.get(e.to_node);
      if (!a || !b) return [];
      const from = portPoint(a, this.kindMap().get(a.type), 'out', e.from_port);
      const to = portPoint(b, this.kindMap().get(b.type), 'in', e.to_port);
      return [{ key: edgeKey(e), index, d: wirePath(from, to), at: wireMiddle(from, to) }];
    });
  });
  /** The wires that have a name. */
  protected readonly namedWires = computed(() => {
    const names = this.edgeNames();
    return this.wires().flatMap(wire => (names[wire.key] ? [{ ...wire, name: names[wire.key] }] : []));
  });

  protected readonly pendingWire = computed(() => {
    const p = this.pending();
    const from = p && this.drawn().get(p.from.node);
    return from ? wirePath(portPoint(from, this.kindMap().get(from.type), 'out', p.from.port), p) : null;
  });

  protected readonly notes = computed(() => {
    const drag = this.drag();
    return (this.stack().doc().notes ?? []).map((note, index) => (
      drag?.list === 'notes' && drag.indexes.includes(index) ? { ...note, x: note.x + drag.dx, y: note.y + drag.dy } : note));
  });

  protected readonly groupBoxes = computed(() => {
    const nodes = [...this.drawn().values()];
    const doc = { ...this.stack().doc(), nodes };
    return (doc.groups ?? []).flatMap(group => {
      const box = groupBox(doc, this.kinds(), group);
      return box ? [{ group, box, members: nodes.flatMap((node, index) => (group.nodes.includes(node.id) ? [index] : [])) }] : [];
    });
  });

  /** What there is to see, with some room around it. */
  private readonly content = computed(() => ({
    width: Math.max(0, ...this.cards().map(c => c.x + CARD.width), ...this.notes().map(n => n.x + NOTE.width)) + 80,
    height: Math.max(0, ...this.cards().map(c => c.y + c.height), ...this.notes().map(n => n.y + NOTE.height)) + 80,
  }));
  protected readonly extent = computed(() => ({ width: Math.max(800, this.content().width), height: Math.max(480, this.content().height) }));

  protected readonly percent = computed(() => this.format.number(this.zoom(), { style: 'percent' }));
  protected readonly says = computed(() => {
    const refusal = this.refusal();
    if (refusal) return refusalText(this.lang, refusal);
    return this.pending() ? this.lang.translate(this.edgesOnly() ? 'graphCanvas.connecting' : 'graphCanvas.connectingOrNew') : '';
  });

  constructor() {
    effect(() => {
      const doc = this.doc();
      untracked(() => {
        this.stack.set(new CommandStack(structuredClone(doc)));
        this.selectedNodes.set([]);
        this.selectedEdge.set(null);
        this.selectedGroup.set(null);
        this.pending.set(null);
      });
    });
  }

  private rtl(): boolean {
    return typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  }

  private connectionCheck(from: PortRef, to: PortRef): Refusal | null {
    return checkConnection(this.stack().doc(), this.kinds(), from, to, { allowCycles: this.allowCycles() });
  }

  /** Applies one change, or several that are taken back together, and reports it. While a value is `typing`, each letter replaces the one step. */
  exec(change: EditCommand | readonly EditCommand[], typing = false): boolean {
    if (this.readonly() || !this.stack().exec(change, typing)) return false;
    this.changed.emit(this.stack().doc());
    return true;
  }

  undo(): void {
    if (!this.readonly() && this.stack().undo()) this.afterHistory();
  }

  redo(): void {
    if (!this.readonly() && this.stack().redo()) this.afterHistory();
  }

  // ── Choosing ──────────────────────────────────────────────────────────────

  selectNode(id: string, event?: MouseEvent): void {
    event?.stopPropagation();
    const add = !!event && (event.ctrlKey || event.metaKey);
    this.choose(add ? (this.selectedNodes().includes(id) ? this.selectedNodes().filter(n => n !== id) : [...this.selectedNodes(), id]) : [id]);
  }

  /** Chooses a node and brings it into view. */
  reveal(id: string): void {
    this.selectNode(id);
    afterNextRender(() => this.plane().nativeElement.querySelector(`[data-node=${JSON.stringify(id)}]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }), { injector: this.injector });
  }

  selectEdge(index: number, event: Event): void {
    event.stopPropagation();
    this.choose([], index);
  }

  protected openEdge(index: number, key: string, event: Event): void {
    this.selectEdge(index, event);
    this.edgeOpened.emit(key);
  }

  protected selectGroup(id: string, event: Event): void {
    event.stopPropagation();
    this.choose([], null, id);
  }

  /** Nothing is chosen any more, and a line that is being pulled is dropped. */
  clear(): void {
    this.pending.set(null);
    this.choose([]);
  }

  private choose(nodes: string[], edge: number | null = null, group: string | null = null): void {
    this.refusal.set(null);
    this.selectedNodes.set(nodes);
    this.selectedEdge.set(edge);
    this.selectedGroup.set(group);
    this.nodeSelected.emit(nodes.at(-1) ?? null);
  }

  protected onBackground(event: MouseEvent): void {
    if (!this.panned && this.isBackground(event)) this.clear();
    this.panned = false;
  }

  private isBackground(event: Event): boolean {
    return event.target === event.currentTarget || event.target === this.plane().nativeElement;
  }

  /** Takes away what is chosen: a line, or nodes with their lines; a node that stood between two others leaves these connected. */
  removeChosen(): void {
    const edge = this.selectedEdge();
    const nodes = this.selectedNodes();
    const commands: EditCommand[] = edge !== null ? [{ op: 'remove', path: `/edges/${edge}` }]
      : this.edgesOnly() ? [] : removeNodesCommands(this.stack().doc(), this.kinds(), nodes);
    if (commands.length && this.exec(commands)) this.clear();
  }

  // ── New steps ─────────────────────────────────────────────────────────────

  /**
   * Puts a new step (`type`, `config`) where it belongs: behind the way out
   * that is pressed, into the chosen line, after the chosen step, else below
   * the others. `false` when it cannot go there; `refusal` says why.
   */
  insert(part: CanvasNode): boolean {
    const [pressed, line, node] = [this.pending(), this.selectedEdge(), this.selectedNodes().at(-1)];
    return this.put(part, pressed ? { after: pressed.from } : line !== null ? { line } : node ? { node } : null);
  }

  private put(part: CanvasNode, at: InsertAt): boolean {
    if (this.readonly() || this.edgesOnly()) return false;
    const doc = this.stack().doc();
    const type = String(part['type']);
    const id = freshId(doc, `${type}_`);
    const { commands, refusal } = insertCommands(doc, this.kinds(), { id, type, config: { ...(part['config'] as Record<string, unknown> | undefined) } }, at);
    const done = commands.length > 0 && this.exec(commands);
    if (done) {
      this.pending.set(null);
      this.reveal(id);
    }
    this.refusal.set(refusal);
    return done;
  }

  dragNew(part: CanvasNode, event?: DragEvent): void {
    // Firefox starts no drag without data.
    event?.dataTransfer?.setData('text/plain', this.kindMap().get(String(part['type']))?.label ?? '');
    this.dragged.set(part);
  }

  dragEnd(): void {
    this.dragged.set(null);
    this.lineOver.set(null);
  }

  protected onDragOver(event: DragEvent): void {
    if (!this.dragged() || this.readonly()) return;
    event.preventDefault();
    const line = (event.target as Element).getAttribute('data-line');
    this.lineOver.set(line === null ? null : Number(line));
  }

  protected onDrop(event: DragEvent): void {
    const [part, line] = [this.dragged(), this.lineOver()];
    if (!part) return;
    event.preventDefault();
    const at = this.placeOf(event);
    this.dragEnd();
    this.put(part, line !== null ? { line } : { place: { x: at.x - CARD.width / 2, y: at.y - CARD.header / 2 } });
  }

  /** Where the pointer is on the drawing. */
  private placeOf(event: MouseEvent): Point {
    const rect = this.plane().nativeElement.getBoundingClientRect();
    return { x: (this.rtl() ? rect.right - event.clientX : event.clientX - rect.left) / this.zoom(), y: (event.clientY - rect.top) / this.zoom() };
  }

  // ── Moving and looking around ─────────────────────────────────────────────

  /** A card moves with the others that are chosen when it is one of them. */
  protected chosenWith(index: number): number[] {
    const nodes = this.stack().doc().nodes;
    const chosen = this.selectedNodes();
    return chosen.includes(nodes[index].id) ? nodes.flatMap((node, at) => (chosen.includes(node.id) ? [at] : [])) : [index];
  }

  protected startDrag(event: PointerEvent, list: Drag['list'], indexes: readonly number[]): void {
    const [from, handle] = [event.target as Element, event.currentTarget as Element];
    if (this.readonly() || event.button !== 0 || (from !== handle && from.closest('button'))) return;
    event.stopPropagation();
    handle.setPointerCapture?.(event.pointerId);
    this.drag.set({ list, indexes, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 });
  }

  protected startPan(event: PointerEvent): void {
    this.panned = false;
    // A finger scrolls by itself.
    if (event.button !== 0 || event.pointerType !== 'mouse' || !this.isBackground(event)) return;
    const { nativeElement: box } = this.surface();
    this.pan.set({ x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop });
  }

  protected onPointerMove(event: PointerEvent): void {
    const drag = this.drag();
    if (drag) {
      this.drag.set({ ...drag, dx: (event.clientX - drag.startX) * (this.rtl() ? -1 : 1) / this.zoom(), dy: (event.clientY - drag.startY) / this.zoom() });
      return;
    }
    const pending = this.pending();
    if (pending) {
      this.pending.set({ ...pending, ...this.placeOf(event) });
      return;
    }
    const pan = this.pan();
    if (!pan) return;
    // The button was let go somewhere else.
    if (!event.buttons) { this.pan.set(null); return; }
    const [across, down] = [event.clientX - pan.x, event.clientY - pan.y];
    if (Math.abs(across) + Math.abs(down) > 3) this.panned = true;
    this.surface().nativeElement.scrollTo?.({ left: pan.left - across, top: pan.top - down });
  }

  protected onPointerUp(): void {
    this.pan.set(null);
    const drag = this.drag();
    if (!drag) return;
    this.drag.set(null);
    this.move(drag.list, drag.indexes, drag.dx, drag.dy);
  }

  private move(list: Drag['list'], indexes: readonly number[], dx: number, dy: number): void {
    const doc = this.stack().doc();
    const commands = indexes.flatMap((index): EditCommand[] => {
      const at = list === 'nodes' ? doc.nodes[index].ports : (doc.notes ?? [])[index];
      const to = { x: onGrid(at.x + dx), y: onGrid(at.y + dy) };
      if (to.x === at.x && to.y === at.y) return [];
      return [list === 'nodes' ? moveNodeCommand(doc, index, to.x, to.y) : { op: 'set', path: `/notes/${index}`, value: { ...at, ...to } }];
    });
    if (commands.length) this.exec(commands);
  }

  protected resize(by: -1 | 1): void {
    const next = by > 0 ? ZOOMS.find(size => size > this.zoom()) : ZOOMS.filter(size => size < this.zoom()).at(-1);
    if (next) this.zoom.set(next);
  }

  /** As small as it takes to see everything at once, but no smaller than can be read at all. */
  protected showAll(): void {
    const { nativeElement: box } = this.surface();
    const { width, height } = this.content();
    this.zoom.set(Math.max(ZOOMS[0], Math.min(1, box.clientWidth / width, box.clientHeight / height)) || 1);
    box.scrollTo?.({ left: 0, top: 0 });
  }

  // ── Connecting ────────────────────────────────────────────────────────────

  protected isArmed(node: string, port: string): boolean {
    const p = this.pending();
    return !!p && p.from.node === node && p.from.port === port;
  }

  protected arm(node: string, port: string, event: Event): void {
    event.stopPropagation();
    const from = this.drawn().get(node);
    if (this.readonly() || !from) return;
    this.pending.set({ from: { node, port }, ...portPoint(from, this.kindMap().get(from.type), 'out', port) });
    this.refusal.set(null);
  }

  /** Click (or Enter) on an output: arm it, or disarm it when it is armed. */
  protected toggleArm(node: string, port: string, event: MouseEvent): void {
    event.stopPropagation();
    // A pointer press already armed it; a click without one (keyboard) arms here.
    if (event.detail !== 0) return;
    if (this.isArmed(node, port)) this.pending.set(null);
    else this.arm(node, port, event);
  }

  /** Whether the pending connection may end on this input. */
  protected accepts(node: string, port: string): boolean {
    const p = this.pending();
    return !!p && this.connectionCheck(p.from, { node, port }) === null;
  }

  protected hoverInput(node: string, port: string): void {
    const p = this.pending();
    if (p) this.refusal.set(this.connectionCheck(p.from, { node, port }));
  }

  /** The reason of a line that was let go here stays to be read. */
  protected leaveInput(): void {
    if (this.pending()) this.refusal.set(null);
  }

  /** Ends the pending connection on an input: made, or refused with the reason. */
  protected finishAt(node: string, port: string, event: Event): void {
    event.stopPropagation();
    const p = this.pending();
    if (!p) return;
    const refusal = this.connectionCheck(p.from, { node, port });
    this.pending.set(null);
    this.refusal.set(refusal);
    if (!refusal) this.exec(connectCommand(p.from, { node, port }));
  }

  // ── Groups and notes ──────────────────────────────────────────────────────

  protected groupSelection(): void {
    const nodes = this.selectedNodes();
    if (!nodes.length) return;
    const doc = this.stack().doc();
    const id = freshId(doc, 'group_');
    const label = this.lang.translate('graphCanvas.groupN', { n: this.format.number((doc.groups ?? []).length + 1) });
    if (this.exec([...ensureLists(doc), { op: 'add', path: '/groups/-', value: { id, label, nodes: [...nodes] } }])) this.choose([], null, id);
  }

  /** The group that is chosen. */
  readonly group = computed(() => (this.stack().doc().groups ?? []).find(group => group.id === this.selectedGroup()) ?? null);

  renameGroup(label: string, typing = false): void {
    this.exec({ op: 'set', path: `/groups/${this.groupIndex()}/label`, value: label }, typing);
  }

  /** Takes the frame away; its steps stay. */
  ungroup(): void {
    if (this.exec({ op: 'remove', path: `/groups/${this.groupIndex()}` })) this.clear();
  }

  private groupIndex(): number {
    return (this.stack().doc().groups ?? []).findIndex(group => group.id === this.selectedGroup());
  }

  protected addNote(): void {
    const doc = this.stack().doc();
    const y = Math.max(16, ...this.cards().map(c => c.y + c.height + 24), ...this.notes().map(n => n.y + NOTE.height + 8));
    const id = freshId(doc, 'note_');
    if (!this.exec([...ensureLists(doc), { op: 'add', path: '/notes/-', value: { id, text: '', x: 16, y: onGrid(y) } }])) return;
    afterNextRender(() => [...this.plane().nativeElement.querySelectorAll<HTMLElement>('.gc-note textarea')].at(-1)?.focus(), { injector: this.injector });
  }

  protected setNote(index: number, event: Event): void {
    this.exec({ op: 'set', path: `/notes/${index}/text`, value: (event.target as HTMLTextAreaElement).value });
  }

  protected removeNote(index: number): void {
    this.exec({ op: 'remove', path: `/notes/${index}` });
  }

  protected openSub(node: GraphDocNode, event: Event): void {
    event.stopPropagation();
    this.openSubflow.emit(node);
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────

  protected onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    if (mod && key.toLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); this.undo(); return; }
    if (mod && (key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && event.shiftKey))) { event.preventDefault(); this.redo(); return; }
    if (key === 'Escape') { this.clear(); return; }
    if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault();
      this.removeChosen();
      return;
    }
    const step = event.altKey ? 64 : 8;
    const moves: Record<string, [number, number]> = {
      ArrowUp: [0, -step], ArrowDown: [0, step],
      ArrowLeft: [this.rtl() ? step : -step, 0], ArrowRight: [this.rtl() ? -step : step, 0],
    };
    const chosen = this.selectedNodes().at(-1);
    if (!moves[key] || !chosen) return;
    event.preventDefault();
    this.move('nodes', this.chosenWith(this.stack().doc().nodes.findIndex(node => node.id === chosen)), ...moves[key]);
  }

  private afterHistory(): void {
    const doc = this.stack().doc();
    const ids = new Set(doc.nodes.map(n => n.id));
    if (this.selectedNodes().some(id => !ids.has(id))) this.choose(this.selectedNodes().filter(id => ids.has(id)));
    // The lines are counted anew.
    this.selectedEdge.set(null);
    this.changed.emit(doc);
  }
}
