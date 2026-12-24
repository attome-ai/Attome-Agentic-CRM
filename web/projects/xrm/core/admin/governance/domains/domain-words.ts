import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat, compareText } from '@attome/base';
import { isApiName } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import type { DataDomain, DomainPolicy } from './domains.service';

/** A domain in the tree, and how many others it sits under. */
export interface DomainRow extends DataDomain { depth: number }

/**
 * The domains with their parts under them, each level by name. One whose
 * parent is not in the list, or that leads back to itself, stands alone. Pure.
 */
export function domainTree(domains: readonly DataDomain[], locale = 'en'): DomainRow[] {
  const byName = [...domains].sort((a, b) => compareText(a.name, b.name, locale));
  const ids = new Set(domains.map(one => one.id));
  const rows: DomainRow[] = [];
  const seen = new Set<string>();
  const place = (domain: DataDomain, depth: number): void => {
    if (seen.has(domain.id)) return;
    seen.add(domain.id);
    rows.push({ ...domain, depth });
    for (const part of byName) if (part.parent_ref === domain.id) place(part, depth + 1);
  };
  for (const one of byName) if (!one.parent_ref || !ids.has(one.parent_ref)) place(one, 0);
  for (const one of byName) place(one, 0);
  return rows;
}

/** The domain itself and everything under it: none of them can become its parent. Pure. */
export function withParts(domain: DataDomain, domains: readonly DataDomain[]): Set<string> {
  const found = new Set([domain.id]);
  for (let before = 0; before !== found.size;) {
    before = found.size;
    for (const one of domains) if (one.parent_ref && found.has(one.parent_ref)) found.add(one.id);
  }
  return found;
}

/** What an enforcement or an exception names, as a record type and one of its fields: `contact.email`. Pure. */
export function targetParts(ref: string): { type: string; field: string } {
  const [type, field = '', more] = ref.split('.');
  return more === undefined && isApiName(type) && (!field || isApiName(field)) ? { type, field } : { type: ref, field: '' };
}

/** How a domain, its people and its policies are written. */
@Injectable({ providedIn: 'root' })
export class DomainWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`governanceDomains.${key}`, params); }

  person(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.record'); }
  people(ids: readonly string[]): string { return this.format.list(ids.map(id => this.person(id))); }

  policy(policy: Pick<DomainPolicy, 'name_en' | 'name_ar'>): string {
    return (this.lang.current() === 'ar' && policy.name_ar) || policy.name_en;
  }

  /** A record type or a field by its name; anything else a policy names as it was written. */
  target(ref: string): string {
    const { type, field } = targetParts(ref);
    const known = isApiName(type) ? this.types.of(type) : null;
    if (!known) return ref;
    return field ? this.say('fieldOf', { field: this.fields.of(type, field), type: known.label }) : known.label;
  }

  /** Why the server refused; `conflict` names this page's words for "that is not possible as things stand". */
  fault(error: unknown, conflict: string, params?: Record<string, string | number>): string {
    const { kind, code } = error as ApiError;
    return kind === 'conflict' && (!code || code === 'conflict') ? this.say(conflict, params) : this.lang.errorText(error as ApiError);
  }
}
