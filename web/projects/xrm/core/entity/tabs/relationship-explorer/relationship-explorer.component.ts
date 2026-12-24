import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import type { ApiComponents } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { RelationshipSchema } from '@attome/xrm';
import { EntityService, FieldNamePipe } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { AnyRecordPickerComponent, RecordRef } from '@attome/xrm/core/entity/pickers';
import { EntityNames, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { RelatedLinksComponent } from './related-links.component';

/** `POST /api/v1/graph/traverse`'s wire shapes, straight from the generated
 * contract — M38 Phase 1's bounded, permission-per-hop traversal. */
export type TraverseRequest = ApiComponents['schemas']['TraverseRequest'];
export type TraverseResponse = ApiComponents['schemas']['TraverseResponse'];
export type GraphEdge = ApiComponents['schemas']['GraphEdge'];

/** A7-T5: `POST /api/v1/graph/paths`'s answer. */
export interface PathsResponse {
  paths: GraphEdge[][];
  truncated: boolean;
}

/** One record of the drawing's ring round this one. */
export interface RingNode extends RecordRef {
  key: string;
  x: number;
  y: number;
}

/** One record connected to this one, and the fields that connect them. */
export interface Connected {
  id: string;
  /** Each field with the record type it is on. */
  through: { entity: string; field: string }[];
}

/** The connected records of one type. */
export interface ConnectedGroup {
  entity: string;
  records: Connected[];
}

/** `"lookup:owner_id"`: where a connection comes from, and the field or relationship it is. */
function edgeParts(type: string): { source: string; name: string } {
  const at = type.indexOf(':');
  return at === -1 ? { source: '', name: type } : { source: type.slice(0, at), name: type.slice(at + 1) };
}

/** The records directly connected to `start`, by type; the relationships in `apart` are shown by themselves. Pure. */
export function connectedTo(edges: readonly GraphEdge[], start: RecordRef, apart: ReadonlySet<string> = new Set()): ConnectedGroup[] {
  const groups = new Map<string, Map<string, Connected>>();
  for (const edge of edges) {
    const { source, name } = edgeParts(edge.edge_type);
    if (source === 'relationship' && apart.has(name)) continue;
    const from = edge.from_entity === start.entity && edge.from_id === start.id;
    const to = edge.to_entity === start.entity && edge.to_id === start.id;
    if (from === to) continue;
    const other = from ? { entity: edge.to_entity, id: edge.to_id } : { entity: edge.from_entity, id: edge.from_id };
    const group = groups.get(other.entity) ?? new Map<string, Connected>();
    const record = group.get(other.id) ?? { id: other.id, through: [] };
    record.through.push({ entity: edge.from_entity, field: name });
    group.set(other.id, record);
    groups.set(other.entity, group);
  }
  return [...groups].map(([entity, records]) => ({ entity, records: [...records.values()] }));
}

/** `n` points evenly round a circle of `radius` at (`cx`, `cy`), the first at the top. Pure. */
export function ringLayout(n: number, radius: number, cx: number, cy: number): { x: number; y: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(n, 1);
    return { x: Math.round(cx + radius * Math.cos(angle)), y: Math.round(cy + radius * Math.sin(angle)) };
  });
}

/** One record of a path, and the field that leads on to the next one. */
export interface PathStep extends RecordRef {
  via: { entity: string; field: string } | null;
}

/** A path as the records it passes and the field it crosses each time, from `start`. Pure. */
export function pathSteps(path: readonly GraphEdge[], start: RecordRef): PathStep[] {
  const steps: PathStep[] = [{ ...start, via: null }];
  for (const edge of path) {
    const here = steps[steps.length - 1];
    const forward = edge.from_entity === here.entity && edge.from_id === here.id;
    here.via = { entity: edge.from_entity, field: edgeParts(edge.edge_type).name };
    steps.push(forward ? { entity: edge.to_entity, id: edge.to_id, via: null } : { entity: edge.from_entity, id: edge.from_id, via: null });
  }
  return steps;
}

/** The most records the drawing shows round this one. */
export const RING_MAX = 12;
/** The most connections one look brings. */
const LIMIT = 200;

