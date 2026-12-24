import { ChangeDetectionStrategy, Component, input, model, viewChild } from '@angular/core';
import { PopoverComponent } from '@attome/base/ui';

/** An icon chosen by looking: `<xrm-icon-picker [icons]="icons()" [(value)]="icon" label="Icon" />`. */
@Component({
  selector: 'xrm-icon-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PopoverComponent],
  template: `
    <base-popover #choices [label]="label()" [icon]="value()" iconOnly buttonClass="btn icon-btn" align="start" [disabled]="disabled()" [testId]="testId()">
      <div class="icons" role="group" [attr.aria-label]="label()">
        @for (icon of icons(); track icon) {
          <button type="button" class="icon-btn" [attr.data-icon]="icon" [attr.aria-pressed]="icon === value()" [attr.aria-label]="nameOf(icon)" [title]="nameOf(icon)" (click)="pick(icon)">
            <i [class]="icon" aria-hidden="true"></i>
          </button>
        }
      </div>
    </base-popover>
  `,
  styles: `
    .icons { display: grid; grid-template-columns: repeat(8, auto); gap: .25rem; max-block-size: 18rem; overflow-y: auto; }
    .icons > [aria-pressed='true'] { background: var(--color-accent-soft); color: var(--color-accent-hover); }
  `,
})
export class IconPickerComponent {
  /** Whole class names: `las la-truck`. */
  readonly icons = input.required<readonly string[]>();
  readonly value = model.required<string>();
  readonly label = input.required<string>();
  readonly disabled = input(false);
  readonly testId = input('');
  private readonly choices = viewChild.required<PopoverComponent>('choices');

  /** `las la-hand-holding` is "hand holding". */
  protected nameOf(icon: string): string { return icon.replace(/^la[srb]? la-/, '').replaceAll('-', ' '); }

  protected pick(icon: string): void {
    this.value.set(icon);
    this.choices().close();
  }
}
