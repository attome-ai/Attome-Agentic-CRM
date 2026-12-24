import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import type { Outcome } from '@attome/xrm/core/entity/kit';

/** Longest name a template may have. */
const MOST = 100;

/** The name a template is kept under, made from what people will read: "New store" is `new_store`. Pure. */
export function templateName(label: string): string {
  return label.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, MOST);
}

/**
 * B8-T3 — "Save as template" from a record's More menu, for administrators:
 * the record's values become a new draft record template
 * (`POST /api/v1/record-templates/from-record`), published later like any
 * metadata. The server refuses anybody else.
 */
@Component({
  selector: 'xrm-save-as-template',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="'recordTemplates.saveAs' | translate" [lead]="'recordTemplates.saveAsLead' | translate"
                testId="sat-dialog" (closed)="closed.emit(null)">
      <form id="sat-form" class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); save()">
        <label class="field">
          <span>{{ 'recordTemplates.labelEn' | translate }}</span>
          <input type="text" dir="ltr" data-testid="sat-name" autocomplete="off" required [maxLength]="most" [value]="labelEn()"
                 (input)="labelEn.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ 'recordTemplates.labelAr' | translate }}</span>
          <input type="text" dir="rtl" autocomplete="off" [maxLength]="most" [value]="labelAr()" (input)="labelAr.set($any($event.target).value)" />
        </label>
        @if (error(); as message) {
          <p class="notice" data-tone="danger" role="alert" data-testid="sat-message"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit(null)">{{ 'recordTemplates.cancel' | translate }}</button>
        <button type="submit" form="sat-form" class="btn-primary" data-testid="sat-save" [disabled]="busy() || !name()">
          {{ 'recordTemplates.save' | translate }}
        </button>
      </ng-container>
    </base-modal>
  `,
})
export class SaveAsTemplateComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  readonly most = MOST;

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly open = input(false);
  /** What came of it, or null when nothing was saved. */
  readonly closed = output<Outcome | null>();

  readonly labelEn = signal('');
  readonly labelAr = signal('');
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly name = computed(() => templateName(this.labelEn()));

  constructor() {
    effect(() => {
      if (!this.open()) return;
      untracked(() => {
        this.labelEn.set('');
        this.labelAr.set('');
        this.error.set(null);
      });
    });
  }

  save(): void {
    const name = this.name();
    if (!name || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const label = this.labelEn().trim();
    const arabic = this.labelAr().trim();
    this.sdk.post<{ values: number }>('/api/v1/record-templates/from-record', {
      body: { entity: this.entity(), id: this.recordId(), name, label_en: label, ...(arabic && { label_ar: arabic }) },
    }).subscribe({
      next: ({ values }) => {
        this.busy.set(false);
        this.closed.emit({ tone: 'good', text: this.lang.translate('recordTemplates.saved', { name: label, count: values }) });
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
