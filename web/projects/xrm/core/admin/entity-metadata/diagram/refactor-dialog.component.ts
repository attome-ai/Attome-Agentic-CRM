import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption, ModalComponent } from '@attome/base/ui';
import { DefinitionKindPipe, apiName, isApiName } from '@attome/xrm/core/admin/data';
import { FieldRunStatusComponent } from '../field-changes/field-run-status/field-run-status.component';

export type RefactorKind = 'split' | 'extract_child' | 'to_many_to_many';

/** What a split would do (`SplitPreview`). */
export interface SplitPreview {
  rows_read: number;
  rows_changed: number;
  rows_unconvertible: number;
  more_rows: boolean;
  examples: { id: string; source: string; values: Record<string, string | null> }[];
}

/** Something that uses the old fields and has to be changed by a person (`ToReview`). */
export interface ToReview {
  kind: string;
  id: string;
  label: string;
  attribute: string;
}

/** A field as the dialog needs it. */
export interface RefactorField {
  logicalname: string;
  name: string;
  field_type: string;
  lookup_entity_name?: string | null;
}

interface SplitPart { field: string; expression: string }

const KINDS: readonly RefactorKind[] = ['split', 'extract_child', 'to_many_to_many'];

/**
 * A1-T14 step 4: changes how a record type keeps its data, over the routes of
 * A1-T8 and A1-T9. A text field is split into several (tried first, then
 * started), repeating fields move into records of their own, or a lookup
 * becomes a link with many on both sides. The values move in the background;
 * what still uses the old fields is listed for a person to change.
 */
