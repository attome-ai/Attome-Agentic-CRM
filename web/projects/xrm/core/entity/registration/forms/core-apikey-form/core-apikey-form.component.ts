import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import type { EntitySchema } from '@attome/xrm';

/**
 * D-535: a key is minted only through `POST /api/v1/auth/api-keys`, behind
 * the D-510 `api_key_create` step-up; the generic routes refuse to create or
 * change one (422), administrators included. So this form only shows it:
 * nothing can be saved, and `secret_hash` is never drawn. Deleting the key
 * revokes it.
 */
@Component({
  selector:   'xrm-core-api-key-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent],
  templateUrl: './core-apikey-form.component.html',
})
export class CoreApikeyFormComponent extends EngineFormBase {
  /** Never saveable: `EngineFormBase.save()` returns early on this. */
  override readonly canSave = computed(() => false);

  /** The fields shown, in order. `secret_hash` is deliberately absent. */
  readonly detailFields = ['user_ref', 'name', 'public_key', 'created_at', 'last_used_at', 'is_active'];

  protected override buildFormGroup(schema: EntitySchema): FormGroup {
    const fg = super.buildFormGroup(schema);
    fg.disable({ emitEvent: false });
    return fg;
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
    ];
  }
}
