import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { GraphCanvasComponent, type GraphDoc, type GraphNodeKind, type GraphNodeMark, edgeKey } from '@attome/xrm/canvas';

import { IN, OUT, type Place, keepPlaces, movesAsked, readPlaces, stateGraph } from './state-graph';
import type { Move, StateModel } from './state-models.service';
import { StateWords } from './state-words';

const keyOf = (move: Move) => edgeKey({ from_node: move.from_state, from_port: OUT, to_node: move.to_state, to_port: IN });

/**
 * A state model as a picture: the states as cards, the moves as lines with
 * their names. Drawing a line or deleting one only asks for it (`drawn`,
 * `erased`); the picture goes on showing the moves there are. Where somebody
 * puts the cards is kept in their browser.
 */
@Component({
  selector: 'xrm-state-diagram',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GraphCanvasComponent],
  template: `
    <ng-template #nameOnly />
    <xrm-graph-canvas [allowCycles]="true" [edgesOnly]="true" [nodeTemplate]="nameOnly" [doc]="doc()" [kinds]="kinds()" [nodeMarks]="marks()" [edgeNames]="names()"
                      (changed)="onChanged($event)" (edgeOpened)="open($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class StateDiagramComponent {
  private readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  /** Two states were connected. */
  readonly drawn = output<{ from: string; to: string }>();
  /** A line was deleted. */
  readonly erased = output<Move>();
  /** The name of a move was pressed. */
  readonly opened = output<Move>();

  /** The same states are the same list, so another name for a move leaves the cards alone. */
  private readonly states = computed(() => this.words.states(this.model()), { equal: (a, b) => a.length === b.length && a.every((state, i) => state === b[i]) });
  private readonly turn = signal(0);
  private placedFor = '';
  private placed: ReadonlyMap<string, Place> = new Map();

  protected readonly doc = computed(() => {
    this.turn();
    const { id, transitions, initial_state } = this.model();
    if (id !== this.placedFor) {
      this.placedFor = id;
      this.placed = readPlaces(id);
    }
    return stateGraph(this.states(), transitions, initial_state, this.placed);
  });
  protected readonly kinds = computed<GraphNodeKind[]>(() => this.states().map(state => {
    const label = this.words.state(this.model(), state);
    return {
      type: state, label, noErrorPort: true,
      inputs: [{ name: IN, portType: 'any', title: this.words.say('move.into', { state: label }) }],
      outputs: [{ name: OUT, portType: 'any', title: this.words.say('move.outOf', { state: label }) }],
    };
  }));
  protected readonly marks = computed<Record<string, GraphNodeMark[]>>(() => ({
    [this.model().initial_state]: [{ tone: 'initial', note: this.words.say('state.first') }],
  }));
  protected readonly names = computed(() => Object.fromEntries(this.model().transitions.map(move => [keyOf(move), this.words.name(move.name)])));

  protected onChanged(doc: GraphDoc): void {
    const places = new Map(doc.nodes.map(node => [node.id, { x: node.ports.x, y: node.ports.y }]));
    if ([...places].some(([state, at]) => this.placed.get(state)?.x !== at.x || this.placed.get(state)?.y !== at.y)) {
      this.placed = places;
      keepPlaces(this.model().id, places);
    }
    const { add, remove } = movesAsked(doc.edges, this.model().transitions);
    if (!add && !remove.length) return;
    // The line is there once the move is, and stays until it is gone.
    this.turn.update(turn => turn + 1);
    if (add) this.drawn.emit(add);
    for (const move of remove) this.erased.emit(move);
  }

  protected open(key: string): void {
    const move = this.model().transitions.find(one => keyOf(one) === key);
    if (move) this.opened.emit(move);
  }
}
