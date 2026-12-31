import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { ChoosesValue, ComboComponent, ComboOption, choosesValue } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService, FieldNamePipe, FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNamePipe, EntityNames, PrivilegeNames } from '@attome/xrm/core/shipped-names';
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
    <base-combo [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="value()" [loading]="loading()" [failed]="failed()" (retry)="turn.set(turn() + 1)"
                [disabled]="isDisabled()" [required]="required()" [adds]="adds()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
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
  /** Each choice is added to something else; the field itself is empty again. */
  readonly adds = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly turn = signal(0);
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
      this.turn();
      const done = (failed: boolean): void => { this.loading.set(false); this.failed.set(failed); };
      const request = this.admin.listEntities().subscribe({
        next: all => {
          this.types.set(all.map(e => ({ id: e.id, name: e.logicalname, label: e.name || e.logicalname }))
            .sort((a, b) => a.label.localeCompare(b.label)));
          done(false);
        },
        error: () => done(true),
      });
      onCleanup(() => request.unsubscribe());
    });
  }
}

/** Several record types, each found by its name: `<xrm-types-picker [(names)]="types" />`. */
@Component({
  selector: 'xrm-types-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EntityNamePipe, TranslatePipe, TypePickerComponent],
  template: `
    @if (names().length) {
      <ul class="chip-list">
        @for (name of names(); track name) {
          <li class="chip">{{ name | entityName }}
            <button type="button" class="chip-remove" [attr.aria-label]="'pickers.remove' | translate: { name: types.label(name) }" (click)="remove(name)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ul>
    }
    <xrm-type-picker adds [only]="only()" [required]="required()" [label]="label()" [inputId]="inputId()" [testId]="testId()" (chosen)="add($event)" />
  `,
  styles: ':host { display: grid; gap: .5rem; min-inline-size: 0; }',
})
export class TypesPickerComponent {
  protected readonly types = inject(EntityNames);

  readonly names = model<readonly string[]>([]);
  /** Only these record types, by API name; all of them when not given. */
  readonly only = input<readonly string[] | null>(null);
  /** At least one is needed. */
  readonly required = input(false, { transform: booleanAttribute });
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');

  protected add(option: ComboOption | null): void {
    if (option && !this.names().includes(option.value)) this.names.update(names => [...names, option.value]);
  }

  protected remove(name: string): void { this.names.update(names => names.filter(one => one !== name)); }
}

/** A field of a record type, by its label: `<xrm-field-picker entity="account" [(value)]="field" />`. */
@Component({
  selector: 'xrm-field-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  providers: [choosesValue(() => FieldPickerComponent)],
  template: `
    <base-combo [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="value()" [loading]="loading()" [failed]="failed()" (retry)="read(entity())"
                [disabled]="isDisabled() || !entity()" [required]="required()" [adds]="adds()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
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
  /** Fields that are not offered. */
  readonly except = input<readonly string[]>([]);
  readonly required = input(false, { transform: booleanAttribute });
  /** Each choice is added to something else; the field itself is empty again. */
  readonly adds = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly loading = signal(false);
  protected readonly failed = signal(false);
  private readonly fields = signal<readonly FieldSchema[]>([]);
  private request: Subscription | null = null;
  readonly options = computed<ComboOption[]>(() => {
    const [types, except] = [this.types(), this.except()];
    return this.fields()
      .filter(field => (!types || types.includes(field.field_type)) && !except.includes(field.name))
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

  protected read(entity: string | null | undefined): void {
    this.request?.unsubscribe();
    this.fields.set([]);
    this.failed.set(false);
    if (!entity) return;
    this.loading.set(true);
    this.request = this.entities.getSchema(entity).subscribe({
      next: schema => { this.fields.set(schema.fields); this.loading.set(false); },
      error: () => { this.loading.set(false); this.failed.set(true); },
    });
  }
}

/** Several fields of a record type, each found by its label: `<xrm-fields-picker entity="account" [(names)]="fields" />`. */
@Component({
  selector: 'xrm-fields-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldNamePipe, FieldPickerComponent, TranslatePipe],
  template: `
    @if (names().length) {
      <ul class="chip-list">
        @for (name of names(); track name) {
          <li class="chip">{{ name | fieldName: entity() }}
            <button type="button" class="chip-remove" [attr.aria-label]="'pickers.remove' | translate: { name: fields.of(entity(), name) }" (click)="remove(name)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ul>
    }
    <xrm-field-picker adds [required]="required()" [entity]="entity()" [types]="types()" [except]="except()" [label]="label()" [inputId]="inputId()" [testId]="testId()" (chosen)="add($event)" />
  `,
  styles: ':host { display: grid; gap: .5rem; min-inline-size: 0; }',
})
export class FieldsPickerComponent {
  protected readonly fields = inject(FieldNames);

  readonly entity = input.required<string>();
  readonly names = model<readonly string[]>([]);
  /** At least one is needed. */
  readonly required = input(false, { transform: booleanAttribute });
  /** Only fields of these types; all of them when not given. */
  readonly types = input<readonly string[] | null>(null);
  /** Fields that are not offered. */
  readonly except = input<readonly string[]>([]);
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');

  protected add(option: ComboOption | null): void {
    if (option && !this.names().includes(option.value)) this.names.update(names => [...names, option.value]);
  }

  protected remove(name: string): void { this.names.update(names => names.filter(one => one !== name)); }
}

/**
 * A permission, found by its words: `<xrm-privilege-picker [(value)]="code" />`.
 * The value is its code. Whoever may not read the list of permissions, or
 * needs one that is not made yet, types the code.
 */
@Component({
  selector: 'xrm-privilege-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  providers: [choosesValue(() => PrivilegePickerComponent)],
  template: `
    <base-combo free [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="value() ? words.of(value()!) : ''" [loading]="loading()" [failed]="failed()" (retry)="read()"
                [disabled]="isDisabled()" [required]="required()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
                [placeholder]="placeholder() || ('pickers.privilege' | translate)" (chosen)="chosen.emit($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class PrivilegePickerComponent extends ChoosesValue {
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  protected readonly words = inject(PrivilegeNames);

  readonly required = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly loading = signal(true);
  protected readonly failed = signal(false);
  private readonly gone = inject(DestroyRef);
  private readonly all = signal<readonly { key: string; name: string }[]>([]);
  readonly options = computed<ComboOption[]>(() => {
    const locale = this.lang.intlLocale();
    return this.all()
      .map(({ key, name }) => ({ value: key, label: this.words.of(key, name), note: key }))
      .sort((a, b) => a.label.localeCompare(b.label, locale));
  });

  constructor() {
    super();
    this.read();
  }

  protected read(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.admin.listSidebarPrivileges().pipe(takeUntilDestroyed(this.gone)).subscribe({
      next: all => { this.all.set(all); this.loading.set(false); },
      error: (error: ApiError) => { this.loading.set(false); this.failed.set(error.kind !== 'forbidden'); },
    });
  }
}
