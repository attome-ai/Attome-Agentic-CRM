import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import {
  EngineFormBase, FieldInputComponent, ImageUploadComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { EntityRecordResponse, XrmFormTabDef } from '@attome/xrm/core/entity';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';
import { UserSecurityPanelComponent } from '../user-security-panel/user-security-panel.component';

/**
 * What an administrator fills in. Theme, language, currency and the rest are
 * stored too, but nothing applies them, so they are not offered; whether
 * somebody is online, they set themselves.
 */
const DETAILS = ['user_name', 'email', 'phone', 'timezone'] as const;

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * The system user form. Details (the record's own fields), Access (roles,
 * sign-in, teams, direct privileges), Settings (activate or deactivate the
 * account), then the platform record tabs. A new account has Details only:
 * the rest is about an account that exists.
 */
@Component({
  selector: 'xrm-user-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FieldInputComponent, ImageUploadComponent, ReactiveFormsModule, JoinedRecordsComponent, TranslatePipe, UserSecurityPanelComponent,
    XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './user-form.component.html',
})
export class UserFormComponent extends EngineFormBase {
  /** `last_login` from the loaded record — read-only, shown on the Access tab. */
  readonly lastLogin = signal<string | null>(null);
  /** NULL is live on this table; only an explicit `false` is deactivated. */
  readonly accountActive = signal(true);
  protected readonly details = computed<FieldSchema[]>(() => {
    const fields = this.schema()?.fields ?? [];
    return DETAILS.flatMap(name => {
      const field = fields.find(f => f.name === name);
      return field ? [{ ...field, display_name: this.label(name) }] : [];
    });
  });

  protected override defineTabs(): XrmFormTabDef[] {
    // The base form prints labels as given, so the catalog keys resolve here.
    const t = (key: string) => this.lang.translate(key);
    const details = { id: 'details', label: t('userForm.tabs.details'), icon: 'las la-user' };
    if (!this.isEdit()) return [details];
    return [
      details,
      { id: 'access',  label: t('userForm.tabs.access'),  icon: 'las la-shield-alt' },
      { id: 'settings', label: t('userForm.tabs.settings'), icon: 'las la-cog' },
      ...recordTabDefs(this.name(), t),
    ];
  }

  protected override titleOf(values: Readonly<Record<string, unknown>>): string {
    return text(values['user_name']) || text(values['email']);
  }

  override label(name: string): string {
    return (DETAILS as readonly string[]).includes(name) ? this.lang.translate(`userForm.fields.${name}`) : super.label(name);
  }

  protected override onRecordLoaded(record: EntityRecordResponse): void {
    this.lastLogin.set(text(record.data['last_login']) || null);
    this.accountActive.set(record.data['is_active'] !== false);
  }

  /**
   * A deactivated account cannot be saved at all: the generic update only
   * matches `is_active = true` rows (entity_mutation.rs), so it would 404.
   */
  override save(): void {
    if (this.accountActive()) super.save();
  }
}
