import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Observable } from 'rxjs';
import { TranslatePipe, type ApiError } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, DataTableComponent, MessageComponent, RowActionsDirective, type DataColumn } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import {
  EngineFormBase, FieldInputComponent, XrmBaseFormComponent, XrmTabDirective, entityFormRoute, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { Outcome, XrmFormTabDef } from '@attome/xrm/core/entity';
import { type DashboardProblem, problemsOf } from '@attome/xrm/dashboard';
import { DashboardService } from '@attome/xrm/dashboard/data';
import type { DashboardLifecycleAction, DashboardTree, HealthCheckResponse, PublishResponse } from '@attome/xrm/dashboard/data';

/** The dashboard's own fields a person fills in; the rest is set by what is done with it. */
const DETAILS = ['name', 'name_ar', 'dashboard_type', 'visibility', 'description', 'is_template'] as const;

interface Step {
  readonly action: DashboardLifecycleAction;
  /** The key of its text. */
  readonly label: string;
  readonly icon: string;
}

const STEPS: Record<DashboardLifecycleAction, Step> = {
  'submit-review':  { action: 'submit-review', label: 'dashboardForm.actionSubmitReview', icon: 'la-paper-plane' },
  approve:          { action: 'approve', label: 'dashboardForm.actionApprove', icon: 'la-check' },
  reject:           { action: 'reject', label: 'dashboardForm.actionReject', icon: 'la-times' },
  publish:          { action: 'publish', label: 'dashboardForm.actionPublish', icon: 'la-globe' },
  'start-revision': { action: 'start-revision', label: 'dashboardForm.actionStartRevision', icon: 'la-pencil-ruler' },
  unpublish:        { action: 'unpublish', label: 'dashboardForm.actionUnpublish', icon: 'la-eye-slash' },
  archive:          { action: 'archive', label: 'dashboardForm.actionArchive', icon: 'la-archive' },
};

/**
 * What can be done next from each state of the working copy, as
 * `attome-dashboard`'s `lifecycle.rs` allows it: the step forward is the
 * page's main button, the others are in its menu. What people see is another
 * thing (D-521): `published_version_id` alone says which version is live, so
 * taking it offline is offered as long as there is one.
 */
const NEXT: Record<string, { main: DashboardLifecycleAction; more: readonly DashboardLifecycleAction[] }> = {
  draft:     { main: 'submit-review', more: [] },
  review:    { main: 'approve', more: ['reject'] },
  approved:  { main: 'publish', more: [] },
  published: { main: 'start-revision', more: ['archive'] },
};

interface Problems { readonly blocking: readonly string[]; readonly warnings: readonly string[] }

/**
 * The form of a dashboard: its own few fields, its pages (each arranged in
 * the page editor), and the versions that were published. A dashboard is a
 * tree of pages, sections and widgets, which the ordinary form of one record
 * cannot show.
 */
@Component({
  selector: 'attome-dashboard-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, DataTableComponent, FieldInputComponent, MessageComponent, ReactiveFormsModule, RouterLink, RowActionsDirective, TranslatePipe,
    XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './dashboard-editor.component.html',
})
export class DashboardEditorComponent extends EngineFormBase {
  private readonly dashboards = inject(DashboardService);
  private readonly dialogs = inject(DialogService);

  protected override defineTabs(): XrmFormTabDef[] {
    const t = (key: string) => this.lang.translate(key);
    const general = { id: 'general', label: t('xrmForm.sectionTabs.general'), icon: 'las la-home' };
    if (!this.isEdit()) return [general];
    return [
      general,
      { id: 'pages', label: t('dashboardForm.pages'), icon: 'las la-th-large' },
      { id: 'versions', label: t('dashboardForm.versions'), icon: 'las la-history' },
      ...recordTabDefs(this.name(), t),
    ];
  }

  protected readonly details = computed(() => {
    const fields = this.schema()?.fields ?? [];
    return DETAILS.flatMap(name => fields.find(field => field.name === name) ?? []);
  });

  /** What came of the last thing done; the page around the form shows it. */
  readonly outcome = signal<Outcome | null>(null);
  readonly problems = signal<Problems | null>(null);
  readonly busy = signal(false);

  // ── Its states ───────────────────────────────────────────────────────────

  readonly state = computed(() => String(this.savedValues()['lifecycle_status'] || 'draft'));
  /** The version people see, or null while nobody sees one. */
  readonly liveVersionId = computed(() => {
    const id = this.savedValues()['published_version_id'];
    return typeof id === 'string' && id ? id : null;
  });

  readonly steps = computed(() => {
    const next = NEXT[this.state()];
    if (!next || this.viewOnly()) return { main: [], more: [] };
    const more = this.liveVersionId() ? ['unpublish' as const, ...next.more] : next.more;
    return { main: [STEPS[next.main]], more: more.map(action => STEPS[action]) };
  });

  move(action: DashboardLifecycleAction): void {
    this.run(id => this.dashboards.transition(id, action, this.loadedVersion() ?? 0), answer => {
      if ((answer as Partial<PublishResponse>).approval_pending) return this.say('info', 'dashboardForm.approvalPending');
      this.readAgain();
      this.loadVersions();
    }, action === 'publish');
  }

  /** A copy has the pages and widgets too, which the ordinary copy of a record leaves out. */
  override async duplicate(): Promise<void> {
    this.run(id => this.dashboards.clone(id), copy => {
      void this.router.navigate(entityFormRoute('attome_dashboard'), { queryParams: { id: copy.id } });
    });
  }

  // ── Whether it works ─────────────────────────────────────────────────────

  check(): void {
    this.run(id => this.dashboards.healthCheck(id), found => {
      const problems = this.inWords(found);
      if (problems.blocking.length || problems.warnings.length) this.problems.set(problems);
      else this.say('good', 'dashboardForm.healthCheckPassed', { count: found.checked });
    });
  }

  private inWords(found: HealthCheckResponse): Problems {
    const all = problemsOf(found, this.lang);
    return { blocking: all.filter(({ blocks }) => blocks).map(one => this.placed(one)), warnings: all.filter(({ blocks }) => !blocks).map(one => this.placed(one)) };
  }

  /** "Sales · Won this month: the query it reads no longer exists." */
  private placed({ words, page: pageId, widget: widgetId }: DashboardProblem): string {
    const tree = this.tree();
    const widget = widgetId ? [...tree?.widgetsBySection.values() ?? []].flat().find(w => w.id === widgetId) : undefined;
    const section = widget && tree?.sections.find(s => s.id === widget.data['section_id']);
    const page = tree?.pages.find(p => p.id === (pageId ?? section?.data['page_id']));
    const where = [page && this.nameOf(page), widget && this.nameOf(widget)].filter(Boolean).join(' · ');
    return where ? this.lang.translate('dashboardForm.problemAt', { where, what: words }) : words;
  }

  private nameOf(record: EntityRecord): string {
    const { name, title } = record.data;
    return String(name || title || this.lang.translate('names.unnamed'));
  }

  // ── Pages ────────────────────────────────────────────────────────────────

  private readonly tree = signal<DashboardTree | null>(null);
  /** Null until they have been read. */
  readonly pages = computed(() => this.tree()?.pages ?? null);
  readonly newPage = signal('');

  loadPages(): void {
    const id = this.id();
    if (id) this.dashboards.loadTree(id).subscribe({ next: tree => this.tree.set(tree), error: (e: ApiError) => this.failed(e) });
  }

  addPage(): void {
    const name = this.newPage().trim();
    if (!name) return;
    const sequence = (this.pages()?.length ?? 0) * 10;
    this.run(id => this.dashboards.createPage(id, { name, sequence, is_visible: true }), () => {
      this.newPage.set('');
      this.loadPages();
    });
  }

  async deletePage(page: EntityRecord): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('dashboardForm.deletePageAsk', { name: this.nameOf(page) }),
      message: this.lang.translate('dashboardForm.deletePageText'),
      confirmText: this.lang.translate('xrmForm.delete'),
      variant: 'danger',
    });
    if (sure) this.run(() => this.svc.delete('dashboard_page', page.id), () => this.loadPages());
  }

  // ── Versions ─────────────────────────────────────────────────────────────

  readonly versions = signal<EntityRecord[] | null>(null);
  protected readonly versionColumns = computed((): DataColumn<EntityRecord>[] => [
    { key: 'version', label: this.lang.translate('dashboardForm.colVersion'), kind: 'number', value: version => Number(version.data['version_number']) },
    { key: 'label', label: this.lang.translate('dashboardForm.colLabel'), value: version => version.data['label'] as string | null },
    { key: 'published', label: this.lang.translate('dashboardForm.colPublished'), kind: 'moment', value: version => version.data['published_at'] as string | null },
  ]);

  loadVersions(): void {
    const id = this.id();
    if (!id) return;
    this.svc.list('dashboard_version', {
      filters: [{ field: 'dashboard_id', op: 'eq', value: id }],
      sorts: [{ field: 'version_number', dir: 'desc' }],
      limit: 50,
    }).subscribe({ next: found => this.versions.set(found.data), error: (e: ApiError) => { this.versions.set([]); this.failed(e); } });
  }

  isLive(version: EntityRecord): boolean {
    return version.id === this.liveVersionId();
  }

  /** Puts a version into the working copy (D-521); people go on seeing the live one until it is published. */
  restoreVersion(versionId: string): void {
    this.run(id => this.dashboards.restoreVersion(id, versionId), () => {
      this.say('good', 'dashboardForm.restored');
      this.reload();
      this.loadPages();
    });
  }

  /** Shows an older version to people again. Where publishing needs a second person, so does this. */
  activateVersion(versionId: string): void {
    this.run(id => this.dashboards.activateVersion(id, versionId, this.loadedVersion() ?? 0), answer => {
      if (answer.approval_pending) return this.say('info', 'dashboardForm.approvalPending');
      this.readAgain();
    }, true);
  }

  constructor() {
    super();
    // The pages and versions of a dashboard, once it is there; another one starts anew.
    let read: string | null = null;
    effect(() => {
      const id = this.id();
      if (!id || this.loading() || id === read) return;
      read = id;
      untracked(() => {
        this.tree.set(null);
        this.versions.set(null);
        this.problems.set(null);
        this.loadPages();
        this.loadVersions();
      });
    });
  }

  /** Does one thing at a time. `publishing`: a refusal may mean the dashboard has problems, which are then listed. */
  private run<T>(call: (id: string) => Observable<T>, done: (answer: T) => void, publishing = false): void {
    const id = this.id();
    if (!id || this.busy()) return;
    this.busy.set(true);
    this.outcome.set(null);
    this.problems.set(null);
    call(id).subscribe({
      next: answer => { this.busy.set(false); done(answer); },
      error: (e: ApiError) => {
        this.busy.set(false);
        if (publishing && e.kind === 'validation') this.check();
        else this.failed(e);
      },
    });
  }

  private say(tone: Outcome['tone'], key: string, params?: Record<string, unknown>): void {
    this.outcome.set({ tone, text: this.lang.translate(key, params) });
  }

  private failed(e: ApiError): void {
    this.outcome.set({ tone: 'danger', text: this.lang.errorText(e) });
  }
}
