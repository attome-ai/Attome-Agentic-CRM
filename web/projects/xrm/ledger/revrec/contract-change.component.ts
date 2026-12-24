import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { type ApiComponents, LangService, LocalFormat, MoneyPipe, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, PageHeaderComponent, StatusComponent, type Tone, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { QueryService, answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';

type ContractChange = ApiComponents['schemas']['ChangePreview'];
type Row = Record<string, unknown>;
/** What one thing the customer bought comes to, month by month, before the change and after it. */
interface Part { id: string; product: string | null; kind: string | null; months: Month[]; before: number; after: number }
interface Month { name: string; before: number; after: number }

const CHANGES = '/api/v1/ledger/revrec/changes';
const TONES: Record<string, Tone> = { previewed: 'warning', applied: 'good', discarded: 'neutral' };

/**
 * F11-T13: what a change to a contract does to the income planned for each
 * open month, for whoever decides on it. It is the page of a contract change
 * (`/xrm/entity/contract_change/form?id=`); the server works the amounts out.
 */
@Component({
  selector: 'xrm-contract-change',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MoneyPipe, OutcomeComponent, PageHeaderComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack" data-testid="contract-change">
      <base-page-header [heading]="heading()" [crumb]="'revrecChange.all' | translate" crumbLink="/xrm/entity/contract_change/list">
        @if (change(); as one) { <base-status titleNote [state]="one.status" [label]="'revrecChange.states.' + one.status | translate" [tone]="tones[one.status]" /> }
        @if (mayDecide()) {
          <button type="button" class="btn" data-testid="discard" [disabled]="work.busy()" (click)="discard()">{{ 'revrecChange.discard' | translate }}</button>
          <button type="button" class="btn btn-primary" data-testid="apply" [disabled]="work.busy()" (click)="apply()">{{ 'revrecChange.apply' | translate }}</button>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (!id()) { <base-message kind="empty" icon="las la-exchange-alt" [heading]="'revrecChange.byHand' | translate" [text]="'revrecChange.byHandText' | translate" /> }
      @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (change(); as one) {
        <section class="card">
          <dl class="facts">
            <dt>{{ 'revrecChange.treatment' | translate }}</dt>
            <dd>{{ 'revrecChange.treatments.' + one.treatment | translate }} @if (one.overridden) { <span class="chip">{{ 'revrecChange.overridden' | translate }}</span> }
              <p class="hint">{{ 'revrecChange.why.' + one.treatment | translate }}</p></dd>
            @if (customer(); as id) { <dt>{{ 'revrecChange.customer' | translate }}</dt><dd><xrm-record-name entity="account" [id]="id" link /></dd> }
            <dt>{{ 'revrecChange.contract' | translate }}</dt>
            <dd><a class="cell-link" routerLink="/xrm/entity/revenue_contract/form" [queryParams]="{ id: one.contract_id }">{{ 'revrecChange.openContract' | translate }}</a></dd>
          </dl>
        </section>
        @for (part of parts(); track part.id) {
          <section class="card" data-testid="obligation">
            <div class="section-header"><h2>
              @if (part.product) { <xrm-record-name entity="product" [id]="part.product" /> } @else { {{ 'revrecChange.part' | translate: { n: $index + 1 } }} }
              @if (part.kind) { <span class="chip" dir="auto">{{ part.kind }}</span> }
            </h2></div>
            <div class="card-table">
              <table class="keeps-first">
                <thead><tr>
                  <th scope="col">{{ 'revrecChange.month' | translate }}</th><th scope="col" class="num">{{ 'revrecChange.before' | translate }}</th>
                  <th scope="col" class="num">{{ 'revrecChange.after' | translate }}</th><th scope="col" class="num">{{ 'revrecChange.difference' | translate }}</th>
                </tr></thead>
                <tbody>
                  @for (month of part.months; track $index) {
                    <tr data-testid="period-row"><th scope="row">{{ month.name }}</th>
                      <td class="num">{{ month.before | money: currency() : true }}</td><td class="num">{{ month.after | money: currency() : true }}</td><td class="num" data-testid="difference">{{ difference(month) }}</td></tr>
                  }
                </tbody>
                <tfoot><tr><th scope="row">{{ 'revrecChange.total' | translate }}</th>
                  <td class="num">{{ part.before | money: currency() : true }}</td><td class="num">{{ part.after | money: currency() : true }}</td><td class="num">{{ difference(part) }}</td></tr></tfoot>
              </table>
            </div>
          </section>
        }
      } @else { <base-message kind="loading" [rows]="6" /> }
    </section>
  `,
})
export class ContractChangeComponent {
  private readonly sdk = inject(SdkService);
  private readonly queries = inject(QueryService);
  private readonly names = inject(RecordNames);
  private readonly access = inject(AccessService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly id = input<string>();

  protected readonly tones = TONES;
  protected readonly turn = signal(0);
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  protected readonly found = answerTo(
    () => { const id = this.id(); return id ? { id, turn: this.turn() } : null; },
    ({ id }) => this.sdk.get<ContractChange>(`${CHANGES}/${id}`).pipe(switchMap(change => forkJoin({
      change: of(change), contract: this.records('revenue_contract', [change.contract_id]), parts: this.records('performance_obligation', change.obligations.map(one => one.obligation_id)),
    }))),
  );
  protected readonly change = computed(() => this.found.value()?.change);
  protected readonly customer = computed(() => this.contract('customer_account_ref'));
  protected readonly currency = computed(() => this.contract('currency'));
  protected readonly heading = computed(() => {
    const change = this.change();
    if (!change) return this.lang.translate('revrecChange.title');
    const kind = this.lang.translate(`revrecChange.kinds.${change.change_kind}`);
    const customer = this.names.record('account', this.customer());
    return customer ? this.lang.translate('revrecChange.titleOf', { kind, customer }) : kind;
  });

  private readonly known = toSignal(this.access.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayDecide = computed(() => this.change()?.status === 'previewed' && this.known() && this.access.hasPrivilege('revenue_contract.update'));

  protected readonly parts = computed<Part[]>(() => {
    const now = this.found.value();
    return (now?.change.obligations ?? []).map(one => {
      const record = now?.parts.find(row => row['id'] === one.obligation_id);
      const recognised = Number(one.recognised);
      return {
        id: one.obligation_id, product: text(record?.['product_ref']), before: Number(one.old_total), after: Number(one.new_total),
        // An order's line that was not split has a kind that says nothing.
        kind: record?.['kind'] === 'line' ? null : text(record?.['kind']),
        months: [
          ...(recognised ? [{ name: this.lang.translate('revrecChange.recognised'), before: recognised, after: recognised }] : []),
          ...one.lines.map(line => ({ name: /^\d{4}-\d{2}$/.test(line.fiscal_period) ? this.format.month(`${line.fiscal_period}-01`) : line.fiscal_period, before: Number(line.from), after: Number(line.to) })),
        ],
      };
    });
  });

  protected difference({ before, after }: { before: number; after: number }): string {
    const by = Math.round((after - before) * 100) / 100;
    return by ? `${by > 0 ? '+' : ''}${this.format.money(by, this.currency(), true)}` : '\u2014';
  }

  private contract(field: string): string | null { return text(this.found.value()?.contract[0]?.[field]); }

  /** Records that only add names: without them the amounts still stand. */
  private records(entity: string, ids: readonly string[]): Observable<Row[]> {
    if (!ids.length) return of([]);
    return this.queries.execute({ entity, filters: [{ field: 'id', op: 'in', value: [...ids] }], page_size: ids.length })
      .pipe(map(answer => answer.data.records as Row[]), catchError(() => of([])));
  }

  protected apply(): void {
    const said = ({ lines }: { lines: number }) => this.lang.translate('revrecChange.applied', { count: lines, n: this.format.number(lines) });
    void this.work.run(this.sdk.post<{ lines: number }>(`${CHANGES}/${this.id()}/apply`, { body: {} }), said, this.lang.translate('revrecChange.moved'));
  }

  protected async discard(): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.lang.translate('revrecChange.discardTitle'), message: this.lang.translate('revrecChange.discardText'), confirmText: this.lang.translate('revrecChange.discard') });
    if (sure) await this.work.run(this.sdk.post(`${CHANGES}/${this.id()}/discard`, { body: {} }), this.lang.translate('revrecChange.discarded'), this.lang.translate('revrecChange.moved'));
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
