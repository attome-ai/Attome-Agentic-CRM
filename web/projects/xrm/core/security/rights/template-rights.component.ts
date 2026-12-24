import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { EntityNames, PrivilegeNames, recordRight } from '@attome/xrm/core/shipped-names';

import { type Levels, OPERATIONS, RightsWords, openLevels, reachOf } from './levels';
import { ReachComponent } from './reach.component';

/** What a suggested role would allow, before it is installed. */
@Component({
  selector: 'xrm-template-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReachComponent, TranslatePipe],
  template: `
    @if (types().length) {
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>{{ 'rights.type' | translate }}</th>@for (one of shown; track one) { <th>{{ words.say('operation.' + one) }}</th> }</tr></thead>
        <tbody>@for (type of types(); track type.name) { <tr><th scope="row">{{ type.label }}</th>@for (one of shown; track one) { <td><xrm-reach [reach]="reach(type.name, one)" /></td> }</tr> }</tbody>
      </table></div>
    }
    @if (others().length) { <ul class="chip-list">@for (one of others(); track one) { <li class="chip">{{ one }}</li> }</ul> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class TemplateRightsComponent {
  private readonly names = inject(EntityNames);
  private readonly permissions = inject(PrivilegeNames);
  protected readonly words = inject(RightsWords);

  readonly privileges = input.required<readonly string[]>();
  /** `[record type, [see, change, delete]]`. */
  readonly levels = input.required<readonly (readonly unknown[])[]>();

  protected readonly shown = OPERATIONS.filter(one => one === 'see' || one === 'add' || one === 'change' || one === 'remove');
  private readonly rights = computed(() => ({
    granted: new Map(this.privileges().map(code => [code, { id: '', conditions: 0 }])), follows: false,
    levels: new Map(this.levels().map(([type, depth]): [string, Levels] => {
      const [read, write, remove] = depth as number[];
      return [String(type), { ...openLevels(), read_access_level: read, write_access_level: write, delete_access_level: remove }];
    })),
  }));
  protected readonly types = computed(() => [...new Set(this.privileges().flatMap(code => recordRight(code)?.type ?? []))].map(name => ({ name, label: this.names.label(name) })));
  protected readonly others = computed(() => this.privileges().filter(code => !recordRight(code)).map(code => this.permissions.of(code)));
  protected reach(type: string, operation: (typeof OPERATIONS)[number]) { return reachOf(this.rights(), type, operation); }
}
