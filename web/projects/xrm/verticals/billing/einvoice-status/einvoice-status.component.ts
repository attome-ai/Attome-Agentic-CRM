import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, SdkService, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';

/** One message in ZATCA's validation results. */
export interface ZatcaMessage {
  type?: string | null;
  code?: string | null;
  category?: string | null;
  message?: string | null;
  status?: string | null;
}

/** `attome_einvoice::document::DocumentState`. */
export interface EinvoiceDocument {
  id: string;
  invoice_id: string;
  profile: 'standard' | 'simplified' | string;
  status: 'pending' | 'cleared' | 'reported' | 'rejected' | 'failed' | string;
  icv: number;
  invoice_hash: string;
  qr: string;
  attempts: number;
  validation: {
    infoMessages?: ZatcaMessage[];
    warningMessages?: ZatcaMessage[];
    errorMessages?: ZatcaMessage[];
    status?: string | null;
  } | null;
  last_error: string | null;
}

/** ZATCA's errors then warnings, as one list to show. */
export function zatcaMessages(doc: EinvoiceDocument): ZatcaMessage[] {
  return [...(doc.validation?.errorMessages ?? []), ...(doc.validation?.warningMessages ?? [])];
}

/**
 * An invoice's e-invoice compliance (roadmap AG2-T4): cleared, reported,
 * waiting or rejected, with ZATCA's errors and warnings and when it was
 * last tried. Hidden for an invoice that has no e-invoice (the route answers
 * 404), so a deployment without e-invoicing never sees it. Its own entry
 * point so the invoice form loads it only when it opens.
 */
@Component({
  selector: 'xrm-einvoice-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusComponent, TranslatePipe],
  template: `
    @if (document(); as doc) {
      <section class="card" [attr.data-status]="doc.status">
        <div class="section-header">
          <h2>{{ 'einvoiceStatus.title' | translate }}</h2>
          <base-status [state]="doc.status" [label]="'einvoiceStatus.status.' + doc.status | translate" />
        </div>
        <p class="hint">{{ 'einvoiceStatus.profile.' + doc.profile | translate }} · {{ 'einvoiceStatus.counter' | translate: { icv: doc.icv } }}</p>
        @if (doc.status === 'pending' && doc.last_error) {
          <p class="hint" dir="auto">{{ 'einvoiceStatus.retrying' | translate: { attempts: doc.attempts } }} {{ doc.last_error }}</p>
        }
        @if (messages().length) {
          <ul>
            @for (m of messages(); track $index) {
              <li dir="auto" [attr.data-kind]="m.type"><code>{{ m.code }}</code> {{ m.message }}</li>
            }
          </ul>
        }
      </section>
    }
  `,
  styles: [`
    :host { display: contents; }
    p { margin: 0; }
    ul { margin: .5rem 0 0; padding-inline-start: 1.25rem; }
    li[data-kind='ERROR'] { color: var(--color-danger); }
  `],
})
export class EinvoiceStatusComponent {
  private readonly sdk = inject(SdkService);

  /** The invoice; empty for a new record. */
  readonly invoiceId = input<string | null>(null);

  readonly document = signal<EinvoiceDocument | null>(null);
  readonly messages = signal<ZatcaMessage[]>([]);

  constructor() {
    effect(() => {
      const id = this.invoiceId();
      untracked(() => this.load(id));
    });
  }

  load(id: string | null): void {
    if (!id) {
      this.document.set(null);
      return;
    }
    this.sdk.get<EinvoiceDocument>(`/api/v1/billing/invoices/${encodeURIComponent(id)}/einvoice`).subscribe({
      next: doc => {
        this.document.set(doc);
        this.messages.set(zatcaMessages(doc));
      },
      // No e-invoice (404) or no access: nothing to show.
      error: (_: ApiError) => this.document.set(null),
    });
  }
}
