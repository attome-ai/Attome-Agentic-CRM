import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';

import { PrivilegeNames, USUAL, recordRight } from './privilege-names';
import { EntityNames } from './shipped-names';

interface May { key: string; about: string; may: string }

/** What a list of permissions lets somebody do: a line for each record type, and one for every other permission. */
@Component({
  selector: 'xrm-may-do',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    @if (everything()) { <p class="notice" data-tone="info" data-everything><i class="las la-info-circle" aria-hidden="true"></i>{{ everything() }}</p> }
    @else { <base-data-table testId="may-do" rowKey="key" sort="about" [columns]="columns()" [rows]="rows()" [label]="'userAccess.may' | translate" [emptyHeading]="none()" [emptyText]="noneText()" /> }
  `,
})
export class MayDoComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly privileges = inject(PrivilegeNames);
  private readonly types = inject(EntityNames);

  /** The permissions by their codes. */
  readonly codes = input.required<readonly string[]>();
  /** Said instead of them about somebody who may do everything. */
  readonly everything = input('');
  /** Said when there are none, and what can be done about it. */
  readonly none = input.required<string>();
  readonly noneText = input('');

  protected readonly rows = computed<May[]>(() => {
    const types = new Map<string, string[]>();
    const others: May[] = [];
    for (const code of this.codes()) {
      const right = recordRight(code);
      if (right) types.set(right.type, [...(types.get(right.type) ?? []), right.verb]);
      else others.push({ key: code, about: this.privileges.of(code), may: this.lang.translate('rights.like.yes') });
    }
    const records = [...types].map(([type, verbs]) => ({ key: type, about: this.types.label(type), may: this.format.list(USUAL.filter(verb => verbs.includes(verb)).map(verb => this.lang.translate(`rights.may.${verb}`))) }));
    return [...records, ...others].sort((a, b) => compareText(a.about, b.about));
  });
  protected readonly columns = computed<DataColumn<May>[]>(() => [
    { key: 'about', label: this.lang.translate('userAccess.about') },
    { key: 'may', label: this.lang.translate('userAccess.mayDo') },
  ]);
}
