import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork, stateText } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { ChooseRecordsComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { forkJoin, map } from 'rxjs';

/** A control that is linked to a requirement, and the link's own record. */
export interface LinkedControl { id: string; link: string; name: string; status: string }
/** A requirement and what meets it. */
export interface RequirementRow { id: string; clause: string; text: string; controls: LinkedControl[]; met: boolean }

const FIGURES = ['all', 'met', 'open'] as const;
type Figure = (typeof FIGURES)[number];

const LINKS = 'grc_control_requirement';
/** Most records of each type read at once. */
const MOST = 2000;

const text = (record: EntityRecord, field: string) => String(record.data[field] ?? '');

/**
 * The requirements with their controls. One is met when a control in use is
 * linked to it, as `attome-grc` counts it (`mapping.rs`); a link to a control
 * that is gone counts for nothing. Pure.
 */
export function requirementRows(requirements: readonly EntityRecord[], links: readonly EntityRecord[], controls: readonly EntityRecord[]): RequirementRow[] {
  const known = new Map(controls.map(one => [one.id, one]));
  const of = new Map<string, LinkedControl[]>();
  for (const link of links) {
    const control = known.get(text(link, 'control_id'));
    if (!control) continue;
    const requirement = text(link, 'requirement_id');
    of.set(requirement, [...(of.get(requirement) ?? []), { id: control.id, link: link.id, name: text(control, 'name'), status: text(control, 'status') }]);
  }
  return requirements.map(one => {
    const linked = of.get(one.id) ?? [];
    return { id: one.id, clause: text(one, 'clause'), text: text(one, 'requirement_text'), controls: linked, met: linked.some(control => control.status === 'active') };
  });
}

/** Which control meets which requirement of a regulation, and what is still open: the list page of the links between them. */
@Component({
  selector: 'attome-grc-control-matrix',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, ChooseRecordsComponent, DataTableComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, RecordNameComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'grc.controlMatrix.title' | translate" [lead]="'grc.controlMatrix.lead' | translate" />
      @if (regulations.error(); as why) { <base-message kind="error" [text]="why" (retry)="again()" /> }
      @else if (!regulations.value()) { <base-message kind="loading" /> }
      @else if (!regulation()) {
        <base-message kind="empty" icon="las la-gavel" [heading]="'grc.controlMatrix.none' | translate" [text]="'grc.controlMatrix.noneText' | translate">
          <a class="btn btn-primary" [routerLink]="newRegulation">{{ 'grc.controlMatrix.addRegulation' | translate }}</a>
        </base-message>
      } @else {
        <div class="filter-bar">
          @if (regulations.value()!.length > 1) {
            <select data-testid="regulation" [attr.aria-label]="'grc.controlMatrix.regulation' | translate" (change)="choose($any($event.target).value)">
              @for (one of regulations.value(); track one.id) { <option [value]="one.id" [selected]="one.id === regulation()">{{ one.data['name'] }}</option> }
            </select>
          } @else { <xrm-record-name link entity="grc_regulation" [id]="regulation()" [name]="$any(regulations.value()![0].data['name'])" /> }
        </div>
        <base-outcome [work]="work" />
        <div class="figures" role="group" [attr.aria-label]="'grc.controlMatrix.title' | translate">
          @for (one of figures(); track one.key) {
            <button type="button" class="figure" [attr.data-figure]="one.key" [attr.aria-pressed]="one.key === shown()" (click)="shown.set(one.key)">
              <span class="figure-name">{{ 'grc.controlMatrix.figure.' + one.key | translate }}</span>
              <span class="figure-value">{{ one.count === null ? '–' : format.number(one.count) }}</span>
              @if (one.share !== null) { <span class="figure-note">{{ 'grc.controlMatrix.share' | translate: { share: format.percent(one.share, 0) } }}</span> }
            </button>
          }
        </div>
        <base-data-table testId="control-matrix" sort="clause" [columns]="columns()" [rows]="listed()" [label]="'grc.controlMatrix.title' | translate" [error]="failed()" (retry)="again()"
                         [emptyHeading]="'grc.controlMatrix.' + (rows()?.length ? 'nothing.' + shown() : 'noRequirements') | translate"
                         [emptyText]="rows()?.length ? '' : ('grc.controlMatrix.noRequirementsText' | translate)">
          <ng-template [baseCell]="listed()" column="controls" let-row>
            @if (row.controls.length) {
              <ul class="chip-list">
                @for (one of row.controls; track one.link) {
                  <li class="chip" [attr.data-control]="one.id" [attr.data-tone]="one.status === 'active' ? 'good' : null">
                    <xrm-record-name link entity="grc_control" [id]="one.id" [name]="one.name" />
                    @if (one.status !== 'active') { <span class="muted">{{ words(one.status) }}</span> }
                    @if (may('delete')) {
                      <button type="button" class="chip-remove" data-remove [disabled]="work.busy()" (click)="remove(row, one)"
                              [attr.aria-label]="'grc.controlMatrix.remove' | translate: { control: one.name, clause: row.clause }"><i class="las la-times" aria-hidden="true"></i></button>
                    }
                  </li>
                }
              </ul>
            } @else { <span class="muted">{{ 'grc.controlMatrix.open' | translate }}</span> }
          </ng-template>
          @if (may('create')) {
            <ng-template [baseRowActions]="listed()" let-row>
              <button type="button" class="btn btn-sm" [attr.data-add]="row.id" [attr.aria-label]="'grc.controlMatrix.addTo' | translate: { clause: row.clause }" (click)="begin(row)">
                <i class="las la-plus" aria-hidden="true"></i>{{ 'grc.controlMatrix.add' | translate }}</button>
            </ng-template>
          }
        </base-data-table>
        <xrm-choose-records entity="grc_control" [open]="!!adding()" [without]="linked()" [busy]="work.busy()" [problem]="adding() ? work.failed() ?? '' : ''"
                            [heading]="'grc.controlMatrix.addTo' | translate: { clause: adding()?.clause ?? '' }" (chosen)="add($event)" (closed)="adding.set(null)" />
      }
    </section>
  `,
  styles: `.chip-list { min-inline-size: 12rem; } .chip { white-space: normal; }`,
})
export class ControlMatrixComponent {
  private readonly entities = inject(EntityService);
  private readonly access = inject(AccessService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  /** The record type, which every list page is given. */
  readonly name = input('');

  protected readonly newRegulation = entityFormRoute('grc_regulation');
  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.again());

  protected readonly regulations = answerTo(() => this.turn() + 1,
    () => this.entities.list('grc_regulation', { sorts: [{ field: 'name', dir: 'asc' }], limit: 200 }).pipe(map(({ data }) => data)));
  private readonly address = toSignal(this.route.queryParamMap);
  /** The regulation of the address, else the first one in force. */
  protected readonly regulation = computed(() => {
    const all = this.regulations.value() ?? [];
    const wanted = this.address()?.get('regulation');
    return (all.find(one => one.id === wanted) ?? all.find(one => one.data['status'] === 'active') ?? all[0])?.id ?? null;
  });

  private readonly requirements = answerTo(() => { const of = this.regulation(); return of ? { of, turn: this.turn() } : null; },
    ({ of }) => this.entities.list('grc_requirement', { filters: [{ field: 'regulation_id', op: 'eq', value: of }], limit: MOST }).pipe(map(({ data }) => ({ of, data }))));
  private readonly links = answerTo(() => this.turn() + 1, () => this.entities.list(LINKS, { limit: MOST }).pipe(map(({ data }) => data)));
  private readonly controls = answerTo(() => this.turn() + 1, () => this.entities.list('grc_control', { limit: MOST }).pipe(map(({ data }) => data)));
  protected readonly failed = computed(() => this.requirements.error() ?? this.links.error() ?? this.controls.error());

  /** `null` until everything about the chosen regulation is here. */
  protected readonly rows = computed(() => {
    const [requirements, links, controls] = [this.requirements.value(), this.links.value(), this.controls.value()];
    return requirements && links && controls && requirements.of === this.regulation() ? requirementRows(requirements.data, links, controls) : null;
  });
  protected readonly shown = signal<Figure>('all');
  protected readonly listed = computed(() => {
    const shown = this.shown();
    return this.rows()?.filter(row => shown === 'all' || row.met === (shown === 'met')) ?? null;
  });
  protected readonly figures = computed(() => {
    const rows = this.rows();
    const met = rows?.filter(row => row.met).length ?? 0;
    const counts: Record<Figure, number> = { all: rows?.length ?? 0, met, open: (rows?.length ?? 0) - met };
    return FIGURES.map(key => ({ key, count: rows && counts[key], share: key === 'met' && rows?.length ? met / rows.length : null }));
  });
  protected readonly columns = computed<DataColumn<RequirementRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`grc.controlMatrix.${key}`);
    return [
      { key: 'clause', label: say('clause'), link: row => `${entityFormRoute('grc_requirement').join('/')}?id=${row.id}` },
      { key: 'text', label: say('requirement') },
      { key: 'controls', label: say('controls'), value: row => row.controls.map(one => one.name).join(', ') },
    ];
  });

  /** The requirement that gets more controls. */
  protected readonly adding = signal<RequirementRow | null>(null);
  protected readonly linked = computed(() => this.adding()?.controls.map(one => one.id) ?? []);

  protected may(action: 'create' | 'delete'): boolean { return this.access.hasPrivilege(`${LINKS}.${action}`); }
  protected words(status: string): string { return stateText(this.lang, status || 'draft'); }
  protected again(): void { this.turn.update(turn => turn + 1); }

  protected choose(regulation: string): void {
    this.work.clear();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { regulation }, queryParamsHandling: 'merge' });
  }

  protected begin(row: RequirementRow): void {
    this.work.clear();
    this.adding.set(row);
  }

  protected async add(controls: readonly string[]): Promise<void> {
    const row = this.adding();
    if (!row || !controls.length) return;
    const said = this.lang.translate('grc.controlMatrix.added', { count: controls.length, n: this.format.number(controls.length), clause: row.clause });
    if (await this.work.run(forkJoin(controls.map(control => this.entities.create(LINKS, { control_id: control, requirement_id: row.id }))), said)) this.adding.set(null);
  }

  protected remove(row: RequirementRow, control: LinkedControl): void {
    void this.work.run(this.entities.delete(LINKS, control.link), this.lang.translate('grc.controlMatrix.removed', { control: control.name, clause: row.clause }));
  }
}
