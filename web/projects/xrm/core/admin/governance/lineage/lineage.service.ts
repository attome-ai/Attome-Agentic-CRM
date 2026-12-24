import { Injectable, inject } from '@angular/core';
import { LangService, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

/** What a definition does with the data, or with the definition, that it uses. */
export type UseKind = 'reads' | 'writes' | 'derives' | 'triggers';
/** `down`: what uses something; `up`: where it comes from. */
export type Direction = 'down' | 'up';

/** The most steps the server follows. */
export const FARTHEST = 10;

export interface LineagePart { kind: string; ref: string; name: string }

/** One end of a link, and what it is called. */
export interface NodeName {
  /** `entity:<type>[.<field>]` for data, `<kind>:<id>` for a definition. */
  key: string;
  /** Empty when it is gone. */
  label: string;
  /** The record type of a field, a view or a form; the dashboard of a widget. */
  part_of: LineagePart | null;
}

export interface LineageNode extends NodeName {
  /** How many links away from the start. */
  depth: number;
  /** A field that holds something about people, or a definition that uses one. */
  personal: boolean;
}

/** `from` uses `to`. */
export interface LineageEdge { from: string; to: string; edge_kind: UseKind }

/** Everything a walk came to; what it began at has depth 0. */
export interface LineageGraph {
  nodes: LineageNode[];
  edges: LineageEdge[];
  /** How many more there are that this person may not see. */
  hidden: number;
  /** There is more than was read. */
  truncated: boolean;
}

export interface LineageChange extends LineageEdge {
  /** It began to use it, or it stopped. */
  added: boolean;
  at: string;
}
export interface LineageComparison { changes: LineageChange[]; nodes: NodeName[]; truncated: boolean }

export interface UnusedField { entity: string; attribute: string; entity_name: string; attribute_name: string }
export interface LineageCleanup {
  /** Links to something that is gone. */
  dangling: LineageEdge[];
  /** Definitions that, through others, use themselves. */
  cycles: string[][];
  unused_attributes: UnusedField[];
  nodes: NodeName[];
  truncated: boolean;
}

/** What a change does to a field, as the server names it. */
export type ImpactChange = 'delete' | 'retype' | 'rename' | 'other';
export interface ImpactBreaking { from_kind: string; from_ref: string; from_label: string; part_of: LineagePart | null }
export interface ImpactAffected extends ImpactBreaking {
  depth: number;
  /** It names the field itself, not only the record type. */
  attribute_level: boolean;
}
export interface ImpactReport { affected: ImpactAffected[]; breaking: ImpactBreaking[]; hidden: number }

/** What uses what, as it is recorded whenever a definition is published (docs/lineage.md). */
@Injectable({ providedIn: 'root' })
export class LineageService {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** Follows the links from `node`; `at` shows them as they were at that moment. */
  walk(node: string, direction: Direction, depth: number, at: string | null): Observable<LineageGraph> {
    const split = node.indexOf(':');
    const path = `/api/v1/lineage/${encodeURIComponent(node.slice(0, split))}/${encodeURIComponent(node.slice(split + 1))}`;
    return this.sdk.get<LineageGraph>(path, { query: { direction, depth, at, locale: this.locale() } });
  }

  compare(since: string, until: string): Observable<LineageComparison> {
    return this.sdk.get<LineageComparison>('/api/v1/lineage/compare', { query: { since, until, locale: this.locale() } });
  }

  cleanup(): Observable<LineageCleanup> {
    return this.sdk.get<LineageCleanup>('/api/v1/lineage/cleanup', { query: { locale: this.locale() } });
  }

  impact(entity: string, attribute: string | null, change: ImpactChange): Observable<ImpactReport> {
    return this.sdk.get<ImpactReport>('/api/v1/admin/lineage/impact', { query: { entity, attribute, change, locale: this.locale() } });
  }

  private locale(): string { return this.lang.intlLocale(); }
}
