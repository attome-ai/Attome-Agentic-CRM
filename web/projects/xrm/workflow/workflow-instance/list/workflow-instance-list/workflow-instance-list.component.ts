import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';

import { InstanceListItem, WorkflowAdminService } from '../../../services/workflow-admin.service';

const STATUSES = ['running', 'waiting', 'completed', 'failed', 'cancelled'];

@Component({
  selector:   'attome-workflow-instance-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MessageComponent, MomentPipe, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe],
  templateUrl: './workflow-instance-list.component.html',
})
export class WorkflowInstanceListComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(WorkflowAdminService);

  readonly statuses = STATUSES;
  readonly instances = signal<InstanceListItem[]>([]);
  readonly loading   = signal(true);
  readonly error     = signal<string | null>(null);
  readonly statusFilter = signal('');

  readonly filtered = computed(() => this.instances());

  ngOnInit(): void { this.load(); }

  setStatus(s: string): void { this.statusFilter.set(s); this.load(); }

  load(): void {
    this.loading.set(true);
    this.svc.listInstances(this.statusFilter() || undefined).subscribe({
      next:  is => { this.instances.set(is); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }
}
