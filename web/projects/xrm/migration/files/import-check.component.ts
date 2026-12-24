import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ATTOME_CONFIG, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, FileDropComponent } from '@attome/base/ui';
import { FieldNames, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { RECORD_ID, RECORD_VERSION } from './import-fields';
import { type ImportJob, ImportJobsService, type ImportRow, type ImportStep, type RowsWanted } from './import-jobs.service';
import { ImportWords } from './import-words';

/** How many rows a look at them shows. */
const LOOK: Record<RowsWanted, number> = { first: 20, problems: 100, duplicates: 100 };
/** How many fields of a row stand beside each other. */
const FIELDS = 5;

interface Figure { key: string; count: number }

/** The last step of an import: what it will do with the rows, what is wrong with some of them, and, once it has run, what came of it. */
@Component({
  selector: 'xrm-import-check',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, FileDropComponent, RecordNameComponent, RouterLink, TranslatePipe],
  template: `
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @switch (job().status) {
      @case ('applied') {
        <p class="notice" data-tone="good" role="status" data-outcome><i class="las la-check-circle" aria-hidden="true"></i><span>{{ words.count('done', written()) }}</span>
          @if (written()) { <a [routerLink]="['/xrm/entity', type(), 'list']" data-records>{{ 'imports.open' | translate }}</a> }</p>
      }
      @case ('failed') {
        <p class="notice" data-tone="danger" role="alert" data-outcome><i class="las la-exclamation-circle" aria-hidden="true"></i><span>{{ words.stopped(job()) }}</span>
          @if (!isMove()) { <a routerLink="/xrm/admin/migration" [queryParams]="{ type: type() }" data-anew>{{ 'imports.anew' | translate }}</a> }</p>
      }
      @case ('awaiting_approval') {
        <p class="notice" data-tone="info" role="status" data-outcome><i class="las la-clock" aria-hidden="true"></i><span>{{ 'imports.waits' | translate }}</span>
          <a routerLink="/xrm/my-work/approvals">{{ 'imports.approvals' | translate }}</a></p>
      }
      @case ('undone') { <p class="notice" role="status" data-outcome><i class="las la-undo" aria-hidden="true"></i><span>{{ undone() }}</span></p> }
      @case ('cancelled') { <p class="notice" role="status" data-outcome><i class="las la-info-circle" aria-hidden="true"></i><span>{{ 'imports.discarded' | translate }}</span></p> }
    }

    @if (figures().length) {
      <div class="figures" data-figures>
        @for (figure of figures(); track figure.key) {
          <div class="figure" [attr.data-figure]="figure.key"><span class="figure-name">{{ words.say('figure.' + figure.key) }}</span><span class="figure-value">{{ format.number(figure.count) }}</span></div>
        }
      </div>
    }
    @if (isReady()) {
      @if (ignored(); as names) { <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'imports.ignored' | translate: { columns: names } }}</p> }
      <div class="card field-stack" data-testid="import-run">
        <p data-plan>{{ plan() }}</p>
        <div class="btn-row-inline">
          @if (!waits()) { <button type="button" class="btn btn-primary" data-import [disabled]="busy() || !canImport()" (click)="act('apply')">{{ words.count('import', writes()) }}</button> }
          <button type="button" class="btn" data-back [disabled]="busy()" (click)="back.emit()">{{ 'imports.back' | translate }}</button>
          <button type="button" class="btn-text" data-discard [disabled]="busy()" (click)="discard.emit()">{{ 'imports.discard' | translate }}</button>
        </div>
      </div>
    }

    @if (looks()) {
      <base-data-table rowKey="row_no" testId="import-rows" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [searchable]="false"
                       [label]="words.say('look.' + shown())" [emptyHeading]="'imports.noRows' | translate">
        <ng-container tableFilter>
          <div class="seg" role="group" [attr.aria-label]="'imports.rowsShown' | translate">
            @for (one of offered(); track one.key) {
              <button type="button" [attr.aria-pressed]="shown() === one.key" [attr.data-look]="one.key" (click)="shown.set(one.key)">{{ words.say('look.' + one.key) }}@if (one.count) {&ngsp;<span class="count">{{ format.number(one.count) }}</span>}</button>
            }
          </div>
          @if (cut(); as text) { <span class="muted" data-cut>{{ text }}</span> }
        </ng-container>
        <ng-template [baseCell]="rows()" column="problems" let-row>
          <span class="cell-body">@for (text of problems(row); track $index) { <span dir="auto">{{ text }}</span> }</span>
        </ng-template>
        <ng-template [baseCell]="rows()" column="same" let-row>
          <span class="cell-body">
            @for (id of row.error?.duplicates ?? []; track id) { <xrm-record-name [entity]="type()" [id]="id" link /> }
            @if (row.error?.duplicate_of_row; as no) { <span>{{ 'imports.sameAsRow' | translate: { row: words.row(no) } }}</span> }
          </span>
        </ng-template>
      </base-data-table>
    }

    @if (undoneRows().length) {
      <h2>{{ 'imports.kept' | translate }}</h2>
      <base-data-table rowKey="row_no" testId="import-kept" [columns]="keptColumns" [rows]="undoneRows()" [label]="'imports.kept' | translate">
        <ng-template [baseCell]="undoneRows()" column="record" let-row><xrm-record-name [entity]="type()" [id]="row.record_id" link /></ng-template>
      </base-data-table>
    }

    @if (canCorrect()) {
      <section class="card field-stack" data-testid="import-correct">
        <h2>{{ 'imports.correct' | translate }}</h2>
        <p>{{ (isMove() ? 'imports.correctThere' : 'imports.correctText') | translate }}</p>
        <div class="btn-row-inline"><a class="btn" data-problems [href]="config.apiUrl + jobs.problemsAddress(type(), job().id)" download><i class="las la-download" aria-hidden="true"></i>{{ 'imports.download' | translate }}</a></div>
        @if (!isMove()) { <base-file-drop accept=".csv,.xlsx" testId="corrected-file" [disabled]="busy()" [label]="'imports.corrected' | translate" (files)="correct($event[0])" /> }
      </section>
    }
    @if (canUndo()) {
      <div class="btn-row-inline"><button type="button" class="btn" data-undo [disabled]="busy()" (click)="undo()"><i class="las la-undo flip-rtl" aria-hidden="true"></i>{{ 'imports.undo' | translate }}</button>
        <span class="muted">{{ 'imports.undoText' | translate }}</span></div>
    }
  `,
  styles: ':host { display: contents; } p { margin: 0; }',
})
export class ImportCheckComponent {
  protected readonly jobs = inject(ImportJobsService);
  private readonly dialogs = inject(DialogService);
  private readonly fields = inject(FieldNames);
  private readonly texts = inject(FieldText);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly config = inject(ATTOME_CONFIG);
  protected readonly format = inject(LocalFormat);
  protected readonly types = inject(EntityNames);
  protected readonly words = inject(ImportWords);

