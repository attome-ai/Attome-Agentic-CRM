import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork, addDays } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { type BuilderAggregate, type BuilderGroup, type ColumnField, QueryColumns, type ResultColumn } from '@attome/xrm/core/query/parts';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom, from, map } from 'rxjs';
import { ReadyReportsComponent } from './ready-reports.component';
import {
  type Answers, type Question, type ReportClock, type ReportState, type SavedReport, type Spec, answersFor, emptyReport, isReady, parametersOf, reportFromSpec,
  reportSpec, usualAnswers,
} from './report';
import { ReportQuestionsComponent } from './report-questions.component';
import { ReportResultComponent } from './report-result.component';
import { ReportSettingsComponent } from './report-settings.component';
import { type RunAnswer, type RunRequest, ReportsService } from './reports.service';
import { ShareReportComponent } from './share-report.component';

/** How long a change rests before the report is run again. */
const REST = 400;

/** A report that is open, with everything it takes to say it in words. */
interface Opened { report: SavedReport | null; schema: EntitySchema; state: ReportState | null; linked: ReadonlyMap<string, ColumnField>; answers: Answers }
/** What is run, and the report it was run for: the page has moved on by the time the answer comes. */
interface Run { key: string; request: RunRequest; state: ReportState | null }

/**
 * P1-T1: a report made by choosing: a record type, then its records in a list,
 * added up for each group, or for two groups at once. It runs as it is being
 * made, with the rights of whoever looks at it. An administrator can keep it
 * and share it with roles and teams, who find it here among the ready ones.
 */
