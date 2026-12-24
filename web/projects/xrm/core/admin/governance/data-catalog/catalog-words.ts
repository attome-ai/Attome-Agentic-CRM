import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import { humanise } from '@attome/xrm/core/admin/data';
import { EntityNames, PERSON, RecordNames, actionWords } from '@attome/xrm/core/shipped-names';

import type { CatalogAsset } from './data-catalog.service';

/** The most letters of a description a list shows. */
const BRIEF = 140;

/** The field of `contact.email`. Pure. */
export function fieldOf(ref: string): string { return ref.slice(ref.indexOf('.') + 1); }

/** The page of one thing in the catalogue. */
export function assetLink(id: string | null): string | null { return id && `/xrm/admin/data/catalog?id=${id}`; }

/** How the things of the catalogue are written. */
@Injectable({ providedIn: 'root' })
export class CatalogWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`dataCatalog.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  name({ kind, ref, parent_ref, name_en, name_ar }: CatalogAsset): string {
    if (kind === 'agent_tool') return actionWords(ref);
    const own = this.arabic() ? name_ar : name_en;
    if (own) return own;
    if (kind === 'entity') return this.types.label(ref);
    return this.types.shipped(name_en ?? name_ar, parent_ref) || (parent_ref ? humanise(fieldOf(ref)) : this.say(`kind.${kind}`));
  }

  /** In the reader's language, else in the other one. */
  description({ description_en, description_ar }: CatalogAsset): string {
    return (this.arabic() ? description_ar || description_en : description_en || description_ar) ?? '';
  }
  brief(asset: CatalogAsset): string {
    const text = this.description(asset).replace(/\s+/g, ' ').trim();
    return text.length > BRIEF ? `${text.slice(0, BRIEF - 1).trimEnd()}…` : text;
  }

  people(ids: readonly string[]): string {
    return this.format.list(ids.map(id => this.names.record(PERSON, id) || this.lang.translate('names.record')));
  }

  /** Why the server refused; `conflict` names this page's words for "that is not possible any more". */
  fault(error: unknown, conflict: string): string {
    const { kind, code } = error as ApiError;
    if (code === 'version_conflict') return this.say('changedMeanwhile');
    return kind === 'conflict' && (!code || code === 'conflict') ? this.say(conflict) : this.lang.errorText(error as ApiError);
  }

  private arabic(): boolean { return this.lang.current() === 'ar'; }
}
