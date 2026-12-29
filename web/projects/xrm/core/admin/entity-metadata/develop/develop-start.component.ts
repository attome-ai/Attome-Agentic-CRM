import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe, WORKSPACE_ROUTES, WorkspaceState } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import type { AppChecklist } from './checklist';
import { AppChecklistComponent } from './checklist.component';

interface Named { id: string; name: string }
interface WorkspaceRow extends Named { status: string; last_used_at: string }
interface Page<T> { items: T[] }

/** What `model.app.plan` answers before it is confirmed. */
interface AppPlan { written_plan: string[]; steps?: unknown[] }

/** Workspaces still open, most recently used first. Pure. */
export function openWorkspaces(rows: readonly WorkspaceRow[]): WorkspaceRow[] {
  return rows.filter(one => one.status === 'open').sort((a, b) => Date.parse(b.last_used_at) - Date.parse(a.last_used_at));
}

/**
 * T1-T1: changes in progress. The open workspaces to go back to or publish,
 * three ways to start something new (an empty app in a workspace of its own,
 * a description for AI to plan, a template to copy), and what an app still
 * needs before people can use it.
 */
@Component({
  selector: 'xrm-develop-start',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppChecklistComponent, DataTableComponent, MessageComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'dataModel.developTitle' | translate" [lead]="'dataModel.developSubtitle' | translate" />
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      <base-data-table [columns]="columns()" [rows]="open()" [error]="openError()" [label]="'dataModel.developTitle' | translate" testId="ds-recent" [pageSize]="20"
                       [emptyHeading]="'dataModel.noRecent' | translate" [emptyText]="'dataModel.noRecentText' | translate" (retry)="loadOpen()">
        <ng-template [baseRowActions]="open()" let-row>
          <button type="button" class="btn btn-sm" data-testid="ds-enter" (click)="enter(row)">{{ 'dataModel.continue' | translate }}</button>
          <a class="btn btn-sm" data-testid="ds-review" [routerLink]="['/xrm/admin/develop/review', row.id]">{{ 'dataModel.reviewOpen' | translate }}</a>
        </ng-template>
      </base-data-table>

      <h2>{{ 'dataModel.startNew' | translate }}</h2>
      <div class="card-grid">
        <form class="card field-stack" data-testid="ds-blank" (submit)="$event.preventDefault(); startBlank()">
          <h3>{{ 'dataModel.blankApp' | translate }}</h3>
          <p class="muted">{{ 'dataModel.blankHint' | translate }}</p>
          <label class="field"><span>{{ 'dataModel.appName' | translate }}</span>
            <input type="text" maxlength="100" required autocomplete="off" dir="auto" data-testid="ds-name" [value]="name()" (input)="name.set($any($event.target).value)" />
          </label>
          <div><button type="submit" class="btn" data-testid="ds-start-blank" [disabled]="busy() || !name().trim()">{{ 'dataModel.startBlank' | translate }}</button></div>
        </form>

        <form class="card field-stack" data-testid="ds-describe" (submit)="$event.preventDefault(); plan(false)">
          <h3>{{ 'dataModel.describeApp' | translate }}</h3>
          <p class="muted">{{ 'dataModel.describeHint' | translate }}</p>
          <label class="field"><span>{{ 'dataModel.describeLabel' | translate }}</span>
            <textarea rows="3" dir="auto" data-testid="ds-description" [value]="description()" (input)="describe($any($event.target).value)"></textarea>
          </label>
          @if (written(); as lines) { <ol data-testid="ds-written">@for (line of lines; track $index) { <li>{{ line }}</li> }</ol> }
          @if (steps(); as count) {
            <p class="notice" data-tone="info" role="status" data-testid="ds-steps"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'dataModel.planSteps' | translate: { count, n: format.number(count) } }}</p>
          }
          <div class="btn-row-inline">
            <button type="submit" class="btn" data-testid="ds-plan" [disabled]="busy() || !description().trim()">{{ (written() ? 'dataModel.planAgain' : 'dataModel.planApp') | translate }}</button>
            @if (written() && steps() === null) { <button type="button" class="btn-primary" data-testid="ds-confirm" [disabled]="busy()" (click)="plan(true)">{{ 'dataModel.confirmPlan' | translate }}</button> }
          </div>
        </form>

        <section class="card field-stack" data-testid="ds-templates">
          <h3>{{ 'dataModel.templates' | translate }}</h3>
          <p class="muted">{{ 'dataModel.templatesHint' | translate }}</p>
          <div class="btn-row-inline">
            <a class="btn" routerLink="/xrm/admin/workflow/templates">{{ 'dataModel.flowTemplates' | translate }}</a>
            <a class="btn" routerLink="/xrm/dashboard-templates">{{ 'dataModel.dashboardTemplates' | translate }}</a>
          </div>
        </section>
      </div>

      @if (apps().length) {
        <section class="card field-stack">
          <h2>{{ 'dataModel.checklistAsk' | translate }}</h2>
          <label class="field"><span>{{ 'dataModel.checklistApp' | translate }}</span>
            <select data-testid="ds-app" (change)="loadChecklist($any($event.target).value)">
              <option value="" disabled selected>{{ 'dataModel.checklistChoose' | translate }}</option>
              @for (app of apps(); track app.id) { <option [value]="app.id">{{ app.name }}</option> }
            </select>
          </label>
          @if (checking()) { <base-message kind="loading" [rows]="3" /> }
          @if (checklist(); as list) { <xrm-app-checklist [types]="list.entities" data-testid="ds-checklist-result" /> }
        </section>
      }
    </section>
  `,
})
export class DevelopStartComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly workspaces = inject(WorkspaceState);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);

  readonly name = signal('');
  readonly description = signal('');
  readonly written = signal<string[] | null>(null);
  readonly steps = signal<number | null>(null);
  readonly apps = signal<Named[]>([]);
  readonly open = signal<WorkspaceRow[] | null>(null);
  readonly openError = signal<string | null>(null);
  readonly busy = signal(false);
  readonly checking = signal(false);
  readonly error = signal<string | null>(null);
  readonly checklist = signal<AppChecklist | null>(null);

  readonly columns = computed<DataColumn<WorkspaceRow>[]>(() => [
    { key: 'name', label: this.lang.translate('dataModel.appName') },
    { key: 'last_used_at', label: this.lang.translate('dataModel.lastUsed'), kind: 'ago' },
  ]);

  constructor() {
    this.loadOpen();
    this.sdk.get<Page<Named>>('/api/v1/admin/apps', { query: { page_size: 50 } }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => this.apps.set(page.items),
      error: () => this.apps.set([]),
    });
  }

  loadOpen(): void {
    this.openError.set(null);
    this.sdk.get<Page<WorkspaceRow>>(WORKSPACE_ROUTES, { query: { page_size: 100 } }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => this.open.set(openWorkspaces(page.items)),
      error: (e: ApiError) => this.openError.set(this.lang.errorText(e)),
    });
  }

  /** T1-T2: what the app still needs before people can use it. */
  loadChecklist(app: string): void {
    this.error.set(null);
    this.checklist.set(null);
    this.checking.set(true);
    this.sdk.get<AppChecklist>(`/api/v1/admin/apps/${app}/checklist`).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: list => { this.checking.set(false); this.checklist.set(list); },
      error: (e: ApiError) => { this.checking.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  /** An empty app: a new workspace without records, entered at once. */
  startBlank(): void {
    if (this.busy() || !this.name().trim()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<WorkspaceRow>(WORKSPACE_ROUTES, { body: { name: this.name().trim(), data: { mode: 'none' } } }).subscribe({
      next: made => { this.busy.set(false); this.enter(made); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  enter(workspace: Named): void {
    this.workspaces.enter({ id: workspace.id, name: workspace.name });
    try {
      this.document.defaultView?.location.reload();
    } catch {
      // No reload where there is no window (tests).
    }
  }

  /** Another description needs another plan. */
  describe(text: string): void {
    this.description.set(text);
    this.written.set(null);
    this.steps.set(null);
  }

  /** The plan AI wrote, then, once agreed to, how many steps it takes. */
  plan(confirmed: boolean): void {
    if (this.busy() || !this.description().trim()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ result: AppPlan }>('/api/v1/actions/model.app.plan/invoke', {
      body: { args: { description: this.description().trim(), confirmed } },
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: outcome => {
        this.busy.set(false);
        this.written.set(outcome.result.written_plan);
        this.steps.set(confirmed ? (outcome.result.steps ?? []).length : null);
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
