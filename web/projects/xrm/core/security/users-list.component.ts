import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';

import { SecurityAdminService, UserListItem } from './security-admin.service';

@Component({
  selector: 'xrm-users-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <base-page-header [heading]="'usersList.title' | translate" [lead]="'usersList.subtitle' | translate">
      <button class="btn" (click)="load()"><i class="las la-sync"></i> {{ 'usersList.refresh' | translate }}</button>
    </base-page-header>
    <div class="create-panel">
      <div class="field"><label for="users-filter">{{ 'usersList.searchUsers' | translate }}</label>
        <input id="users-filter" [(ngModel)]="filter" [placeholder]="'usersList.filterPlaceholder' | translate" autocomplete="off">
      </div>
    </div>
    @if (loading()) { <base-message kind="loading" /> }
    @else if (error()) { <base-message kind="error" [text]="error()" (retry)="load()" /> }
    @else if (filteredUsers().length === 0) { <base-message kind="empty" [heading]="'usersList.empty' | translate" /> }
    @else {
      <div class="table-wrap"><table>
        <thead><tr><th>{{ 'usersList.colName' | translate }}</th><th>{{ 'usersList.colEmail' | translate }}</th><th>{{ 'usersList.colStatus' | translate }}</th><th>{{ 'usersList.colId' | translate }}</th></tr></thead>
        <tbody>@for (user of filteredUsers(); track user.id) {
          <tr><td>{{ user.user_name ?? '—' }}</td><td>{{ user.email ?? '—' }}</td>
            <td>{{ (user.is_active ? 'usersList.active' : 'usersList.inactive') | translate }}</td><td class="cell-mono">{{ user.id }}</td></tr>
        }</tbody>
      </table></div>
    }
  `,
})
export class UsersListComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(SecurityAdminService);
  readonly users = signal<UserListItem[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  filter = '';

  filteredUsers(): UserListItem[] {
    const needle = this.filter.trim().toLowerCase();
    if (!needle) return this.users();
    return this.users().filter(user =>
      (user.user_name ?? '').toLowerCase().includes(needle) ||
      (user.email ?? '').toLowerCase().includes(needle));
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.users.set([]);
    this.loadPage(1);
  }

  // Backend now paginates (was a flat `LIMIT 500` with no way to see past
  // row 500 — admins past that row were simply invisible with no signal
  // truncation had happened). This screen still shows "all users" with
  // client-side search, so it walks every page and accumulates rather than
  // exposing pager controls.
  private loadPage(page: number): void {
    this.svc.listUsers(page).subscribe({
      next: res => {
        this.users.update(existing => [...existing, ...res.items]);
        if (res.page_size > 0 && page * res.page_size < res.total) {
          this.loadPage(page + 1);
        } else {
          this.loading.set(false);
        }
      },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }
}
