import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { appName } from '@attome/xrm/core/admin/data';
import { type InstalledRole, type RoleTemplateItem, SecurityAdminService, TemplateRightsComponent } from '@attome/xrm/core/security';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, PrivilegeNames } from '@attome/xrm/core/shipped-names';

/** The roles the installed apps suggest; installing one makes an ordinary role of it. */
@Component({
  selector: 'xrm-role-templates',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TemplateRightsComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'roleTemplates.title' | translate" [lead]="'roleTemplates.lead' | translate" />
      @if (made(); as role) {
        <p class="notice" data-tone="good" role="status" data-made><i class="las la-check-circle" aria-hidden="true"></i><span>{{ 'roleTemplates.installed' | translate: { name: role.name } }}
          @if (role.skipped.length) { {{ 'roleTemplates.skipped' | translate: { items: missing(role) } }} }</span>
          <a routerLink="/xrm/entity/role/form" [queryParams]="{ id: role.role_id }">{{ 'roleTemplates.open' | translate }}</a></p>
      }
      <base-data-table testId="role-templates" rowKey="key" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'roleTemplates.title' | translate"
                       [emptyHeading]="'roleTemplates.none' | translate" [emptyText]="'roleTemplates.noneText' | translate">
        <ng-template [baseRowActions]="found.value()" let-row>
          <button type="button" class="btn btn-sm" [attr.data-install]="row.key" (click)="open(row)">{{ 'roleTemplates.install' | translate }}</button>
        </ng-template>
      </base-data-table>
    </section>
    @if (chosen(); as template) {
      <base-modal side testId="install-template" [open]="true" [heading]="'roleTemplates.installTitle' | translate: { name: nameOf(template) }" [lead]="names.shipped(template.description)" (closed)="chosen.set(null)">
        <form id="install-template" class="field-stack" (submit)="$event.preventDefault(); install(template, name.value)">
          <label class="field"><span>{{ 'roleTemplates.name' | translate }}</span><input #name required maxlength="200" dir="auto" autocomplete="off" data-name [value]="nameOf(template)" /><span class="hint">{{ 'roleTemplates.nameHint' | translate }}</span></label>
          <h3>{{ 'roleTemplates.gets' | translate }}</h3>
          <xrm-template-rights [privileges]="template.privileges" [levels]="template.entity_access" />
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="chosen.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="install-template" class="btn btn-primary" data-install-now [disabled]="work.busy()">{{ 'roleTemplates.install' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class RoleTemplatesComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly privileges = inject(PrivilegeNames);
  protected readonly names = inject(EntityNames);

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.listRoleTemplates());
  protected readonly chosen = signal<RoleTemplateItem | null>(null);
  protected readonly made = signal<InstalledRole | null>(null);
  protected readonly work = pageWork();

  protected readonly columns = computed<DataColumn<RoleTemplateItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`roleTemplates.${key}`);
    return [
      { key: 'name', label: say('role'), value: template => this.nameOf(template), note: template => this.names.shipped(template.description) },
      { key: 'module', label: say('app'), value: template => appName(template.module, this.lang), choose: say('everyApp') },
      { key: 'privileges', label: say('rights'), kind: 'number', value: template => template.privileges.length },
    ];
  });

  protected nameOf(template: RoleTemplateItem): string { return this.lang.current() === 'ar' ? template.name_ar || template.name : template.name; }
  /** What was left out: record types and permissions this deployment does not have. */
  protected missing(role: InstalledRole): string {
    // `privilege invoice.issue`, `entity invoice`
    return this.format.list(role.skipped.map(one => (one.startsWith('privilege ') ? this.privileges.of(one.slice(10)) : this.names.label(one.replace(/^entity /, '')))));
  }

  protected open(template: RoleTemplateItem): void {
    this.made.set(null);
    this.work.clear();
    this.chosen.set(template);
  }

  protected async install(template: RoleTemplateItem, name: string): Promise<void> {
    if (!name.trim()) return;
    const done = await this.work.run(this.service.installRoleTemplate(template.key, name.trim()));
    if (!done) return;
    this.chosen.set(null);
    this.made.set(done.answer);
  }
}
