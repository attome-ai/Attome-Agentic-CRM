import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { DialogService } from '@attome/base/dialog';

import {
  CreateFieldSecurityProfileBody,
  FieldSecurityProfileFieldItem,
  FieldSecurityProfileItem,
  RoleItem,
  SecurityAdminService,
} from './security-admin.service';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';

/// F013/F135 (D-111): a field-security profile is a named bundle of
/// per-(entity, field) read grants, assigned to roles the same way
/// privileges are. This admin page lets an operator create a profile, toggle
/// which (entity, field) pairs it grants `can_read` for, and assign/unassign
/// it to roles — all against the `core_field_security_profile*` tables via
/// `SecurityAdminService`.
///
/// P-field-write-security (D-141): each field row also carries an
/// independent `can_update` grant — a caller can be allowed to see a
/// sensitive field without being allowed to change it, or vice versa.
@Component({
  selector:   'attome-field-security-profiles',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MessageComponent, OwnerLayerBadgeComponent, PageHeaderComponent, TranslatePipe],
  template: `

    <base-page-header [heading]="'fieldSecurityProfiles.title' | translate" [lead]="'fieldSecurityProfiles.subtitle' | translate">
      <button class="btn-primary" (click)="toggleCreate()">
        <i class="las la-plus"></i> {{ 'pages.newProfile' | translate }}
      </button>
    </base-page-header>

    @if (showCreate()) {
      <div class="create-panel">
        <h2>{{ 'pages.newProfile' | translate }}</h2>
        <div class="form-row-2">
          <div class="field">
            <label for="fsp-new-name">{{ 'formPages.name' | translate }}</label>
            <input id="fsp-new-name" [(ngModel)]="newName" [placeholder]="'fieldSecurityProfiles.namePlaceholder' | translate" autocomplete="off">
          </div>
          <div class="field">
            <label for="fsp-new-description">{{ 'formPages.description' | translate }} <span class="hint">{{ 'formPages.optional' | translate }}</span></label>
            <input id="fsp-new-description" [(ngModel)]="newDescription" autocomplete="off">
          </div>
        </div>
        @if (createError()) { <p class="error-msg">{{ createError() }}</p> }
        <div class="btn-row">
          <button class="btn-primary" (click)="create()" [disabled]="creating()">
            {{ creating() ? ('pages.creating' | translate) : ('pages.create' | translate) }}
          </button>
          <button class="btn" (click)="toggleCreate()">{{ 'formPages.cancel' | translate }}</button>
        </div>
      </div>
    }

    @if (loading()) {
      <base-message kind="loading" />
    } @else if (error()) {
      <base-message kind="error" [text]="error()" (retry)="load()" />
    } @else if (profiles().length === 0) {
      <base-message kind="empty" [heading]="'pages.noFieldSecurityProfilesYet' | translate" />
    } @else {
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{{ 'formPages.name' | translate }}</th>
              <th>{{ 'formPages.description' | translate }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            @for (p of profiles(); track p.id) {
              <tr>
                <td>{{ p.name }} <xrm-owner-layer-badge [layer]="p.owner_layer" /></td>
                <td class="cell-muted">{{ p.description ?? '—' }}</td>
                <td class="actions">
                  <button class="btn-sm" (click)="toggleDetail(p)">
                    {{ selectedProfile()?.id === p.id ? ('pages.hide' | translate) : ('pages.manage' | translate) }}
                  </button>
                </td>
              </tr>
              @if (selectedProfile()?.id === p.id) {
                <tr>
                  <td colspan="3">
                    <div class="detail-panel">

                      <h3>{{ 'pages.fields' | translate }}</h3>
                      <div class="form-row-2">
                        <div class="field">
                          <label for="fsp-new-field-entity">{{ 'pages.entityLogicalname' | translate }}</label>
                          <input id="fsp-new-field-entity" [(ngModel)]="newFieldEntity" [placeholder]="'fieldSecurityProfiles.entityPlaceholder' | translate" autocomplete="off">
                        </div>
                        <div class="field">
                          <label for="fsp-new-field-name">{{ 'pages.fieldLogicalname' | translate }}</label>
                          <input id="fsp-new-field-name" [(ngModel)]="newFieldName" [placeholder]="'fieldSecurityProfiles.fieldPlaceholder' | translate" autocomplete="off">
                        </div>
                      </div>
                      <div class="form-row-2">
                        <div class="field field-cb">
                          <label class="checkbox-row">
                            <input type="checkbox" [(ngModel)]="newFieldCanRead">
                            {{ 'fieldSecurityProfiles.canRead' | translate }}
                          </label>
                        </div>
                        <div class="field field-cb">
                          <label class="checkbox-row">
                            <input type="checkbox" [(ngModel)]="newFieldCanUpdate">
                            {{ 'fieldSecurityProfiles.canUpdate' | translate }}
                          </label>
                        </div>
                      </div>
                      <div class="btn-row">
                        <button class="btn-sm btn-primary" (click)="addField(p)" [disabled]="savingField()">
                          {{ savingField() ? ('formPages.saving' | translate) : ('pages.grantAccess' | translate) }}
                        </button>
                      </div>
                      @if (fieldError()) { <p class="error-msg">{{ fieldError() }}</p> }

                      @if (profileFields().length > 0) {
                        <table class="nested-table">
                          <thead>
                            <tr><th>{{ 'formPages.entity2' | translate }}</th><th>{{ 'pages.field2' | translate }}</th><th>{{ 'pages.canRead' | translate }}</th><th>{{ 'pages.canUpdate' | translate }}</th><th></th></tr>
                          </thead>
                          <tbody>
                            @for (f of profileFields(); track f.id) {
                              <tr>
                                <td class="cell-mono">{{ f.entity_logicalname }}</td>
                                <td class="cell-mono">{{ f.field_logicalname }}</td>
                                <td>{{ f.can_read ? ('pages.yes' | translate) : 'No' }}</td>
                                <td>{{ f.can_update ? ('pages.yes' | translate) : 'No' }}</td>
                                <td class="actions">
                                  <button class="btn-sm btn-danger btn-sm" (click)="revokeField(p, f)">
                                    {{ 'fieldSecurityProfiles.revokeAll' | translate }}
                                  </button>
                                </td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      }

                      <h3>{{ 'pages.assignToRole' | translate }}</h3>
                      <div class="form-row-2">
                        <div class="field">
                          <label for="fsp-assign-role">{{ 'pages.role' | translate }}</label>
                          <select id="fsp-assign-role" [(ngModel)]="assignRoleId">
                            <option value="" disabled>{{ 'pages.selectARole' | translate }}</option>
                            @for (r of roles(); track r.id) {
                              <option [value]="r.id">{{ r.name }}</option>
                            }
                          </select>
                        </div>
                      </div>
                      <div class="btn-row">
                        <button class="btn-sm btn-primary" (click)="assign(p)" [disabled]="assigning()">
                          {{ assigning() ? ('formPages.assigning' | translate) : ('formPages.assign' | translate) }}
                        </button>
                      </div>
                      @if (assignError()) { <p class="error-msg">{{ assignError() }}</p> }

                    </div>
                  </td>
                </tr>
              }
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class FieldSecurityProfilesComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(SecurityAdminService);
  private readonly dialogSvc = inject(DialogService);

  readonly profiles      = signal<FieldSecurityProfileItem[]>([]);
  readonly roles         = signal<RoleItem[]>([]);
  readonly loading       = signal(true);
  readonly error         = signal<string | null>(null);
  readonly showCreate    = signal(false);
  readonly creating      = signal(false);
  readonly createError   = signal<string | null>(null);

  readonly selectedProfile = signal<FieldSecurityProfileItem | null>(null);
  readonly profileFields   = signal<FieldSecurityProfileFieldItem[]>([]);
  readonly savingField      = signal(false);
  readonly fieldError       = signal<string | null>(null);
  readonly assigning        = signal(false);
  readonly assignError      = signal<string | null>(null);

  newName = '';
  newDescription = '';
  newFieldEntity = '';
  newFieldName = '';
  newFieldCanRead = true;
  newFieldCanUpdate = false;
  assignRoleId = '';

  ngOnInit(): void {
    this.load();
    this.svc.listRoles().subscribe({ next: rs => this.roles.set(rs) });
  }

  load(): void {
    this.loading.set(true);
    this.svc.listFieldProfiles().subscribe({
      next:  ps => { this.profiles.set(ps); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  toggleCreate(): void {
    this.showCreate.update(v => !v);
    this.newName = ''; this.newDescription = '';
    this.createError.set(null);
  }

  create(): void {
    const name = this.newName.trim();
    if (!name) {
      this.createError.set('Name is required.');
      return;
    }
    const body: CreateFieldSecurityProfileBody = {
      name,
      description: this.newDescription.trim() || undefined,
    };
    this.creating.set(true);
    this.createError.set(null);
    this.svc.createFieldProfile(body).subscribe({
      next:  p => { this.profiles.update(list => [p, ...list]); this.creating.set(false); this.showCreate.set(false); },
      error: (e: ApiError) => { this.creating.set(false); this.createError.set(this.lang.errorText(e)); },
    });
  }

  toggleDetail(p: FieldSecurityProfileItem): void {
    if (this.selectedProfile()?.id === p.id) {
      this.selectedProfile.set(null);
      return;
    }
    this.selectedProfile.set(p);
    this.newFieldEntity = ''; this.newFieldName = ''; this.assignRoleId = '';
    this.newFieldCanRead = true; this.newFieldCanUpdate = false;
    this.fieldError.set(null); this.assignError.set(null);
    this.svc.listFieldProfileFields(p.id).subscribe({
      next: fs => this.profileFields.set(fs),
    });
  }

  addField(p: FieldSecurityProfileItem): void {
    const entity_logicalname = this.newFieldEntity.trim();
    const field_logicalname  = this.newFieldName.trim();
    if (!entity_logicalname || !field_logicalname) {
      this.fieldError.set('Both entity and field logicalname are required.');
      return;
    }
    if (!this.newFieldCanRead && !this.newFieldCanUpdate) {
      this.fieldError.set('Grant at least one of read or update access.');
      return;
    }
    this.savingField.set(true);
    this.fieldError.set(null);
    this.svc.setFieldProfileField(p.id, {
      entity_logicalname,
      field_logicalname,
      can_read: this.newFieldCanRead,
      can_update: this.newFieldCanUpdate,
    }).subscribe({
      next: f => {
        this.profileFields.update(list => [
          ...list.filter(x => !(x.entity_logicalname === f.entity_logicalname && x.field_logicalname === f.field_logicalname)),
          f,
        ]);
        this.savingField.set(false);
        this.newFieldEntity = ''; this.newFieldName = '';
        this.newFieldCanRead = true; this.newFieldCanUpdate = false;
      },
      error: (e: ApiError) => { this.savingField.set(false); this.fieldError.set(this.lang.errorText(e)); },
    });
  }

  /// Revokes both grant dimensions — the row's steady state is
  /// `can_read = false, can_update = false`, matching the backend comment on
  /// `set_field_profile_field` (there's no separate "delete the row" call).
  revokeField(p: FieldSecurityProfileItem, f: FieldSecurityProfileFieldItem): void {
    this.svc.setFieldProfileField(p.id, {
      entity_logicalname: f.entity_logicalname,
      field_logicalname:  f.field_logicalname,
      can_read: false,
      can_update: false,
    }).subscribe({
      next: updated => this.profileFields.update(list => list.map(x => x.id === updated.id ? updated : x)),
      error: (e: ApiError) => { void this.dialogSvc.error(this.lang.errorText(e)); },
    });
  }

  assign(p: FieldSecurityProfileItem): void {
    if (!this.assignRoleId) {
      this.assignError.set('Select a role.');
      return;
    }
    this.assigning.set(true);
    this.assignError.set(null);
    this.svc.assignFieldProfile(p.id, this.assignRoleId).subscribe({
      next:  () => { this.assigning.set(false); this.assignRoleId = ''; },
      error: (e: ApiError) => { this.assigning.set(false); this.assignError.set(this.lang.errorText(e)); },
    });
  }
}
