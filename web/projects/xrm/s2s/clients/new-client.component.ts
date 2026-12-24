import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { AuthService, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, SecretOnceComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { catchError, map, of, switchMap } from 'rxjs';

import { ENVIRONMENTS, type Environment, IntegrationClientsService, type NewKey } from './integration-clients.service';

/** A client ID made from a name: "SAP ERP" becomes `sap-erp`. */
export function clientIdFrom(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
}

/** Lets another system in: who it is and who answers for it. Its first key is made right away and shown once. */
@Component({
  selector: 'xrm-new-client',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, RecordPickerComponent, SecretOnceComponent, TranslatePipe],
  template: `
    @if (fresh(); as now) {
      <base-secret-once [heading]="'integrationClients.keys.secretTitle' | translate" [parts]="secretParts()" (closed)="made.emit(now.id)" />
    } @else {
      <base-modal side testId="new-client" [open]="true" [heading]="'integrationClients.new' | translate" [lead]="'integrationClients.newLead' | translate" (closed)="closed.emit()">
        <form id="new-client" class="field-stack" (submit)="$event.preventDefault(); save()">
          <label class="field"><span>{{ 'integrationClients.name' | translate }}</span>
            <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="name()" (input)="name.set($any($event.target).value)" /><span class="hint">{{ 'integrationClients.nameHint' | translate }}</span></label>
          <label class="field"><span>{{ 'integrationClients.clientId' | translate }}</span>
            <input required maxlength="100" pattern="[a-z0-9_\\-]+" dir="ltr" autocomplete="off" data-client-id [value]="clientId()" (input)="typed.set($any($event.target).value)" /><span class="hint">{{ 'integrationClients.clientIdHint' | translate }}</span></label>
          <label class="field"><span>{{ 'integrationClients.purpose' | translate }}</span>
            <input maxlength="500" dir="auto" autocomplete="off" data-purpose [value]="purpose()" (input)="purpose.set($any($event.target).value)" /></label>
          <div class="form-row-2">
            <label class="field"><span>{{ 'integrationClients.environment' | translate }}</span>
              <select data-environment (change)="environment.set($any($event.target).value)">
                <option value="">—</option>
                @for (one of environments; track one) { <option [value]="one">{{ 'integrationClients.environments.' + one | translate }}</option> }
              </select></label>
            <label class="field"><span>{{ 'integrationClients.lastDay' | translate }}</span>
              <input type="date" data-end [min]="today" [value]="end()" (input)="end.set($any($event.target).value)" /></label>
          </div>
          <p class="hint">{{ 'integrationClients.lastDayHint' | translate }}</p>
          <div class="field"><label for="client-owner">{{ 'integrationClients.owner' | translate }}</label>
            <xrm-record-picker required inputId="client-owner" testId="client-owner" [(value)]="owner" /><span class="hint">{{ 'integrationClients.ownerHint' | translate }}</span></div>
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="new-client" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'integrationClients.create' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class NewClientComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The new client's id, once its secret was put away. */
  readonly made = output<string>();
  readonly closed = output<void>();

  protected readonly environments = ENVIRONMENTS;
  protected readonly today = this.format.today();
  protected readonly work = pageWork();
  protected readonly name = signal('');
  /** What was typed as the ID; until then it follows the name. */
  protected readonly typed = signal<string | null>(null);
  protected readonly clientId = computed(() => this.typed() ?? clientIdFrom(this.name()));
  protected readonly purpose = signal('');
  protected readonly environment = signal<Environment | ''>('');
  protected readonly end = signal('');
  protected readonly owner = signal(inject(AuthService).userId());
  protected readonly ready = computed(() => !!this.name().trim() && /^[a-z0-9_-]{1,100}$/.test(this.clientId()) && !!this.owner());

  /** The new client while its key is shown. */
  protected readonly fresh = signal<{ id: string; client: string; key: NewKey } | null>(null);
  protected readonly secretParts = computed(() => {
    const now = this.fresh();
    return now ? secretParts(this.lang, now.client, now.key) : [];
  });

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const end = this.end();
    const done = await this.work.run(this.service.create({
      client_id: this.clientId(), name: this.name().trim(), ...(this.purpose().trim() ? { purpose: this.purpose().trim() } : {}), ...(this.environment() ? { environment: this.environment() as Environment } : {}),
      ...(end ? { expires_at: this.format.endOf(end) } : {}), owner_user_ref: this.owner(),
      // Without its key the client is there all the same: its page offers to make one.
    }).pipe(switchMap(client => this.service.newKey(client.id, 'primary').pipe(map(key => ({ id: client.id, client: client.client_id, key })), catchError(() => of({ id: client.id, client: client.client_id, key: null }))))));
    if (!done) return;
    const { id, client, key } = done.answer;
    if (key) this.fresh.set({ id, client, key }); else this.made.emit(id);
  }
}

/** What the other system needs to sign in, named the way it is asked for there. */
export function secretParts(lang: LangService, client: string, key: NewKey): { name: string; value: string }[] {
  const say = (name: string) => lang.translate(`integrationClients.${name}`);
  return [{ name: say('clientId'), value: client }, { name: say('keys.id'), value: key.public_id }, { name: say('keys.secret'), value: key.secret }];
}
