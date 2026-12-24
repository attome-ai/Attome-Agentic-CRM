import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import type { Page } from '@attome/base';
import { type DataColumn, DataTableComponent, FileDropComponent, MessageComponent, PageHeaderComponent, type Tone } from '@attome/base/ui';
import { changeParts, definitionKind, originName } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

/** `changeset::apply_routes::LedgerSummary`, the parts this page reads. */
export interface LedgerRow {
  id: string;
  /** `<layer>/<scope>/<NNNN>-<name>`. */
  ref: string;
  title: string;
  layer: string;
  scope: string;
  phase: string;
  status: string;
  source: string;
  approval_ref: string | null;
  backup_ref: string | null;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

/** `changeset::plan::PlannedOp`. */
export interface PlannedOp {
  seq: number;
  op: string;
  phase: string;
  target: Record<string, unknown>;
  action: string;
  reason?: string;
  risky: boolean;
  /** What stays when this operation is undone. */
  undo_leaves?: string;
}

export interface PlannedChangeset {
  changeset_id: string;
  ref: string;
  status: string;
  /** `<code>: <what it means>`. */
  blocked: string[];
  phases: { phase: string; status: string; applicable: boolean; operations: PlannedOp[] }[];
}

export interface ChangesetPlan { changesets: PlannedChangeset[]; applicable: boolean }

/** One line of the comparison. */
export interface PlanLine { key: string; what: string; kind: string; of: string; action: string; note: string; stays: string; changes: string }

const BASE = '/api/v1/admin/metadata/changesets';
const PAGE_SIZE = 25;
const TABS = ['history', 'waiting', 'compare'] as const;
type Tab = (typeof TABS)[number];

const STATES: Record<string, Tone> = {
  planned: 'neutral', queued: 'info', claimed: 'info', applying: 'info', succeeded: 'good', adopted: 'good', failed: 'danger',
};
const ACTIONS: Record<string, Tone> = { create: 'good', update: 'info', retire: 'danger', blocked: 'warning' };

/** The code a refusal starts with: `module_off: module "sales" is …` is `module_off`. Pure. */
export function blockedBy(reason: string): string {
  return /^([a-z_]+):/.exec(reason)?.[1] ?? '';
}

/** Everything a plan would do, one line each; what stays as it is is left out. Pure. */
export function planLines(plan: ChangesetPlan, typeName: (entity: string) => string): PlanLine[] {
  return plan.changesets.flatMap(changeset => changeset.phases.flatMap(phase => phase.operations)
    .filter(op => op.action !== 'noop')
    .map(op => {
      const { kind, name, of } = changeParts(op, typeName);
      return { key: `${changeset.changeset_id}:${op.seq}`, what: name, kind, of, action: op.action, note: op.reason ?? '', stays: op.undo_leaves ?? '', changes: changeset.ref };
    }));
}

/**
 * A22-T5: what changed the definitions of this deployment, what waits for an
 * approval, and what a set of changes from another deployment would do here,
 * without doing it. Moving changes over is the work of `attome promote`; no
 * other deployment's access is kept here.
 */
@Component({
  selector: 'xrm-environments',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, FileDropComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'environmentsPage.title' | translate" [lead]="'environmentsPage.lead' | translate" />
      <div role="tablist" [attr.aria-label]="'environmentsPage.title' | translate">
        @for (one of tabs; track one) {
          <button type="button" role="tab" [id]="'env-tab-' + one" aria-controls="env-panel" [attr.aria-selected]="tab() === one" [attr.data-testid]="'tab-' + one" (click)="show(one)">{{ 'environmentsPage.tabs.' + one | translate }}</button>
        }
      </div>
      <div id="env-panel" role="tabpanel" class="page-stack" [attr.aria-labelledby]="'env-tab-' + tab()">
        @if (tab() === 'compare') {
          <base-file-drop multiple testId="files" accept=".json,application/json" [label]="'environmentsPage.choose' | translate" [hint]="'environmentsPage.chooseHint' | translate" (files)="compare($event)" />
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          @if (planning()) { <base-message kind="loading" [rows]="4" /> }
          @if (plan(); as found) {
            <p class="notice" role="status" data-testid="plan-summary" [attr.data-tone]="found.applicable ? 'good' : 'danger'"><i [class]="'las ' + (found.applicable ? 'la-check-circle' : 'la-ban')" aria-hidden="true"></i>{{ (found.applicable ? 'environmentsPage.applicable' : 'environmentsPage.blocked') | translate }}</p>
            @if (refusals().length) {
              <ul class="card row-list" data-testid="plan-blocked">
                @for (one of refusals(); track $index) { <li><span class="row-text">{{ one.why }}<span class="row-note" dir="ltr">{{ one.ref }} · {{ one.detail }}</span></span></li> }
              </ul>
            }
            <base-data-table rowKey="key" testId="plan" [columns]="planColumns()" [rows]="lines()" [label]="'environmentsPage.tabs.compare' | translate"
                             [emptyHeading]="'environmentsPage.nothing' | translate" [emptyText]="'environmentsPage.nothingText' | translate" />
          }
        } @else {
          <base-data-table testId="ledger" [columns]="columns()" [rows]="ledger.value()?.items" [error]="ledger.error()" [total]="ledger.value()?.total ?? 0" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                           [label]="'environmentsPage.tabs.' + tab() | translate" [emptyHeading]="'environmentsPage.' + (tab() === 'waiting' ? 'noneWaiting' : 'none') | translate" [emptyText]="(tab() === 'waiting' ? '' : 'environmentsPage.noneText') | translate" (retry)="turn.set(turn() + 1)" />
        }
      </div>
    </section>
  `,
})
export class EnvironmentsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly tab = input<Tab, string | undefined>('history', { transform: value => TABS.find(tab => tab === value) ?? 'history' });
  protected readonly tabs = TABS;
  protected readonly pageSize = PAGE_SIZE;
  protected readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly ledger = answerTo(() => this.tab() === 'compare' ? null : { waiting: this.tab() === 'waiting', page: this.page(), turn: this.turn() }, ({ waiting, page }) => {
    const query: Record<string, string> = { page: String(page), page_size: String(PAGE_SIZE) };
    if (waiting) query['status'] = 'queued';
    // One that is queued without an approval is about to run and waits for nobody.
    return this.sdk.get<Page<LedgerRow>>(`${BASE}/ledger`, { query }).pipe(map(found => waiting ? { ...found, items: found.items.filter(row => row.approval_ref) } : found));
  });

  protected readonly planning = signal(false);
  protected readonly plan = signal<ChangesetPlan | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly lines = computed(() => {
    const plan = this.plan();
    return plan ? planLines(plan, entity => this.names.label(entity)) : [];
  });
  protected readonly refusals = computed(() => (this.plan()?.changesets ?? []).flatMap(changeset => changeset.blocked.map(reason => {
    const code = blockedBy(reason);
    const key = `environmentsPage.reasons.${code}`;
    const words = this.lang.translate(key);
    return { ref: changeset.ref, detail: reason.slice(code ? code.length + 2 : 0), why: words === key ? this.lang.translate('environmentsPage.blocked') : words };
  })));

  protected readonly columns = computed<DataColumn<LedgerRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`environmentsPage.${key}`);
    return [
      { key: 'title', label: say('change'), value: row => row.title || row.ref, note: row => row.ref, sortable: false },
      { key: 'layer', label: say('from'), value: row => originName(row.layer, row.scope, this.lang), sortable: false },
      { key: 'status', label: say('state'), kind: 'status', value: row => say(`states.${row.status}`), tone: row => STATES[row.status] ?? 'neutral', note: row => row.error_message, sortable: false },
      { key: 'source', label: say('how'), value: row => say(`sources.${row.source}`), note: row => row.backup_ref && this.lang.translate('environmentsPage.backup', { name: row.backup_ref }), sortable: false, wideOnly: true },
      { key: 'when', label: say('when'), kind: 'moment', value: row => row.finished_at ?? row.created_at, sortable: false },
    ];
  });

  protected readonly planColumns = computed<DataColumn<PlanLine>[]>(() => {
    const say = (key: string) => this.lang.translate(`environmentsPage.${key}`);
    return [
      { key: 'what', label: say('what'), note: line => line.of },
      { key: 'kind', label: say('kind'), value: line => definitionKind(this.lang, line.kind), choose: say('allKinds') },
      { key: 'action', label: say('would'), kind: 'status', value: line => say(`actions.${line.action}`), tone: line => ACTIONS[line.action] ?? 'neutral', note: line => line.note, choose: say('allActions') },
      { key: 'stays', label: say('stays'), wideOnly: true },
      { key: 'changes', label: say('change'), kind: 'code', wideOnly: true },
    ];
  });

  protected show(tab: Tab): void {
    this.page.set(1);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'history' ? null : tab }, queryParamsHandling: 'merge' });
  }

  /** Reads the chosen files and asks what they would change here. */
  protected async compare(files: File[]): Promise<void> {
    this.failed.set(null);
    this.plan.set(null);
    let changesets: unknown[];
    try {
      changesets = await Promise.all(files.map(async file => JSON.parse(await file.text()) as unknown));
    } catch {
      this.failed.set(this.lang.translate('environmentsPage.notJson'));
      return;
    }
    this.planning.set(true);
    this.sdk.post<ChangesetPlan>(`${BASE}/plan`, { body: { changesets } }).subscribe({
      next: plan => {
        this.planning.set(false);
        this.plan.set(plan);
      },
      error: (e: ApiError) => {
        this.planning.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }
}