@Component({
  selector: 'xrm-report-builder',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MessageComponent, OutcomeComponent, PageHeaderComponent, ReadyReportsComponent, ReportQuestionsComponent, ReportResultComponent, ReportSettingsComponent,
    ShareReportComponent, TranslatePipe, TypePickerComponent,
  ],
  template: `
    <section class="page-stack" data-testid="report-builder">
      @if (!report() && !type()) {
        <base-page-header [heading]="'reportBuilder.title' | translate" [lead]="'reportBuilder.lead' | translate" />
        <section class="card field-stack">
          <h2>{{ 'reportBuilder.new' | translate }}</h2>
          <div class="field"><label for="report-type">{{ 'reportBuilder.what' | translate }}</label>
            <xrm-type-picker inputId="report-type" testId="report-type" [value]="null" (valueChange)="start($event)" /></div>
        </section>
        <xrm-ready-reports />
      } @else {
        <base-page-header [heading]="heading()" [lead]="about()" [crumb]="'reportBuilder.title' | translate" crumbLink="/xrm/reports/builder">
          @if (opened.value(); as now) {
            @if (now.report && mayAdminister()) { <button type="button" class="btn" data-testid="share" (click)="sharing.set(true)">{{ 'reportBuilder.share.open' | translate }}</button> }
            @if (editing()) {
              @if (now.report) { <button type="button" class="btn" data-testid="leave" (click)="leave()">{{ 'work.keep' | translate }}</button> }
              @if (mayKeep()) { <button type="button" class="btn btn-primary" data-testid="save" [disabled]="work.busy() || !ready() || !changed()" (click)="save()">{{ 'reportBuilder.save' | translate }}</button> }
            } @else if (mayKeep() && now.state) { <button type="button" class="btn btn-primary" data-testid="change" (click)="editing.set(true)">{{ 'reportBuilder.change' | translate }}</button> }
          }
        </base-page-header>
        <base-outcome [work]="work" />
        @if (opened.error(); as text) { <base-message kind="error" [text]="text" (retry)="read()" /> }
        @else if (opened.value(); as now) {
          <div [class.with-aside]="editing()" [class.making]="editing() && !now.report">
            <div class="page-stack">
              @if (questions().length) { <xrm-report-questions [questions]="questions()" [fields]="now.schema.fields" [(answers)]="answers" /> }
              @if (!ready()) { <base-message kind="empty" icon="las la-table" data-testid="nothing-yet" [heading]="'reportBuilder.nothingYet' | translate" [text]="'reportBuilder.nothingYetText' | translate" /> }
              @else if (answered().missing) { <base-message kind="empty" icon="las la-question-circle" data-testid="unanswered" [heading]="'reportBuilder.unanswered' | translate" /> }
              @else if (result.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
              @else if (result.value(); as found) {
                <xrm-report-result [answer]="found.answer" [state]="found.state" [plain]="plain()" [fields]="now.schema.fields" [columnOf]="columnOf()" [chosen]="chart()"
                                   [attr.aria-busy]="result.loading()" (charted)="draw($event)" />
              } @else { <base-message kind="loading" [rows]="5" /> }
            </div>
            @if (editing() && state(); as current) {
              <div data-testid="report-settings">
                <xrm-report-settings class="page-stack" [state]="current" (stateChange)="state.set($event)" [fields]="now.schema.fields" [columnOf]="columnOf()" (linked)="keepLinked($event)" />
                @if (!mayAdminister() && !now.report) { <p class="hint">{{ 'reportBuilder.onlyAdmins' | translate }}</p> }
              </div>
            }
          </div>
        } @else { <base-message kind="loading" [rows]="5" /> }
      }
    </section>
    @if (sharing() && opened.value()?.report; as report) { <xrm-share-report [report]="report" (closed)="sharing.set(false)" (saved)="shared($event)" /> }
  `,
  styles: `
    /* On a phone a new report starts with its settings: there is nothing to see yet. */
    @media (max-width: 1100px) { .making > :last-child { order: -1; } }
  `,
})
export class ReportBuilderComponent {
  private readonly reports = inject(ReportsService);
  private readonly entities = inject(EntityService);
  private readonly columns = inject(QueryColumns);
  private readonly names = inject(EntityNames);
  private readonly access = inject(AccessService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** A saved report, by its id. */
  readonly report = input<string>();
  /** A new report about this record type. */
  readonly type = input<string>();
  readonly chart = input<string>();

  protected readonly work = pageWork();
  protected readonly turn = signal(0);
  protected readonly sharing = signal(false);

  // ── what is open ───────────────────────────────────────────────────────
  private readonly again = signal(0);
  protected readonly opened = answerTo(
    () => { const [report, type] = [this.report(), this.type()]; return report || type ? { report, type: type ?? '', again: this.again() } : null; },
    ({ report, type }) => from(this.open(report, type)),
  );
  protected readonly state = linkedSignal<ReportState | null>(() => this.opened.value()?.state ?? null);
  protected readonly answers = linkedSignal<Answers>(() => this.opened.value()?.answers ?? {});
  protected readonly editing = linkedSignal(() => !this.report());
  /** Fields of linked records that became columns since the report was opened. */
  private readonly linked = linkedSignal<ReadonlyMap<string, ColumnField>>(() => this.opened.value()?.linked ?? new Map());

  protected readonly heading = computed(() => {
    if (!this.report()) return this.lang.translate('reportBuilder.new');
    return this.opened.value()?.report?.name ?? this.lang.translate('reportBuilder.title');
  });
  protected readonly about = computed(() => { const schema = this.opened.value()?.schema; return schema ? this.lang.translate('reportBuilder.aboutType', { type: this.names.label(schema.name) }) : null; });
  protected readonly columnOf = computed(() => {
    const [fields, linked] = [this.fields(), this.linked()];
    return (name: string): ColumnField => this.columns.of(name, fields, linked);
  });
  private readonly fields = computed<readonly FieldSchema[]>(() => this.opened.value()?.schema.fields ?? []);
  private readonly fieldOf = computed(() => { const fields = this.fields(); return (name: string) => fields.find(field => field.name === name); });

  // ── who may do what ────────────────────────────────────────────────────
  private readonly known = toSignal(this.access.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayAdminister = computed(() => this.known() && this.access.hasPrivilege('system.admin'));
  protected readonly mayKeep = computed(() => this.mayAdminister() || this.opened.value()?.report?.access === 'edit');

  // ── running it ─────────────────────────────────────────────────────────
  protected readonly questions = computed<readonly Question[]>(() => this.state()?.questions ?? []);
  protected readonly answered = computed(() => answersFor(this.questions(), this.answers(), this.fieldOf(), this.clock()));
  protected readonly ready = computed(() => { const state = this.state(); return state ? isReady(state) : !!this.opened.value(); });
  private readonly spec = computed<Spec | null>(() => { const state = this.state(); return state && reportSpec(state, this.fieldOf(), this.clock()); });
  /** Whether it differs from what was saved. */
  protected readonly changed = computed(() => {
    const [now, spec] = [this.opened.value(), this.spec()];
    if (!now?.report || !now.state) return !!spec;
    return JSON.stringify(spec) !== JSON.stringify(reportSpec(now.state, this.fieldOf(), this.clock())) || JSON.stringify(this.answers()) !== JSON.stringify(now.answers);
  });

  private readonly wanted = computed<Run | null>(() => {
    const now = this.opened.value();
    if (!now || !this.ready() || this.answered().missing) return null;
    const [state, spec, params] = [this.state(), this.spec(), this.answered().values];
    const request: RunRequest = spec ? { spec, params } : { query_id: now.report?.id, params };
    return { key: `${this.turn()} ${JSON.stringify(request)}`, request, state };
  }, { equal: (a, b) => a?.key === b?.key });
  /** What was wanted once it had rested for a moment. */
  private readonly rested = signal<Run | null>(null);
  protected readonly result = answerTo(() => this.rested(), ({ request, state }) => this.reports.run(request).pipe(map((answer: RunAnswer) => ({ answer, state }))));

  /** The columns of a report the page can run and has no settings for. */
  protected readonly plain = computed<readonly ResultColumn[]>(() => {
    const spec = this.opened.value()?.report?.query_spec;
    if (!spec) return [];
    const groups = ((spec['group_by'] ?? []) as { field: string; bucket?: BuilderGroup['bucket'] | null }[]).map(({ field, bucket }): BuilderGroup => ({ field, bucket: bucket ?? '' }));
    const figures = ((spec['aggregates'] ?? []) as BuilderAggregate[]).map(one => ({ ...one, field: one.field ?? '' }));
    return groups.length + figures.length ? this.columns.totals(groups, figures, this.columnOf()) : ((spec['select'] ?? []) as string[]).map(this.columnOf());
  });

  constructor() {
    inject(UnsavedWork).watch(() => this.editing() && this.mayKeep() && this.ready() && this.changed());
    effect(onCleanup => {
      const wanted = this.wanted();
      const timer = setTimeout(() => this.rested.set(wanted), untracked(this.rested) ? REST : 0);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Days as the viewer's own clock has them. */
  private clock(): ReportClock {
    return {
      today: this.format.today(), startOf: day => this.format.at(day).toISOString(), dayOf: moment => this.format.dayOf(moment) || moment.slice(0, 10),
      after: day => addDays(day, 1), before: day => addDays(day, -1),
    };
  }

  private async open(id: string | undefined, type: string): Promise<Opened> {
    const report = id ? (await firstValueFrom(this.reports.all())).find(one => one.id === id) ?? null : null;
    if (id && !report) throw { kind: 'not_found', status: 404, message: '' } satisfies ApiError;
    const spec = report?.query_spec;
    const schema = await firstValueFrom(this.entities.getSchema(spec ? String(spec['entity']) : type));
    const fieldOf = (name: string): FieldSchema | undefined => schema.fields.find(field => field.name === name);
    const state = spec ? reportFromSpec(spec, fieldOf) : emptyReport(type);
    const linked = await this.columns.linked(schema, ((spec?.['select'] ?? []) as string[]).filter(name => name.includes('.')));
    return { report, schema, state, linked, answers: report && state ? usualAnswers(state.questions, report.parameters, fieldOf, this.clock()) : {} };
  }

  // ── doing ──────────────────────────────────────────────────────────────
  protected read(): void { this.again.update(turn => turn + 1); }
  protected start(type: string | null): void { if (type) void this.router.navigate([], { relativeTo: this.route, queryParams: { type } }); }
  protected keepLinked(column: ColumnField): void { this.linked.update(all => new Map(all).set(column.name, column)); }
  protected draw(chart: string): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { chart }, queryParamsHandling: 'merge', replaceUrl: true }); }

  /** Back to the report as it was saved. */
  protected leave(): void {
    const now = this.opened.value();
    this.state.set(now?.state ?? null);
    this.answers.set(now?.answers ?? {});
    this.editing.set(false);
  }

  protected shared(said: string): void {
    this.sharing.set(false);
    this.work.clear();
    this.work.done.set(said);
  }

  protected async save(): Promise<void> {
    const [spec, report] = [this.spec(), this.opened.value()?.report];
    if (!spec) return;
    const parameters = parametersOf(this.questions(), this.answered().values, this.fieldOf());
    const name = report ? report.name : (await this.dialogs.prompt({
      title: this.lang.translate('reportBuilder.saveTitle'), label: this.lang.translate('reportBuilder.name'), confirmText: this.lang.translate('reportBuilder.save'),
    }))?.trim();
    if (!name) return;
    const done = await this.work.run(
      report ? this.reports.change(report.id, spec, parameters) : this.reports.create(name, spec, parameters),
      saved => this.lang.translate(saved.approval_pending ? 'reportBuilder.pending' : 'reportBuilder.saved'), this.lang.translate('reportBuilder.nameTaken'),
    );
    if (!done || done.answer.approval_pending) return;
    if (report) { this.editing.set(false); this.read(); }
    else if (done.answer.id) void this.router.navigate([], { relativeTo: this.route, queryParams: { report: done.answer.id, chart: this.chart() }, replaceUrl: true });
  }
}
