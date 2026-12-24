import { Injectable, Pipe, PipeTransform, inject, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { type ChoiceOptions, type FieldSchema, choiceText } from '@attome/xrm';
import { EntityService } from './entity.service';

/**
 * What a field is called, for the pages that hold only a record type and a
 * field's API name (`account`, `vat_number`). A record type's names are asked
 * for once; until they are here, and for a field that is gone, the API name
 * is written in words.
 */
@Injectable({ providedIn: 'root' })
export class FieldNames {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly fields = signal<ReadonlyMap<string, ReadonlyMap<string, FieldSchema>>>(new Map());
  private readonly asked = new Set<string>();

  of(entity: string, field: string): string {
    return this.field(entity, field)?.display_name || choiceText(field, null, this.lang.current());
  }

  /** One of a field's choices by its label: `in_progress` is "In progress". */
  choice(entity: string, field: string, value: string): string {
    const options = this.field(entity, field)?.options as Partial<ChoiceOptions> | null | undefined;
    return choiceText(value, options?.option_labels, this.lang.current());
  }

  /** The values a field offers, in their order; null until they are known, and for a field without choices. */
  choices(entity: string, field: string): readonly string[] | null {
    return (this.field(entity, field)?.options as Partial<ChoiceOptions> | null | undefined)?.choices ?? null;
  }

  /** Everything known about a field; nothing until the answer is here, and for a field that is gone. */
  field(entity: string, field: string): FieldSchema | undefined {
    const key = `${this.lang.current()}:${entity}`;
    if (entity && !this.asked.has(key)) {
      this.asked.add(key);
      queueMicrotask(() => this.ask(entity, key));
    }
    return this.fields().get(key)?.get(field);
  }

  private ask(entity: string, key: string): void {
    this.entities.getSchema(entity).subscribe({
      next: schema => this.fields.update(all => new Map(all).set(key, new Map(schema.fields.map(field => [field.name, field])))),
      // Whoever wants them next may ask again.
      error: () => this.asked.delete(key),
    });
  }
}

/** `{{ rule.field | fieldName: rule.entity }}`: a field by its name. */
@Pipe({ name: 'fieldName', standalone: true, pure: false })
export class FieldNamePipe implements PipeTransform {
  private readonly names = inject(FieldNames);

  transform(field: string | null | undefined, entity: string | null | undefined): string {
    return field ? this.names.of(entity ?? '', field) : '';
  }
}
