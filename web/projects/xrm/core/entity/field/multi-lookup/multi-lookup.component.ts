import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** Whether two sets of records differ, in whatever order they stand. */
export function linksChanged(saved: readonly string[], current: readonly string[]): boolean {
  return saved.length !== current.length || current.some(id => !saved.includes(id));
}

/**
 * The records linked to this one over a many-to-many relationship: found by
 * name, shown as chips, and saved as one set (`PUT …/related/{relationship}`),
 * which links and unlinks together.
 */
@Component({
  selector: 'xrm-multi-lookup',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PeoplePickerComponent, RecordNameComponent, TranslatePipe],
  template: `
    <div class="field-stack" data-testid="multi-lookup">
      @if (loading()) { <base-message kind="loading" [rows]="1" /> }
      @else if (disabled()) {
        <ul class="chip-list" [attr.aria-label]="label() || ('multiLookup.linked' | translate)">
          @for (id of ids(); track id) { <li class="chip"><xrm-record-name [entity]="otherEntity()" [id]="id" link /></li> }
          @empty { <li class="muted">{{ 'multiLookup.none' | translate }}</li> }
        </ul>
      } @else {
        <xrm-people-picker [(ids)]="ids" [entity]="otherEntity()" [label]="label() || ('multiLookup.linked' | translate)"
                           testId="multi-lookup-search" />
        <div class="btn-row">
          <button type="button" class="btn btn-sm" data-testid="multi-lookup-save" [disabled]="!dirty() || saving()" (click)="save()">
            {{ (saving() ? 'multiLookup.saving' : 'multiLookup.save') | translate }}
          </button>
        </div>
      }
      @if (error(); as text) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
      }
    </div>
  `,
})
export class MultiLookupComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  /** The record's type and id. */
  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  /** The many-to-many relationship, and the record type on its other side. */
  readonly relationship = input.required<string>();
  readonly otherEntity = input.required<string>();
  readonly label = input('');
  readonly disabled = input(false);

  readonly saved = signal<readonly string[]>([]);
  readonly ids = signal<readonly string[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly dirty = computed(() => linksChanged(this.saved(), this.ids()));

  constructor() {
    effect(onCleanup => {
      const [entity, id, relationship] = [this.entity(), this.recordId(), this.relationship()];
      untracked(() => this.loading.set(true));
      const request = this.entities.listRelated(entity, id, relationship, 1, 200).subscribe({
        next: page => {
          const ids = page.items.map(record => String(record.id));
          this.saved.set(ids);
          this.ids.set(ids);
          this.loading.set(false);
        },
        error: (e: ApiError) => {
          this.loading.set(false);
          this.error.set(this.lang.errorText(e));
        },
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  save(): void {
    const ids = [...this.ids()];
    this.saving.set(true);
    this.error.set(null);
    this.entities.replaceRelated(this.entity(), this.recordId(), this.relationship(), ids).subscribe({
      next: () => {
        this.saving.set(false);
        this.saved.set(ids);
      },
      error: (e: ApiError) => {
        this.saving.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
