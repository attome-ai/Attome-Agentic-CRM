import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { ChoosesValue, ComboComponent, ComboOption, choosesValue } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Subscription } from 'rxjs';

/**
 * A record type, found by its name: `<xrm-type-picker [(value)]="entity" />`.
 * The value is its API name, or its id with `by="id"`. For the administration
 * pages, which may read every record type.
 */
@Component({
  selector: 'xrm-type-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  providers: [choosesValue(() => TypePickerComponent)],
  template: `
    <base-combo [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="value()" [loading]="loading()"
                [disabled]="isDisabled()" [required]="required()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
                [placeholder]="placeholder() || ('pickers.type' | translate)" (chosen)="chosen.emit($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class TypePickerComponent extends ChoosesValue {
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);

  readonly by = input<'name' | 'id'>('name');
  /** Only these record types, by API name; all of them when not given. */
  readonly only = input<readonly string[] | null>(null);
  readonly required = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly loading = signal(true);
  private readonly types = signal<{ id: string; name: string; label: string }[]>([]);
  readonly options = computed<ComboOption[]>(() => {
    const only = this.only();
    const types = this.types().filter(type => !only || only.includes(type.name));
    // Two apps may call their own record types the same; there the API name tells them apart.
    const times = new Map<string, number>();
    for (const type of types) times.set(type.label, (times.get(type.label) ?? 0) + 1);
    return types.map(type => ({
      value: this.by() === 'id' ? type.id : type.name,
      label: type.label,
      note: (times.get(type.label) ?? 0) > 1 ? type.name : null,
    }));
  });

  constructor() {
    super();
    effect(onCleanup => {
      this.lang.current();
      const request = this.admin.listEntities().subscribe({
        next: all => {
          this.types.set(all.map(e => ({ id: e.id, name: e.logicalname, label: e.name || e.logicalname }))
            .sort((a, b) => a.label.localeCompare(b.label)));
          this.loading.set(false);
        },
        error: (_: ApiError) => this.loading.set(false),
      });
      onCleanup(() => request.unsubscribe());
    });
  }
}

/** A field of a record type, by its label: `<xrm-field-picker entity="account" [(value)]="field" />`. */
@Component({
  selector: 'xrm-field-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  providers: [choosesValue(() => FieldPickerComponent)],
  template: `
    <base-combo [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="value()" [loading]="loading()"
                [disabled]="isDisabled() || !entity()" [required]="required()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
                [placeholder]="placeholder() || ('pickers.field' | translate)" (chosen)="chosen.emit($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class FieldPickerComponent extends ChoosesValue {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string | null | undefined>();
  /** Only fields of these types; all of them when not given. */
  readonly types = input<readonly string[] | null>(null);
  readonly required = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly loading = signal(false);
  private readonly fields = signal<readonly FieldSchema[]>([]);
  private request: Subscription | null = null;
  readonly options = computed<ComboOption[]>(() => {
    const types = this.types();
    return this.fields()
      .filter(field => !types || types.includes(field.field_type))
      .map(field => ({ value: field.name, label: field.display_name || field.name, note: this.lang.translate(`fieldTypes.${field.field_type}`) }));
  });

  constructor() {
    super();
    effect(() => {
      const entity = this.entity();
      this.lang.current();
      untracked(() => this.read(entity));
    });
  }

  private read(entity: string | null | undefined): void {
    this.request?.unsubscribe();
    this.fields.set([]);
    if (!entity) return;
    this.loading.set(true);
    this.request = this.entities.getSchema(entity).subscribe({
      next: schema => { this.fields.set(schema.fields); this.loading.set(false); },
      error: () => this.loading.set(false),
    });
  }
}
