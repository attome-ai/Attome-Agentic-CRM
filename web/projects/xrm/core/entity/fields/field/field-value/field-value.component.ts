import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';
import { ChoiceOptions, FieldSchema, choiceText } from '@attome/xrm';
import { FieldText, fieldShape, holdsState, targetOf, textKind } from '@attome/xrm/core/entity/data';
import { FileUploadService, fileNameOf } from '@attome/xrm/core/entity/shared';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { ChoicePillComponent, type ChoicePillStyle } from '@attome/xrm/core/generic/components';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

type Face =
  | 'nothing' | 'record' | 'state' | 'choice' | 'link' | 'lines' | 'rich' | 'files' | 'picture' | 'colour' | 'icon' | 'code' | 'secret'
  | 'words';

/**
 * A field's value to read, not to change: a linked record by its name, a state
 * with its colour, an address one can open, a picture. A field somebody may
 * not change shows this in place of a box.
 */
@Component({
  selector: 'xrm-field-value',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChoicePillComponent, RecordNameComponent, StatusComponent, TranslatePipe],
  host: { '[attr.data-face]': 'face()' },
  template: `
    @switch (face()) {
      @case ('nothing') {
        <span class="muted" aria-hidden="true">—</span><span class="visually-hidden">{{ 'fieldPolicy.noValue' | translate }}</span>
      }
      @case ('record') { <xrm-record-name [entity]="target()" [id]="raw()" link /> }
      @case ('state') { <base-status [state]="raw()" [label]="labels() ? labelOf(raw()) : ''" /> }
      @case ('choice') {
        <span class="choices">
          @for (code of codes(); track code) { <xrm-choice-pill [value]="code" [label]="labelOf(code)" [style]="styleOf(code)" /> }
        </span>
      }
      @case ('link') {
        <a class="cell-link" dir="ltr" [href]="address()" [attr.target]="kind() === 'url' ? '_blank' : null" rel="noopener noreferrer">{{ raw() }}</a>
      }
      @case ('lines') { <span class="lines" dir="auto">{{ raw() }}</span> }
      @case ('rich') { <div class="rich-text" dir="auto" [innerHTML]="raw()"></div> }
      @case ('files') {
        <ul class="files">
          @for (key of codes(); track key) {
            <li>
              <button type="button" class="btn-link" [disabled]="!recordId() || opening() === key" (click)="openFile(key)">
                <i class="las la-paperclip" aria-hidden="true"></i>{{ fileName(key) }}
              </button>
            </li>
          }
        </ul>
      }
      @case ('picture') {
        @if (picture(); as address) { <img [src]="address" [alt]="field().display_name || field().name" /> }
        @else { <span class="muted">{{ fileName(raw()) }}</span> }
      }
      @case ('colour') { <span class="swatch" [style.background-color]="raw()" aria-hidden="true"></span><bdi>{{ raw() }}</bdi> }
      @case ('icon') { <i [class]="'las ' + raw()" aria-hidden="true"></i><bdi>{{ raw() }}</bdi> }
      @case ('code') { <pre dir="ltr">{{ json() }}</pre> }
      @case ('secret') {
        <span aria-hidden="true">••••••••</span>
        <button type="button" class="btn-link" (click)="shown.set(true)">{{ 'fieldInput.showValue' | translate }}</button>
      }
      @default { <span dir="auto" [attr.title]="hint() || null">{{ words() }}</span> }
    }
    @if (problem(); as text) { <p class="field-error" role="alert">{{ text }}</p> }
  `,
  styles: `
    :host { display: block; min-inline-size: 0; overflow-wrap: anywhere; }
    :host([data-face='colour']), :host([data-face='icon']), :host([data-face='secret']) { display: flex; align-items: center; gap: .5rem; }
    .lines { white-space: pre-wrap; }
    .choices { display: flex; flex-wrap: wrap; gap: .375rem; }
    .files { margin: 0; padding: 0; list-style: none; }
    .swatch { flex: none; inline-size: 1.25rem; block-size: 1.25rem; border: 1px solid var(--color-border); border-radius: .25rem; }
    img { max-inline-size: 100%; max-block-size: 10rem; border-radius: var(--radius); }
    pre { margin: 0; overflow-x: auto; font-size: var(--text-label); }
  `,
})
export class FieldValueComponent {
  private readonly text = inject(FieldText);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly uploads = inject(FileUploadService);

