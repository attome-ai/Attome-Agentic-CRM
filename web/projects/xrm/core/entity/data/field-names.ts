import { Injectable, Pipe, PipeTransform, inject, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { choiceText } from '@attome/xrm';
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
  private readonly names = signal<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  private readonly asked = new Set<string>();

  of(entity: string, field: string): string {
    const key = `${this.lang.current()}:${entity}`;
    if (entity && !this.asked.has(key)) {
      this.asked.add(key);
      queueMicrotask(() => this.ask(entity, key));
    }
    return this.names().get(key)?.get(field) || choiceText(field, null, this.lang.current());
  }

  private ask(entity: string, key: string): void {
    this.entities.getSchema(entity).subscribe({
      next: schema => this.names.update(all => new Map(all).set(key, new Map(schema.fields.map(field => [field.name, field.display_name])))),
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
