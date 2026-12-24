import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { DomainWords } from './domain-words';
import { type DataDomain, type DomainPolicy, DomainsService } from './domains.service';
import { PolicyExceptionsComponent } from './policy-exceptions.component';
import { PolicyFormComponent } from './policy-form.component';

/** The policies of a data domain and what makes sure of each. */
@Component({
  selector: 'xrm-domain-policies',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, PolicyExceptionsComponent, PolicyFormComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (policies.value()?.length) {
      <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-policy (click)="open('new')">{{ 'governanceDomains.addPolicy' | translate }}</button></div>
    }
    <base-data-table testId="domain-policies" sort="name" [columns]="columns()" [rows]="policies.value()" [error]="policies.error()" (retry)="reload()"
                     [label]="'governanceDomains.tab.policies' | translate" [emptyHeading]="'governanceDomains.noPolicies' | translate" [emptyText]="'governanceDomains.noPoliciesText' | translate">
      <ng-template [baseCell]="policies.value()" column="name" let-row><button type="button" class="btn-link" dir="auto" [attr.data-open-policy]="row.id" (click)="open(row)">{{ words.policy(row) }}</button></ng-template>
      <ng-template [baseCell]="policies.value()" column="enforced" let-row>
        @if (row.enforcements.length) { <span dir="auto">{{ enforcedBy(row) }}</span> } @else { <base-status tone="warning" [label]="'governanceDomains.notEnforced' | translate" /> }
      </ng-template>
      <ng-template [baseRowActions]="policies.value()" let-row>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [testId]="'policy-more-' + row.id" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" data-change (click)="open(row)">{{ 'governanceDomains.change' | translate }}</button>
          <button type="button" role="menuitem" data-exceptions (click)="exceptionsOf.set(row)">{{ 'governanceDomains.exceptions' | translate }}</button>
          <button type="button" role="menuitem" class="danger" data-delete-policy (click)="remove(row)">{{ 'governanceDomains.deletePolicy' | translate }}</button>
        </base-menu>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-add-policy (click)="open('new')">{{ 'governanceDomains.addPolicy' | translate }}</button>
    </base-data-table>

    @if (form(); as what) { <xrm-policy-form [domain]="domain().id" [policy]="what === 'new' ? null : what" (saved)="saved()" (closed)="form.set(null)" /> }
    @if (exceptionsOf(); as policy) { <xrm-policy-exceptions [domain]="domain()" [policy]="policy" (changed)="changed.emit()" (closed)="exceptionsOf.set(null)" /> }
  `,
})
export class DomainPoliciesComponent {
  private readonly service = inject(DomainsService);
  private readonly dialogs = inject(DialogService);
  protected readonly words = inject(DomainWords);

  readonly domain = input.required<DataDomain>();
  readonly changed = output();

  private readonly turn = signal(0);
  protected readonly policies = answerTo(() => `${this.domain().id} ${this.turn()}`, () => this.service.policies(this.domain().id));
  protected readonly form = signal<DomainPolicy | 'new' | null>(null);
  protected readonly exceptionsOf = signal<DomainPolicy | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<DomainPolicy>[]>(() => [
    { key: 'name', label: this.words.say('name'), value: row => this.words.policy(row) },
    { key: 'enforced', label: this.words.say('enforced'), value: row => (row.enforcements.length ? this.enforcedBy(row) : this.words.say('notEnforced')) },
    { key: 'version', label: this.words.say('version'), kind: 'number', wideOnly: true },
  ]);

  protected enforcedBy(policy: DomainPolicy): string {
    return policy.enforcements.map(one => this.words.say('enforcedBy', { kind: this.words.say(`kind.${one.kind}`), what: this.words.target(one.target_ref) })).join('; ');
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected open(what: DomainPolicy | 'new'): void {
    this.done.set(null);
    this.failed.set(null);
    this.form.set(what);
  }

  protected saved(): void {
    this.form.set(null);
    this.after('saved');
  }

  protected async remove(policy: DomainPolicy): Promise<void> {
    this.done.set(null);
    this.failed.set(null);
    if (!await this.dialogs.confirm({
      title: this.words.say('deleteAsk', { name: this.words.policy(policy) }), message: this.words.say('deletePolicyText'), confirmText: this.words.say('deletePolicy'), variant: 'danger',
    })) return;
    try {
      await firstValueFrom(this.service.removePolicy(policy), { defaultValue: undefined });
      this.after('policyDeleted');
    } catch (error) {
      this.failed.set(this.words.fault(error, 'hasExceptions'));
    }
  }

  private after(words: string): void {
    this.done.set(this.words.say(words));
    this.reload();
    this.changed.emit();
  }
}
