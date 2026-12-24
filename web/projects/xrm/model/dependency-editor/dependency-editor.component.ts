import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent, PopoverComponent, StatusComponent } from '@attome/base/ui';
import { type FieldSchema, choiceText } from '@attome/xrm';
import { humanise } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import { EntityNamePipe, EntityNames } from '@attome/xrm/core/shipped-names';
import { type Observable, from, of, switchMap } from 'rxjs';

import { type DefinitionChoice, DefinitionListComponent } from '../definition-list.component';
import { DefinitionPage } from '../definition-page';
import type { ObjectVersion } from '../model.service';

/** For each choice of the deciding field, the choices of the other one it allows (`attome_model::kinds::dependency`). */
export type Matrix = Readonly<Record<string, readonly string[]>>;

interface DependencyDoc { entity: string; controlling: string; dependent: string; matrix: Matrix }

/** What the server counts before the draft is used: the records that hold a pair it no longer allows. */
interface DependencyImpact { count: number }

interface Choice { value: string; label: string }

/** `matrix` with the choices `value` allows; none means no limit, and then it has no row. Pure. */
export function withAllowed(matrix: Matrix, value: string, allowed: readonly string[]): Matrix {
  const { [value]: _, ...others } = matrix;
  return allowed.length ? { ...others, [value]: [...allowed] } : others;
}

/** The choices of a field, and after them the ones only the matrix still names. Pure. */
export function withForgotten(choices: readonly Choice[], named: readonly string[], label: (value: string) => string): Choice[] {
  const known = new Set(choices.map(one => one.value));
  return [...choices, ...[...new Set(named)].filter(value => !known.has(value)).map(value => ({ value, label: label(value) }))];
}

/** How many allowed choices a row shows before it only counts them. */
const SHOWN = 12;

/**
 * A6-T4: dependent values, the choices of one field that are allowed for each
 * choice of another, such as the cities of a region. A row that says nothing
 * allows everything. Saving first asks the server which records would no
 * longer fit, and asks before it goes on.
 */
@Component({
  selector: 'xrm-dependency-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DefinitionListComponent, EntityNamePipe, MessageComponent, PageHeaderComponent, PopoverComponent, StatusComponent, TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './dependency-editor.component.html',
  styles: '.ticks { display: grid; gap: .5rem; max-block-size: 16rem; overflow-y: auto; }',
})
export class DependencyEditorComponent extends DefinitionPage {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  private readonly names = inject(EntityNames);
  private readonly dialog = inject(DialogService);
  protected readonly format = inject(LocalFormat);
  protected readonly shown = SHOWN;

  readonly entity = signal('');
  readonly controlling = signal('');
  readonly dependent = signal('');
  readonly matrix = signal<Matrix>({});
  /** The record type's choice fields. */
  readonly fields = signal<readonly FieldSchema[]>([]);
  readonly loadingFields = signal(false);
  readonly tooFew = signal(false);
  readonly words = signal('');
  /** The name follows the two fields until somebody writes one. */
  private named = false;

  readonly choices = computed<DefinitionChoice[]>(() => (this.all() ?? []).map(one => ({
    id: one.id, name: this.nameOf(one.name), note: one.published === false ? this.lang.translate('optionSets.draft') : one.entity ? this.names.label(one.entity) : '',
  })));
  readonly decides = computed(() => withForgotten(this.choicesOf(this.controlling()), Object.keys(this.matrix()), this.word));
  readonly follows = computed(() => withForgotten(this.choicesOf(this.dependent()), Object.values(this.matrix()).flat(), this.word));
  readonly rows = computed(() => {
    if (!this.controlling() || !this.dependent()) return [];
    const matrix = this.matrix();
    const follows = this.follows();
    return this.decides().map(one => ({ ...one, allowed: follows.filter(choice => matrix[one.value]?.includes(choice.value)) }));
  });
  readonly found = computed(() => {
    const words = this.words().trim().toLowerCase();
    return this.follows().filter(one => !words || one.label.toLowerCase().includes(words));
  });

  protected readonly kind = 'dependency';

