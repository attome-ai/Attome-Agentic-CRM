import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { AuthService, LangService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent, TypesPickerComponent } from '@attome/xrm/core/entity/pickers';

import { CARRIES, CHANGES, type WebhookDetail, type WebhookSecret, WebhooksService } from './webhooks.service';

/** How often a call is tried by default, and when the other system may be away for longer. */
const TRIES = { standard: 8, extended: 20 } as const;

interface Draft {
  name: string;
  address: string;
  types: readonly string[];
  changes: readonly string[];
  carries: string;
  owner: string | null;
  ordered: boolean;
  patient: boolean;
  header: string;
  headerValue: string;
}

/** A webhook, new or as it is stored: which address is called, when, and with what. */
@Component({
  selector: 'xrm-webhook-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe, TypesPickerComponent],
  template: `
    @let now = draft();
    <base-modal side testId="webhook-form" [open]="true" [heading]="(webhook() ? 'webhooksPage.change' : 'webhooksPage.new') | translate" (closed)="closed.emit()">
      <form id="webhook-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'webhooksPage.name' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="now.name" (input)="patch({ name: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'webhooksPage.address' | translate }}</span>
          <input type="url" required pattern="https?://.+" placeholder="https://" dir="ltr" autocomplete="off" data-address [value]="now.address" (input)="patch({ address: $any($event.target).value })" />
          <span class="hint">{{ 'webhooksPage.addressHint' | translate }}</span></label>
        <div class="field"><label for="webhook-types">{{ 'webhooksPage.types' | translate }}</label>
          <xrm-types-picker inputId="webhook-types" testId="webhook-types" [names]="now.types" (namesChange)="patch({ types: $event })" />
          <span class="hint">{{ 'webhooksPage.typesHint' | translate }}</span></div>
        <fieldset><legend>{{ 'webhooksPage.when' | translate }}</legend>
          <div class="form-row-3">
            @for (one of changes; track one) {
              <label class="checkbox-row"><input type="checkbox" [attr.data-change]="one" [checked]="now.changes.includes(one)" (change)="pick(one, $any($event.target).checked)" />{{ 'webhooksPage.changes.' + one | translate }}</label>
            }
          </div>
          @if (!now.changes.length) { <p class="field-error">{{ 'webhooksPage.whenNeeded' | translate }}</p> }
        </fieldset>
        <fieldset class="choice-cards"><legend>{{ 'webhooksPage.carries' | translate }}</legend>
          @for (one of shapes; track one) {
            <label><input type="radio" name="webhook-carries" [value]="one" [checked]="now.carries === one" (change)="patch({ carries: one })" /><strong>{{ 'webhooksPage.shapes.' + one | translate }}</strong><span class="hint">{{ 'webhooksPage.shapeText.' + one | translate }}</span></label>
          }
        </fieldset>
        @if (!webhook()) {
          <div class="field"><label for="webhook-owner">{{ 'webhooksPage.owner' | translate }}</label>
            <xrm-record-picker required inputId="webhook-owner" testId="webhook-owner" [value]="now.owner" (valueChange)="patch({ owner: $event })" />
            <span class="hint">{{ 'webhooksPage.ownerHint' | translate }}</span></div>
        }
        <details [open]="now.ordered || now.patient || !!now.header"><summary>{{ 'webhooksPage.more' | translate }}</summary>
          <div class="field-stack">
            <label class="checkbox-row"><input type="checkbox" data-ordered [checked]="now.ordered" (change)="patch({ ordered: $any($event.target).checked })" />{{ 'webhooksPage.ordered' | translate }}</label>
            <label class="checkbox-row"><input type="checkbox" data-patient [checked]="now.patient" (change)="patch({ patient: $any($event.target).checked })" />{{ 'webhooksPage.patient' | translate }}</label>
            <div class="form-row-2">
              <label class="field"><span>{{ 'webhooksPage.header' | translate }}</span><input maxlength="100" pattern="[A-Za-z0-9_\\-]+" placeholder="Authorization" dir="ltr" autocomplete="off" data-header [value]="now.header" (input)="patch({ header: $any($event.target).value })" /></label>
              <label class="field"><span>{{ 'webhooksPage.headerValue' | translate }}</span><input type="password" maxlength="4096" dir="ltr" autocomplete="new-password" data-header-value [required]="valueNeeded()" [disabled]="!now.header.trim()" [value]="now.headerValue" (input)="patch({ headerValue: $any($event.target).value })" />
                @if (keepsValue()) { <span class="hint">{{ 'webhooksPage.headerKept' | translate }}</span> }</label>
            </div>
            <p class="hint">{{ 'webhooksPage.headerHint' | translate }}</p>
          </div>
        </details>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="webhook-form" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ (webhook() ? 'webhooksPage.save' : 'webhooksPage.create') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: 'fieldset > p { margin-block-end: 0; }',
})
export class WebhookFormComponent {
  private readonly service = inject(WebhooksService);
  private readonly lang = inject(LangService);
  private readonly me = inject(AuthService).userId;

  /** The one to change; without it a new one is made. */
  readonly webhook = input<WebhookDetail | null>(null);
  readonly created = output<WebhookSecret>();
  readonly saved = output<WebhookDetail>();
  readonly closed = output<void>();

  protected readonly changes = CHANGES;
  protected readonly shapes = CARRIES;
  protected readonly work = pageWork();
  protected readonly draft = linkedSignal<Draft>(() => {
    const now = this.webhook();
    return {
      name: now?.name ?? '', address: now?.target_url ?? '', types: now?.filter_entity_logicalnames ?? [], changes: now?.filter_operations ?? CHANGES, carries: now?.payload_shape ?? 'full',
      owner: now?.owner_ref ?? this.me(), ordered: now?.ordered ?? false, patient: now?.retry_class === 'extended', header: now?.target_auth_header ?? '', headerValue: '',
    };
  });
  /** The stored value stays with the header it belongs to. */
  protected readonly keepsValue = computed(() => !!this.draft().header.trim() && this.draft().header.trim() === this.webhook()?.target_auth_header);
  protected readonly valueNeeded = computed(() => !!this.draft().header.trim() && !this.keepsValue());
  protected readonly ready = computed(() => {
    const { name, address, changes, owner, headerValue } = this.draft();
    return !!name.trim() && /^https?:\/\/.+/.test(address.trim()) && changes.length > 0 && !!owner && (!this.valueNeeded() || !!headerValue);
  });

  protected patch(part: Partial<Draft>): void { this.draft.update(draft => ({ ...draft, ...part })); }
  protected pick(change: string, on: boolean): void {
    const chosen = this.draft().changes;
    this.patch({ changes: CHANGES.filter(one => (one === change ? on : chosen.includes(one))) });
  }

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    const [now, draft] = [this.webhook(), this.draft()];
    const [header, retry_class] = [draft.header.trim(), draft.patient ? 'extended' : 'standard'] as const;
    const body = {
      name: draft.name.trim(), target_url: draft.address.trim(), payload_shape: draft.carries, ordered: draft.ordered,
      // An empty list is every record type, and every kind of change.
      filter_entity_logicalnames: draft.types, filter_operations: draft.changes.length === CHANGES.length ? [] : draft.changes,
      ...(now?.retry_class === retry_class ? {} : { retry_class, max_attempts: TRIES[retry_class] }),
      ...(header && draft.headerValue ? { target_auth_header: header, target_auth_value: draft.headerValue } : !header && now?.target_auth_header ? { target_auth_header: '' } : {}),
    };
    if (now) {
      const done = await this.work.run(this.service.change(now, body));
      if (done) this.saved.emit(done.answer);
      return;
    }
    const done = await this.work.run(this.service.create({ ...body, owner_ref: draft.owner }));
    if (done) this.created.emit(done.answer);
  }
}
