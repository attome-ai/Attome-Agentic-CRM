import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output } from '@angular/core';
import { LangService, TranslatePipe, compareText } from '@attome/base';
import { type DataColumn, CellDirective, DataTableComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AdminService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { PrivilegeNames, recordRight } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import type { PrivilegeItem } from '../security-admin.service';
import type { Rights } from './levels';

interface OtherRight { code: string; name: string; on: boolean }

/** What a role or a permission set may do besides working with records: administration, issuing invoices, publishing. Each switch saves at once. */
@Component({
  selector: 'xrm-other-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <base-data-table testId="other-rights" rowKey="code" sort="name" [columns]="columns()" [rows]="rows()" [error]="error() ?? types.error()" (retry)="changed.emit()" [label]="'rights.other' | translate" [emptyHeading]="'rights.noOther' | translate">
      <ng-template [baseCell]="rows()" column="on" let-row>
        <input type="checkbox" role="switch" [attr.data-right]="row.code" [attr.aria-label]="row.name" [checked]="row.on" [disabled]="readonly() || work.busy()" (change)="turn(row, $any($event.target))" />
      </ng-template>
    </base-data-table>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class OtherRightsComponent {
  private readonly lang = inject(LangService);
  private readonly names = inject(PrivilegeNames);
  private readonly admin = inject(AdminService);

  readonly rights = input.required<Rights | null | undefined>();
  readonly catalog = input.required<readonly PrivilegeItem[] | null | undefined>();
  /** Codes that are not offered here. */
  readonly without = input<readonly string[]>([]);
  readonly error = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Gives or takes away one permission. */
  readonly save = input<((code: string, on: boolean) => Observable<unknown>) | null>(null);
  readonly changed = output();

  protected readonly work = pageWork(() => this.changed.emit());
  protected readonly types = answerTo(() => 1, () => this.admin.listEntities());
  protected readonly rows = computed<OtherRight[] | null>(() => {
    const [catalog, rights, without, types] = [this.catalog(), this.rights(), this.without(), this.types.value()];
    if (!catalog || !rights || !types) return null;
    const records = new Set(types.map(type => type.logicalname));
    return catalog.filter(({ key }) => !records.has(recordRight(key)?.type ?? '') && !without.includes(key))
      .map(({ key, name }) => ({ code: key, name: this.names.of(key, name), on: rights.granted.has(key) }))
      .sort((a, b) => compareText(a.name, b.name));
  });
  protected readonly columns = computed<DataColumn<OtherRight>[]>(() => {
    const say = (key: string) => this.lang.translate(`rights.${key}`);
    return [
      { key: 'name', label: say('right'), codeName: row => row.code },
      { key: 'on', label: say('allowed'), value: row => say(row.on ? 'like.yes' : 'no'), choose: say('everyRight') },
    ];
  });

  protected async turn(row: OtherRight, field: HTMLInputElement): Promise<void> {
    const on = field.checked;
    // It moves once the server agreed.
    field.checked = !on;
    const save = this.save();
    if (save) await this.work.run(save(row.code, on), this.lang.translate(on ? 'rights.given' : 'rights.taken', { name: row.name }));
  }
}
