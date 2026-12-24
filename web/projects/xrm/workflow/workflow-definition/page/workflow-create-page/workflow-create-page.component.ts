import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe, type ApiError } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';
import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { WorkflowAdminService } from '../../../services/workflow-admin.service';

/**
 * Makes a workflow. What matters about one is its steps, which belong to a
 * version, so the page makes the workflow and its first version and goes on
 * to the designer.
 */
@Component({
  selector: 'attome-workflow-create-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeaderComponent, RouterLink, TranslatePipe],
  templateUrl: './workflow-create-page.component.html',
})
export class WorkflowCreatePageComponent {
  private readonly lang = inject(LangService);
  private readonly workflows = inject(WorkflowAdminService);
  private readonly router = inject(Router);

  protected readonly list = entityListRoute('workflow_definition');
  readonly creating = signal(false);
  readonly error = signal<string | null>(null);

  readonly name = signal('');
  /** The name for programs, once it was typed; before that it follows the name. */
  readonly ownCode = signal<string | null>(null);
  readonly logicalname = computed(() => this.ownCode() ?? asCode(this.name()));
  /** Shown while typing; an empty one is asked for on "Create". */
  protected readonly badCode = computed(() => !!this.logicalname().trim() && !SHAPE.test(this.logicalname().trim()));

  protected named(name: string): void {
    this.name.set(name);
    this.error.set(null);
  }

  create(): void {
    const name = this.name().trim();
    const logicalname = this.logicalname().trim();
    if (this.creating() || this.badCode()) return;
    if (!name) return this.error.set(this.lang.translate('recordTools.nameRequired'));
    // A name in Arabic gives no name for programs by itself.
    if (!logicalname) return this.error.set(this.lang.translate('recordTools.logicalNameRequired'));
    this.creating.set(true);
    this.error.set(null);
    this.workflows.createDefinition({ logicalname, name }).subscribe({
      next: ({ id }) => this.workflows.createVersion(id).subscribe({
        next: version => void this.router.navigate(['/xrm/admin/workflow/definitions', id, 'versions', version.id]),
        // The workflow is there; its own page offers the first version again.
        error: () => void this.router.navigate(entityFormRoute('workflow_definition'), { queryParams: { id } }),
      }),
      error: (e: ApiError) => {
        this.creating.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}

/** What the server takes (`admin.rs`, `valid_logicalname`). */
const SHAPE = /^[a-z0-9_-]{1,100}$/;

/** "Lead approval" becomes "lead-approval". */
function asCode(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
}
