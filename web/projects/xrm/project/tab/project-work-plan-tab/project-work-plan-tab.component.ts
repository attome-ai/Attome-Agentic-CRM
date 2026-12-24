import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, StatusComponent } from '@attome/base/ui';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { ProjectService, WorkItemRollupRow } from '../../services/project.service';
import { ProjectGanttComponent } from '../project-gantt/project-gantt.component';

/** One line of the tree: a work item, how deep it stands and whether what is under it shows. */
export interface PlanLine {
  item: WorkItemRollupRow;
  level: number;
  /** `null` for an item with nothing under it. */
  open: boolean | null;
}

/** The work items as a tree, line by line; what is under a closed one is left out. */
export function planLines(items: readonly WorkItemRollupRow[], closed: ReadonlySet<string>): PlanLine[] {
  const known = new Set(items.map(item => item.id));
  const under = new Map<string, WorkItemRollupRow[]>();
  for (const item of items) {
    // An item whose parent this person may not see stands at the top.
    const parent = item.parent_work_item_id && known.has(item.parent_work_item_id) ? item.parent_work_item_id : '';
    under.set(parent, [...(under.get(parent) ?? []), item]);
  }
  const lines: PlanLine[] = [];
  const add = (parent: string, level: number) => {
    const order = (item: WorkItemRollupRow) => item.sequence ?? Number.MAX_SAFE_INTEGER;
    for (const item of (under.get(parent) ?? []).sort((a, b) => order(a) - order(b))) {
      const open = under.has(item.id) ? !closed.has(item.id) : null;
      lines.push({ item, level, open });
      if (open) add(item.id, level + 1);
    }
  };
  add('', 1);
  return lines;
}

/** A project's work items: as a tree with their progress, or on a time scale. */
@Component({
  selector: 'attome-project-work-plan-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, MessageComponent, ProjectGanttComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  templateUrl: './project-work-plan-tab.component.html',
  styleUrl: './project-work-plan-tab.component.css',
})
export class ProjectWorkPlanTabComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ProjectService);
  protected readonly format = inject(LocalFormat);

  readonly projectId = input.required<string>();

  readonly items = signal<WorkItemRollupRow[] | null>(null);
  readonly error = signal('');
  readonly view = signal<'tree' | 'timeline'>('tree');
  private readonly closed = signal<ReadonlySet<string>>(new Set());

  readonly lines = computed(() => planLines(this.items() ?? [], this.closed()));
  /** Whether anything stands under something else, so that opening and closing means something. */
  protected readonly layered = computed(() => this.lines().some(line => line.open !== null));
  protected readonly start = computed(() => ({ project_id: this.projectId() }));

  constructor() {
    effect(() => {
      this.projectId();
      untracked(() => this.load());
    });
  }

  load(): void {
    this.error.set('');
    this.svc.getWorkItemRollup(this.projectId()).subscribe({
      next: found => this.items.set(found.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  toggle(id: string): void {
    this.closed.update(all => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  openAll(): void { this.closed.set(new Set()); }

  closeAll(): void {
    const parents = (this.items() ?? []).map(item => item.parent_work_item_id).filter(id => !!id) as string[];
    this.closed.set(new Set(parents));
  }

  protected days(item: WorkItemRollupRow): string {
    const [from, to] = [item.start_date?.slice(0, 10), item.due_date?.slice(0, 10)];
    return from && to && from !== to ? this.format.days(from, to) : this.format.day(to ?? from ?? '');
  }

  /** Past its due day and not done. */
  protected late(item: WorkItemRollupRow): boolean {
    return !!item.due_date && item.status !== 'done' && item.due_date.slice(0, 10) < this.format.today();
  }
}
