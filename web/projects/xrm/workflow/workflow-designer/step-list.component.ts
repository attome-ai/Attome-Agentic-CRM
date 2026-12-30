import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import type { GraphDoc, GraphNodeMark } from '@attome/xrm/canvas';

import { stepOrder } from '../flow-graph';
import { STEP_ICONS } from '../flow-steps';
import { FlowWords } from '../flow-words';

const BAD: ReadonlySet<GraphNodeMark['tone']> = new Set(['problem', 'failed']);

/** A flow as a list of its steps in the order they run, each with what follows it: for a phone, where a drawing has no room, and for who does not see one. */
@Component({
  selector: 'xrm-step-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <ol class="pick-list card" data-testid="step-list">
      @for (one of steps(); track one.id) {
        <li><button type="button" [attr.data-step]="one.id" [attr.aria-current]="one.id === chosen() ? 'true' : null" (click)="picked.emit(one.id)">
          <span dir="auto"><i [class]="one.icon" aria-hidden="true"></i> {{ one.name }}</span>
          @for (line of one.next; track $index) { <small class="muted" dir="auto">{{ line }}</small> }
          @for (mark of one.marks; track $index) { <small [class]="mark.bad ? 'field-error' : 'muted'" dir="auto" data-mark>{{ mark.note }}</small> }
        </button></li>
      } @empty { <li class="muted">{{ 'flowDesigner.noSteps' | translate }}</li> }
    </ol>
  `,
  styles: 'i { color: var(--color-accent); }',
})
export class StepListComponent {
  private readonly format = inject(LocalFormat);
  private readonly words = inject(FlowWords);

  readonly doc = input.required<GraphDoc>();
  /** Every step's name. */
  readonly names = input.required<ReadonlyMap<string, string>>();
  readonly marks = input<Readonly<Record<string, readonly GraphNodeMark[]>>>({});
  readonly chosen = input<string | null>(null);
  readonly picked = output<string>();

  protected readonly steps = computed(() => stepOrder(this.doc()).map(({ id, type }, index) => ({
    id, icon: STEP_ICONS[type] ?? 'las la-cube',
    name: `${this.format.number(index + 1)}. ${this.names().get(id) ?? id}`,
    next: this.doc().edges.filter(edge => edge.from_node === id && this.names().has(edge.to_node))
      .map(edge => this.words.pair(this.words.way(edge.from_port), this.names().get(edge.to_node) ?? '')),
    marks: (this.marks()[id] ?? []).map(({ tone, note }) => ({ note, bad: BAD.has(tone) })),
  })));
}
