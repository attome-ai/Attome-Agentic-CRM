import { ChangeDetectionStrategy, Component, booleanAttribute, input, output, signal } from '@angular/core';

let nextId = 0;

/**
 * Where files are put: a click opens the browser's own chooser, and files can
 * be dropped on it. `files` gives what was chosen; one at a time unless
 * `multiple`.
 */
@Component({
  selector: 'base-file-drop',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <input #field type="file" class="visually-hidden" [id]="id" [accept]="accept()" [multiple]="multiple()" [disabled]="disabled()"
           [attr.data-testid]="testId() || null" (change)="take(field.files); field.value = ''" />
    <label class="file-drop" [for]="id" [attr.data-over]="over() || null" (dragover)="$event.preventDefault(); over.set(!disabled())" (dragleave)="over.set(false)"
           (drop)="$event.preventDefault(); over.set(false); take($event.dataTransfer?.files)">
      <i class="las la-cloud-upload-alt" aria-hidden="true"></i><span><strong>{{ label() }}</strong>@if (hint()) {<br />{{ hint() }}}</span>
    </label>
  `,
  styles: ':host { display: block; } strong { color: var(--color-text-primary); }',
})
export class FileDropComponent {
  readonly label = input.required<string>();
  readonly hint = input('');
  /** What the chooser offers, as the `accept` of a file field. */
  readonly accept = input('');
  readonly multiple = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly testId = input('');
  readonly files = output<File[]>();

  protected readonly id = `file-drop-${++nextId}`;
  protected readonly over = signal(false);

  protected take(chosen: FileList | null | undefined): void {
    const files = [...(chosen ?? [])].slice(0, this.multiple() ? undefined : 1);
    if (files.length && !this.disabled()) this.files.emit(files);
  }
}
