import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

import { type ClientChange, ENVIRONMENTS, type Environment, type IntegrationClient, IntegrationClientsService } from './integration-clients.service';

const MB = 1024 * 1024;
/** The limits that are whole numbers from one up. */
const LIMITS = ['perMinute', 'together', 'megabytes', 'unusedDays'] as const;

interface Draft extends Record<typeof LIMITS[number], number> {
  name: string;
  purpose: string;
  notes: string;
  environment: Environment | '';
  /** The last day it works, or nothing. */
  end: string;
  owner: string | null;
  networks: string;
  actsAs: boolean;
}

/** What a client is for, who answers for it, and what the server puts up with from it. */
@Component({
  selector: 'xrm-client-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    @let now = draft();
    <form class="field-stack" (submit)="$event.preventDefault(); save()">
      <section class="card field-stack">
        <div class="form-row-2">
          <label class="field"><span>{{ 'integrationClients.name' | translate }}</span>
            <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="now.name" (input)="patch({ name: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'integrationClients.clientId' | translate }}</span>
            <input readonly dir="ltr" data-client-id [value]="client().client_id" /></label>
        </div>
        <label class="field"><span>{{ 'integrationClients.purpose' | translate }}</span>
          <input maxlength="500" dir="auto" autocomplete="off" data-purpose [required]="!!kept().purpose" [value]="now.purpose" (input)="patch({ purpose: $any($event.target).value })" /></label>
        <div class="form-row-3">
          <div class="field"><label for="client-owner">{{ 'integrationClients.owner' | translate }}</label>
            <xrm-record-picker required inputId="client-owner" testId="client-owner" [value]="now.owner" (valueChange)="patch({ owner: $event })" /></div>
          <label class="field"><span>{{ 'integrationClients.environment' | translate }}</span>
            <select data-environment (change)="patch({ environment: $any($event.target).value })">
              @if (!kept().environment) { <option value="">—</option> }
              @for (one of environments; track one) { <option [value]="one" [selected]="now.environment === one">{{ 'integrationClients.environments.' + one | translate }}</option> }
            </select></label>
          <label class="field"><span>{{ 'integrationClients.lastDay' | translate }}</span>
            <input type="date" data-end [required]="!!kept().end" [min]="now.end === kept().end ? '' : today" [value]="now.end" (input)="patch({ end: $any($event.target).value })" /></label>
        </div>
        <p class="hint">{{ 'integrationClients.lastDayHint' | translate }}</p>
        <label class="field"><span>{{ 'integrationClients.notes' | translate }}</span>
          <textarea rows="3" dir="auto" data-notes [value]="now.notes" (input)="patch({ notes: $any($event.target).value })"></textarea></label>
      </section>
      <details class="card"><summary>{{ 'integrationClients.limits' | translate }}</summary>
        <div class="field-stack">
          <div class="form-row-2">
            @for (one of limits; track one) {
              <label class="field"><span>{{ 'integrationClients.limit.' + one | translate }}</span>
                <input type="number" required min="1" step="1" [attr.data-limit]="one" [value]="now[one]" (input)="patchLimit(one, $any($event.target).valueAsNumber)" /></label>
            }
          </div>
          <label class="field"><span>{{ 'integrationClients.networks' | translate }}</span>
            <textarea rows="3" dir="ltr" spellcheck="false" data-networks placeholder="203.0.113.0/24" [value]="now.networks" (input)="patch({ networks: $any($event.target).value })"></textarea><span class="hint">{{ 'integrationClients.networksHint' | translate }}</span></label>
          <label class="checkbox-row"><input type="checkbox" data-acts-as [checked]="now.actsAs" (change)="patch({ actsAs: $any($event.target).checked })" />{{ 'integrationClients.actsAs' | translate }}</label>
          <p class="hint">{{ 'integrationClients.actsAsHint' | translate }}</p>
        </div>
      </details>
      <div class="btn-row"><button type="submit" class="btn btn-primary" data-save [disabled]="work.busy() || !dirty() || !ready()">{{ 'integrationClients.save' | translate }}</button></div>
    </form>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ClientSettingsComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly client = input.required<IntegrationClient>();
  readonly saved = output<void>();

  protected readonly environments = ENVIRONMENTS;
  protected readonly limits = LIMITS;
  protected readonly today = this.format.today();
  /** What is stored; what was just saved until the client is read again. */
  protected readonly kept = linkedSignal<Draft>(() => {
    const client = this.client();
    return {
      name: client.name, purpose: client.purpose ?? '', notes: client.description ?? '', environment: client.environment ?? '', end: this.format.lastDay(client.expires_at), owner: client.owner_user_ref,
      perMinute: client.rate_limit_rpm, together: client.max_concurrent, megabytes: Math.max(1, Math.round(client.max_payload_bytes / MB)), unusedDays: client.auto_disable_days,
      networks: (client.allowed_cidrs ?? []).join('\n'), actsAs: client.can_act_as_user,
    };
  });
  protected readonly draft = linkedSignal<Draft>(() => this.kept());
  protected readonly dirty = computed(() => Object.keys(this.changed()).length > 0);
  protected readonly ready = computed(() => {
    const [now, kept] = [this.draft(), this.kept()];
    // What is set once can be changed, but not taken away again.
    return !!now.name.trim() && !!now.owner && (!!now.purpose.trim() || !kept.purpose) && (now.end === kept.end || now.end >= this.today) && LIMITS.every(one => Number.isInteger(now[one]) && now[one] > 0);
  });
  protected readonly work = pageWork();

  constructor() { inject(UnsavedWork).watch(() => this.dirty()); }

  protected patch(change: Partial<Draft>): void { this.draft.update(draft => ({ ...draft, ...change })); }
  protected patchLimit(limit: typeof LIMITS[number], value: number): void { this.draft.update(draft => ({ ...draft, [limit]: value })); }

  protected async save(): Promise<void> {
    if (!this.ready() || !this.dirty()) return;
    const draft = this.draft();
    if (!await this.work.run(this.service.change(this.client(), this.changed()), this.lang.translate('integrationClients.saved'))) return;
    this.kept.set(draft);
    this.saved.emit();
  }

  /** Only what was changed: the size is stored in bytes, and must not move by being looked at in megabytes. */
  private changed(): ClientChange {
    const [now, kept] = [this.draft(), this.kept()];
    const wrote = (part: keyof Draft) => now[part] !== kept[part];
    return {
      ...(wrote('name') && { name: now.name.trim() }), ...(wrote('purpose') && { purpose: now.purpose.trim() }), ...(wrote('notes') && { description: now.notes.trim() }),
      ...(wrote('environment') && now.environment && { environment: now.environment }), ...(wrote('end') && { expires_at: this.format.endOf(now.end) }), ...(wrote('owner') && { owner_user_ref: now.owner }),
      ...(wrote('perMinute') && { rate_limit_rpm: now.perMinute }), ...(wrote('together') && { max_concurrent: now.together }),
      ...(wrote('megabytes') && { max_payload_bytes: now.megabytes * MB }), ...(wrote('unusedDays') && { auto_disable_days: now.unusedDays }),
      ...(wrote('networks') && { allowed_cidrs: now.networks.split(/[\s,]+/).filter(Boolean) }), ...(wrote('actsAs') && { can_act_as_user: now.actsAs }),
    };
  }
}
