import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type ConflictChoice, type ConflictProposal, type LayerConflict, LayerWords, partsOf, shapeOf } from './metadata-layers.model';

/** The Y11-T8 action that suggests an answer; it changes nothing. */
export const PROPOSE_CONFLICT_ACTION = 'metadata.propose_conflict_resolution';
const BASE = '/api/v1/admin/metadata/conflicts';

/** What was typed as a value of its own, or `undefined` when it is none. Pure. */
export function writtenValue(conflict: LayerConflict, text: string): unknown {
  const shape = shapeOf(conflict.property, conflict.customer ?? conflict.new_platform);
  if (shape === 'number') return /^\d+$/.test(text.trim()) ? Number(text) : undefined;
  if (shape !== 'json') return text.trim() || undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Y11-T15: settings an update changed that had been changed here too. Each is
 * settled once: keep one's own value, take the new one, or write a third. The
 * agent can suggest an answer; a person decides.
 */
@Component({
  selector: 'xrm-metadata-conflicts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'metadataLayers.conflictsTitle' | translate" [lead]="'metadataLayers.conflictsLead' | translate" />
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table testId="conflicts" [columns]="columns()" [rows]="conflicts.value()" [error]="conflicts.error()" [label]="'metadataLayers.conflictsTitle' | translate"
                       [emptyHeading]="'metadataLayers.noConflicts' | translate" [emptyText]="'metadataLayers.noConflictsText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="conflicts.value() ?? []" let-row>
          <button type="button" class="btn btn-sm" [attr.data-keep]="row.id" [disabled]="busy()" (click)="settle(row, 'keep_customer')">{{ 'metadataLayers.choices.keep_customer' | translate }}</button>
          <button type="button" class="btn btn-sm" [attr.data-take]="row.id" [disabled]="busy()" (click)="settle(row, 'take_platform')">{{ 'metadataLayers.choices.take_platform' | translate }}</button>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            @if (writable(row)) { <button type="button" role="menuitem" [attr.data-write]="row.id" (click)="write(row)">{{ 'metadataLayers.choices.combine' | translate }}</button> }
            <button type="button" role="menuitem" [attr.data-ask]="row.id" [disabled]="busy()" (click)="ask(row)">{{ 'metadataLayers.suggest' | translate }}</button>
          </base-menu>
        </ng-template>
      </base-data-table>

      <base-modal testId="write" [open]="writing() !== null" [heading]="nameOf(writing())" (closed)="writing.set(null)">
        @if (writing(); as one) {
          <form id="conflict-form" class="field-stack" (submit)="$event.preventDefault(); save(one)">
            <label class="field"><span>{{ 'metadataLayers.newValue' | translate }}</span>
              <textarea required [rows]="json() ? 8 : 2" [dir]="json() ? 'ltr' : 'auto'" [class.mono-input]="json()" data-testid="new-value" [value]="text()" (input)="text.set($any($event.target).value)"></textarea>
              @if (wrong()) { <span class="field-error" role="alert">{{ (json() ? 'metadataLayers.badJson' : 'metadataLayers.badValue') | translate }}</span> }</label>
          </form>
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="writing.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="conflict-form" class="btn btn-primary" data-testid="save" [disabled]="busy()">{{ 'metadataLayers.use' | translate }}</button>
        </ng-container>
      </base-modal>

      <base-modal testId="suggestion" [open]="suggestion() !== null" [heading]="nameOf(suggestion()?.about)" (closed)="suggestion.set(null)">
        @if (suggestion(); as one) {
          @if (one.said.status === 'proposed') {
            <p><strong>{{ 'metadataLayers.suggests.' + one.said.choice | translate }}</strong></p>
            @if (one.said.choice === 'combine') { <p dir="auto" data-testid="suggested">{{ words.value(one.about.property, one.said.value, parts(one.about).entity) }}</p> }
            <p dir="auto">{{ one.said.reasoning }}</p>
          } @else { <p>{{ 'metadataLayers.noSuggestion' | translate }}</p> }
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="suggestion.set(null)">{{ 'ui.close' | translate }}</button>
          @if (suggestion()?.said?.status === 'proposed') { <button type="button" class="btn btn-primary" data-testid="follow" [disabled]="busy()" (click)="follow()">{{ 'metadataLayers.follow' | translate }}</button> }
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class MetadataConflictsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  protected readonly words = inject(LayerWords);

  private readonly turn = signal(0);
  protected readonly conflicts = answerTo(() => this.turn() + 1, () => this.sdk.getAllPages<LayerConflict>(BASE, { status: 'open' }));
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly writing = signal<LayerConflict | null>(null);
  protected readonly text = signal('');
  protected readonly wrong = signal(false);
  protected readonly suggestion = signal<{ about: LayerConflict; said: ConflictProposal } | null>(null);
  protected readonly json = computed(() => {
    const one = this.writing();
    return !!one && shapeOf(one.property, one.customer ?? one.new_platform) === 'json';
  });

  protected readonly columns = computed<DataColumn<LayerConflict>[]>(() => {
    const say = (key: string) => this.lang.translate(`metadataLayers.${key}`);
    const value = (key: 'old_platform' | 'new_platform' | 'customer'): Partial<DataColumn<LayerConflict>> & { key: string } =>
      ({ key, value: row => this.words.value(row.property, row[key], this.parts(row).entity) });
    return [
      { key: 'what', label: say('what'), value: row => this.about(row), note: row => this.words.setting(row.property) },
      { ...value('old_platform'), label: say('before') },
      { ...value('new_platform'), label: say('newOne') },
      { ...value('customer'), label: say('yours') },
      { key: 'created_at', label: say('since'), kind: 'day', wideOnly: true },
    ];
  });

  protected parts(one: LayerConflict): { entity: string; field: string } { return partsOf(one.object_kind, one.object_key); }

  private about(one: LayerConflict): string {
    const { entity, field } = this.parts(one);
    const type = this.types.label(entity);
    return field ? `${type} › ${this.fields.of(entity, field)}` : type;
  }

  protected nameOf(one: LayerConflict | null | undefined): string { return one ? `${this.about(one)}: ${this.words.setting(one.property)}` : ''; }

  /** A yes or a no, a record type or a rule has no third answer worth typing. */
  protected writable(one: LayerConflict): boolean {
    return ['text', 'number', 'json'].includes(shapeOf(one.property, one.customer ?? one.new_platform));
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected write(one: LayerConflict, value: unknown = one.customer ?? one.new_platform): void {
    this.text.set(value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value));
    this.wrong.set(false);
    this.writing.set(one);
  }

  protected save(one: LayerConflict): void {
    const value = writtenValue(one, this.text());
    this.wrong.set(value === undefined);
    if (value !== undefined) this.settle(one, 'combine', value);
  }

  protected settle(one: LayerConflict, choice: ConflictChoice, value?: unknown): void {
    this.send(`${BASE}/${encodeURIComponent(one.id)}/resolve`, value === undefined ? { choice } : { choice, value }, () => this.reload());
  }

  /** Asks the agent; its answer is shown, never applied. */
  protected ask(about: LayerConflict): void {
    this.send(`/api/v1/actions/${encodeURIComponent(PROPOSE_CONFLICT_ACTION)}/invoke`, { args: { conflict_id: about.id } },
      (outcome: { status: string; result?: ConflictProposal }) => this.suggestion.set({ about, said: (outcome.status === 'completed' && outcome.result) || { status: 'declined' } }));
  }

  /** A suggested value opens to be read first; the other two answers settle it. */
  protected follow(): void {
    const one = this.suggestion();
    if (one?.said.status !== 'proposed') return;
    if (one.said.choice === 'combine') {
      this.suggestion.set(null);
      this.write(one.about, one.said.value);
    } else {
      this.settle(one.about, one.said.choice);
    }
  }

  private send<T>(path: string, body: unknown, then: (answer: T) => void): void {
    this.busy.set(true);
    this.failed.set(null);
    this.sdk.post<T>(path, { body }).subscribe({
      next: answer => {
        this.close();
        then(answer);
      },
      error: (e: ApiError) => {
        this.close();
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private close(): void {
    this.busy.set(false);
    this.writing.set(null);
    this.suggestion.set(null);
  }
}