  readonly job = input.required<ImportJob>();
  /** The columns are to be matched again. */
  readonly back = output();
  readonly discard = output();
  /** The server took a step in hand, or (`null`) refused to. */
  readonly asked = output<ImportStep | null>();

  protected readonly type = computed(() => this.job().entity_logicalname);
  protected readonly isReady = computed(() => this.job().status === 'validated');
  private readonly counts = computed(() => this.job().counts);
  /** Its rows came from another system: they are corrected there, and taken back with the whole load. */
  protected readonly isMove = computed(() => !!this.counts().source);
  /** When it begins, once it was started in the quiet hours. */
  protected readonly waits = computed(() => this.format.moment(this.counts().waits_until));
  /** Rows with problems: found when they were checked, or refused while they were written. */
  private readonly faulty = computed(() => (this.counts().invalid ?? 0) + (this.counts().apply_failed ?? 0));
  protected readonly written = computed(() => this.counts().applied ?? 0);
  /** The records this import would write. */
  protected readonly writes = computed(() => (this.counts().create ?? 0) + (this.counts().update ?? 0));
  protected readonly canImport = computed(() => this.writes() > 0 && !(this.job().all_or_nothing && this.faulty()));

  protected readonly figures = computed<Figure[]>(() => {
    const { create, update, skip, duplicates } = this.counts();
    if (create === undefined) return [];
    return [
      { key: 'create', count: create }, { key: 'update', count: update ?? 0 }, { key: 'problems', count: this.faulty() },
      ...(skip ? [{ key: 'skip', count: skip }] : []), ...(duplicates ? [{ key: 'duplicates', count: duplicates }] : []),
    ];
  });

  /** What pressing the button does, or why it cannot be pressed. */
  protected readonly plan = computed(() => {
    const { words } = this;
    const faulty = this.faulty();
    if (this.waits()) return words.say('plan.waits', { when: this.waits() });
    if (!this.writes()) return words.say(faulty ? 'plan.allFaulty' : 'plan.nothing');
    if (!faulty) return words.say('plan.ready');
    return words.count(this.job().all_or_nothing ? 'plan.whole' : 'plan.rest', faulty);
  });
  protected readonly ignored = computed(() => this.format.list((this.counts().ignored_columns ?? []).map(name => this.words.column(name))));

  protected readonly undone = computed(() => {
    const { reverted = 0, skipped = 0 } = this.counts().undo ?? {};
    return [this.words.count('undone', reverted), ...(skipped ? [this.words.count('undoneKept', skipped)] : [])].join(' ');
  });
  protected readonly undoneRows = computed(() => (this.job().status === 'undone' ? this.counts().undo?.skipped_rows ?? [] : []));
  protected readonly keptColumns: DataColumn<{ row_no: number; record_id: string }>[] = [
    { key: 'row_no', label: this.words.say('row'), value: row => this.words.row(row.row_no) }, { key: 'record', label: this.words.say('record'), sortable: false },
  ];

