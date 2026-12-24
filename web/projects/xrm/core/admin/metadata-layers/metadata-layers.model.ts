import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { appName, humanise } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

// Y11-T15: the wire shapes of the layer routes under
// `/api/v1/admin/metadata/*` (attome-api `model_admin/layers.rs`), and how
// they are written on the screen.

/** `entity` (key: its API name) or `attribute` (key: `<entity>.<field>`). */
export type LayeredKind = 'entity' | 'attribute';
export type LayerName = 'platform' | 'app' | 'customer';

/** A setting across the layers, in the order they apply, and the one that wins. */
export interface PropertyStack {
  property: string;
  winner: LayerName;
  /** `app` is the app that set it; empty for the platform and the customer. */
  values: { layer: LayerName; app: string; value: unknown }[];
}

export interface ResetChange {
  property: string;
  current: unknown;
  /** `null` when no lower layer sets it: it stays as it is. */
  after: unknown;
}

/** A reset, or its preview (no `reset_id`). */
export interface ResetResult { reset_id: string | null; changes: ResetChange[] }

export type ConflictChoice = 'keep_customer' | 'take_platform' | 'combine';

export interface LayerConflict {
  id: string;
  object_kind: LayeredKind;
  object_key: string;
  property: string;
  old_platform: unknown;
  new_platform: unknown;
  customer: unknown;
  created_at: string;
}

/** What the action `metadata.propose_conflict_resolution` answers (Y11-T8): a suggestion only. */
export type ConflictProposal =
  | { status: 'proposed'; choice: ConflictChoice; value: unknown; reasoning: string }
  | { status: 'declined' };

/** What a setting holds. The names are the server's: `ENTITY_PROPERTIES` and `ATTRIBUTE_PROPERTIES` in `layer_conflicts.rs`. */
export type SettingShape = 'text' | 'number' | 'yes-no' | 'type' | 'field' | 'rule' | 'class' | 'json';
const SHAPES: Record<string, SettingShape> = {
  name: 'text', category: 'text', purpose: 'text', primary_name_attribute: 'field', max_length: 'number', lookup_entity_ref: 'type',
  is_append_only: 'yes-no', is_audited: 'yes-no', required: 'yes-no', is_sensitive: 'yes-no', is_write_restricted: 'yes-no', is_sortable: 'yes-no', is_filterable: 'yes-no',
  options: 'json', on_target_delete: 'rule', data_classification: 'class',
};

export function shapeOf(property: string, value: unknown): SettingShape {
  return SHAPES[property] ?? (typeof value === 'boolean' ? 'yes-no' : typeof value === 'number' ? 'number' : typeof value === 'object' && value !== null ? 'json' : 'text');
}

/** The type and, for a field, the field a key names. Pure. */
export function partsOf(kind: LayeredKind, key: string): { entity: string; field: string } {
  const at = kind === 'attribute' ? key.lastIndexOf('.') : -1;
  return at < 0 ? { entity: key, field: '' } : { entity: key.slice(0, at), field: key.slice(at + 1) };
}

/** Settings, their values and the layers, in words. */
@Injectable({ providedIn: 'root' })
export class LayerWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);

  setting(property: string): string { return this.word(`metadataLayers.settings.${property}`, property); }

  layer(layer: LayerName, app = ''): string {
    return layer === 'customer' ? this.lang.translate('metadataLayers.here') : appName(app, this.lang);
  }

  /** One value in words; `entity` is the record type the setting belongs to. */
  value(property: string, value: unknown, entity: string): string {
    if (value === null || value === undefined || value === '') return this.lang.translate('metadataLayers.empty');
    switch (shapeOf(property, value)) {
      case 'yes-no': return this.lang.translate(value === true ? 'ui.yes' : 'ui.no');
      case 'number': return this.format.number(Number(value));
      case 'type': return this.types.label(String(value)) || String(value);
      case 'field': return this.fields.of(entity, String(value));
      case 'rule': return this.word(`recordType.links.rules.${String(value)}`, String(value));
      case 'class': return this.word(`metadataLayers.classes.${String(value)}`, String(value));
      case 'json': return JSON.stringify(value);
      default: return String(value);
    }
  }

  private word(key: string, code: string): string {
    const word = this.lang.translate(key);
    return word === key ? humanise(code) : word;
  }
}
