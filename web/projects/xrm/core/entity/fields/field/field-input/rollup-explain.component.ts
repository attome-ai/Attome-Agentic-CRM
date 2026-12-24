import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { EntityService, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** `GET /api/v1/{entity}/{id}/rollups/{attribute}/explain`'s answer. */
export interface RollupExplanation {
  function: string;
  mode: string;
  /** Each step as `entity.lookup`; the last one's records are counted. */
  path: string[];
  field: string | null;
  filter: string | null;
  window_days: number | null;
  value: unknown;
  counted: number;
  hidden: number;
  records: { id: string; value: unknown }[];
  truncated: boolean;
}

/**
 * Where a total on a record comes from: how it is worked out, and the related
 * records it counts, each opening its own page. Records this person may not
 * read are only counted.
 */
@Component({
  selector: 'xrm-rollup-explain',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, RecordNameComponent, TranslatePipe],
  template: `
    @if (error(); as message) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
    } @else if (explanation(); as it) {
      <div class="field-stack" data-testid="rollup-explain">
        <p>{{ 'rollupExplain.how' | translate: { function: it.function, field: fieldName(), n: number(it.counted), count: it.counted } }}</p>
        @if (it.filter) { <p class="hint" [title]="it.filter">{{ 'rollupExplain.filtered' | translate }}</p> }
        @if (it.window_days; as days) { <p class="hint">{{ 'rollupExplain.recent' | translate: { n: number(days), count: days } }}</p> }
        @if (it.records.length) {
          <ul class="row-list">
            @for (record of it.records; track record.id) {
              <li>
                <span class="row-text"><xrm-record-name [entity]="related()" [id]="record.id" link /></span>
                @if (record.value !== null && record.value !== undefined) { <bdi>{{ amount(record.value) }}</bdi> }
              </li>
            }
          </ul>
        }
        @if (it.hidden) { <p class="hint" data-testid="rollup-hidden">{{ 'rollupExplain.hidden' | translate: { n: number(it.hidden), count: it.hidden } }}</p> }
        @if (it.truncated) { <p class="hint">{{ 'rollupExplain.truncated' | translate: { n: number(it.records.length) } }}</p> }
      </div>
    } @else {
      <base-message kind="loading" [rows]="2" />
    }
  `,
  styles: '.row-list { max-block-size: 16rem; overflow: auto; }',
})
export class RollupExplainComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly text = inject(FieldText);
  private readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly attribute = input.required<string>();

  readonly explanation = signal<RollupExplanation | null>(null);
  readonly error = signal<string | null>(null);
  /** The record type whose records are counted. */
  readonly related = computed(() => this.explanation()?.path.at(-1)?.split('.')[0] ?? '');
  /** The counted records' field the total is made of. */
  private readonly field = signal<FieldSchema | null>(null);
  readonly fieldName = computed(() => this.field()?.display_name || this.explanation()?.field || '');

  constructor() {
    effect(onCleanup => {
      const path = `/api/v1/${encodeURIComponent(this.entity())}/${encodeURIComponent(this.recordId())}`
        + `/rollups/${encodeURIComponent(this.attribute())}/explain`;
      untracked(() => { this.explanation.set(null); this.error.set(null); });
      const request = this.sdk.get<RollupExplanation>(path).subscribe({
        next: explanation => this.explanation.set(explanation),
        error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
      });
      onCleanup(() => request.unsubscribe());
    });
    effect(onCleanup => {
      const [entity, name] = [this.related(), this.explanation()?.field];
      untracked(() => this.field.set(null));
      if (!entity || !name) return;
      const request = this.entities.getSchema(entity).subscribe({
        next: schema => this.field.set(schema.fields.find(field => field.name === name) ?? null),
        // Without the schema the total is still explained, only the field keeps its API name.
        error: () => undefined,
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected number(value: number): string { return this.format.number(value); }
  protected amount(value: unknown): string {
    const field = this.field();
    return field ? this.text.of(value, fieldShape(field)) : String(value);
  }
}