  /** There are rows to look at: the file was read and checked. */
  protected readonly looks = computed(() => this.figures().length > 0 && !['undone', 'cancelled'].includes(this.job().status));
  protected readonly offered = computed(() => {
    const all: { key: RowsWanted; count: number }[] = [
      { key: 'problems', count: this.faulty() }, { key: 'duplicates', count: this.counts().duplicates ?? 0 }, { key: 'first', count: 0 },
    ];
    return all.filter(one => one.key === 'first' || one.count);
  });
  protected readonly shown = linkedSignal<RowsWanted>(() => this.offered()[0].key);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => (this.looks() ? { type: this.type(), id: this.job().id, version: this.job().row_version, shown: this.shown(), turn: this.turn() } : null),
    ({ type, id, shown }) => this.jobs.rows(type, id, shown, LOOK[shown]),
  );
  protected readonly rows = computed(() => this.found.value()?.rows);
  /** That there are more rows than the table shows. */
  protected readonly cut = computed(() => {
    const all = this.offered().find(one => one.key === this.shown())?.count ?? 0;
    const shown = LOOK[this.shown()];
    return all > shown ? this.words.say('cutOff', { shown: this.format.number(shown), all: this.format.number(all) }) : null;
  });

  /** The fields the file fills, the first few of them. */
  private readonly filled = computed(() => {
    const rules = this.job().mapping.columns ?? [];
    const names = rules.length ? rules.filter(rule => !rule.skip).flatMap(rule => rule.split?.targets ?? [rule.target ?? rule.source ?? '']) : Object.keys(this.rows()?.at(0)?.mapped ?? {});
    return names.filter(name => name && name !== RECORD_ID && name !== RECORD_VERSION).slice(0, FIELDS);
  });
  protected readonly columns = computed<DataColumn<ImportRow>[]>(() => {
    const { words } = this;
    const row: DataColumn<ImportRow> = { key: 'row_no', label: words.say('row'), sortable: false, value: one => words.row(one.row_no) };
    const values = (count: number): DataColumn<ImportRow>[] => this.filled().slice(0, count)
      .map(name => ({ key: `field:${name}`, label: words.field(this.type(), name), sortable: false, value: one => this.text(one, name) }));
    switch (this.shown()) {
      case 'problems': return [row, { key: 'problems', label: words.say('look.problems'), sortable: false }];
      case 'duplicates': return [row, ...values(2), { key: 'same', label: words.say('looksLike'), sortable: false }];
      default: return [row, { key: 'action', label: words.say('becomes'), kind: 'status', sortable: false, value: one => this.becomes(one), tone: one => (one.status === 'invalid' ? 'danger' : 'neutral') }, ...values(FIELDS)];
    }
  });

  /** A file with the corrected rows may come in as long as there are rows to correct. */
  protected readonly canCorrect = computed(() => this.faulty() > 0 && ['validated', 'applied'].includes(this.job().status));
  /** An import that stopped half way may have written some rows; one whose row was refused has taken them back itself. */
  protected readonly canUndo = computed(() => {
    const { status, counts } = this.job();
    if (this.isMove()) return false;
    return status === 'applied' ? this.written() > 0 : status === 'failed' && this.figures().length > 0 && counts.fault?.code !== 'row_refused';
  });

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected problems(row: ImportRow): string[] { return (row.error?.errors ?? []).map(problem => this.words.problem(this.type(), row, problem)); }

  protected async act(step: ImportStep): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.jobs.run(this.type(), this.job().id, step));
      this.asked.emit(step);
    } catch (error) {
      this.failed.set(this.words.refused(error));
      this.asked.emit(null);
    } finally {
      this.busy.set(false);
    }
  }

  protected async undo(): Promise<void> {
    const { words } = this;
    if (await this.dialogs.confirm({ title: words.say('undoAsk'), message: words.say('undoLead'), confirmText: words.say('undo'), variant: 'warning' })) await this.act('undo');
  }

  /** Takes in the file with the corrected rows, as an import of its own. */
  protected async correct(file: File): Promise<void> {
    this.busy.set(true);
    this.failed.set(null);
    try {
      const { job_id } = await firstValueFrom(this.jobs.upload(this.type(), file, { source_job_id: this.job().id }));
      await this.router.navigate([], { relativeTo: this.route, queryParams: { type: this.type(), id: job_id } });
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }

  private becomes({ status, action }: ImportRow): string {
    return this.words.say(`became.${status === 'valid' ? action ?? 'create' : status}`);
  }

  private text(row: ImportRow, name: string): string | null {
    const field = this.fields.field(this.type(), name);
    return this.texts.of(row.mapped?.[name], field ? fieldShape(field) : { name }, row.mapped) || null;
  }
}
