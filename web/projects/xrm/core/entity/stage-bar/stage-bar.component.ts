import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe, inRow } from '@attome/base';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { type BarStep, StepBarComponent } from './step-bar.component';

/** One stage of a stage process (`attome_model::kinds::stage_process`). */
export interface ProcessStage {
  code: string;
  label_en: string;
  label_ar?: string;
  required?: string[];
  checklist?: string[];
  next?: string[];
}

/** `attome_api::stage_process_api::StageProcessView`. */
export interface StageProcessView {
  id: string;
  name: string;
  entity: string;
  stages: ProcessStage[];
}

/** The required attributes of `stage` that `values` leaves empty. */
export function missingFor(stage: ProcessStage, values: Readonly<Record<string, unknown>>): string[] {
  return (stage.required ?? []).filter(attribute => isEmptyFieldValue(values[attribute]));
}

/**
 * The stage path under a record's name (roadmap M7-T2): the entity's stages
 * from first to last, those behind it ticked and the present one marked. A
 * stage the record may move to next is a button; one that still needs a field
 * says which. Choosing one moves the record, which the server checks again.
 * Draws nothing for an entity without a published stage process.
 */
@Component({
  selector: 'xrm-stage-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StepBarComponent, TranslatePipe],
  template: `
    @if (process()) {
      <xrm-step-bar [steps]="steps()" [disabled]="disabled()" (choose)="choose.emit($event)" />
      @if (!disabled()) {
        @for (step of blocked(); track step.code) {
          <p class="hint" [attr.data-missing]="step.code">{{ 'stageBar.missing' | translate: { stage: step.label, fields: step.missing } }}</p>
        }
        @if (checklist(); as items) {
          <div class="hint">{{ 'stageBar.checklist' | translate }}
            <ul>@for (item of items; track item) { <li dir="auto">{{ item }}</li> }</ul>
          </div>
        }
      }
    }
    @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: .5rem; }
    :host(:empty) { display: none; }
    p, div { margin: 0; }
    div > ul { margin: 0; padding-inline-start: 1.25rem; }
  `,
})
export class StageBarComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  readonly entityName = input.required<string>();
  /** The record's values as the form holds them now. */
  readonly values = input<Readonly<Record<string, unknown>>>({});
  /** What a field is called, for the ones a stage still needs. */
  readonly labelOf = input<(field: string) => string>(field => field);
  readonly disabled = input(false);
  /** A next stage was chosen. */
  readonly choose = output<string>();

  readonly process = signal<StageProcessView | null>(null);
  readonly error = signal<string | null>(null);

  readonly current = computed(() => {
    const stage = this.values()['stage'];
    return typeof stage === 'string' && stage ? stage : this.process()?.stages[0]?.code ?? null;
  });

  readonly steps = computed(() => {
    const stages = this.process()?.stages ?? [];
    const arabic = this.lang.current() === 'ar';
    const at = stages.findIndex(stage => stage.code === this.current());
    const next = stages[at]?.next ?? [];
    return stages.map((stage, index): BarStep & { missing: string[] } => ({
      code: stage.code,
      label: arabic && stage.label_ar ? stage.label_ar : stage.label_en,
      state: index === at ? 'now' : index < at ? 'done' : 'ahead',
      open: next.includes(stage.code) && index !== at,
      missing: missingFor(stage, this.values()).map(this.labelOf()),
    }));
  });
  readonly blocked = computed(() => this.steps().filter(step => step.open && step.missing.length > 0)
    .map(({ code, label, missing }) => ({ code, label, missing: inRow(missing, this.lang) })));
  readonly checklist = computed(() => {
    const items = this.process()?.stages.find(stage => stage.code === this.current())?.checklist ?? [];
    return items.length ? items : null;
  });

  constructor() {
    effect(onCleanup => {
      this.error.set(null);
      const sub = this.sdk.get<StageProcessView>(`/api/v1/stage-processes/for/${encodeURIComponent(this.entityName())}`).subscribe({
        next: process => this.process.set(process),
        error: (e: ApiError) => {
          this.process.set(null);
          if (e.status !== 404) this.error.set(this.lang.errorText(e));
        },
      });
      onCleanup(() => sub.unsubscribe());
    });
  }
}
