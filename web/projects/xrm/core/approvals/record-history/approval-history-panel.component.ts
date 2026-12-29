import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, MomentPipe, SdkService, TranslatePipe, inRow } from '@attome/base';
import { MessageComponent, StatusComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ApprovalWords } from '@attome/xrm/core/shipped-names';

/** `attome_api::approval_process::ApprovalHistoryItem`. */
export interface ApprovalHistoryItem {
  id: string;
  action_type: string;
  title: string | null;
  status: string;
  requested_by: string;
  requested_by_name: string | null;
  requested_at: string;
  executed_at: string | null;
  changed_attributes: string[];
}

interface Page<T> { items: T[]; total: number }

/** Requests the panel shows. */
export const APPROVAL_HISTORY_PAGE_SIZE = 20;

/**
 * A record's approval history (roadmap M9-T4), the record form's Approvals
 * tab: every request about the record, newest first, each linking to its
 * request page. Reads `GET /api/v1/approvals/regarding/{entity}/{id}`.
 */
@Component({
  selector: 'xrm-approval-history-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MomentPipe, RouterLink, StatusComponent, TranslatePipe],
  templateUrl: './approval-history-panel.component.html',
  styles: ':host { display: block; }',
})
export class ApprovalHistoryPanelComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  readonly words = inject(ApprovalWords);

  readonly entityName = input.required<string>();
  readonly recordId = input<string | null>(null);

  readonly items = signal<ApprovalHistoryItem[]>([]);
  readonly total = signal(0);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** The labels of the record's fields, by name. */
  private readonly labels = signal<ReadonlyMap<string, string>>(new Map());

  constructor() {
    effect(() => {
      const entity = this.entityName();
      const id = this.recordId();
      untracked(() => {
        if (id) this.load(entity, id);
        else this.loading.set(false);
      });
    });
  }

  /** The fields a request would change, by their labels. */
  fields(request: ApprovalHistoryItem): string {
    return inRow(request.changed_attributes.map(name => this.labels().get(name) ?? name.replaceAll('_', ' ')), this.lang);
  }

  reload(): void {
    const id = this.recordId();
    if (id) this.load(this.entityName(), id);
  }

  private load(entity: string, id: string): void {
    this.error.set(null);
    this.loading.set(true);
    this.sdk.get<Page<ApprovalHistoryItem>>(
      `/api/v1/approvals/regarding/${encodeURIComponent(entity)}/${encodeURIComponent(id)}`,
      { query: { page_size: String(APPROVAL_HISTORY_PAGE_SIZE) } },
    ).subscribe({
      next: page => {
        this.items.set(page.items);
        this.total.set(page.total);
        this.loading.set(false);
        if (page.items.some(item => item.changed_attributes.length)) this.readLabels(entity);
      },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  private readLabels(entity: string): void {
    this.entities.getSchema(entity).subscribe({
      next: schema => this.labels.set(new Map(schema.fields.map(field => [field.name, field.display_name]))),
      error: () => undefined,
    });
  }
}
