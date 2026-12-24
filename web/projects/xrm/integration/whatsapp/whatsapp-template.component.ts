import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent } from '@attome/xrm/core/entity/pickers';

import { WhatsAppService, type WhatsAppTemplate } from './whatsapp.service';

/** Whose fields fill the gaps. */
const RECIPIENT = 'contact';
const CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION'];

/** One approved template: how the message reads, and what stands in each gap of it. */
@Component({
  selector: 'xrm-whatsapp-template',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, OutcomeComponent, TranslatePipe],
  template: `
    <section class="card field-stack">
      <div class="section-header"><h2 dir="auto">{{ template().name }}</h2><span class="chip">{{ category() }}</span></div>
      <div class="message" [attr.dir]="template().language.startsWith('ar') ? 'rtl' : 'auto'" data-text>
        @for (part of parts(); track $index) {
          @if (part.buttons?.length) { <p class="buttons">@for (one of part.buttons; track $index) { <span class="chip">{{ one.text }}</span> }</p> }
          @else { <p [attr.data-part]="part.kind">@for (piece of part.pieces; track $index) {<span [class.gap]="piece.gap">{{ piece.text }}</span>}</p> }
        }
      </div>
      @if (template().variables.length) {
        <form class="field-stack" (submit)="$event.preventDefault(); save()">
          <h3>{{ 'whatsapp.gaps' | translate }}</h3>
          <p class="hint">{{ 'whatsapp.gapsText' | translate }}</p>
          @for (gap of template().variables; track gap) {
            <div class="field"><label [for]="'gap-' + gap">{{ gapName(gap) }}</label>
              <xrm-field-picker [entity]="recipient" [inputId]="'gap-' + gap" [testId]="'gap-' + gap" [value]="draft()[gap] ?? null" (valueChange)="fill(gap, $event)" /></div>
          }
          <base-outcome [work]="work" />
          <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty()">{{ 'whatsapp.save' | translate }}</button></div>
        </form>
      } @else { <p class="muted">{{ 'whatsapp.noGaps' | translate }}</p> }
    </section>
  `,
  styles: `
    .message { background: var(--color-surface-muted); border-radius: var(--radius-card); display: grid; gap: .5rem; max-inline-size: 32rem; padding: .875rem 1rem; }
    .message p { margin: 0; overflow-wrap: anywhere; white-space: pre-line; }
    [data-part='header'] { font-weight: 600; }
    [data-part='footer'] { color: var(--color-text-secondary); font-size: var(--text-label); }
    .buttons { display: flex; flex-wrap: wrap; gap: .5rem; }
    .gap { background: var(--color-accent-soft); border-radius: .25rem; padding-inline: .25rem; }
  `,
})
export class WhatsAppTemplateComponent {
  private readonly service = inject(WhatsAppService);
  private readonly lang = inject(LangService);
  private readonly fields = inject(FieldNames);

  readonly template = input.required<WhatsAppTemplate>();
  readonly saved = output<WhatsAppTemplate>();

  protected readonly recipient = RECIPIENT;
  /** What is stored; what was just saved until the templates are read again. */
  private readonly kept = linkedSignal<Record<string, string>>(() => this.template().variable_map);
  protected readonly draft = linkedSignal<Record<string, string>>(() => this.kept());
  protected readonly dirty = computed(() => this.template().variables.some(gap => (this.draft()[gap] ?? '') !== (this.kept()[gap] ?? '')));
  protected readonly work = pageWork();
  protected readonly category = computed(() => {
    const { category } = this.template();
    return CATEGORIES.includes(category) ? this.lang.translate(`whatsapp.category.${category.toLowerCase()}`) : category;
  });
  /** The message, with the chosen fields in its gaps. */
  protected readonly parts = computed(() => this.template().components.filter(one => one.text || one.buttons?.length).map(({ type, text, buttons }) => {
    const kind = type.toLowerCase();
    return { kind, buttons, pieces: (text ?? '').split(/(\{\{\s*\d+\s*\}\})/).filter(Boolean).map(piece => this.piece(kind, piece)) };
  }));

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  /** "Text, gap 1" for `body.1`. */
  protected gapName(gap: string): string {
    const [part, n] = gap.split('.');
    return this.lang.translate(part === 'header' ? 'whatsapp.gapInHeading' : 'whatsapp.gapInText', { n });
  }
  protected fill(gap: string, field: string | null): void { this.draft.update(({ [gap]: _, ...rest }) => (field ? { ...rest, [gap]: field } : rest)); }

  protected async save(): Promise<void> {
    const draft = this.draft();
    const done = await this.work.run(this.service.fill(this.template(), draft), this.lang.translate('whatsapp.saved'));
    if (!done) return;
    this.kept.set(draft);
    this.saved.emit(done.answer);
  }

  private piece(part: string, text: string): { text: string; gap: boolean } {
    const n = /^\{\{\s*(\d+)\s*\}\}$/.exec(text)?.[1];
    if (!n) return { text, gap: false };
    const field = this.draft()[`${part}.${n}`];
    return { text: field ? this.fields.of(RECIPIENT, field) : this.lang.translate('whatsapp.gap', { n }), gap: true };
  }
}
