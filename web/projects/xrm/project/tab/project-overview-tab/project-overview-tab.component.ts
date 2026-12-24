import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { finalize } from 'rxjs';

import { BASELINE_REASONS, BaselineReason, ProjectService, ProjectSummary } from '../../services/project.service';

/**
 * How a project stands: progress, money, risks and what waits for a decision,
 * and once a baseline is kept, how far it has moved from it. The server works
 * every figure out when it is asked (`GET /project/{id}/summary`).
 */
@Component({
  selector: 'attome-project-overview-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  templateUrl: './project-overview-tab.component.html',
  styles: ':host { display: grid; gap: 1rem; }',
})
export class ProjectOverviewTabComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ProjectService);
  protected readonly format = inject(LocalFormat);

  readonly projectId = input.required<string>();
  protected readonly reasons = BASELINE_REASONS;

  readonly summary = signal<ProjectSummary | null>(null);
  readonly error = signal('');
  /** The dialog that keeps today's plan, and why keeping it failed. */
  readonly asking = signal(false);
  readonly keeping = signal(false);
  readonly refused = signal('');
  readonly kept = signal('');

  constructor() {
    effect(() => {
      this.projectId();
      untracked(() => { this.kept.set(''); this.load(); });
    });
  }

  load(): void {
    this.error.set('');
    this.svc.getSummary(this.projectId()).subscribe({
      next: s => this.summary.set(s),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  ask(): void {
    this.refused.set('');
    this.asking.set(true);
  }

  keep(label: string, trigger: string): void {
    if (!label.trim()) {
      this.refused.set(this.lang.translate('projectOverview.nameNeeded'));
      return;
    }
    this.keeping.set(true);
    this.svc.captureBaseline(this.projectId(), { label: label.trim(), trigger: trigger as BaselineReason })
      .pipe(finalize(() => this.keeping.set(false))).subscribe({
        next: made => {
          this.asking.set(false);
          this.kept.set(this.words('kept', made.item_count, { name: made.label }));
          this.load();
        },
        error: (e: ApiError) => this.refused.set(this.lang.errorText(e)),
      });
  }

  /** How far the expected end is from a day it is measured against: "5 days before the target". */
  protected ahead(days: number | null | undefined, key: 'target' | 'planned'): string {
    if (days === null || days === undefined) return '';
    if (days === 0) return this.lang.translate(`projectOverview.${key}Same`);
    return this.words(days > 0 ? `${key}Before` : `${key}After`, Math.abs(days));
  }

  protected scope(items: number | null | undefined): string {
    if (!items) return this.lang.translate('projectOverview.scopeSame');
    return this.words(items > 0 ? 'scopeMore' : 'scopeLess', Math.abs(items));
  }

  /** An index with what it says: under 1 is worse than planned, over 1 better. */
  protected index(value: number | null | undefined, key: 'cost' | 'time'): string {
    if (value === null || value === undefined) return '';
    const says = value < 0.995 ? `${key}Worse` : value > 1.005 ? `${key}Better` : 'asPlanned';
    return this.lang.translate(`projectOverview.${says}`, { index: this.format.number(value, { maximumFractionDigits: 2 }) });
  }

  protected words(key: string, count: number, more: Record<string, string | number> = {}): string {
    return this.lang.translate(`projectOverview.${key}`, { count, n: this.format.number(count), ...more });
  }
}
