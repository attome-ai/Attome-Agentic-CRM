import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe, WORKSPACE_HEADER, WORKSPACE_ROUTES } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent, type Tone } from '@attome/base/ui';
import { DefinitionKindPipe, changeParts } from '@attome/xrm/core/admin/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { type EntityChecklist, openItems } from './checklist';
import { AppChecklistComponent } from './checklist.component';

/** One planned operation (`PlannedOp` in the publish preview). */
export interface ReviewOp {
  op: string;
  action: string;
  target: Record<string, unknown>;
  reason?: string;
  risky: boolean;
}

/** `GET /api/v1/admin/workspaces/{id}/publish`, the parts this screen reads. */
export interface ReviewPreview {
  workspace: string;
  operations: number;
  conflicts: unknown[];
  plan: { changesets: { phases: { operations: ReviewOp[] }[] }[]; applicable: boolean } | null;
  publishable: boolean;
}

export type OpKind = 'entities' | 'fields' | 'screens' | 'access' | 'processes' | 'labels' | 'other';

const KINDS: readonly OpKind[] = ['entities', 'fields', 'screens', 'access', 'processes', 'labels', 'other'];

/** Which group a changeset operation belongs to. Pure. */
export function opKind(op: string): OpKind {
  if (op.endsWith('_entity')) return 'entities';
  if (op.includes('field') || op.includes('relationship')) return 'fields';
  if (op.includes('view') || op.includes('query') || op.includes('form')) return 'screens';
  if (op.includes('role') || op.includes('privilege')) return 'access';
  if (op.includes('state') || op.includes('flow') || op.includes('rule')) return 'processes';
  if (op.includes('label')) return 'labels';
  return 'other';
}

/** The plan's operations grouped by kind, empty groups dropped. Pure. */
export function groupOps(preview: ReviewPreview): { kind: OpKind; ops: ReviewOp[] }[] {
  const all = (preview.plan?.changesets ?? []).flatMap(c => c.phases.flatMap(p => p.operations));
  return KINDS
    .map(kind => ({ kind, ops: all.filter(o => opKind(o.op) === kind) }))
    .filter(g => g.ops.length > 0);
}

/** The entities the draft touches, in first-seen order. Pure. */
export function draftEntities(preview: ReviewPreview): string[] {
  const out: string[] = [];
  for (const g of groupOps(preview)) {
    for (const o of g.ops) {
      const e = o.target['entity'];
      if (typeof e === 'string' && e && !out.includes(e)) out.push(e);
    }
  }
  return out;
}

/** Catalogue keys, spelled out so the catalogue coverage check sees each one. */
const ACTIONS: Readonly<Record<string, readonly [key: string, tone: Tone]>> = {
  create: ['dataModel.action_create', 'good'],
  update: ['dataModel.action_update', 'info'],
  retire: ['dataModel.action_retire', 'danger'],
  blocked: ['dataModel.action_blocked', 'warning'],
  noop: ['dataModel.action_noop', 'neutral'],
};

/**
 * AD4-T2: everything a workspace changes, reviewed on one page before it goes
 * live: the changes against what people use now, grouped by what they are; what
 * each record type it touches still needs (T1-T2), read inside the workspace;
 * and the publish. A builder's publish may wait for the owner's review
 * (T1-T3); the page says so.
 */
