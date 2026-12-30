import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe, compareText } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { DomainsService } from '../domains/domains.service';

/** What `GET /api/v1/admin/governance/coverage` found nobody takes care of. */
interface Coverage {
  domains_without_owner: { id: string; name: string }[];
  entities_without_domain: string[];
  personal_attributes_without_policy: { entity: string; attribute: string; classification: 'personal' | 'sensitive_special_category' }[];
  policies_without_enforcement: { id: string; domain_id: string; name: string }[];
  stewards_with_overdue_items: { user_id: string; overdue_items: number }[];
  /** Some of the lists go on. */
  truncated: boolean;
}

/** The gaps, the one that leaves the most open first. */
const GAPS = ['domains', 'types', 'personal', 'policies', 'stewards'] as const;
type Gap = (typeof GAPS)[number];
/** The most rows the server sends of each list. */
const MOST = 500;

/** One row of any of the lists. */
interface Row { key: string; name: string; link: string | null; note?: string; person?: string; domain?: string; count?: number }

/**
 * Where nobody looks after the data yet: five counts, and behind each what is
 * missing (docs/data-governance.md). Record types can be put into a domain here.
 */
@Component({
  selector: 'xrm-governance-coverage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, RecordNameComponent, RouterLink, RowActionsDirective, TranslatePipe, TypesPickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'governanceCoverage.title' | translate" [lead]="'governanceCoverage.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (coverage.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (coverage.value(); as found) {
        <div class="figures" role="group" [attr.aria-label]="'governanceCoverage.title' | translate">
          @for (one of figures(); track one.key) {
            <button type="button" class="figure" [attr.data-gap]="one.key" [attr.aria-pressed]="one.key === shown()" (click)="show(one.key)">
              <span class="figure-name">{{ 'governanceCoverage.gap.' + one.key | translate }}</span><span class="figure-value">{{ one.count }}</span></button>
          }
        </div>
        @if (found.truncated) { <p class="notice" data-truncated><i class="las la-info-circle" aria-hidden="true"></i>{{ 'governanceCoverage.truncated' | translate: { most: format.number(most) } }}</p> }
        <h2>{{ 'governanceCoverage.gap.' + shown() | translate }}</h2>
        <p class="muted">{{ 'governanceCoverage.why.' + shown() | translate }}</p>
        <base-data-table rowKey="key" sort="name" [testId]="'coverage-' + shown()" [columns]="columns()" [rows]="rows()" [label]="'governanceCoverage.gap.' + shown() | translate"
                         [emptyHeading]="'governanceCoverage.none' | translate" [emptyText]="'governanceCoverage.noneOf.' + shown() | translate">
          @if (shown() === 'stewards') { <ng-template [baseCell]="rows()" column="name" let-row><xrm-record-name avatar [id]="row.person" /></ng-template> }
          @if (shown() === 'types') {
            <ng-template [baseRowActions]="rows()" let-row>
              <button type="button" class="btn btn-sm" [attr.data-place]="row.key" (click)="begin(row.key)">{{ 'governanceCoverage.place' | translate }}</button>
            </ng-template>
          }
        </base-data-table>
      } @else { <base-message kind="loading" /> }

      <base-modal side testId="coverage-place" [open]="placing()" [heading]="'governanceCoverage.place' | translate" (closed)="placing.set(false)">
        @if (choices(); as domains) {
          @if (domains.length) {
            <form id="coverage-place" class="field-stack" (submit)="$event.preventDefault(); place()">
              <label class="field"><span>{{ 'governanceCoverage.placeIn' | translate }}</span>
                <select required data-place-in (change)="domain.set($any($event.target).value)">
                  <option value="" [selected]="!domain()"></option>
                  @for (one of domains; track one.id) { <option [value]="one.id" [selected]="one.id === domain()">{{ one.name }}</option> }
                </select></label>
              <div class="field"><label for="coverage-types">{{ 'governanceCoverage.placeTypes' | translate }}</label>
                <xrm-types-picker required inputId="coverage-types" testId="coverage-types" [(names)]="types" /></div>
              @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
            </form>
          } @else { <p>{{ 'governanceCoverage.noDomains' | translate }} <a routerLink="/xrm/admin/governance-domains">{{ 'governanceCoverage.firstDomain' | translate }}</a></p> }
        } @else if (domains.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
        @else { <base-message kind="loading" [rows]="3" /> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="placing.set(false)">{{ 'work.keep' | translate }}</button>
          @if (choices()?.length) { <button type="submit" form="coverage-place" class="btn btn-primary" data-place-save [disabled]="busy() || !types().length">{{ 'governanceCoverage.placeSave' | translate }}</button> }
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class GovernanceCoverageComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly typeNames = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly service = inject(DomainsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  /** The gap that is open, from the address. */
  readonly gap = input<string>();

  protected readonly most = MOST;
  private readonly turn = signal(0);
  protected readonly coverage = answerTo(() => this.turn() + 1, () => this.sdk.get<Coverage>('/api/v1/admin/governance/coverage'));
  /** Asked for where they are named: beside a policy, and to put a record type into one. */
  protected readonly domains = answerTo(() => (this.placing() || this.shown() === 'policies' ? this.turn() + 1 : null), () => this.service.list());
  protected readonly choices = computed(() => {
    const domains = this.domains.value();
    return domains && [...domains].sort((a, b) => compareText(a.name, b.name, this.lang.intlLocale()));
  });

  protected readonly placing = signal(false);
  protected readonly domain = signal('');
  protected readonly types = signal<readonly string[]>([]);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  private readonly lists = computed<Record<Gap, readonly Row[]> | null>(() => {
    const found = this.coverage.value();
    if (!found) return null;
    const domain = (id: string, tab: string) => `/xrm/admin/governance-domains?id=${id}&tab=${tab}`;
    return {
      domains: found.domains_without_owner.map(({ id, name }) => ({ key: id, name, link: domain(id, 'people') })),
      types: found.entities_without_domain.map(name => ({ key: name, name: this.typeNames.label(name), link: `/xrm/admin/data-model?type=${name}` })),
      personal: found.personal_attributes_without_policy.map(({ entity, attribute, classification }) => ({
        key: `${entity}.${attribute}`, name: this.fields.of(entity, attribute), note: this.typeNames.label(entity), link: null,
        ...(classification === 'sensitive_special_category' && { count: 1 }),
      })),
      policies: found.policies_without_enforcement.map(({ id, domain_id, name }) => ({ key: id, name, domain: domain_id, link: domain(domain_id, 'policies') })),
      stewards: found.stewards_with_overdue_items.map(({ user_id, overdue_items }) => ({ key: user_id, name: user_id, person: user_id, link: null, count: overdue_items })),
    };
  });

  /** The first gap that has something in it, unless the address names one. */
  protected readonly shown = computed<Gap>(() => GAPS.find(one => one === this.gap()) ?? GAPS.find(one => this.lists()?.[one].length) ?? 'domains');
  protected readonly rows = computed(() => this.lists()?.[this.shown()] ?? null);
  protected readonly figures = computed(() => GAPS.map(key => {
    const count = this.lists()?.[key].length ?? 0;
    return { key, count: `${this.format.number(count)}${count === MOST && this.coverage.value()?.truncated ? '+' : ''}` };
  }));

  protected readonly columns = computed<DataColumn<Row>[]>(() => {
    const say = (key: string) => this.lang.translate(`governanceCoverage.${key}`);
    const gap = this.shown();
    const name: DataColumn<Row> = { key: 'name', label: say(`column.${gap}`), link: row => row.link };
    switch (gap) {
      case 'personal': return [name, { key: 'note', label: say('column.types') }, { key: 'count', label: say('class'), value: row => say(row.count ? 'sensitive' : 'personal'), choose: say('everyClass') }];
      case 'stewards': return [{ ...name, sortable: false }, { key: 'count', label: say('overdue'), kind: 'number' }];
      case 'policies': return [name, { key: 'domain', label: say('column.domains'), value: row => this.domains.value()?.find(one => one.id === row.domain)?.name }];
      default: return [name];
    }
  });

  protected show(gap: Gap): void {
    this.done.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { gap }, queryParamsHandling: 'merge' });
  }

  protected begin(type: string): void {
    this.types.set([type]);
    this.failed.set(null);
    this.placing.set(true);
  }

  protected async place(): Promise<void> {
    const [id, types] = [this.domain(), this.types()];
    if (this.busy() || !id || !types.length) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.addTypes(id, types), { defaultValue: null });
      this.placing.set(false);
      this.done.set(this.lang.translate('governanceCoverage.placed', { domain: this.choices()?.find(one => one.id === id)?.name ?? '' }));
      this.reload();
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
}
