import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { LangService, LocalFormat, SdkService, TranslatePipe, compareText } from '@attome/base';
import { type ComboOption, MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { QueryService, answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

/** The statuses a whitespace cell takes (sales pack 0005). */
export const WHITESPACE_STATUSES = ['owned', 'in_progress', 'opportunity', 'not_a_fit', 'competitor'] as const;
export type WhitespaceStatus = (typeof WHITESPACE_STATUSES)[number];

/** One `account_whitespace` row. */
export interface WhitespaceCell {
  id: string;
  product_ref: string;
  department: string;
  status: string;
  estimated_value: number | null;
  row_version: number;
}

/** The grid: products down, departments across, a cell where one is recorded. */
export interface WhitespaceGrid {
  products: string[];
  departments: string[];
  cells: Map<string, WhitespaceCell>;
  /** The estimated value of every cell still an opportunity. */
  open_value: number;
}

const TONES: Readonly<Record<string, string>> = { owned: 'good', in_progress: 'info', opportunity: 'accent', competitor: 'danger' };

/** The most choices of a plan that are read: 50 products in 20 departments. */
const MOST = 1000;

export function cellKey(product: string, department: string): string {
  return `${product}|${department}`;
}

/** Rows as a grid: the products and departments they name. Pure. */
export function pivot(rows: readonly WhitespaceCell[]): WhitespaceGrid {
  const cells = new Map<string, WhitespaceCell>();
  const products = new Set<string>();
  const departments = new Set<string>();
  let openValue = 0;
  for (const row of rows) {
    const department = row.department.trim();
    if (!row.product_ref || !department) continue;
    products.add(row.product_ref);
    departments.add(department);
    cells.set(cellKey(row.product_ref, department), { ...row, department });
    if (row.status === 'opportunity') openValue += row.estimated_value ?? 0;
  }
  return { products: [...products], departments: [...departments], cells, open_value: openValue };
}

/**
 * D27-T2: where each product stands in each department of an account (the
 * account plan's Whitespace tab): products down, departments across. Products
 * and departments are added above the table, and a choice in a cell is saved
 * at once.
 */
@Component({
  selector: 'xrm-whitespace-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (found.error(); as text) {
      <base-message kind="error" [text]="text" (retry)="again()" />
    } @else if (!found.value()) {
      <base-message kind="loading" [rows]="3" />
    } @else {
      <base-outcome [work]="work" />
      @if (mayChange()) {
        <div class="filter-bar">
          <!-- A fresh box after every product that was added. -->
          @for (turn of [products().length]; track turn) {
            <xrm-record-picker entity="product" testId="ws-add-product" [label]="'xrm.sales.whitespace.addProduct' | translate" [placeholder]="'xrm.sales.whitespace.addProduct' | translate" (chosen)="addProduct($event)" />
          }
          <form class="with-buttons" (submit)="$event.preventDefault(); addDepartment(name)">
            <input #name type="text" maxlength="200" dir="auto" data-testid="ws-add-department" [attr.aria-label]="'xrm.sales.whitespace.addDepartment' | translate" [placeholder]="'xrm.sales.whitespace.addDepartment' | translate" />
            <button type="submit" class="btn">{{ 'xrm.sales.whitespace.add' | translate }}</button>
          </form>
        </div>
      }
      @if (products().length && departments().length) {
        <div class="table-wrap">
          <table class="data-table keeps-first" data-testid="whitespace">
            <thead>
              <tr>
                <th scope="col">{{ 'xrm.sales.whitespace.product' | translate }}</th>
                @for (one of departments(); track one) { <th scope="col" dir="auto">{{ one }}</th> }
              </tr>
            </thead>
            <tbody>
              @for (product of products(); track product.id) {
                <tr [attr.data-product]="product.id">
                  <th scope="row" dir="auto">{{ product.name }}</th>
                  @for (department of departments(); track department) {
                    @let now = grid().cells.get(key(product.id, department));
                    <td [attr.data-tone]="tone(now?.status)" [attr.data-status]="now?.status ?? 'none'">
                      <select [disabled]="!mayChange() || work.busy()" [attr.aria-label]="'xrm.sales.whitespace.cell' | translate: { product: product.name, department: department }" (change)="choose(product.id, department, $any($event.target).value)">
                        @if (!now) { <option value="" selected>{{ 'xrm.sales.whitespace.unset' | translate }}</option> }
                        @for (one of statuses; track one) { <option [value]="one" [selected]="one === now?.status">{{ 'xrm.sales.whitespace.status.' + one | translate }}</option> }
                      </select>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (grid().open_value) { <p class="muted" data-open-value>{{ 'xrm.sales.whitespace.openValue' | translate: { value: format.money(grid().open_value) } }}</p> }
      } @else {
        <base-message kind="empty" icon="las la-table" [heading]="'xrm.sales.whitespace.empty' | translate" [text]="missing() | translate" />
      }
    }
  `,
})
export class WhitespaceGridComponent {
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly rights = inject(AccessService);
  protected readonly format = inject(LocalFormat);

  readonly entityName = input('account_plan');
  readonly recordId = input<string | null>(null);

  protected readonly statuses = WHITESPACE_STATUSES;
  protected readonly key = cellKey;
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => { const id = this.recordId(); return id ? { id, turn: this.turn() } : null; }, ({ id }) => this.query.execute({
    entity: 'account_whitespace', page_size: MOST, filters: [{ field: 'account_plan_ref', op: 'eq', value: id }],
  }).pipe(map(answer => answer.data.records.map((row): WhitespaceCell => ({
    id: String(row['id'] ?? ''), product_ref: String(row['product_ref'] ?? ''), department: String(row['department'] ?? ''), status: String(row['status'] ?? ''),
    estimated_value: row['estimated_value'] === null || row['estimated_value'] === undefined ? null : Number(row['estimated_value']), row_version: Number(row['row_version'] ?? 0),
  })))));
  protected readonly grid = computed(() => pivot(this.found.value() ?? []));
  protected readonly work = pageWork(() => this.again());

  /** What was added here and has no choice yet. */
  private readonly newProducts = signal<readonly string[]>([]);
  private readonly newDepartments = signal<readonly string[]>([]);
  protected readonly products = computed(() => [...new Set([...this.grid().products, ...this.newProducts()])]
    .map(id => ({ id, name: this.names.record('product', id) || '…' })).sort((a, b) => compareText(a.name, b.name, this.lang.intlLocale())));
  protected readonly departments = computed(() => [...new Set([...this.grid().departments, ...this.newDepartments()])].sort((a, b) => compareText(a, b, this.lang.intlLocale())));
  protected readonly missing = computed(() => `xrm.sales.whitespace.${this.products().length ? 'needDepartment' : this.departments().length ? 'needProduct' : 'needBoth'}`);

  private readonly settled = toSignal(this.rights.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayChange = computed(() => this.settled() && this.rights.hasPrivilege('account_whitespace.update'));

  protected again(): void { this.turn.update(turn => turn + 1); }
  protected tone(status: string | undefined): string | null { return TONES[status ?? ''] ?? null; }

  protected addProduct(option: ComboOption | null): void { if (option) this.newProducts.update(all => [...all, option.value]); }
  protected addDepartment(box: HTMLInputElement): void {
    const name = box.value.trim();
    if (name) this.newDepartments.update(all => [...all, name]);
    box.value = '';
  }

  /** Saves where a product stands in a department: a new entry, or the one there is. */
  protected choose(product: string, department: string, status: string): void {
    const plan = this.recordId();
    if (!plan || !status) return;
    const now = this.grid().cells.get(cellKey(product, department));
    void this.work.run<unknown>(now
      ? this.sdk.patch(`/api/v1/account_whitespace/${encodeURIComponent(now.id)}`, { body: { status }, ifMatch: now.row_version })
      : this.sdk.post('/api/v1/account_whitespace', { body: { account_plan_ref: plan, product_ref: product, department, status } }));
  }
}
