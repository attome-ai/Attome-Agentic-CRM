import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { type EngineFormBase, FormSectionComponent } from '@attome/xrm/core/entity';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/**
 * The records an entry of the assistant is about. They are kept as two texts
 * (the record type and the id), which say nothing to a person: a saved entry
 * shows them as links by name, only a new one asks for the texts.
 */
@Component({
  selector: 'xrm-ai-about-records',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, RecordNameComponent],
  template: `
    @if (!form().isEdit()) { <xrm-form-section [form]="form()" heading="aiForms.about" [names]="pairs().flat()" /> }
    @else if (shown().length) {
      <dl class="facts">
        @for (one of shown(); track one.id) { <dt>{{ one.label }}</dt><dd><xrm-record-name [entity]="one.entity" [id]="one.id" link /></dd> }
      </dl>
    }
  `,
  styles: `:host { display: contents; }`,
})
export class AboutRecordsComponent {
  /** The form it is part of (`[form]="this"`). */
  readonly form = input.required<EngineFormBase>();
  /** The two fields of each record: the one with its type, the one with its id. */
  readonly pairs = input.required<readonly (readonly [string, string])[]>();

  protected readonly shown = computed(() => {
    const record = this.form().recordValue();
    return this.pairs().map(([type, id]) => ({ label: this.form().fieldsIn([id])[0]?.display_name ?? '', entity: text(record[type]), id: text(record[id]) }))
      .filter(one => one.label && one.entity && one.id);
  });
}

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
