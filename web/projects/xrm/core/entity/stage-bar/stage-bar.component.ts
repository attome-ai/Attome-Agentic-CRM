import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';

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
  imports: [TranslatePipe],
  template: `
    @if (process()) {
      <nav [attr.aria-label]="'stageBar.label' | translate">
        <ol>
          @for (step of steps(); track step.code) {
            <li [attr.data-stage]="step.code" [attr.data-step]="step.state" [attr.aria-current]="step.state === 'now' ? 'step' : null">
              @if (step.open) {
                <button type="button" [attr.data-next]="step.code" [disabled]="disabled() || step.missing.length > 0"
                        [title]="'stageBar.moveTo' | translate: { stage: step.label }"
                        [attr.aria-label]="'stageBar.moveTo' | translate: { stage: step.label }" (click)="choose.emit(step.code)">{{ step.label }}</button>
              } @else {
                <span>@if (step.state === 'done') { <i class="las la-check" aria-hidden="true"></i> }{{ step.label }}</span>
              }
            </li>
          }
        </ol>
      </nav>
      @if (!disabled()) {
        @for (step of blocked(); track step.code) {
          <p class="hint" [attr.data-missing]="step.code">{{ 'stageBar.missing' | translate: { stage: step.label, fields: step.missing.join(', ') } }}</p>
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
    [data-step='done'] > * { background: var(--color-accent-soft); color: var(--color-accent-hover); }
    [data-step='now'] > * { background: var(--color-accent); color: var(--color-on-accent); }
    button { cursor: pointer; }
    button:hover:not(:disabled) { background: color-mix(in srgb, var(--color-accent) 22%, var(--color-bg-alt)); color: var(--color-accent-hover); }
    button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -4px; }
    button:disabled { cursor: not-allowed; opacity: 1; }
    p, div { margin: 0; }
    div > ul { margin: 0; padding-inline-start: 1.25rem; }
    @media (max-width: 720px) { ol > li > * { min-block-size: 2.5rem; } }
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
    return stages.map((stage, index) => ({
      code: stage.code,
      label: arabic && stage.label_ar ? stage.label_ar : stage.label_en,
      state: index === at ? 'now' : index < at ? 'done' : 'ahead',
      open: next.includes(stage.code) && index !== at,
      missing: missingFor(stage, this.values()).map(this.labelOf()),
    }));
  });
  readonly blocked = computed(() => this.steps().filter(step => step.open && step.missing.length > 0));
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