@Component({
  selector: 'xrm-app-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppChecklistComponent, DefinitionKindPipe, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'dataModel.reviewTitle' | translate" [lead]="'dataModel.reviewSubtitle' | translate" [crumb]="'dataModel.developTitle' | translate" crumbLink="/xrm/admin/develop">
        @if (preview() && !outcome()) {
          <button type="button" class="btn-primary" data-testid="ar-publish-button" [disabled]="busy() || !preview()!.publishable" (click)="publish()">{{ 'dataModel.reviewPublish' | translate }}</button>
        }
      </base-page-header>

      @if (outcome(); as done) {
        <p class="notice" [attr.data-tone]="done === 'in_review' ? 'info' : 'good'" role="status" data-testid="ar-outcome">
          <i [class]="done === 'in_review' ? 'las la-clock' : 'las la-check-circle'" aria-hidden="true"></i>{{ (done === 'in_review' ? 'dataModel.reviewWaiting' : 'dataModel.reviewPublished') | translate }}
        </p>
      }
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      @if (loadError(); as message) {
        <base-message kind="error" [text]="message" (retry)="load(id())" />
      } @else if (preview(); as p) {
        @if (p.conflicts.length) {
          <p class="notice" data-tone="danger" role="alert" data-testid="ar-conflicts"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'dataModel.reviewConflicts' | translate: { count: p.conflicts.length, n: format.number(p.conflicts.length) } }}</p>
        }
        @if (missing() && !outcome()) {
          <p class="notice" data-tone="warning" data-testid="ar-missing"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'dataModel.reviewOpenWarning' | translate }}</p>
        }
        <div class="with-aside">
          <div data-testid="ar-changes">
            @for (group of groups(); track group.kind) {
              <section class="card" [attr.data-kind]="group.kind">
                <div class="section-header"><h2>{{ kindKey(group.kind) | translate }}</h2><span class="count">{{ format.number(group.ops.length) }}</span></div>
                <ul class="row-list">
                  @for (change of group.ops; track $index) {
                    <li>
                      <span class="row-text"><span dir="auto">{{ change.name }}</span>
                        <span class="row-note">{{ change.kind | definitionKind }} @if (change.of) { · {{ change.of }} } @if (change.reason) { · {{ change.reason }} }</span></span>
                      @if (change.risky) { <span class="badge" data-tone="warning">{{ 'dataModel.risky' | translate }}</span> }
                      <span class="badge" [attr.data-tone]="actionOf(change.action)[1]">{{ actionOf(change.action)[0] | translate }}</span>
                    </li>
                  }
                </ul>
              </section>
            } @empty {
              <base-message kind="empty" [heading]="'dataModel.reviewNothing' | translate" />
            }
          </div>
          @if (checklist().length) {
            <aside>
              <section class="card" data-testid="ar-checklist">
                <h2>{{ 'dataModel.checklistTitle' | translate }}</h2>
                <xrm-app-checklist [types]="checklist()" />
              </section>
            </aside>
          }
        </div>
      } @else {
        <base-message kind="loading" [rows]="6" />
      }
    </section>
  `,
})
export class AppReviewComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly names = inject(EntityNames);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);

  /** The workspace holding the draft (route `develop/review/:id`). */
  readonly id = input('');

  readonly preview = signal<ReviewPreview | null>(null);
  readonly checklist = signal<EntityChecklist[]>([]);
  readonly loadError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly outcome = signal<'published' | 'in_review' | null>(null);

  readonly groups = computed(() => {
    const preview = this.preview();
    return (preview ? groupOps(preview) : []).map(({ kind, ops }) => ({
      kind,
      ops: ops.filter(op => op.action !== 'noop').map(op => ({
        ...changeParts(op, entity => this.names.label(entity)), action: op.action, reason: op.reason, risky: op.risky,
      })),
    })).filter(group => group.ops.length > 0);
  });
  readonly missing = computed(() => openItems({ entities: this.checklist() }));

  constructor() {
    effect(() => {
      const id = this.id();
      if (id) untracked(() => this.load(id));
    });
  }

  kindKey(kind: OpKind): string {
    return `dataModel.kind_${kind}`;
  }

  actionOf(action: string): readonly [key: string, tone: Tone] {
    return ACTIONS[action] ?? ACTIONS['update'];
  }

  load(id: string): void {
    this.loadError.set(null);
    this.sdk.get<ReviewPreview>(`${WORKSPACE_ROUTES}/${id}/publish`).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: p => {
        this.preview.set(p);
        const entities = draftEntities(p);
        if (!entities.length) {
          this.checklist.set([]);
          return;
        }
        // Read inside the workspace: the draft's entities are not live yet.
        this.sdk.get<EntityChecklist[]>('/api/v1/admin/checklist', {
          query: { entities: entities.join(',') },
          headers: { [WORKSPACE_HEADER]: id },
        }).subscribe({
          next: c => this.checklist.set(c),
          error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
        });
      },
      error: (e: ApiError) => this.loadError.set(this.lang.errorText(e)),
    });
  }

  /** Publishes; a builder's publish answers `in_review` (T1-T3). */
  async publish(): Promise<void> {
    const id = this.id();
    const count = this.preview()?.operations ?? 0;
    if (!id || this.busy()) return;
    const sure = await this.dialog.confirm({
      title: this.lang.translate('dataModel.publishAsk'),
      message: this.lang.translate('dataModel.publishText', { count, n: this.format.number(count) }),
      confirmText: this.lang.translate('dataModel.reviewPublish'),
      variant: 'primary',
    });
    if (!sure) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ status?: string }>(`${WORKSPACE_ROUTES}/${id}/publish`, { body: {} }).subscribe({
      next: r => {
        this.busy.set(false);
        this.outcome.set(r?.status === 'in_review' ? 'in_review' : 'published');
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
