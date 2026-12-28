import { ChangeDetectionStrategy, Component, Injector, computed, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { firstValueFrom } from 'rxjs';

/** One action as `GET /api/v1/actions` lists it for the caller. */
export interface CatalogAction {
  id: string;
  description: string;
  /** `Read` | `Reversible` | `Consequential`. */
  risk: string;
  input_schema?: {
    required?: string[];
    properties?: Record<string, { enum?: unknown[]; const?: unknown }>;
  };
}

/** What an invocation answered (`ActionOutcome`, tagged by `status`). */
export interface ActionAnswer {
  status: string;
  reason?: string;
}

/** What came of something a person ran on a record, to be shown beside it; `link` is an address to pass on. */
export interface Outcome { tone: 'good' | 'info' | 'danger'; text: string; link?: string }

/** The custom-action id prefix (AE1-T1). */
export const CUSTOM_PREFIX = 'custom.';

/**
 * AE1-T5: whether `action` can run from a record (`bulk` false) or a
 * selection (`bulk` true) of `entity` with nothing else to ask. A record
 * action requires `entity` and `record_id`, a bulk one `entity` and
 * `record_ids`, and nothing more; an `enum` or `const` on `entity` limits the
 * entities it shows on.
 */
export function appliesTo(action: CatalogAction, entity: string, bulk: boolean): boolean {
  if (!action.id.startsWith(CUSTOM_PREFIX)) return false;
  const schema = action.input_schema ?? {};
  const required = new Set(schema.required ?? []);
  const target = bulk ? 'record_ids' : 'record_id';
  if (!required.has('entity') || !required.has(target)) return false;
  if (required.size !== 2) return false;
  const entityProp = schema.properties?.['entity'];
  if (entityProp?.const !== undefined && entityProp.const !== entity) return false;
  if (Array.isArray(entityProp?.enum) && !entityProp.enum.includes(entity)) return false;
  return true;
}

/** What a custom action is called: its name without the prefix, as a sentence starts. */
export function actionLabel(action: CatalogAction): string {
  const words = action.id.slice(CUSTOM_PREFIX.length).replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * AE1-T5: the custom actions a person can run on a record, or on the records
 * selected in a list, as entries of a menu. The list of actions is fetched
 * when the menu first opens (`load`). An action with lasting effects asks
 * first (AE1-T4); one that goes to approval says so.
 */
@Component({
  selector: 'xrm-action-items',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (catalog() === null) { <p class="menu-title" role="status">{{ 'ui.loading' | translate }}</p> }
    @for (action of available(); track action.id) {
      <button type="button" role="menuitem" [disabled]="busy() || disabled()" [attr.title]="action.description || null"
              [attr.data-action]="action.id" (click)="run(action)">
        <i class="las la-play-circle" aria-hidden="true"></i><span dir="auto">{{ label(action) }}</span>
      </button>
    }
  `,
  styles: ':host { display: contents; }',
})
export class ActionItemsComponent {
  private readonly injector = inject(Injector);
  private readonly lang = inject(LangService);
  // Resolved when first used, so a host whose menu stays closed needs neither.
  private get sdk(): SdkService { return this.injector.get(SdkService); }

  /** Logical name of the records' entity. */
  readonly entity = input.required<string>();
  /** The record on a form; leave unset on a list. */
  readonly recordId = input<string | null>(null);
  /** The selected records on a list. */
  readonly recordIds = input<readonly string[]>([]);
  readonly disabled = input(false);
  /** An action ran; the host may reload. */
  readonly ran = output<string>();
  readonly said = output<Outcome | null>();

  readonly catalog = signal<CatalogAction[] | null>(null);
  readonly busy = signal(false);
  private asked = false;

  readonly available = computed(() =>
    (this.catalog() ?? []).filter(action => appliesTo(action, this.entity(), !this.recordId())));
  readonly label = actionLabel;

  /** Fetches the actions the first time the menu opens. */
  load(): void {
    if (this.asked) return;
    this.asked = true;
    this.sdk.get<{ items: CatalogAction[] }>('/api/v1/actions').subscribe({
      next: page => this.catalog.set(page.items ?? []),
      error: () => {
        this.asked = false;
        this.catalog.set([]);
      },
    });
  }

  async run(action: CatalogAction): Promise<void> {
    if (this.busy() || this.disabled() || (!this.recordId() && !this.recordIds().length)) return;
    this.said.emit(null);
    let answer = await this.call(action, false);
    if (answer?.status === 'confirmation_required') {
      const go = await this.injector.get(DialogService).confirm({
        title: actionLabel(action),
        message: [this.lang.translate('actionBar.confirm'), answer.reason].filter(Boolean).join(' '),
        confirmText: this.lang.translate('actionBar.confirmButton'),
        cancelText: this.lang.translate('actionBar.cancel'),
      });
      if (!go) return;
      answer = await this.call(action, true);
    }
    if (!answer) return;
    const done = answer.status === 'completed';
    const key = done ? 'done' : answer.status === 'approval_required' ? 'approval' : 'waiting';
    this.said.emit({ tone: done ? 'good' : 'info', text: this.lang.translate(`actionBar.${key}`, { action: actionLabel(action) }) });
    if (done) this.ran.emit(action.id);
  }

  /** The server's answer, or null when it refused (which is said). */
  private async call(action: CatalogAction, confirm: boolean): Promise<ActionAnswer | null> {
    const entity = this.entity();
    const record = this.recordId();
    const id = encodeURIComponent(action.id);
    this.busy.set(true);
    try {
      return await firstValueFrom(record
        ? this.sdk.post<ActionAnswer>(`/api/v1/${encodeURIComponent(entity)}/${encodeURIComponent(record)}/actions/${id}`, { body: { args: {}, confirm } })
        : this.sdk.post<ActionAnswer>(`/api/v1/actions/${id}/invoke`, { body: { args: { entity, record_ids: [...this.recordIds()] }, confirm } }));
    } catch (error) {
      this.said.emit({ tone: 'danger', text: this.lang.errorText(error as ApiError) });
      return null;
    } finally {
      this.busy.set(false);
    }
  }
}
