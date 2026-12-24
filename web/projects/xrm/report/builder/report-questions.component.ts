import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { targetOf } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { choicesOf, conditionKind } from '@attome/xrm/core/entity/shared';
import type { Answers, Question } from './report';

/** What a report asks before it shows anything, each question with the box its field takes. */
@Component({
  selector: 'xrm-report-questions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, TranslatePipe],
  host: { class: 'filter-bar' },
  template: `
    @for (one of asked(); track one.name) {
      <div class="field" [attr.data-question]="one.name">
        <label [for]="'ask-' + one.name">{{ one.label }}</label>
        @if (one.choices; as choices) {
          <select [id]="'ask-' + one.name" (change)="answer(one.name, $event)">
            <option value="">{{ 'reportBuilder.choose' | translate }}</option>
            @for (choice of choices; track choice.value) { <option [value]="choice.value" [selected]="choice.value === answers()[one.name]">{{ choice.label }}</option> }
          </select>
        } @else if (one.target; as target) {
          <xrm-record-picker [entity]="target" [inputId]="'ask-' + one.name" [value]="answers()[one.name] ?? null" (valueChange)="put(one.name, $event)" />
        } @else {
          <input [type]="one.box" step="any" [id]="'ask-' + one.name" [value]="answers()[one.name] ?? ''" (change)="answer(one.name, $event)" />
        }
      </div>
    }
  `,
})
export class ReportQuestionsComponent {
  private readonly lang = inject(LangService);

  readonly questions = input.required<readonly Question[]>();
  readonly fields = input.required<readonly FieldSchema[]>();
  readonly answers = model.required<Answers>();

  protected readonly asked = computed(() => this.questions().flatMap(({ field: of, way, name }) => {
    const field = this.fields().find(one => one.name === of);
    if (!field) return [];
    const kind = conditionKind(field);
    return [{
      name, label: this.lang.translate(`reportBuilder.ask.${way}`, { field: field.display_name || field.name }),
      choices: kind === 'choice' ? choicesOf(field, this.lang.current()) : kind === 'yes-no' ? ['true', 'false'].map(value => ({ value, label: this.lang.translate(value === 'true' ? 'ui.yes' : 'ui.no') })) : null,
      target: kind === 'record' ? targetOf(field) : null,
      box: kind === 'number' ? 'number' : kind === 'text' ? 'text' : 'date',
    }];
  }));

  protected answer(name: string, event: Event): void { this.put(name, (event.target as HTMLInputElement | HTMLSelectElement).value || null); }
  protected put(name: string, value: string | null): void { this.answers.set({ ...this.answers(), [name]: value }); }
}
