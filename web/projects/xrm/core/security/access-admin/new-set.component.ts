import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { SecurityAdminService } from '@attome/xrm/core/security';

/** A new permission set: its name and what it is for. What it allows is chosen on its own page. */
@Component({
  selector: 'xrm-new-set',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-set" [open]="true" [heading]="'permissionSets.add' | translate" [lead]="'permissionSets.addLead' | translate" (closed)="closed.emit()">
      <form id="new-set" class="field-stack" (submit)="$event.preventDefault(); save(name.value, nameAr.value, description.value)">
        <label class="field"><span>{{ 'permissionSets.name' | translate }}</span><input #name required maxlength="200" dir="auto" autocomplete="off" data-name /><span class="hint">{{ 'permissionSets.nameHint' | translate }}</span></label>
        <label class="field"><span>{{ 'permissionSets.nameAr' | translate }}</span><input #nameAr maxlength="200" dir="rtl" autocomplete="off" data-name-ar /></label>
        <label class="field"><span>{{ 'permissionSets.description' | translate }}</span><textarea #description rows="3" maxlength="2000" dir="auto" data-description></textarea></label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-set" class="btn btn-primary" data-create [disabled]="work.busy()">{{ 'permissionSets.create' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewSetComponent {
  private readonly service = inject(SecurityAdminService);

  /** The id of the new set. */
  readonly made = output<string>();
  readonly closed = output();
  protected readonly work = pageWork();

  protected async save(name: string, nameAr: string, description: string): Promise<void> {
    if (!name.trim()) return;
    const done = await this.work.run(this.service.createPermissionSet({ name: name.trim(), name_ar: nameAr.trim() || null, description: description.trim() || null }));
    if (done) this.made.emit(done.answer.id);
  }
}
