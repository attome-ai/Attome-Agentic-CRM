import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AgoPipe, ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';

import {
  ConversionMapOption, ConvertedRecord, ServiceAdminService, TRIAGE_STATUSES, TriageItem, triageColumns,
} from '../services/service-admin.service';

/**
 * G2-T4: triage. Requests stand in columns by status; a new one is accepted
 * or rejected, and a new or accepted one is converted with a conversion map
 * (G2-T3) into the record the work happens on. A status is written against
 * the request's version, so one that somebody else changed first answers a
 * conflict and the board loads again.
 */
@Component({
  selector: 'attome-service-triage-board',
  standalone: true,
  imports: [AgoPipe, MenuComponent, MessageComponent, PageHeaderComponent, RouterLink, ShippedNamePipe, StatusComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './triage-board.component.html',
})
export class TriageBoardComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ServiceAdminService);
  private readonly dialog = inject(DialogService);

  readonly statuses = TRIAGE_STATUSES;
  /** `null` until they were fetched once. */
  readonly items = signal<TriageItem[] | null>(null);
  readonly maps = signal<ConversionMapOption[]>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly refused = signal('');
  /** What the last conversion made. */
  readonly made = signal<ConvertedRecord[] | null>(null);
  /** The request an action is running for. */
  readonly busy = signal<string | null>(null);

  readonly columns = computed(() => triageColumns(this.items() ?? []));
  protected readonly request = entityFormRoute('service_work_request');
  protected readonly formOf = entityFormRoute;

  constructor() {
    this.reload();
    // A deployment without conversion maps still triages.
    this.svc.listConversionMaps().subscribe({ next: maps => this.maps.set(maps), error: () => this.maps.set([]) });
  }

  reload(): void {
    this.loading.set(true);
    this.error.set('');
    this.svc.listWorkRequests().subscribe({
      next: items => {
        this.items.set(items);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  canAccept(item: TriageItem): boolean {
    return item.status === 'new';
  }

  /** Whether the request still waits for a decision. */
  waits(item: TriageItem): boolean {
    return item.status === 'new' || item.status === 'triaged';
  }

  accept(item: TriageItem): void {
    this.run(item, this.svc.setWorkRequestStatus(item, 'triaged'));
  }

  async reject(item: TriageItem): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate('serviceTriage.rejectAsk', { title: item.title }),
      message: this.lang.translate('serviceTriage.rejectText'),
      confirmText: this.lang.translate('serviceTriage.reject'),
      cancelText: this.lang.translate('work.keep'),
      variant: 'danger',
    });
    if (sure) this.run(item, this.svc.setWorkRequestStatus(item, 'rejected'));
  }

  convert(item: TriageItem, map: ConversionMapOption): void {
    this.run(item, this.svc.convertWorkRequest(item.id, map.id), made => this.made.set(made));
  }

  private run<T>(item: TriageItem, action: Observable<T>, done?: (answer: T) => void): void {
    this.busy.set(item.id);
    this.refused.set('');
    this.made.set(null);
    action.subscribe({
      next: answer => {
        this.busy.set(null);
        done?.(answer);
        this.reload();
      },
      error: (e: ApiError) => {
        this.busy.set(null);
        this.refused.set(this.lang.errorText(e));
        this.reload();
      },
    });
  }
}