  readonly field = input.required<FieldSchema>();
  readonly value = input.required<unknown>();
  /** The record's other values: an amount finds its currency there, an id the record type it is paired with. */
  readonly row = input<Readonly<Record<string, unknown>> | null>(null);
  /** The record itself, to open its files. */
  readonly entityName = input<string | null>(null);
  readonly recordId = input<string | null>(null);

  protected readonly shown = signal(false);
  protected readonly opening = signal<string | null>(null);
  protected readonly picture = signal<string | null>(null);
  protected readonly problem = signal<string | null>(null);

  private readonly shape = computed(() => fieldShape(this.field()));
  protected readonly kind = computed(() => textKind(this.field()));
  protected readonly target = computed(() => targetOf(this.field(), this.row()));
  protected readonly raw = computed(() => { const value = this.value(); return isEmptyFieldValue(value) ? '' : String(value).trim(); });
  protected readonly codes = computed(() => { const value = this.value(); return Array.isArray(value) ? value.map(String) : [this.raw()]; });
  private readonly choice = computed(() => this.field().options as Partial<ChoiceOptions> | null);
  protected readonly labels = computed(() => this.choice()?.option_labels ?? null);

  protected readonly face = computed<Face>(() => {
    const field = this.field();
    if (isEmptyFieldValue(this.value())) return 'nothing';
    if (this.target()) return 'record';
    switch (this.shape().type) {
      case 'choice': return holdsState(field) && !this.codes().some(code => this.styleOf(code)) ? 'state' : 'choice';
      case 'rich_text': return 'rich';
      case 'file': return 'files';
      case 'image': return 'picture';
      case 'color': return 'colour';
      case 'icon': return 'icon';
      case 'json': return 'code';
      case 'text':
        if ((field.options as { encryption?: unknown } | null)?.encryption && !this.shown()) return 'secret';
        return this.kind() === 'text' ? 'lines' : 'link';
      default: return 'words';
    }
  });

  protected readonly words = computed(() => this.text.of(this.value(), this.shape(), this.row()));
  /** The same day in the other calendar, on pointing. */
  protected readonly hint = computed(() => ['date', 'date_time'].includes(this.shape().type ?? '') ? this.format.otherCalendar(this.raw()) : '');
  protected readonly json = computed(() => JSON.stringify(this.value(), null, 2));
  protected readonly address = computed(() => {
    const text = this.raw();
    switch (this.kind()) {
      case 'email': return `mailto:${text}`;
      case 'tel': return `tel:${text.replace(/[^\d+]/g, '')}`;
      default: return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
    }
  });
  protected readonly fileName = fileNameOf;

  constructor() {
    effect(() => {
      const [entity, id, field, key] = [this.entityName(), this.recordId(), this.field(), this.raw()];
      if (this.face() !== 'picture' || !entity || !id || !key) return;
      untracked(() => this.uploads.getDownloadUrl(entity, id, field.name).subscribe({
        next: file => this.picture.set(file.download_url),
        error: () => this.picture.set(null),
      }));
    });
  }

  protected labelOf(code: string): string { return choiceText(code, this.labels(), this.lang.current()); }
  protected styleOf(code: string): ChoicePillStyle | null { return this.choice()?.choice_styles?.[code] ?? null; }

  protected openFile(key: string): void {
    const [entity, id] = [this.entityName(), this.recordId()];
    if (!entity || !id) return;
    this.opening.set(key);
    this.problem.set(null);
    this.uploads.getDownloadUrl(entity, id, this.field().name, key).subscribe({
      next: file => {
        this.opening.set(null);
        window.open(file.download_url, '_blank', 'noopener');
      },
      error: (e: ApiError) => {
        this.opening.set(null);
        this.problem.set(this.lang.errorText(e));
      },
    });
  }
}
