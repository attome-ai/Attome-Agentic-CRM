import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, SdkService, LangService, TranslatePipe } from '@attome/base';
import {
  CellDirective, DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, StatusComponent,
} from '@attome/base/ui';

/** `attome_einvoice::device::DeviceSummary`. */
export interface EinvoiceDevice {
  id: string;
  name: string;
  environment: 'sandbox' | 'simulation' | 'production' | string;
  status: 'new' | 'compliance' | 'active' | 'failed' | 'retired' | string;
  egs_serial: string;
  invoice_types: string;
  last_icv: number;
  has_production_csid: boolean;
  last_error: string | null;
}

/** What creating a device sends. */
export interface NewEinvoiceDevice {
  name: string;
  environment: string;
  organization_unit: string;
  location: string;
  industry: string;
  invoice_types: string;
}

/** Whether a device may be onboarded with an OTP now. */
export function canOnboard(device: EinvoiceDevice): boolean {
  return device.status === 'new' || device.status === 'failed';
}

/**
 * ZATCA e-invoicing devices (roadmap AG2-T4): a table of them with their
 * state. "Add a device" opens a panel (its key and certificate request are
 * made on the server); a device that is not connected yet is connected with
 * the one-time password the Fatoora portal shows. A failed step shows
 * ZATCA's reason and can be tried again with a new password.
 */
