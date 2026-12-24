import { Signal, computed, effect, inject, signal, untracked } from '@angular/core';
import { LangService } from '@attome/base';
import { EntitySchema, FieldSchema, choiceText } from '@attome/xrm';
import { EntityService, FieldShape, fieldShape } from '@attome/xrm/core/entity/data';

/** Columns every record has; no record type describes them. */
const EVERY_RECORD: ReadonlySet<string> = new Set(['created_at', 'updated_at', 'modified_at', 'created_by', 'modified_by', 'owner_ref']);

/** What a record type calls its fields and choices, as soon as `entity` is known. Made where a component is made. */
export class TypeWords {
  private readonly lang = inject(LangService);
  private readonly answer = signal<EntitySchema | null | undefined>(null);

  /** Undefined while it is asked for; null when there is none, or nobody says. */
  readonly schema: Signal<EntitySchema | null | undefined> = this.answer.asReadonly();
  readonly fields = computed<ReadonlyMap<string, FieldSchema>>(() => new Map((this.answer()?.fields ?? []).map(field => [field.name, field])));

  constructor(entity: () => string | null | undefined) {
    const entities = inject(EntityService);
    effect(onCleanup => {
      const name = entity();
      untracked(() => this.answer.set(name ? undefined : null));
      if (!name) return;
      const asked = entities.getSchema(name).subscribe({ next: schema => this.answer.set(schema), error: () => this.answer.set(null) });
      onCleanup(() => asked.unsubscribe());
    });
  }

  shape(name: string | null | undefined): FieldShape | null {
    const field = name ? this.fields().get(name) : undefined;
    return field ? fieldShape(field) : null;
  }

  label(name: string | null | undefined): string {
    if (!name) return '';
    return this.fields().get(name)?.display_name
      || (EVERY_RECORD.has(name) ? this.lang.translate(`recordList.columns.${name}`) : choiceText(name, null, 'en'));
  }
}
