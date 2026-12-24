import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { LayerWords, type PropertyStack, type ResetChange, type ResetResult } from './metadata-layers.model';

const BASE = '/api/v1/admin/metadata';

/**
 * Y11-T15: where the settings of a record type, or of one of its fields, come
 * from: the value each layer sets and the one that applies. A change of one's
 * own can be taken back after a look at what that would do, and that can be
 * undone once.
 */
@Component({
  selector: 'xrm-layer-stack',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, FieldPickerComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'metadataLayers.stackTitle' | translate" [lead]="'metadataLayers.stackLead' | translate">
        @if (ours() > 1) { <button type="button" class="btn" data-testid="take-back-all" [disabled]="busy()" (click)="ask(null)"><i class="las la-undo" aria-hidden="true"></i>{{ 'metadataLayers.takeBackAll' | translate }}</button> }
      </base-page-header>
      <div class="filter-bar">
        <xrm-type-picker class="search" testId="layers-type" [label]="'metadataLayers.type' | translate" [placeholder]="'metadataLayers.type' | translate" [value]="type() ?? null" (chosen)="go($event?.value)" />
        <xrm-field-picker class="search" testId="layers-field" [entity]="type()" [label]="'metadataLayers.field' | translate" [placeholder]="'metadataLayers.wholeType' | translate" [value]="field() ?? null" (chosen)="go(type(), $event?.value)" />
      </div>
      @if (undoId(); as id) {
        <div class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i><p>{{ 'metadataLayers.takenBack' | translate }}</p><button type="button" class="btn btn-sm" data-testid="undo" [disabled]="busy()" (click)="undo(id)">{{ 'metadataLayers.undo' | translate }}</button></div>
      }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (at()) {
        <base-data-table rowKey="property" testId="layers" [columns]="columns()" [rows]="stack.value()" [error]="stack.error()" [label]="'metadataLayers.stackTitle' | translate"
                         [emptyHeading]="'metadataLayers.none' | translate" [emptyText]="'metadataLayers.noneText' | translate" (retry)="reload()">
          <ng-template [baseRowActions]="stack.value() ?? []" let-row>
            @if (row.winner === 'customer') { <button type="button" class="btn btn-sm" [attr.data-take-back]="row.property" [disabled]="busy()" (click)="ask([row.property])">{{ 'metadataLayers.takeBack' | translate }}</button> }
          </ng-template>
        </base-data-table>
      } @else {
        <base-message kind="empty" icon="las la-layer-group" [heading]="'metadataLayers.choose' | translate" [text]="'metadataLayers.chooseText' | translate" />
      }

      <base-modal wide testId="take-back" [open]="preview() !== null" [heading]="'metadataLayers.takeBackTitle' | translate" [lead]="'metadataLayers.takeBackText' | translate" (closed)="preview.set(null)">
        @if (preview(); as changes) {
          <base-data-table rowKey="property" testId="changes" [columns]="changeColumns()" [rows]="changes" [label]="'metadataLayers.takeBackTitle' | translate" />
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="preview.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="button" class="btn btn-primary" data-testid="confirm" [disabled]="busy()" (click)="takeBack()">{{ 'metadataLayers.takeBack' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class LayerStackComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly words = inject(LayerWords);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly type = input<string>();
  readonly field = input<string>();
  private readonly turn = signal(0);
  /** The address of what is looked at, without its last part; null while nothing is chosen. */
  protected readonly at = computed(() => {
    const type = this.type();
    const field = this.field();
    return !type ? null : field ? `${BASE}/attribute/${encodeURIComponent(`${type}.${field}`)}` : `${BASE}/entity/${encodeURIComponent(type)}`;
  });
  protected readonly stack = answerTo(() => {
    const at = this.at();
    return at && { at, turn: this.turn() };
  }, ({ at }) => this.sdk.get<{ items: PropertyStack[] }>(`${at}/layers`).pipe(map(found => found.items)));
  protected readonly ours = computed(() => (this.stack.value() ?? []).filter(row => row.winner === 'customer').length);

  /** What is asked to go; null for every change of one's own. */
  private asked: string[] | null = null;
  protected readonly preview = signal<ResetChange[] | null>(null);
  protected readonly undoId = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly columns = computed<DataColumn<PropertyStack>[]>(() => {
    const say = (key: string) => this.lang.translate(`metadataLayers.${key}`);
    const value = (row: PropertyStack, one: PropertyStack['values'][number] | undefined) => this.words.value(row.property, one?.value, this.type() ?? '');
    return [
      { key: 'property', label: say('setting'), value: row => this.words.setting(row.property) },
      { key: 'value', label: say('applies'), value: row => value(row, row.values.at(-1)) },
      { key: 'winner', label: say('setBy'), kind: 'status', value: row => this.words.layer(row.winner, row.values.at(-1)?.app), tone: row => row.winner === 'customer' ? 'accent' : 'neutral' },
      { key: 'below', label: say('below'), value: row => row.values.slice(0, -1).reverse().map(one => `${this.words.layer(one.layer, one.app)}: ${value(row, one)}`).join(' · '), sortable: false },
    ];
  });
  protected readonly changeColumns = computed<DataColumn<ResetChange>[]>(() => {
    const say = (key: string) => this.lang.translate(`metadataLayers.${key}`);
    const type = this.type() ?? '';
    return [
      { key: 'property', label: say('setting'), value: change => this.words.setting(change.property) },
      { key: 'current', label: say('now'), value: change => this.words.value(change.property, change.current, type) },
      { key: 'after', label: say('after'), value: change => change.after === null ? say('stays') : this.words.value(change.property, change.after, type) },
    ];
  });

  protected go(type: string | undefined, field?: string): void {
    this.undoId.set(null);
    this.failed.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { type: type ?? null, field: field ?? null }, queryParamsHandling: 'merge' });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** Shows what taking back would change; nothing changes yet. */
  protected ask(properties: string[] | null): void {
    this.asked = properties;
    this.undoId.set(null);
    this.send(`${this.at()}/reset?preview=true`, properties ? { properties } : {}, (answer: ResetResult) => this.preview.set(answer.changes));
  }

  protected takeBack(): void {
    this.send(`${this.at()}/reset`, this.asked ? { properties: this.asked } : {}, (answer: ResetResult) => {
      this.undoId.set(answer.reset_id);
      this.reload();
    });
  }

  protected undo(id: string): void {
    this.send(`${BASE}/resets/${encodeURIComponent(id)}/undo`, null, () => {
      this.undoId.set(null);
      this.reload();
    });
  }

  private send<T>(path: string, body: unknown, then: (answer: T) => void): void {
    this.busy.set(true);
    this.failed.set(null);
    this.sdk.post<T>(path, { body }).subscribe({
      next: answer => {
        this.busy.set(false);
        this.preview.set(null);
        then(answer);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.preview.set(null);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
