import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';

/** One step of the bar. */
export interface BarStep {
  code: string;
  label: string;
  state: 'done' | 'now' | 'ahead';
  /** It can be chosen. */
  open?: boolean;
  /** What has to be filled in before it can be. */
  missing?: readonly string[];
}

/** The steps under a record's name, those behind it ticked and the present one filled. One that is open is a button. */
@Component({
  selector: 'xrm-step-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <nav [attr.aria-label]="'stageBar.label' | translate">
      <ol>
        @for (step of steps(); track step.code) {
          <li [attr.data-stage]="step.code" [attr.data-step]="step.state" [attr.aria-current]="step.state === 'now' ? 'step' : null">
            @if (step.open) {
              <button type="button" [attr.data-next]="step.code" [disabled]="disabled() || !!step.missing?.length"
                      [title]="'stageBar.moveTo' | translate: { stage: step.label }"
                      [attr.aria-label]="'stageBar.moveTo' | translate: { stage: step.label }" (click)="choose.emit(step.code)">{{ step.label }}</button>
            } @else {
              <span>@if (step.state === 'done') { <i class="las la-check" aria-hidden="true"></i> }{{ step.label }}</span>
            }
          </li>
        }
      </ol>
    </nav>
  `,
  styles: `
    :host { display: block; }
    ol { display: flex; margin: 0; padding: 0; overflow-x: auto; list-style: none; }
    ol > li { --point: .625rem; flex: 1 0 auto; margin-inline-end: calc(.1875rem - var(--point)); }
    ol > li:last-child { margin-inline-end: 0; }
    ol > li > * {
      display: flex; align-items: center; justify-content: center; gap: .375rem;
      inline-size: 100%; min-block-size: 2rem; padding: 0 1.375rem; border: 0; border-radius: 0;
      background: var(--color-line); color: var(--color-text-secondary);
      font-family: inherit; font-size: var(--text-label); font-weight: 600; white-space: nowrap;
      clip-path: polygon(0 0, calc(100% - var(--point)) 0, 100% 50%, calc(100% - var(--point)) 100%, 0 100%, var(--point) 50%);
    }
    ol > li:first-child > * { clip-path: polygon(0 0, calc(100% - var(--point)) 0, 100% 50%, calc(100% - var(--point)) 100%, 0 100%); }
    ol > li:last-child > * { clip-path: polygon(0 0, 100% 0, 100% 100%, 0 100%, var(--point) 50%); }
    :host-context([dir='rtl']) ol > li > * { clip-path: polygon(100% 0, var(--point) 0, 0 50%, var(--point) 100%, 100% 100%, calc(100% - var(--point)) 50%); }
    :host-context([dir='rtl']) ol > li:first-child > * { clip-path: polygon(100% 0, var(--point) 0, 0 50%, var(--point) 100%, 100% 100%); }
    :host-context([dir='rtl']) ol > li:last-child > * { clip-path: polygon(100% 0, 0 0, 0 100%, 100% 100%, calc(100% - var(--point)) 50%); }
    ol > [data-step='done'] > * { background: var(--color-accent-soft); color: var(--color-accent-hover); }
    ol > [data-step='now'] > * { background: var(--color-accent); color: var(--color-on-accent); }
    button { cursor: pointer; }
    button:hover:not(:disabled) { background: color-mix(in srgb, var(--color-accent) 22%, var(--color-bg-alt)); color: var(--color-accent-hover); }
    button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -4px; }
    button:disabled { cursor: not-allowed; opacity: 1; }
    @media (max-width: 720px) { ol > li > * { min-block-size: 2.5rem; } }
  `,
})
export class StepBarComponent {
  readonly steps = input.required<readonly BarStep[]>();
  readonly disabled = input(false);
  /** An open step was pressed. */
  readonly choose = output<string>();
}