  private readonly word = (value: string): string => choiceText(value, null, this.lang.current());

  protected nameOf(name: string): string { return humanise(name); }
  protected fieldName(name: string): string { return this.fields().find(field => field.name === name)?.display_name || humanise(name); }
  protected allowed(value: string, other: string): boolean { return this.matrix()[value]?.includes(other) ?? false; }

  private choicesOf(name: string): Choice[] {
    const field = this.fields().find(one => one.name === name);
    return field ? choicesOf(field, this.lang.current()) : [];
  }

  protected written(): string { return JSON.stringify([this.entity(), this.controlling(), this.dependent(), this.matrix()]); }

  protected show(object: ObjectVersion | null): void {
    const doc = (object?.doc ?? {}) as Partial<DependencyDoc>;
    this.named = !!object;
    this.controlling.set(doc.controlling ?? '');
    this.dependent.set(doc.dependent ?? '');
    this.matrix.set(doc.matrix ?? {});
    this.entity.set(doc.entity ?? '');
    this.readFields();
  }

  pickType(entity: string): void {
    this.entity.set(entity);
    this.controlling.set('');
    this.dependent.set('');
    this.matrix.set({});
    this.suggest();
    this.readFields();
  }

  private readFields(): void {
    const entity = this.entity();
    this.fields.set([]);
    this.tooFew.set(false);
    this.loadingFields.set(!!entity);
    if (!entity) return;
    this.entities.getSchema(entity).subscribe({
      next: schema => {
        if (this.entity() !== entity) return;
        const fields = schema.fields.filter(field => field.field_type === 'choice');
        this.fields.set(fields);
        this.tooFew.set(fields.length < 2);
        this.loadingFields.set(false);
      },
      error: (e: ApiError) => {
        if (this.entity() !== entity) return;
        this.loadingFields.set(false);
        this.problem.set(this.lang.errorText(e));
      },
    });
  }

  pickControlling(name: string): void {
    this.controlling.set(name);
    this.matrix.set({});
    this.suggest();
  }

  pickDependent(name: string): void {
    this.dependent.set(name);
    this.matrix.set({});
    this.suggest();
  }

  private suggest(): void {
    if (!this.named) this.name.set(this.controlling() && this.dependent() ? `${this.dependent()}_by_${this.controlling()}` : '');
  }

  rename(name: string): void {
    this.named = true;
    this.name.set(name);
  }

  toggle(value: string, other: string): void {
    this.done.set(false);
    this.matrix.update(matrix => {
      const now = matrix[value] ?? [];
      return withAllowed(matrix, value, now.includes(other) ? now.filter(one => one !== other) : [...now, other]);
    });
  }

  /** Ticks every choice the search shows, or takes the limit away. */
  tick(value: string, on: boolean): void {
    this.done.set(false);
    this.matrix.update(matrix => withAllowed(matrix, value, on ? [...new Set([...(matrix[value] ?? []), ...this.found().map(one => one.value)])] : []));
  }

  save(): void {
    if (!Object.keys(this.matrix()).length) {
      this.refuse('dependencies.needRow');
      return;
    }
    this.put([
      { op: 'set', path: '/entity', value: this.entity() },
      { op: 'set', path: '/controlling', value: this.controlling() },
      { op: 'set', path: '/dependent', value: this.dependent() },
      { op: 'set', path: '/matrix', value: this.matrix() },
    ]);
  }

  /** Records that hold a pair the draft no longer allows keep it, but nobody can save them again as they are. */
  protected override mayUse(id: string): Observable<boolean> {
    return this.sdk.get<DependencyImpact>(`/api/v1/admin/model/dependency/${encodeURIComponent(id)}/impact`).pipe(
      switchMap(({ count }) => count === 0 ? of(true) : from(this.dialog.confirm({
        title: this.lang.translate('dependencies.askTitle'),
        message: this.lang.translate('dependencies.askText', { count, n: this.format.number(count) }),
        confirmText: this.lang.translate('dependencies.askYes'),
        cancelText: this.lang.translate('dependencies.askNo'),
        variant: 'warning',
      }))),
    );
  }
}
