import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, map } from 'rxjs';

/** `env_variable_admin::EnvVariable`. */
export interface EnvVariable {
  name: string;
  type: 'text' | 'number' | 'boolean' | 'url' | 'secret';
  required: boolean;
  default: unknown;
  description_en: string | null;
  description_ar: string | null;
  /** Always null for a secret. */
  value: unknown;
  is_set: boolean;
  updated_at: string | null;
  updated_by: string | null;
  row_version: number | null;
}

/** `env_variable_admin::EnvVariableChange`. */
export interface EnvVariableChange { id: string; change: 'set' | 'cleared'; value: unknown; is_secret: boolean; changed_by: string; changed_at: string }

const BASE = '/api/v1/admin/env-variables';
const STATES: Record<string, Tone> = { needed: 'danger', set: 'good', default: 'neutral', empty: 'neutral' };
const none = (value: unknown): boolean => value === null || value === undefined;

/** Whether it has a value of its own here, uses the one it came with, has none, or cannot do without one. Pure. */
export function standing(one: EnvVariable): 'needed' | 'set' | 'default' | 'empty' {
  return one.is_set ? 'set' : !none(one.default) ? 'default' : one.required ? 'needed' : 'empty';
}

/** The value that was typed, as the kind of the variable needs it; `undefined` when it is none. Pure. */
export function typedValue(type: EnvVariable['type'], text: string): unknown {
  const trimmed = text.trim();
  switch (type) {
    case 'number': return trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : undefined;
    case 'boolean': return trimmed === 'true' ? true : trimmed === 'false' ? false : undefined;
    case 'url': return /^https?:\/\/\S+$/.test(trimmed) ? trimmed : undefined;
    default: return text === '' ? undefined : text;
  }
}

/**
 * A30-T3: the values that differ from one deployment to the next, such as the
 * address of another system. Apps bring the names; the values are set here. A
 * secret can be replaced but never read again.
 */
