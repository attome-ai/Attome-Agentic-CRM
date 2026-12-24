import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ATTOME_LANGUAGES, type ApiError, BASE_LANGUAGE, LangService, LocalFormat, SdkService, TranslatePipe, UnsavedWork, saveFile } from '@attome/base';
import {
  CellDirective, type DataColumn, DataTableComponent, FileDropComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, type Tone,
} from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { type WorkbenchRow, misplaced, placeOf, xliffOf } from './labels';

const LABELS = '/api/v1/admin/entities/labels';
const TONES: Record<WorkbenchRow['status'], Tone> = { untranslated: 'warning', stale: 'warning', draft: 'info', reviewed: 'good', built_in: 'neutral' };

/**
 * Translations (A20-T3): the names of record types, fields and choices in
 * another language, written straight into the list and saved together. A
 * translation goes through the XLIFF import, so a page and a translator's
 * file pass the same checks. Names an app brought along are changed in that
 * app and are only shown here.
 */
@Component({
  selector: 'xrm-label-workbench',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, FileDropComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'labelWorkbench.title' | translate" [lead]="'labelWorkbench.lead' | translate">
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn" testId="file-menu" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" data-testid="download" (click)="download()"><i class="las la-download" aria-hidden="true"></i>{{ 'labelWorkbench.download' | translate }}</button>
          <button type="button" role="menuitem" data-testid="upload" [disabled]="changes().length > 0" (click)="reading.set(true)"><i class="las la-upload" aria-hidden="true"></i>{{ 'labelWorkbench.upload' | translate }}</button>
        </base-menu>
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      @if (changes().length) {
        <div class="select-bar" role="group" data-testid="changes" [attr.aria-label]="counted()">
          <strong>{{ counted() }}</strong>
          <button type="button" class="btn" [disabled]="busy()" (click)="edits.set({})">{{ 'labelWorkbench.discard' | translate }}</button>
          <button type="button" class="btn btn-primary" data-testid="save" [disabled]="busy() || faulty()" (click)="save()">{{ 'labelWorkbench.save' | translate }}</button>
        </div>
      }

      <base-data-table rowKey="key" testId="translations" sort="type" [columns]="columns()" [rows]="rows()" [error]="answer.error()" [label]="'labelWorkbench.title' | translate"
                       [searchLabel]="'labelWorkbench.search' | translate" (retry)="reload()">
        @if (languages.length > 1) {
          <select tableFilter data-testid="language" [attr.aria-label]="'labelWorkbench.language' | translate" [disabled]="changes().length > 0" (change)="locale.set($any($event.target).value)">
            @for (one of languages; track one.code) { <option [value]="one.code" [selected]="one.code === locale()">{{ nameOf(one.code) }}</option> }
          </select>
        }
        <ng-template [baseCell]="rows()" column="target" let-row>
          @if (isLocked(row)) {
            <span class="cell-body"><span dir="auto">{{ row.target }}</span><span class="cell-muted">{{ 'labelWorkbench.locked' | translate }}</span></span>
          } @else {
            <input type="text" dir="auto" maxlength="200" [value]="textOf(row)" [attr.data-key]="row.key" [attr.aria-invalid]="faultOf(row) ? true : null"
                   [attr.aria-label]="'labelWorkbench.in' | translate: { name: row.source, language: nameOf(locale()) }" (input)="write(row, $any($event.target).value)" (blur)="tidy(row)" />
            @if (faultOf(row); as fault) { <span class="field-error">{{ fault }}</span> } @else if (isChanged(row)) { <span class="cell-muted">{{ 'labelWorkbench.unsaved' | translate }}</span> }
          }
        </ng-template>
        <ng-template [baseRowActions]="rows()" let-row>
          @if ((row.status === 'draft' || row.status === 'stale') && !isLocked(row) && !isChanged(row)) {
            <button type="button" class="btn btn-sm" [attr.data-accept]="row.key" (click)="accept(row)">{{ 'labelWorkbench.accept' | translate }}</button>
          }
        </ng-template>
      </base-data-table>

      <base-modal testId="read-file" [open]="reading()" [heading]="'labelWorkbench.upload' | translate" [lead]="'labelWorkbench.uploadLead' | translate" (closed)="reading.set(false)">
        <base-file-drop accept=".xlf,.xliff,.xml,application/xliff+xml" testId="translated-file" [disabled]="busy()" [label]="'labelWorkbench.uploadFile' | translate" [hint]="'labelWorkbench.uploadHint' | translate"
                        (files)="read($event[0])" />
      </base-modal>
    </section>
  `,
  styles: 'td input { inline-size: 100%; min-inline-size: 14rem; }',
})
export class LabelWorkbenchComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly changesets = inject(ChangesetContextService);
  private readonly records = inject(EntityService);

  /** The languages the app speaks, besides the one the names are written in. */
  protected readonly languages = inject(ATTOME_LANGUAGES).filter(one => one.code !== BASE_LANGUAGE);
  protected readonly locale = signal(this.languages.at(0)?.code ?? 'ar');

  private readonly turn = signal(0);
  protected readonly answer = answerTo(
    () => ({ locale: this.locale(), turn: this.turn() }),
    ({ locale }) => this.sdk.get<{ items: WorkbenchRow[] }>(`${LABELS}/workbench`, { query: { locale } }),
  );
  protected readonly rows = computed(() => this.answer.value()?.items);
  /** Record types and fields as the reader knows them, from the list itself. */
  private readonly names = computed(() => {
    const own = this.lang.current() === this.locale();
    return new Map((this.rows() ?? []).filter(row => !row.key.startsWith('choice_option:')).map(row => [row.key, (own && row.target) || row.source]));
  });

  protected readonly columns = computed<DataColumn<WorkbenchRow>[]>(() => {
    const say = (key: string, values?: Record<string, unknown>): string => this.lang.translate(`labelWorkbench.${key}`, values);
    const names = this.names();
    return [
      { key: 'type', label: say('type'), choose: say('allTypes'), wideOnly: true, value: row => names.get(`entity:${placeOf(row.key).entity}`) ?? '' },
      { key: 'source', label: say('source'), note: row => {
        const { kind, entity, field } = placeOf(row.key);
        return say(`kind.${kind}`, { field: names.get(`attribute:${entity}.${field}`) ?? field });
      } },
      { key: 'target', label: this.nameOf(this.locale()) },
      { key: 'state', label: say('state'), kind: 'status', choose: say('allStates'), value: row => say(`status.${row.status}`), tone: row => TONES[row.status] },
    ];
  });

  /** What was typed and is not saved, by key. */
  protected readonly edits = signal<Readonly<Record<string, string>>>({});
  protected readonly changes = computed(() => (this.rows() ?? []).filter(row => this.isChanged(row))
    .map(row => ({ key: row.key, source: row.source, target: this.edits()[row.key].trim() })));
  protected readonly faulty = computed(() => this.changes().some(one => misplaced(one.source, one.target).length > 0));
  protected readonly counted = computed(() => this.count('changed', this.changes().length));

  protected readonly reading = signal(false);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  constructor() { inject(UnsavedWork).watch(() => this.changes().length > 0); }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected nameOf(code: string): string {
    const key = `labelWorkbench.names.${code}`;
    const name = this.lang.translate(key);
    return name === key ? this.languages.find(one => one.code === code)?.label ?? code : name;
  }

  protected isLocked(row: WorkbenchRow): boolean { return isLockedLayer(this.changesets, row.owner_layer); }
  protected isChanged(row: WorkbenchRow): boolean { return !!this.edits()[row.key]?.trim(); }
  protected textOf(row: WorkbenchRow): string { return this.edits()[row.key] ?? row.target ?? ''; }

  protected faultOf(row: WorkbenchRow): string | null {
    const names = this.isChanged(row) ? misplaced(row.source, this.edits()[row.key]) : [];
    return names.length ? this.lang.translate('labelWorkbench.keep', { names: this.format.list(names) }) : null;
  }

  protected write(row: WorkbenchRow, text: string): void {
    this.done.set(null);
    if (text === (row.target ?? '')) this.forget(row);
    else this.edits.update(edits => ({ ...edits, [row.key]: text }));
  }

  /** A translation cannot be taken away here: an emptied field shows it again. */
  protected tidy(row: WorkbenchRow): void { if (!this.isChanged(row)) this.forget(row); }

  private forget(row: WorkbenchRow): void {
    this.edits.update(({ [row.key]: _was, ...others }) => others);
  }

  /** Saved as it is, the text counts as checked by a person. */
  protected accept(row: WorkbenchRow): void {
    this.done.set(null);
    this.edits.update(edits => ({ ...edits, [row.key]: row.target ?? '' }));
  }

  protected async save(): Promise<void> {
    await this.send(xliffOf(this.locale(), this.changes()));
  }

  protected async read(file: File): Promise<void> {
    this.reading.set(false);
    await this.send(await file.text());
  }

  protected async download(): Promise<void> {
    this.failed.set(null);
    try {
      const locale = this.locale();
      saveFile(`translations-${locale}.xlf`, await firstValueFrom(this.sdk.get<string>(`${LABELS}/xliff`, { query: { locale } })), 'application/xliff+xml');
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    }
  }

  /** All of it is saved, or nothing. */
  private async send(document: string): Promise<void> {
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      const { imported, errors } = await firstValueFrom(this.sdk.post<{ imported: number; errors: string[] }>(`${LABELS}/xliff`, { body: document }));
      if (errors.length) {
        const all = new Map((this.rows() ?? []).map(row => [row.key, row.source]));
        const names = errors.slice(0, 5).map(error => { const key = error.slice(0, error.lastIndexOf(': ')); return all.get(key) ?? key; });
        this.failed.set(this.lang.translate('labelWorkbench.refused', { names: this.format.list(names) }));
        return;
      }
      this.edits.set({});
      this.records.invalidateSchema();
      this.reload();
      this.done.set(this.count('saved', imported));
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  private count(key: string, count: number): string {
    return this.lang.translate(`labelWorkbench.${key}`, { count, n: this.format.number(count) });
  }
}
