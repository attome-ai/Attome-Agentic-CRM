import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import type { GraphDoc, GraphNodeKind, PortRef } from '@attome/xrm/canvas';

import { comesIn } from '../flow-data';
import { sourcesFor } from '../flow-graph';
import { FlowWords } from '../flow-words';

/**
 * What comes into a step: for each thing it takes, which steps give it, and
 * the earlier ones that could. Choosing one draws the line; a line can be
 * taken out here too. The same can be done in the drawing.
 */
@Component({
  selector: 'xrm-step-inputs',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    @for (one of inputs(); track one.port.name) {
      <div class="field" [attr.data-input]="one.port.name">
        <label [attr.for]="'comes-' + one.port.name">{{ words.takes(one.port.name) }}@if (one.port.required) { <span class="xf-required"></span> }</label>
        @if (one.lines.length) {
          <ul class="chip-list">
            @for (line of one.lines; track line.index) {
              <li class="chip"><button type="button" class="btn-text" [attr.data-from]="line.node" (click)="picked.emit(line.node)">{{ line.name }}</button>
                <button type="button" class="chip-remove" [attr.aria-label]="'pickers.remove' | translate: { name: line.name }" (click)="disconnect.emit(line.index)"><i class="las la-times" aria-hidden="true"></i></button>
              </li>
            }
          </ul>
        }
        @if (one.offered.length) {
          <base-combo adds [inputId]="'comes-' + one.port.name" [options]="one.offered" [placeholder]="'flowDesigner.takeFrom' | translate" (chosen)="$event && take(one.port.name, $event)" />
        } @else if (!one.lines.length) { <span class="hint">{{ 'flowDesigner.nothingFits' | translate }}</span> }
        @if (one.names) { <span class="hint">{{ 'flowDesigner.holds' | translate: { names: one.names } }}</span> }
      </div>
    }
  `,
  styles: `
    :host { display: grid; gap: 1rem; min-inline-size: 0; }
    .chip .btn-text { text-align: start; }
  `,
})
export class StepInputsComponent {
  protected readonly words = inject(FlowWords);

  readonly doc = input.required<GraphDoc>();
  readonly kinds = input.required<readonly GraphNodeKind[]>();
  readonly node = input.required<string>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  readonly connect = output<{ from: PortRef; to: PortRef }>();
  /** A line, by its place in the flow's list. */
  readonly disconnect = output<number>();
  readonly picked = output<string>();

  protected readonly inputs = computed(() => {
    const [doc, kinds, id] = [this.doc(), this.kinds(), this.node()];
    const type = doc.nodes.find(node => node.id === id)?.type;
    return (kinds.find(kind => kind.type === type)?.inputs ?? []).map(port => {
      const to = { node: id, port: port.name };
      const known = comesIn(doc, id, port.name);
      return {
        port,
        lines: doc.edges.flatMap((edge, index) => (edge.to_node === id && edge.to_port === port.name ? [{ index, node: edge.from_node, name: this.nameOf({ node: edge.from_node, port: edge.from_port }) }] : [])),
        offered: sourcesFor(doc, kinds, to).map((from): ComboOption => ({ value: `${from.node} ${from.port}`, label: this.names().get(from.node) ?? from.node, note: this.words.isWay(from.port) ? this.words.way(from.port) : '' })),
        names: known.length ? this.words.together(known.map(name => this.words.holds(name))) : '',
      };
    });
  });

  /** "Check a condition: Yes". */
  private nameOf({ node, port }: PortRef): string {
    const name = this.names().get(node) ?? node;
    return this.words.isWay(port) ? this.words.pair(name, this.words.way(port)) : name;
  }

  protected take(port: string, { value }: ComboOption): void {
    // A step's id may hold a space, the name of a way out never does.
    const at = value.lastIndexOf(' ');
    this.connect.emit({ from: { node: value.slice(0, at), port: value.slice(at + 1) }, to: { node: this.node(), port } });
  }
}
