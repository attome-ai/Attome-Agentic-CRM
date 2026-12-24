import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { Tone } from '@attome/base/ui';
import { EntityRecord } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Observable, finalize } from 'rxjs';

import { ChangeRequestDecisionResponse, ProjectService } from '../../services/project.service';

const CHANGE_REQUEST = 'project_change_request';

/**
 * A project's change requests: the ones that wait for a decision with what they
 * would change, and all of them in a list. Approving moves the project's budget
 * and end date (`attome-project`'s change_request.rs), so it is decided here
 * and not by changing a status.
 */
@Component({
  selector: 'attome-project-change-requests-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordNameComponent, RelatedGridComponent, RouterLink, TranslatePipe],
  templateUrl: './project-change-requests-tab.component.html',
  styles: ':host { display: grid; gap: 1rem; }',
})
export class ProjectChangeRequestsTabComponent {
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly project = inject(ProjectService);
  private readonly dialog = inject(DialogService);
  private readonly access = inject(AccessService);
  protected readonly format = inject(LocalFormat);

  protected readonly entity = CHANGE_REQUEST;
  readonly projectId = input.required<string>();

  readonly waiting = signal<EntityRecord[]>([]);
  readonly busy = signal(false);
  readonly said = signal<{ tone: Tone; text: string } | null>(null);
  /** Whether this person decides change requests; nobody decides their own. */
  private readonly decides = signal(false);
  private readonly me = inject(AuthService).userId();
  private readonly list = viewChild(RelatedGridComponent);

  constructor() {
    this.access.ready().subscribe(() => this.decides.set(this.access.hasPrivilege('project_change_request.approve')));
    effect(() => {
      this.projectId();
      untracked(() => { this.said.set(null); this.load(); });
    });
  }

  load(): void {
    this.entities.list(CHANGE_REQUEST, {
      filters: [{ field: 'project_id', op: 'eq', value: this.projectId() }, { field: 'status', op: 'eq', value: 'pending' }],
      sorts: [{ field: 'requested_date', dir: 'desc' }],
      limit: 100,
    }).subscribe({
      next: found => this.waiting.set(found.data),
      // The list below says what is wrong when nothing can be read.
      error: () => this.waiting.set([]),
    });
  }

  mayDecide(request: EntityRecord): boolean {
    return this.decides() && request.data['requested_by'] !== this.me;
  }

  title(request: EntityRecord): string {
    return String(request.data['title'] ?? '') || this.lang.translate('names.unnamed');
  }

  /** What the project would gain or lose: "SAR 20,000 more, 5 days later". */
  effect(request: EntityRecord): string {
    const number = (field: string) => Number(request.data[field] ?? 0) || 0;
    const money = number('impact_budget');
    const days = number('impact_schedule_days');
    const parts: string[] = [];
    if (money) parts.push(this.lang.translate(money > 0 ? 'projectChanges.costMore' : 'projectChanges.costLess', { amount: this.format.money(Math.abs(money)) }));
    if (days) {
      parts.push(this.lang.translate(days > 0 ? 'projectChanges.daysLater' : 'projectChanges.daysEarlier', { count: Math.abs(days), n: this.format.number(Math.abs(days)) }));
    }
    return parts.length ? this.format.list(parts) : this.lang.translate('projectChanges.noEffect');
  }

  approve(request: EntityRecord): void {
    this.decide(this.project.approveChangeRequest(request.id), 'approved', request);
  }

  async reject(request: EntityRecord): Promise<void> {
    const name = this.title(request);
    const sure = await this.dialog.confirm({
      title: this.lang.translate('projectChanges.rejectAsk', { name }),
      message: this.lang.translate('projectChanges.rejectText'),
      confirmText: this.lang.translate('projectChanges.reject'),
      cancelText: this.lang.translate('work.keep'),
      variant: 'danger',
    });
    if (sure) this.decide(this.project.rejectChangeRequest(request.id), 'rejected', request);
  }

  private decide(call: Observable<ChangeRequestDecisionResponse>, done: string, request: EntityRecord): void {
    this.busy.set(true);
    this.said.set(null);
    call.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: answer => {
        this.said.set({ tone: 'good', text: this.lang.translate(`projectChanges.${answer.approval_pending ? 'secondDecision' : done}`, { name: this.title(request) }) });
        this.load();
        this.list()?.refresh();
      },
      error: (e: ApiError) => this.said.set({ tone: 'danger', text: this.lang.errorText(e) }),
    });
  }
}