@Component({
  selector: 'xrm-refactor-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, DefinitionKindPipe, FieldRunStatusComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side [open]="true" [heading]="'dataModel.refactorTitle' | translate: { type: name() }" testId="refactor-dialog" (closed)="closed.emit()">
      <form id="restructure" class="field-stack" (submit)="$event.preventDefault(); run()">
        @if (!queued()) {
          <label class="field">
            <span>{{ 'dataModel.refactorKind' | translate }}</span>
            <select data-testid="rf-kind" (change)="choose($any($event.target).value)">
              @for (one of kinds; track one) { <option [value]="one" [selected]="one === kind()">{{ kindKey(one) | translate }}</option> }
            </select>
            <span class="hint">{{ hintKey(kind()) | translate }}</span>
          </label>
          @switch (kind()) {
            @case ('split') {
              <label class="field">
                <span>{{ 'dataModel.refactorSource' | translate }}</span>
                <select required data-testid="rf-source" (change)="setSource($any($event.target).value)">
                  <option value="" disabled [selected]="!source()">{{ 'pickers.field' | translate }}</option>
                  @for (field of textFields(); track field.logicalname) { <option [value]="field.logicalname" [selected]="field.logicalname === source()">{{ field.name }}</option> }
                </select>
              </label>
              @for (part of parts(); track $index; let i = $index) {
                <div class="form-row-2">
                  <label class="field">
                    <span>{{ 'dataModel.refactorInto' | translate }}</span>
                    <select data-testid="rf-target" (change)="setPart(i, { field: $any($event.target).value })">
                      <option value="" [selected]="!part.field">{{ 'pickers.field' | translate }}</option>
                      @for (field of targetFields(); track field.logicalname) { <option [value]="field.logicalname" [selected]="field.logicalname === part.field">{{ field.name }}</option> }
                    </select>
                  </label>
                  <label class="field">
                    <span>{{ 'dataModel.refactorFormula' | translate }}</span>
                    <input type="text" class="mono-input" dir="ltr" autocomplete="off" spellcheck="false" data-testid="rf-expression" [value]="part.expression" (input)="setPart(i, { expression: $any($event.target).value })" />
                  </label>
                </div>
              }
              <div class="btn-row-inline">
                <button type="button" class="btn btn-sm" (click)="addPart()"><i class="las la-plus" aria-hidden="true"></i>{{ 'dataModel.refactorAddPart' | translate }}</button>
              </div>
              @if (preview(); as tried) {
                <div class="notice" data-tone="info" role="status" data-testid="rf-preview-result">
                  <i class="las la-info-circle" aria-hidden="true"></i>
                  <p>{{ 'dataModel.refactorWould' | translate: { changed: format.number(tried.rows_changed), failed: format.number(tried.rows_unconvertible), read: format.number(tried.rows_read) } }}</p>
                </div>
                @if (tried.examples.length) {
                  <div class="table-wrap">
                    <table data-testid="rf-examples">
                      <thead><tr><th scope="col">{{ nameOf(source()) }}</th>@for (part of ready(); track part.field) { <th scope="col">{{ nameOf(part.field) }}</th> }</tr></thead>
                      <tbody>
                        @for (example of tried.examples; track example.id) {
                          <tr><td dir="auto">{{ example.source }}</td>@for (part of ready(); track part.field) { <td dir="auto">{{ example.values[part.field] ?? '—' }}</td> }</tr>
                        }
                      </tbody>
                    </table>
                  </div>
                }
              }
            }
            @case ('extract_child') {
              <div class="field">
                <label for="rf-sources">{{ 'dataModel.refactorSources' | translate }}</label>
                <base-combo inputId="rf-sources" testId="rf-sources" [options]="unused()" [value]="null" [placeholder]="'pickers.field' | translate" (chosen)="$event && addSource($event.value)" />
                @if (sources().length) {
                  <ul class="chip-list">
                    @for (field of sources(); track field) {
                      <li class="chip">{{ nameOf(field) }}<button type="button" class="chip-remove" [attr.aria-label]="'dataModel.refactorDrop' | translate: { field: nameOf(field) }" (click)="dropSource(field)"><i class="las la-times" aria-hidden="true"></i></button></li>
                    }
                  </ul>
                }
              </div>
              <label class="field">
                <span>{{ 'dataModel.refactorChild' | translate }}</span>
                <input type="text" required maxlength="100" autocomplete="off" dir="auto" data-testid="rf-child" [value]="childName()" (input)="childName.set($any($event.target).value)" />
                <span class="hint">{{ 'dataModel.apiName' | translate: { name: key() || '…' } }}</span>
              </label>
            }
            @case ('to_many_to_many') {
              <label class="field">
                <span>{{ 'dataModel.refactorLookup' | translate }}</span>
                <select required data-testid="rf-lookup" (change)="source.set($any($event.target).value)">
                  <option value="" disabled [selected]="!source()">{{ 'pickers.field' | translate }}</option>
                  @for (field of lookups(); track field.logicalname) { <option [value]="field.logicalname" [selected]="field.logicalname === source()">{{ field.name }}</option> }
                </select>
              </label>
              @if (source()) { <p class="hint">{{ 'dataModel.apiName' | translate: { name: key() } }}</p> }
            }
          }
        } @else {
          <p class="notice" data-tone="good" role="status" data-testid="rf-queued"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'dataModel.refactorQueued' | translate }}</p>
          <attome-field-run-status [entityId]="entityId()" [runId]="queued()!" />
          @if (toReview().length) {
            <h3>{{ 'dataModel.refactorReview' | translate }}</h3>
            <ul class="row-list" data-testid="rf-review">
              @for (one of toReview(); track one.kind + one.id) {
                <li><span class="row-text">{{ one.label }}<span class="row-note">{{ 'dataModel.refactorUses' | translate: { field: nameOf(one.attribute) } }}</span></span><span class="badge">{{ one.kind | definitionKind }}</span></li>
              }
            </ul>
          }
        }
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ (queued() ? 'ui.close' : 'work.keep') | translate }}</button>
        @if (!queued()) {
          @if (kind() === 'split') {
            <button type="button" class="btn" data-testid="rf-preview" [disabled]="busy() || !complete()" (click)="previewSplit()">{{ 'dataModel.refactorPreview' | translate }}</button>
          }
          <button type="submit" form="restructure" class="btn-primary" data-testid="rf-run" [disabled]="busy() || !complete() || (kind() === 'split' && !preview())">{{ 'dataModel.refactorRun' | translate }}</button>
        }
      </ng-container>
    </base-modal>
  `,
})
export class RefactorDialogComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);

  readonly entityId = input.required<string>();
  /** The record type's API name. */
  readonly entity = input.required<string>();
  readonly name = input.required<string>();
  readonly fields = input.required<readonly RefactorField[]>();
  readonly closed = output<void>();

  readonly kinds = KINDS;
  readonly kind = signal<RefactorKind>('split');
  readonly source = signal('');
  readonly parts = signal<readonly SplitPart[]>([{ field: '', expression: '' }, { field: '', expression: '' }]);
  readonly sources = signal<readonly string[]>([]);
  readonly childName = signal('');
  readonly preview = signal<SplitPreview | null>(null);
  readonly queued = signal<string | null>(null);
  readonly toReview = signal<readonly ToReview[]>([]);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  readonly textFields = computed(() => this.fields().filter(field => ['text', 'long_text'].includes(field.field_type)));
  readonly targetFields = computed(() => this.textFields().filter(field => field.logicalname !== this.source()));
  readonly lookups = computed(() => this.fields().filter(field => field.field_type === 'lookup' && field.lookup_entity_name !== this.entity()));
  readonly unused = computed<ComboOption[]>(() => this.fields().filter(field => !this.sources().includes(field.logicalname))
    .map(field => ({ value: field.logicalname, label: field.name })));
  /** The parts that say both where the text goes and which piece of it. */
  readonly ready = computed(() => this.parts().filter(part => part.field && part.expression.trim()));
  /** The API name of what is made: the child record type, or the link. */
  readonly key = computed(() => (this.kind() === 'extract_child'
    ? apiName(this.childName())
    : `${this.entity()}_${this.lookups().find(field => field.logicalname === this.source())?.lookup_entity_name ?? ''}`));
  readonly complete = computed(() => {
    if (this.kind() === 'split') return !!this.source() && this.ready().length > 0;
    if (this.kind() === 'extract_child') return this.sources().length >= 2 && isApiName(this.key());
    return !!this.source();
  });

  kindKey(kind: RefactorKind): string {
    return kind === 'split' ? 'dataModel.refactor_split' : kind === 'extract_child' ? 'dataModel.refactor_extract_child' : 'dataModel.refactor_to_many_to_many';
  }

  hintKey(kind: RefactorKind): string {
    return kind === 'split' ? 'dataModel.refactorHint_split' : kind === 'extract_child' ? 'dataModel.refactorHint_extract_child' : 'dataModel.refactorHint_to_many_to_many';
  }

  nameOf(field: string): string {
    return this.fields().find(one => one.logicalname === field)?.name ?? field;
  }

  choose(kind: RefactorKind): void {
    this.kind.set(kind);
    this.source.set('');
    this.preview.set(null);
    this.error.set(null);
  }

  /** The text to split; a formula nobody wrote yet takes the first word, the second word, and so on. */
  setSource(field: string): void {
    const before = this.source();
    this.source.set(field);
    this.preview.set(null);
    this.parts.update(parts => parts.map((part, i) => (
      !part.expression || part.expression === `word(${before}, ${i + 1})` ? { ...part, expression: `word(${field}, ${i + 1})` } : part)));
  }

  setPart(index: number, change: Partial<SplitPart>): void {
    this.preview.set(null);
    this.parts.update(parts => parts.map((part, i) => (i === index ? { ...part, ...change } : part)));
  }

  addPart(): void {
    this.parts.update(parts => [...parts, { field: '', expression: this.source() ? `word(${this.source()}, ${parts.length + 1})` : '' }]);
  }

  addSource(field: string): void {
    this.sources.update(list => [...list, field]);
  }

  dropSource(field: string): void {
    this.sources.update(list => list.filter(one => one !== field));
  }

  private get base(): string {
    return `/api/v1/admin/entities/${this.entityId()}/refactor`;
  }

  private splitBody(): { source: string; targets: SplitPart[] } {
    return { source: this.source(), targets: this.ready().map(part => ({ field: part.field, expression: part.expression.trim() })) };
  }

  previewSplit(): void {
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<SplitPreview>(`${this.base}/preview`, { body: this.splitBody() }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: tried => { this.busy.set(false); this.preview.set(tried); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  run(): void {
    if (this.busy() || !this.complete() || (this.kind() === 'split' && !this.preview())) return;
    const [path, body] = this.kind() === 'split'
      ? [this.base, this.splitBody()]
      : this.kind() === 'extract_child'
        ? [`${this.base}/extract-child`, { sources: this.sources(), child_logicalname: this.key(), child_name: this.childName().trim() }]
        : [`${this.base}/to-many-to-many`, { lookup: this.source(), name: this.key(), role_a: this.name(), role_b: this.nameOf(this.source()) }];
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ run_id: string; to_review?: ToReview[] }>(path, { body }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: started => {
        this.busy.set(false);
        this.toReview.set(started.to_review ?? []);
        this.queued.set(started.run_id);
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
