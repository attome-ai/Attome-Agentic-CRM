import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CopyComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

import { ADDRESS } from './new-portal.component';
import { PORTAL_TYPES, type Portal, type PortalType, PortalsService } from './portals.service';

interface Draft { keyword: string; type: PortalType; team: string | null; second: boolean }

/** Where a portal is found, who it is for and which team owns what its people add. */
@Component({
  selector: 'xrm-portal-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @let now = draft();
    <form class="card field-stack" (submit)="$event.preventDefault(); save()">
      <label class="field"><span>{{ 'portalAdmin.address' | translate }}</span>
        <input required [pattern]="pattern" dir="ltr" autocomplete="off" data-address [value]="now.keyword" (input)="patch({ keyword: $any($event.target).value })" />
        <span class="hint">{{ (now.keyword === kept().keyword ? 'portalAdmin.settings.addressIs' : 'portalAdmin.settings.addressMoves') | translate }}</span></label>
      <p class="btn-row-inline"><code dir="ltr" data-full>{{ address() }}</code><base-copy [text]="address()" /></p>
      <fieldset class="choice-cards"><legend>{{ 'portalAdmin.for' | translate }}</legend>
        @for (one of types; track one) {
          <label><input type="radio" name="portal-type" [value]="one" [checked]="now.type === one" (change)="patch({ type: one })" /><strong>{{ 'portalAdmin.types.' + one | translate }}</strong><span class="hint">{{ 'portalAdmin.typeHint.' + one | translate }}</span></label>
        }
      </fieldset>
      @if (now.type !== 'anonymous') {
        <label class="checkbox-row"><input type="checkbox" data-second [checked]="now.second" (change)="patch({ second: $any($event.target).checked })" />{{ 'portalAdmin.settings.second' | translate }}</label>
        <p class="hint">{{ 'portalAdmin.settings.secondHint' | translate }}</p>
      }
      <div class="field"><label for="portal-team">{{ 'portalAdmin.settings.team' | translate }}</label>
        <xrm-record-picker entity="team" inputId="portal-team" testId="portal-team" [value]="now.team" (valueChange)="patch({ team: $event })" /><span class="hint">{{ 'portalAdmin.settings.teamHint' | translate }}</span></div>
      <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty() || !ready()">{{ 'portalAdmin.save' | translate }}</button></div>
    </form>
  `,
  styles: ':host { display: grid; gap: .75rem; } p { margin: 0; }',
})
export class PortalSettingsComponent {
  private readonly service = inject(PortalsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly portal = input.required<Portal>();
  readonly saved = output<void>();

  protected readonly pattern = ADDRESS;
  protected readonly types = PORTAL_TYPES;
  /** What is stored; what was just saved until the portal is read again. */
  protected readonly kept = linkedSignal<Draft>(() => {
    const { keyword, portal_type, owning_team_ref, mfa_policy } = this.portal();
    return { keyword, type: portal_type, team: owning_team_ref, second: mfa_policy === 'required' };
  });
  protected readonly draft = linkedSignal<Draft>(() => this.kept());
  protected readonly address = computed(() => `${location.origin}/p/${this.kept().keyword}`);
  protected readonly dirty = computed(() => (Object.keys(this.kept()) as (keyof Draft)[]).some(part => this.draft()[part] !== this.kept()[part]));
  protected readonly ready = computed(() => new RegExp(`^${ADDRESS}$`).test(this.draft().keyword));
  protected readonly work = pageWork();

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected patch(change: Partial<Draft>): void { this.draft.update(draft => ({ ...draft, ...change })); }

  protected async save(): Promise<void> {
    if (!this.ready() || !this.dirty()) return;
    const [now, kept] = [this.draft(), this.kept()];
    // Without sign-in there are no people any more: whoever is signed in is sent away.
    if (now.type === 'anonymous' && kept.type !== 'anonymous') {
      const sure = await this.dialogs.confirm({
        title: this.lang.translate('portalAdmin.settings.openTitle'), message: this.lang.translate('portalAdmin.settings.openAsk'),
        confirmText: this.lang.translate('portalAdmin.save'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
      });
      if (!sure) return;
    }
    const done = await this.work.run(this.service.change(this.portal(), {
      ...(now.keyword !== kept.keyword && { keyword: now.keyword }), ...(now.type !== kept.type && { portal_type: now.type }),
      ...(now.team !== kept.team && { owning_team_ref: now.team }), ...(now.second !== kept.second && { mfa_policy: now.second ? 'required' : 'optional' }),
    }), this.lang.translate('portalAdmin.saved'), this.lang.translate('portalAdmin.addressTaken'));
    if (!done) return;
    this.kept.set(now);
    this.saved.emit();
  }
}