@Component({
  selector: 'xrm-zatca-onboarding',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack" [attr.dir]="dir()">
      <base-page-header [heading]="'zatcaOnboarding.title' | translate" [lead]="'zatcaOnboarding.intro' | translate">
        <button type="button" class="btn-primary" data-testid="device-new" (click)="open()"><i class="las la-plus" aria-hidden="true"></i>{{ 'zatcaOnboarding.add' | translate }}</button>
      </base-page-header>

      <base-data-table [label]="'zatcaOnboarding.title' | translate" [columns]="columns()" [rows]="devices()" [error]="loadError()" (retry)="load()" testId="devices"
                       [emptyHeading]="'zatcaOnboarding.none' | translate" [emptyText]="'zatcaOnboarding.noneText' | translate">
        <button emptyAction type="button" class="btn" (click)="open()"><i class="las la-plus" aria-hidden="true"></i>{{ 'zatcaOnboarding.add' | translate }}</button>
        <ng-template [baseCell]="devices()" column="status" let-device>
          <span class="cell-body">
            <base-status [state]="device.status" [label]="'zatcaOnboarding.status.' + device.status | translate" [attr.data-status]="device.status" />
            @if (device.last_error) { <span class="cell-muted" dir="auto">{{ device.last_error }}</span> }
          </span>
        </ng-template>
        <ng-template [baseRowActions]="devices()" let-device>
          @if (canOnboard(device)) {
            <button type="button" class="btn btn-sm" [attr.data-onboard]="device.id" (click)="start(device)">{{ 'zatcaOnboarding.onboard' | translate }}</button>
          }
        </ng-template>
      </base-data-table>
    </section>

    <base-modal side [open]="adding()" [heading]="'zatcaOnboarding.add' | translate" [lead]="'zatcaOnboarding.addLead' | translate" testId="device-form" (closed)="adding.set(false)">
      <form id="device-form" class="field-stack" (submit)="$event.preventDefault(); create()">
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        <label class="field"><span>{{ 'zatcaOnboarding.name' | translate }}</span>
          <input required maxlength="64" dir="auto" [value]="draft().name" (input)="edit('name', $event)" />
        </label>
        <label class="field"><span>{{ 'zatcaOnboarding.environmentLabel' | translate }}</span>
          <select (change)="edit('environment', $event)">
            @for (e of environments; track e) { <option [value]="e" [selected]="e === draft().environment">{{ 'zatcaOnboarding.environment.' + e | translate }}</option> }
          </select>
          <span class="hint">{{ 'zatcaOnboarding.environmentHint' | translate }}</span>
        </label>
        <label class="field"><span>{{ 'zatcaOnboarding.unit' | translate }}</span>
          <input required dir="auto" [value]="draft().organization_unit" (input)="edit('organization_unit', $event)" />
        </label>
        <label class="field"><span>{{ 'zatcaOnboarding.location' | translate }}</span>
          <input required dir="auto" [value]="draft().location" (input)="edit('location', $event)" />
          <span class="hint">{{ 'zatcaOnboarding.locationHint' | translate }}</span>
        </label>
        <label class="field"><span>{{ 'zatcaOnboarding.industry' | translate }}</span>
          <input required dir="auto" [value]="draft().industry" (input)="edit('industry', $event)" />
        </label>
        <label class="field"><span>{{ 'zatcaOnboarding.types' | translate }}</span>
          <select (change)="edit('invoice_types', $event)">
            @for (t of types; track t.code) { <option [value]="t.code" [selected]="t.code === draft().invoice_types">{{ t.key | translate }}</option> }
          </select>
        </label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="device-form" class="btn-primary" [disabled]="busy() || !ready()">{{ 'zatcaOnboarding.create' | translate }}</button>
      </ng-container>
    </base-modal>

    <base-modal [open]="!!connecting()" [heading]="'zatcaOnboarding.connect' | translate: { name: connecting()?.name ?? '' }" [lead]="'zatcaOnboarding.connectLead' | translate"
                testId="device-otp" (closed)="connecting.set(null)">
      @if (connecting(); as device) {
        <form id="device-otp-form" class="field-stack" (submit)="$event.preventDefault(); onboard(device)">
          @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <label class="field"><span>{{ 'zatcaOnboarding.otp' | translate }}</span>
            <input inputmode="numeric" autocomplete="one-time-code" maxlength="12" required dir="ltr" [value]="otp()" (input)="setOtp($event)" />
          </label>
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="connecting.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="device-otp-form" class="btn-primary" [disabled]="busy() || !otp()">{{ 'zatcaOnboarding.onboard' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class ZatcaOnboardingComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly environments = ['sandbox', 'simulation', 'production'] as const;
  readonly types = [
    { code: '1100', key: 'zatcaOnboarding.typesBoth' },
    { code: '1000', key: 'zatcaOnboarding.typesStandard' },
    { code: '0100', key: 'zatcaOnboarding.typesSimplified' },
  ] as const;

  /** Null while they are read. */
  readonly devices = signal<EinvoiceDevice[] | null>(null);
  readonly loadError = signal<string | null>(null);
  /** Why adding or connecting a device failed, shown in its own panel. */
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly adding = signal(false);
  /** The device being connected, and the password typed for it. */
  readonly connecting = signal<EinvoiceDevice | null>(null);
  readonly otp = signal('');
  readonly draft = signal<NewEinvoiceDevice>({
    name: '', environment: 'sandbox', organization_unit: '', location: '', industry: '', invoice_types: '1100',
  });

  readonly dir = computed(() => (this.lang.isRtl() ? 'rtl' : 'ltr'));
  readonly ready = computed(() => {
    const d = this.draft();
    return [d.name, d.organization_unit, d.location, d.industry].every(v => v.trim().length > 0);
  });
  readonly columns = computed<DataColumn<EinvoiceDevice>[]>(() => [
    { key: 'name', label: this.lang.translate('zatcaOnboarding.name'), note: d => d.egs_serial },
    { key: 'environment', label: this.lang.translate('zatcaOnboarding.environmentLabel'), value: d => this.lang.translate(`zatcaOnboarding.environment.${d.environment}`) },
    {
      key: 'invoice_types', label: this.lang.translate('zatcaOnboarding.types'), wideOnly: true,
      value: d => this.lang.translate(this.types.find(t => t.code === d.invoice_types)?.key ?? this.types[0].key),
    },
    { key: 'last_icv', label: this.lang.translate('zatcaOnboarding.stamped'), kind: 'number' },
    { key: 'status', label: this.lang.translate('zatcaOnboarding.state'), kind: 'status' },
  ]);
  readonly canOnboard = canOnboard;

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadError.set(null);
    this.sdk.get<{ items: EinvoiceDevice[] }>('/api/v1/einvoice/devices').subscribe({
      next: page => this.devices.set(page.items),
      error: (e: ApiError) => this.loadError.set(this.lang.errorText(e)),
    });
  }

  open(): void {
    this.error.set(null);
    this.adding.set(true);
  }

  start(device: EinvoiceDevice): void {
    this.error.set(null);
    this.otp.set('');
    this.connecting.set(device);
  }

  edit(field: keyof NewEinvoiceDevice, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement).value;
    this.draft.update(d => ({ ...d, [field]: value }));
  }

  setOtp(event: Event): void {
    this.otp.set((event.target as HTMLInputElement).value.replace(/\D/g, ''));
  }

  create(): void {
    if (!this.ready() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<EinvoiceDevice>('/api/v1/einvoice/devices', { body: this.draft() }).subscribe({
      next: () => {
        this.busy.set(false);
        this.adding.set(false);
        this.draft.update(d => ({ ...d, name: '' }));
        this.load();
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  onboard(device: EinvoiceDevice): void {
    const otp = this.otp();
    if (!otp || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<EinvoiceDevice>(`/api/v1/einvoice/devices/${encodeURIComponent(device.id)}/onboard`, { body: { otp } }).subscribe({
      next: () => {
        this.busy.set(false);
        this.connecting.set(null);
        this.load();
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); this.load(); },
    });
  }
}
