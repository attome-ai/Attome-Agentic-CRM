import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';

import { type RpaStep, describeStep } from '../rpa-editor/robot-words';
// On a line of its own: the window is only loaded when somebody opens it.
import { RpaEditorComponent } from '../rpa-editor/rpa-editor.component';

/** What a robot does in its browser: the steps in words, and a window to change or record them. */
@Component({
  selector: 'xrm-robot-steps',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, RpaEditorComponent, TranslatePipe],
  template: `
    @if (list().length) { <ol>@for (step of list(); track $index) { <li dir="auto">{{ describe(step) }}</li> }</ol> }
    @else { <p class="muted">{{ 'rpaEditor.none' | translate }}</p> }
    @if (!readonly()) {
      <button type="button" class="btn" data-testid="robot-open" [id]="inputId()" (click)="open.set(true)"><i class="las la-pen" aria-hidden="true"></i>{{ 'flowDesigner.robot.change' | translate }}</button>
      <base-modal wide testId="robot-steps" [open]="open()" [heading]="'flowDesigner.robot.title' | translate" (closed)="open.set(false)">
        @defer (when open()) {
          <xrm-rpa-editor [system]="system()" [allowedHosts]="hosts()" [steps]="list()" (stepsChange)="changed.emit($event.length ? $event : undefined)" />
        } @placeholder { <base-message kind="loading" /> }
        <ng-container modalActions><button type="button" class="btn-primary" (click)="open.set(false)">{{ 'flowDesigner.robot.done' | translate }}</button></ng-container>
      </base-modal>
    }
  `,
  styles: `
    :host { display: grid; justify-items: start; gap: .5rem; min-inline-size: 0; }
    ol { margin: 0; padding-inline-start: 1.25rem; overflow-wrap: anywhere; }
    p { margin: 0; }
  `,
})
export class RobotStepsComponent {
  private readonly lang = inject(LangService);

  readonly steps = input<unknown>();
  /** The connected system that runs the browser, and where it may go. */
  readonly system = input('');
  readonly hosts = input<string[]>([]);
  readonly readonly = input(false);
  readonly inputId = input('');
  readonly changed = output<RpaStep[] | undefined>();

  protected readonly open = signal(false);
  protected readonly list = computed(() => { const steps = this.steps(); return Array.isArray(steps) ? steps as RpaStep[] : []; });
  protected describe(step: RpaStep): string { return describeStep(this.lang, step); }
}
