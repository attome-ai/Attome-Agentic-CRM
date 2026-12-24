import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';

import { type RoleItem, SecurityAdminService } from '../security-admin.service';

/** What a role is called and what it is for; without a role it makes a new one. */
@Component({
  selector: 'xrm-role-about',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <form class="card field-stack" (submit)="$event.preventDefault(); save()">
      <label class="field"><span>{{ 'roleForm.name' | translate }}</span>
        <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="draft().name" (input)="draft.set({ name: $any($event.target).value, description: draft().description })" /></label>
      <label class="field"><span>{{ 'roleForm.description' | translate }}</span>
        <textarea rows="3" maxlength="2000" dir="auto" data-description [value]="draft().description" (input)="draft.set({ name: draft().name, description: $any($event.target).value })"></textarea>
        <span class="hint">{{ 'roleForm.descriptionHint' | translate }}</span></label>
      <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty() || !draft().name.trim()">{{ (role() ? 'roleForm.save' : 'roleForm.create') | translate }}</button></div>
    </form>
    @if (role(); as now) {
      <section class="card field-stack">
        <label class="checkbox-row"><input type="checkbox" role="switch" data-below [checked]="now.position_hierarchy_enabled" [disabled]="work.busy()" (change)="turnBelow($any($event.target))" />{{ 'roleForm.below' | translate }}</label>
        <p class="hint">{{ 'roleForm.belowHint' | translate }}</p>
      </section>
    }
  `,
  styles: ':host { display: grid; gap: 1rem; }',
})
export class RoleAboutComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  readonly role = input<RoleItem | null>(null);
  readonly saved = output<RoleItem | null>();

  /** What is stored; what was just saved until the role is read again. */
  private readonly kept = linkedSignal(() => ({ name: this.role()?.name ?? '', description: this.role()?.description ?? '' }));
  protected readonly draft = linkedSignal(() => this.kept());
  protected readonly dirty = computed(() => this.draft().name !== this.kept().name || this.draft().description !== this.kept().description);
  protected readonly work = pageWork();

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected async save(): Promise<void> {
    const [role, name, description] = [this.role(), this.draft().name.trim(), this.draft().description.trim()];
    const done = await this.work.run(role ? this.service.updateRole(role.id, { name, description }) : this.service.createRole({ name, description: description || null }), role ? this.lang.translate('roleForm.saved') : undefined);
    if (!done) return;
    this.kept.set({ name, description });
    this.saved.emit(done.answer);
  }

  protected async turnBelow(field: HTMLInputElement): Promise<void> {
    const [role, on] = [this.role(), field.checked];
    field.checked = !on;
    if (role && await this.work.run(this.service.updateRolePositionHierarchy(role.id, on), this.lang.translate('roleForm.saved'))) this.saved.emit(null);
  }
}