@Component({
  selector: 'xrm-env-variables',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'envVariablesPage.title' | translate" [lead]="'envVariablesPage.lead' | translate" />
      @if (needed(); as count) { <p class="notice" data-tone="warning" role="status" data-testid="needed"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'envVariablesPage.neededCount' | translate: { count, n: format.number(count) } }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table rowKey="name" testId="variables" [columns]="columns()" [rows]="variables.value()" [error]="variables.error()" [label]="'envVariablesPage.title' | translate"
                       [emptyHeading]="'envVariablesPage.none' | translate" [emptyText]="'envVariablesPage.noneText' | translate" (retry)="reload()">
        <ng-template [baseRowActions]="variables.value() ?? []" let-row>
          <button type="button" class="btn btn-sm" [attr.data-set]="row.name" (click)="edit(row)">{{ (row.is_set ? 'envVariablesPage.change' : 'envVariablesPage.set') | translate }}</button>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            <button type="button" role="menuitem" [attr.data-history]="row.name" (click)="looking.set(row)">{{ 'envVariablesPage.history' | translate }}</button>
            @if (row.is_set) { <button type="button" role="menuitem" class="danger" [attr.data-clear]="row.name" (click)="clear(row)">{{ 'envVariablesPage.clear' | translate }}</button> }
          </base-menu>
        </ng-template>
      </base-data-table>

      <base-modal testId="value" [open]="editing() !== null" [heading]="editing()?.name ?? ''" [lead]="about(editing())" (closed)="editing.set(null)">
        @if (editing(); as one) {
          <form id="env-form" class="field-stack" autocomplete="off" (submit)="$event.preventDefault(); save(one)">
            <div class="field"><label for="env-value">{{ 'envVariablesPage.value' | translate }}</label>
              @if (one.type === 'boolean') {
                <select id="env-value" required data-testid="new-value" [value]="text()" (change)="text.set($any($event.target).value)">
                  <option value="true">{{ 'ui.yes' | translate }}</option><option value="false">{{ 'ui.no' | translate }}</option>
                </select>
              } @else {
                <input id="env-value" required dir="auto" autocomplete="new-password" data-testid="new-value" [type]="one.type === 'secret' ? 'password' : 'text'" [attr.inputmode]="one.type === 'number' ? 'decimal' : one.type === 'url' ? 'url' : null" [value]="text()" (input)="text.set($any($event.target).value)" />
              }
              @if (wrong()) { <span class="field-error" role="alert">{{ 'envVariablesPage.wrong.' + one.type | translate }}</span> }
              @if (one.type === 'secret') { <span class="hint">{{ 'envVariablesPage.secretHint' | translate }}</span> }</div>
          </form>
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="editing.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="env-form" class="btn btn-primary" data-testid="save" [disabled]="busy()">{{ 'envVariablesPage.save' | translate }}</button>
        </ng-container>
      </base-modal>

      <base-modal side testId="history" [open]="looking() !== null" [heading]="looking()?.name ?? ''" [lead]="'envVariablesPage.historyLead' | translate" (closed)="looking.set(null)">
        <base-data-table testId="changes" [columns]="historyColumns()" [rows]="history.value()" [error]="history.error()" [label]="'envVariablesPage.history' | translate" [emptyHeading]="'envVariablesPage.noHistory' | translate" />
      </base-modal>
    </section>
  `,
})
export class EnvVariablesComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly dialog = inject(DialogService);
  protected readonly format = inject(LocalFormat);

  private readonly turn = signal(0);
  protected readonly variables = answerTo(() => this.turn() + 1, () => this.sdk.get<{ items: EnvVariable[] }>(BASE).pipe(map(found => found.items)));
  protected readonly needed = computed(() => (this.variables.value() ?? []).filter(one => standing(one) === 'needed').length);
  protected readonly looking = signal<EnvVariable | null>(null);
  protected readonly history = answerTo(() => this.looking(), one =>
    this.sdk.get<{ items: EnvVariableChange[] }>(`${BASE}/${encodeURIComponent(one.name)}/history`).pipe(map(found => found.items)));

  protected readonly editing = signal<EnvVariable | null>(null);
  protected readonly text = signal('');
  protected readonly wrong = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly columns = computed<DataColumn<EnvVariable>[]>(() => {
    const say = (key: string) => this.lang.translate(`envVariablesPage.${key}`);
    return [
      { key: 'name', label: say('name'), kind: 'code', note: one => this.about(one) },
      { key: 'type', label: say('type'), value: one => say(`types.${one.type}`) },
      { key: 'value', label: say('value'), value: one => one.type === 'secret' ? (one.is_set ? say('hidden') : null) : this.written(one.is_set ? one.value : one.default) },
      { key: 'state', label: say('state'), kind: 'status', value: one => say(`states.${standing(one)}`), tone: one => STATES[standing(one)] ?? 'neutral' },
      { key: 'updated_at', label: say('updated'), kind: 'moment', note: one => one.updated_by && this.names.record(PERSON, one.updated_by), wideOnly: true },
    ];
  });
  protected readonly historyColumns = computed<DataColumn<EnvVariableChange>[]>(() => {
    const say = (key: string) => this.lang.translate(`envVariablesPage.${key}`);
    return [
      { key: 'changed_at', label: say('when'), kind: 'moment' },
      { key: 'value', label: say('value'), value: one => one.change === 'cleared' ? say('cleared') : one.is_secret ? say('hidden') : this.written(one.value) },
      { key: 'changed_by', label: say('by'), value: one => this.names.record(PERSON, one.changed_by) },
    ];
  });

  /** What it is for, in the reader's language when the app says it there. */
  protected about(one: EnvVariable | null): string {
    return (this.lang.current() === 'ar' ? one?.description_ar || one?.description_en : one?.description_en || one?.description_ar) ?? '';
  }

  private written(value: unknown): string | null {
    return none(value) ? null : typeof value === 'boolean' ? this.lang.translate(value ? 'ui.yes' : 'ui.no') : typeof value === 'number' ? this.format.number(value) : String(value);
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected edit(one: EnvVariable): void {
    const value = one.is_set ? one.value : one.default;
    this.text.set(one.type === 'secret' ? '' : none(value) ? (one.type === 'boolean' ? 'true' : '') : String(value));
    this.wrong.set(false);
    this.editing.set(one);
  }

  protected save(one: EnvVariable): void {
    const value = typedValue(one.type, this.text());
    this.wrong.set(value === undefined);
    if (value !== undefined) this.send(this.sdk.put(`${BASE}/${encodeURIComponent(one.name)}`, { body: { value, row_version: one.row_version } }));
  }

  protected async clear(one: EnvVariable): Promise<void> {
    const say = (key: string) => this.lang.translate(`envVariablesPage.${key}`, { name: one.name });
    if (await this.dialog.confirm({ title: say('clearAsk'), message: say(none(one.default) ? 'clearText' : 'clearDefault'), confirmText: say('clear'), variant: 'danger' })) {
      this.send(this.sdk.delete(`${BASE}/${encodeURIComponent(one.name)}`));
    }
  }

  private send(call: Observable<unknown>): void {
    this.busy.set(true);
    this.failed.set(null);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.text.set('');
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.editing.set(null);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
