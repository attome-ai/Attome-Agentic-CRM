import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

import { PORTAL_TYPES, type PortalType, PortalsService } from './portals.service';

/** What stands in an address: small letters, digits and hyphens. */
export const ADDRESS = '[a-z0-9\\-]{3,40}';
/** An address made from a name: "Customer Portal" becomes `customer-portal`. */
export function addressFrom(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** Makes a portal. It stays switched off, so that its roles can be set up in peace. */
@Component({
  selector: 'xrm-new-portal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-portal" [open]="true" [heading]="'portalAdmin.new' | translate" [lead]="'portalAdmin.newLead' | translate" (closed)="closed.emit()">
      <form id="new-portal" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'portalAdmin.name' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'portalAdmin.address' | translate }}</span>
          <input required [pattern]="pattern" dir="ltr" autocomplete="off" data-address [value]="address()" (input)="typed.set($any($event.target).value)" /><span class="hint">{{ 'portalAdmin.addressHint' | translate: { address: '/p/' + (address() || '…') } }}</span></label>
        <fieldset class="choice-cards"><legend>{{ 'portalAdmin.for' | translate }}</legend>
          @for (one of types; track one) {
            <label><input type="radio" name="portal-for" [value]="one" [checked]="type() === one" (change)="type.set(one)" /><strong>{{ 'portalAdmin.types.' + one | translate }}</strong><span class="hint">{{ 'portalAdmin.typeHint.' + one | translate }}</span></label>
          }
        </fieldset>
        <div class="field"><label for="portal-team">{{ 'portalAdmin.settings.team' | translate }}</label>
          <xrm-record-picker entity="team" inputId="portal-team" testId="portal-team" [(value)]="team" /><span class="hint">{{ 'portalAdmin.settings.teamHint' | translate }}</span></div>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-portal" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'portalAdmin.create' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewPortalComponent {
  private readonly service = inject(PortalsService);
  private readonly lang = inject(LangService);

  readonly made = output<string>();
  readonly closed = output<void>();

  protected readonly pattern = ADDRESS;
  protected readonly types = PORTAL_TYPES;
  protected readonly work = pageWork();
  protected readonly name = signal('');
  /** What was typed as the address; until then it follows the name. */
  protected readonly typed = signal<string | null>(null);
  protected readonly address = computed(() => this.typed() ?? addressFrom(this.name()));
  protected readonly type = signal<PortalType>('authenticated');
  protected readonly team = signal<string | null>(null);
  protected readonly ready = computed(() => !!this.name().trim() && new RegExp(`^${ADDRESS}$`).test(this.address()));

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const done = await this.work.run(
      this.service.create({ name: this.name().trim(), keyword: this.address(), portal_type: this.type(), is_enabled: false, owning_team_ref: this.team() }), undefined, this.lang.translate('portalAdmin.addressTaken'));
    if (done) this.made.emit(done.answer.id);
  }
}