/**
 * What a record is connected to: its many-to-many links, which are changed
 * here, and every record that points to it or that it points to, by type. The
 * same as a drawing, and how it is connected to another record.
 *
 * Nothing here decides what may be seen: the server leaves out every record
 * this person may not read (`attome_search::graph`).
 */
@Component({
  selector: 'xrm-relationship-explorer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnyRecordPickerComponent, FieldNamePipe, MessageComponent, RecordNameComponent, RelatedLinksComponent, RouterLink, TranslatePipe],
  styleUrl: './relationship-explorer.component.css',
  templateUrl: './relationship-explorer.component.html',
})
export class RelationshipExplorerComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly names = inject(RecordNames);
  protected readonly types = inject(EntityNames);
  protected readonly format = inject(LocalFormat);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  /** The drawing's square and its middle. */
  protected readonly size = 420;
  protected readonly center = 210;

  readonly view = signal<'list' | 'drawing'>('list');
  readonly found = signal<TraverseResponse | null>(null);
  readonly error = signal('');
  readonly relationships = signal<readonly RelationshipSchema[]>([]);
  protected readonly editable = signal(false);

  readonly target = signal<RecordRef | null>(null);
  readonly paths = signal<PathsResponse | null>(null);
  readonly searching = signal(false);
  readonly pathError = signal('');

  private readonly start = computed((): RecordRef => ({ entity: this.entityName(), id: this.recordId() }));
  readonly groups = computed(() => connectedTo(this.found()?.edges ?? [], this.start(), new Set(this.relationships().map(one => one.name))));
  readonly ring = computed((): RingNode[] => {
    const all = connectedTo(this.found()?.edges ?? [], this.start()).flatMap(group => group.records.map(({ id }) => ({ entity: group.entity, id })));
    const points = ringLayout(Math.min(all.length, RING_MAX), 150, this.center, this.center);
    return points.map((point, i) => ({ ...all[i], ...point, key: `${all[i].entity}:${all[i].id}` }));
  });
  /** How many connected records the drawing leaves out. */
  protected readonly left = computed(() => {
    const all = connectedTo(this.found()?.edges ?? [], this.start()).reduce((sum, group) => sum + group.records.length, 0);
    return Math.max(all - RING_MAX, 0);
  });

  constructor() {
    effect(() => {
      this.start();
      untracked(() => {
        this.found.set(null);
        this.paths.set(null);
        this.target.set(null);
        this.load();
      });
    });
    effect(onCleanup => {
      const asked = this.entities.getSchema(this.entityName()).subscribe({
        next: schema => {
          this.relationships.set(schema.relationships ?? []);
          this.editable.set(actionAllowed(schema.allowed_actions, 'update'));
        },
        error: () => this.relationships.set([]),
      });
      onCleanup(() => asked.unsubscribe());
    });
  }

  load(): void {
    this.error.set('');
    const body: TraverseRequest = { start: this.start(), direction: 'both', max_depth: 1, limit: LIMIT };
    this.sdk.post<TraverseResponse>('/api/v1/graph/traverse', { body }).subscribe({
      next: found => this.found.set(found),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Two lines of a circle: what the record is called, and its type under it. */
  protected nameOf(ref: RecordRef): string {
    const name = this.names.record(ref.entity, ref.id);
    const text = name === undefined ? '' : name || this.lang.translate(name === null ? 'names.record' : 'names.unnamed');
    return text.length > 18 ? `${text.slice(0, 17)}\u2026` : text;
  }

  protected fullName(ref: RecordRef): string {
    return this.format.list([this.names.record(ref.entity, ref.id) || this.lang.translate('names.record'), this.types.label(ref.entity)]);
  }

  /** A7-T5: how this record is connected to the chosen one. */
  findPaths(target: RecordRef | null): void {
    this.target.set(target);
    this.paths.set(null);
    this.pathError.set('');
    if (!target) return;
    this.searching.set(true);
    this.sdk.post<PathsResponse>('/api/v1/graph/paths', { body: { from: this.start(), to: target } }).subscribe({
      next: found => { this.paths.set(found); this.searching.set(false); },
      error: (e: ApiError) => { this.pathError.set(this.lang.errorText(e)); this.searching.set(false); },
    });
  }

  protected steps(path: GraphEdge[]): PathStep[] {
    return pathSteps(path, this.start());
  }
}
