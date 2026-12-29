import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import {
  EngineFormBase, FormSectionComponent, RecordFactsComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { FieldValueComponent } from '@attome/xrm/core/entity/fields';
import { PlanSectionComponent } from '@attome/xrm/core/entity/plan-form';
import type { PlanRelated } from '@attome/xrm/core/entity/plan-form';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { map } from 'rxjs';

type EinvoiceStatusModule = typeof import('@attome/xrm/verticals/billing/einvoice-status');
type AiModule = typeof import('@attome/xrm/ai');

const LINES: PlanRelated = {
  entity: 'invoice_line', via: 'invoice_ref',
  fields: ['product_ref', 'description', 'quantity', 'unit_price', 'discount', 'vat_category', 'line_total'],
  totals: ['net_total', 'vat_total', 'grand_total'],
};

/** Some of an invoice's fields, under one name (a catalog key). */
interface Part {
  heading: string;
  names: readonly string[];
  columns?: 4;
  folded?: boolean;
}

/**
 * An invoice. With the billing app it is made of its lines: a draft asks for
 * the customer, the terms and what is sold, and issuing gives it its number
 * and its dates. Read, the lines have the page and the rest stands beside
 * them. Without that app it is one amount, filled in by hand.
 */
@Component({
  selector: 'xrm-invoice-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FieldValueComponent, FormSectionComponent, NgComponentOutlet, PlanSectionComponent, ReactiveFormsModule, RecordFactsComponent, TranslatePipe,
    XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './invoice-form.component.html',
})
export class InvoiceFormComponent extends EngineFormBase {
  private readonly rights = inject(AccessService);
  private readonly format = inject(LocalFormat);

  /** The e-invoice compliance panel (AG2-T4), loaded on its own; it hides
   *  itself when the invoice has no e-invoice. */
  protected readonly einvoicePanel = signal<EinvoiceStatusModule | null>(null);
  /** What the customer promised to pay and which reminders went out,
   *  loaded on its own; it shows nothing while there is neither. */
  protected readonly collectionsPanel = signal<AiModule | null>(null);

  /** The billing app is there: the amounts come from the lines. */
  protected readonly billed = computed(() => this.fieldsIn(['grand_total']).length > 0);
  protected readonly draft = computed(() => (this.savedValues()['status'] ?? 'draft') === 'draft');
  /** What it is, when it is something else than an invoice. */
  protected readonly otherKind = computed(() => {
    const kind = this.savedValues()['kind'];
    return kind && kind !== 'invoice' ? this.fieldsIn(['kind']).at(0) ?? null : null;
  });
  /** Over the lines: which invoice it corrects, whose it is and by when. */
  protected readonly over = computed<Part[]>(() => {
    const corrections = { heading: 'invoiceForm.corrections', names: ['original_invoice_ref', 'reason'] };
    const dates = this.draft() ? ['supply_date', 'payment_terms_days'] : ['issued_date', 'due_date'];
    return [
      ...(corrections.names.some(name => !isEmptyFieldValue(this.savedValues()[name])) ? [corrections] : []),
      { heading: 'invoiceForm.customerDates', names: ['account_ref', ...dates, 'currency'], columns: 4 },
    ];
  });
  /** Under them: what was paid, the document, and what is seldom asked for. */
  protected readonly under = computed<Part[]>(() => this.draft()
    ? [{
      heading: 'xrmForm.moreDetails', folded: true,
      names: ['billing_address', 'buyer_vat_number', 'contact_ref', 'project_ref', 'cost_center_ref', 'language', 'kind', 'series_key', 'fx_rate'],
    }]
    : [
      { heading: 'invoiceForm.payment', names: ['payment_status', 'open_total', 'paid_total', 'written_off_total'], columns: 4 },
      { heading: 'invoiceForm.document', names: ['document', 'einvoice_status'] },
      {
        heading: 'xrmForm.moreDetails', folded: true,
        names: [
          'billing_address', 'buyer_vat_number', 'contact_ref', 'project_ref', 'cost_center_ref', 'supply_date', 'payment_terms_days', 'language',
          'series_key', 'fx_rate', 'external_system_id',
        ],
      },
    ]);
  /** The same beside the lines, while it is read. */
  protected readonly beside = computed(() => this.billed() && this.atRest()
    ? [...this.over(), ...this.under()].map(part => ({ ...part, fields: this.fieldsIn(part.names) }))
    : []);

  private readonly rightsKnown = toSignal(this.rights.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly lines = computed<PlanRelated[]>(() => [{
    ...LINES, editable: this.rightsKnown() && ['create', 'update'].every(what => this.rights.hasPrivilege(`invoice_line.${what}`)),
  }]);

  /** When it would have to be paid, issued today. */
  protected readonly hints = computed((): Record<string, string> => {
    if (!this.draft()) return {};
    const days = Math.max(0, Number(this.recordValue()['payment_terms_days'] ?? 0) || 0);
    const due = new Date();
    due.setDate(due.getDate() + days);
    return { payment_terms_days: days ? this.lang.translate('invoiceForm.dueOn', { day: this.format.day(due) }) : this.lang.translate('invoiceForm.dueAtOnce') };
  });

  constructor() {
    super();
    import('@attome/xrm/verticals/billing/einvoice-status').then(
      m => this.einvoicePanel.set(m),
      () => this.einvoicePanel.set(null),
    );
    import('@attome/xrm/ai').then(
      m => this.collectionsPanel.set(m),
      () => this.collectionsPanel.set(null),
    );
  }

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
