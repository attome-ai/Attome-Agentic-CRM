import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { definitionKind } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { DefinitionNames } from '../definition-names';
import { OpenablePages } from '../openable-pages';
import { NAMED, type Thing, readKey } from './lineage-rows';
import type { NodeName, UseKind } from './lineage.service';

/** How the lineage is written. */
@Injectable({ providedIn: 'root' })
export class LineageWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly definitions = inject(DefinitionNames);
  private readonly pages = inject(OpenablePages);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`lineage.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  /** Never a code: what has no name of its own is called after it, and a definition that is gone says so. */
  name = (node: NodeName): string => {
    const { kind, id, field } = readKey(node.key);
    if (field) return node.label && node.label !== field ? node.label : this.fields.of(id, field);
    if (kind === 'entity') return node.label && node.label !== id ? node.label : this.types.label(id);
    return this.definitions.name(node) || this.say('gone');
  };
  /** The same with what it belongs to: "Email (Contact)". */
  full(node: NodeName): string {
    const place = this.definitions.place(node);
    return place ? this.say('of', { name: this.name(node), place }) : this.name(node);
  }
  place(thing: Pick<Thing, 'part_of'>): string { return this.definitions.place(thing); }
  kind({ kind }: Pick<Thing, 'kind'>): string { return definitionKind(this.lang, kind); }
  /** Its page, for whoever may open it. */
  address(thing: Thing): string | null { return this.pages.only(this.definitions.address(thing)); }

  uses(kinds: readonly UseKind[]): string { return this.format.list(kinds.map(kind => this.say(`use.${kind}`))); }

  /** A few of them by name, and how many more. */
  some(names: readonly string[]): string {
    const more = names.length - NAMED;
    return more > 0 ? this.say('andMore', { list: this.format.list(names.slice(0, NAMED)), n: this.format.number(more) }) : this.format.list([...names]);
  }
  parts({ fields, whole }: { fields: readonly string[]; whole: boolean }): string {
    return fields.length ? this.some(fields) : whole ? this.say('whole') : '';
  }
}
