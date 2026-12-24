import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { COMPARISONS, type Caller, type RightCondition, RightConditionsComponent } from '@attome/xrm/core/entity/list';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON } from '@attome/xrm/core/shipped-names';

import { SecurityAdminService } from '../security-admin.service';

/** Only the records one right of a role reaches. Each condition is kept at once. */
@Component({
  selector: 'xrm-grant-conditions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutcomeComponent, RightConditionsComponent],
  host: { class: 'field-stack' },
  template: `
    @if (kept.error(); as text) { <p class="notice" data-tone="danger" role="alert">{{ text }}</p> }
    <xrm-right-conditions [entity]="entity()" [conditions]="shown()" [callers]="callers()" [busy]="work.busy()" (added)="add($event)" (removed)="remove($event)" />
    <base-outcome [work]="work" />
  `,
})
export class GrantConditionsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);

  /** The record type the right is about. */
  readonly entity = input.required<string>();
  /** The id of the right a role was given. */
  readonly grant = input.required<string>();
  readonly changed = output();

  private readonly turn = signal(0);
  protected readonly kept = answerTo(() => ({ grant: this.grant(), turn: this.turn() }), ({ grant }) => this.service.listGrantConditions(grant));
  protected readonly work = pageWork(() => { this.turn.update(turn => turn + 1); this.changed.emit(); });
  protected readonly shown = computed<RightCondition[]>(() => (this.kept.value() ?? []).map(one => ({ field: one.field_logicalname, compare: COMPARISONS[one.operator] ?? 'is', value: one.value })));
  /** Whoever uses the right: themself, their teams, the accounts of their territories. */
  protected readonly callers = computed<Caller[]>(() => {
    const say = (who: string) => this.lang.translate(`rights.caller.${who}`);
    return [{ token: '@me', type: PERSON, label: say('me') }, { token: '@my_teams', type: 'team', label: say('myTeams') }, { token: '@my_territories', type: 'account', label: say('myTerritories') }];
  });

  protected async add({ field, compare, value }: RightCondition): Promise<void> {
    await this.work.run(this.service.createGrantCondition(this.grant(), { field_logicalname: field, operator: COMPARISONS.indexOf(compare), value }));
  }

  protected async remove(index: number): Promise<void> {
    const condition = this.kept.value()?.[index];
    if (condition) await this.work.run(this.service.deleteGrantCondition(this.grant(), condition.id));
  }
}
