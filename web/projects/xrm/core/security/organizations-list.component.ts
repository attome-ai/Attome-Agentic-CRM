import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';

import { OrganizationItem, OrganizationMemberItem, SecurityAdminService } from './security-admin.service';

@Component({
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  selector: 'xrm-organizations-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <base-page-header [heading]="'pages.organizations' | translate" [lead]="'pages.businessUnitsAndTheirCurrentMembers' | translate">
      <button class="btn" (click)="load()"><i class="las la-sync"></i> {{ 'pages.refresh' | translate }}</button>
    </base-page-header>
    @if (loading()) { <base-message kind="loading" /> }
    @else if (error()) { <base-message kind="error" [text]="error()" (retry)="load()" /> }
    @else if (organizations().length === 0) { <base-message kind="empty" [heading]="'pages.noOrganizationsFound' | translate" /> }
    @else {
      <div class="table-wrap"><table>
        <thead><tr><th>{{ 'formPages.name' | translate }}</th><th>ID</th><th></th></tr></thead>
        <tbody>@for (organization of organizations(); track organization.id) {
          <tr><td>{{ organization.name ?? ('pages.unnamedOrganization' | translate) }}</td><td class="cell-mono">{{ organization.id }}</td>
            <td class="actions"><button class="btn-sm" (click)="toggleMembers(organization)">
              {{ selectedOrganization()?.id === organization.id ? ('pages.hideMembers' | translate) : ('pages.viewMembers' | translate) }}
            </button></td></tr>
          @if (selectedOrganization()?.id === organization.id) {
            <tr><td colspan="3"><div class="detail-panel">
              <h3>{{ 'pages.members' | translate }} <span class="count">{{ members().length }}</span></h3>
              @if (membersLoading()) { <base-message kind="loading" [rows]="2" /> }
              @else if (members().length === 0) { <p class="muted">{{ 'pages.noMembers' | translate }}</p> }
              @else { <table class="nested-table"><thead><tr><th>{{ 'formPages.email' | translate }}</th><th>{{ 'pages.userId2' | translate }}</th></tr></thead>
                <tbody>@for (member of members(); track member.id) {
                  <tr><td>{{ member.user_email ?? '—' }}</td><td class="cell-mono">{{ member.user_id }}</td></tr>
                }</tbody></table> }
            </div></td></tr>
          }
        }</tbody>
      </table></div>
    }
  `,
})
export class OrganizationsListComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(SecurityAdminService);
  readonly organizations = signal<OrganizationItem[]>([]);
  readonly selectedOrganization = signal<OrganizationItem | null>(null);
  readonly members = signal<OrganizationMemberItem[]>([]);
  readonly loading = signal(true);
  readonly membersLoading = signal(false);
  readonly error = signal<string | null>(null);

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.svc.listOrganizations().subscribe({
      next: organizations => { this.organizations.set(organizations); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  toggleMembers(organization: OrganizationItem): void {
    if (this.selectedOrganization()?.id === organization.id) {
      this.selectedOrganization.set(null);
      this.members.set([]);
      return;
    }
    this.selectedOrganization.set(organization);
    this.members.set([]);
    this.membersLoading.set(true);
    this.svc.listOrganizationMembers(organization.id).subscribe({
      next: members => { this.members.set(members); this.membersLoading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.membersLoading.set(false); },
    });
  }
}
