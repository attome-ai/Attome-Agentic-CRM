import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { type PermissionSetItem, SecurityAdminService } from '@attome/xrm/core/security';

/** What a permission set is called in Arabic and what it is for; its first name is what other deployments know it by and stays. */
@Component({
  selector: 'xrm-set-about',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <form class="card field-stack" (submit)="$event.preventDefault(); save()">
      <fieldset class="bare field-stack" [disabled]="readonly()">
        <label class="field"><span>{{ 'permissionSets.name' | translate }}</span><input dir="auto" readonly [value]="set().name" /><span class="hint">{{ 'permissionSets.nameStays' | translate }}</span></label>
        <label class="field"><span>{{ 'permissionSets.nameAr' | translate }}</span><input dir="rtl" maxlength="200" data-name-ar [value]="draft().name_ar" (input)="patch({ name_ar: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'permissionSets.description' | translate }}</span><textarea rows="3" maxlength="2000" dir="auto" data-description [value]="draft().description" (input)="patch({ description: $any($event.target).value })"></textarea></label>
      </fieldset>
      @if (!readonly()) { <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty()">{{ 'permissionSets.save' | translate }}</button></div> }
    </form>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class SetAboutComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  readonly set = input.required<PermissionSetItem>();
  readonly readonly = input(false);
  readonly saved = output();

  private readonly kept = computed(() => ({ name_ar: this.set().name_ar ?? '', description: this.set().description ?? '' }));
  protected readonly draft = linkedSignal(() => this.kept());
  protected readonly dirty = computed(() => this.draft().name_ar !== this.kept().name_ar || this.draft().description !== this.kept().description);
  protected readonly work = pageWork();

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected patch(change: Partial<{ name_ar: string; description: string }>): void { this.draft.update(draft => ({ ...draft, ...change })); }
  protected async save(): Promise<void> {
    const body = { name_ar: this.draft().name_ar.trim(), description: this.draft().description.trim() };
    if (await this.work.run(this.service.updatePermissionSet(this.set().id, body, this.set().row_version), this.lang.translate('permissionSets.saved'))) this.saved.emit();
  }
}
