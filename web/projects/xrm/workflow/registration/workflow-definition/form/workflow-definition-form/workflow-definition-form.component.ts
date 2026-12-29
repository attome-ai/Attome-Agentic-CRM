import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SdkService, TranslatePipe, type ApiError } from '@attome/base';
import { DataTableComponent, RowActionsDirective, type DataColumn } from '@attome/base/ui';
import type { EntitySchema } from '@attome/xrm';
// Types only: this form is loaded without the workflow screens, so its three
// calls go through SdkService instead of WorkflowAdminService.
import type { DefinitionDetail, VersionSummary } from '@attome/xrm/workflow';
import { EngineFormBase, FieldInputComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { Outcome, XrmFormTabDef } from '@attome/xrm/core/entity';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';

/**
 * The form of a workflow: its name, and the versions of its steps, which are
 * drawn in the designer.
 *
 * The name triggers and the API start it by (`logicalname`) stays as it was
 * made: the control is disabled, so a save never sends it. A new workflow
 * needs a first version to draw, so making one is a page of its own.
 */
@Component({
  selector: 'attome-workflow-definition-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTableComponent, FieldInputComponent, OwnerLayerBadgeComponent, ReactiveFormsModule, RouterLink, RowActionsDirective, TranslatePipe,
    XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './workflow-definition-form.component.html',
})
export class WorkflowDefinitionFormComponent extends EngineFormBase {
  private readonly sdk = inject(SdkService);

  readonly outcome = signal<Outcome | null>(null);
  readonly busy = signal(false);
  /** Null until they have been read. */
  readonly versions = signal<VersionSummary[] | null>(null);
  readonly versionsFailed = signal<string | null>(null);
  /** Solution 7 (D-785): who the definition belongs to, for the badge under its name. */
  readonly ownerLayer = signal<string | null>(null);
  /** The version being worked on, if there is one. */
  readonly draft = computed(() => this.versions()?.find(version => version.status === 'draft') ?? null);

  protected readonly details = computed(() => {
    const fields = this.schema()?.fields ?? [];
    return ['name', 'logicalname'].flatMap(name => fields.find(field => field.name === name) ?? []);
  });
  protected readonly columns = computed((): DataColumn<VersionSummary>[] => [
    { key: 'version_number', label: this.lang.translate('workflowForm.colVersion'), kind: 'number' },
    { key: 'status', label: this.lang.translate('workflowForm.colStatus'), kind: 'status' },
    { key: 'published_at', label: this.lang.translate('workflowForm.colPublished'), kind: 'moment' },
  ]);

  override ngOnInit(): void {
    if (!this.id()) {
      void this.router.navigate(['/xrm/admin/workflow/definitions/new'], { replaceUrl: true });
      return;
    }
    super.ngOnInit();
    this.loadVersions();
  }

  protected design(version: VersionSummary): string[] {
    return ['/xrm/admin/workflow/definitions', this.id() ?? '', 'versions', version.id];
  }

  /** The versions are the workflow engine's own; they are no records of a type. */
  loadVersions(): void {
    this.versionsFailed.set(null);
    this.sdk.get<DefinitionDetail>(`/api/v1/workflow/definitions/${this.id()}`).subscribe({
      next: definition => {
        this.versions.set(definition.versions);
        this.ownerLayer.set(definition.owner_layer ?? null);
      },
      error: (e: ApiError) => this.versionsFailed.set(this.lang.errorText(e)),
    });
  }

  createVersion(): void {
    this.send(`/api/v1/workflow/definitions/${this.id()}/versions`, 'workflowForm.versionMade');
  }

  publish(version: VersionSummary): void {
    this.send(`/api/v1/workflow/definitions/${this.id()}/versions/${version.id}/publish`, 'workflowForm.published');
  }

  private send(path: string, said: string): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.outcome.set(null);
    this.sdk.post(path, { body: {} }).subscribe({
      next: () => {
        this.busy.set(false);
        this.outcome.set({ tone: 'good', text: this.lang.translate(said) });
        this.loadVersions();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.outcome.set({ tone: 'danger', text: this.lang.errorText(e) });
      },
    });
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'general', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }

  protected override buildFormGroup(schema: EntitySchema): FormGroup {
    const group = super.buildFormGroup(schema);
    group.get('logicalname')?.disable();
    return group;
  }
}
