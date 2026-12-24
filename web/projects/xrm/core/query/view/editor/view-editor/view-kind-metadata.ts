import type { ViewKind } from '@attome/xrm/core/query/data';
import { ChartDraft, EMPTY_CHART_DRAFT, buildChartMetadata, chartDraftFromMetadata } from './chart-metadata';

/** The kind-specific settings the view editor edits (D-429, U13). Mirrors
 * what `validate_view_kind_metadata` in `attome-api/src/view_admin.rs`
 * requires: kanban → `state_field` (+ optional `wip_limits`),
 * calendar/timeline → `start_field` + `end_field` (+ optional `color_field`),
 * map → `location_field` (+ optional `label_field`, `color_field`, B15-T2),
 * chart → `chart_view_metadata` (see `chart-metadata.ts`). */
export interface ViewKindDraft {
  stateField: string;
  /** `state=limit` pairs, comma separated (`open=5, in_progress=3`). */
  wipLimits:  string;
  startField: string;
  endField:   string;
  colorField: string;
  /** B15-T2: the map's geolocation and label fields. */
  locationField: string;
  labelField: string;
  chart:      ChartDraft;
}

export const EMPTY_VIEW_KIND_DRAFT: ViewKindDraft = {
  stateField: '', wipLimits: '', startField: '', endField: '', colorField: '',
  locationField: '', labelField: '',
  chart: EMPTY_CHART_DRAFT,
};

/** The editor's kind picker. */
export const EDITABLE_VIEW_KINDS: readonly ViewKind[] = ['list', 'kanban', 'calendar', 'timeline', 'chart', 'map'];

export type ViewKindMetadataResult =
  | { ok: true; metadata: Record<string, unknown> }
  | { ok: false; errorKey: string };

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Reads a stored view's metadata back into the editor's draft. */
export function draftFromMetadata(kind: ViewKind, metadata: Record<string, unknown> | null | undefined): ViewKindDraft {
  const meta = metadata ?? {};
  const draft: ViewKindDraft = { ...EMPTY_VIEW_KIND_DRAFT };
  if (kind === 'kanban') {
    draft.stateField = str(meta['state_field']);
    const limits = meta['wip_limits'];
    if (limits && typeof limits === 'object' && !Array.isArray(limits)) {
      draft.wipLimits = Object.entries(limits as Record<string, unknown>)
        .filter(([, limit]) => typeof limit === 'number')
        .map(([state, limit]) => `${state}=${limit as number}`)
        .join(', ');
    }
  } else if (kind === 'calendar' || kind === 'timeline') {
    draft.startField = str(meta['start_field']);
    draft.endField   = str(meta['end_field']);
    draft.colorField = str(meta['color_field']);
  } else if (kind === 'map') {
    draft.locationField = str(meta['location_field']);
    draft.labelField    = str(meta['label_field']);
    draft.colorField    = str(meta['color_field']);
  } else if (kind === 'chart') {
    draft.chart = chartDraftFromMetadata(meta);
  }
  return draft;
}

/** Parses `open=5, in_progress=3` into `{ open: 5, in_progress: 3 }`. */
export function parseWipLimits(text: string): Record<string, number> | null {
  const limits: Record<string, number> = {};
  for (const part of text.split(',').map(p => p.trim()).filter(Boolean)) {
    const eq = part.lastIndexOf('=');
    if (eq <= 0) return null;
    const state = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (!state || !/^\d+$/.test(raw)) return null;
    limits[state] = Number(raw);
  }
  return limits;
}

/** What every kind of view may keep: its conditions, its order, what a swipe does. */
const OF_EVERY_KIND = ['filters', 'sort', 'mobile'] as const;
/** The settings of each kind that this page changes. */
const CHANGED_HERE: Readonly<Record<ViewKind, readonly string[]>> = {
  list: [], chart: [],
  kanban: ['state_field', 'wip_limits'],
  calendar: ['start_field', 'end_field', 'color_field'],
  timeline: ['start_field', 'end_field', 'color_field'],
  map: ['location_field', 'label_field', 'color_field'],
};

/** What stays as it was stored: everything this page does not change; of another kind only what suits every kind. */
function kept(kind: ViewKind, storedKind: ViewKind, stored: Record<string, unknown>): Record<string, unknown> {
  const stays = (key: string) => (kind === storedKind ? !CHANGED_HERE[kind].includes(key) : (OF_EVERY_KIND as readonly string[]).includes(key));
  return Object.fromEntries(Object.entries(stored).filter(([key]) => stays(key)));
}

/**
 * Builds the `view_metadata` body for a save, or names the missing input.
 * `stored` is what the view has now, as a view of `storedKind`: whatever this
 * page does not show (its conditions, a board's totals) is kept.
 */
export function buildViewMetadata(
  kind: ViewKind, draft: ViewKindDraft, stored: Record<string, unknown> = {}, storedKind: ViewKind = kind,
): ViewKindMetadataResult {
  // The server takes no settings of a chart but its own.
  if (kind === 'chart') return buildChartMetadata(draft.chart, storedKind === 'chart' ? stored : {});
  const metadata = kept(kind, storedKind, stored);
  const set = (key: string, value: string) => { if (value.trim()) metadata[key] = value.trim(); };
  switch (kind) {
    case 'list':
      break;
    case 'kanban': {
      if (!draft.stateField.trim()) return { ok: false, errorKey: 'queryAdmin.viewKind.stateFieldRequired' };
      set('state_field', draft.stateField);
      if (draft.wipLimits.trim()) {
        const limits = parseWipLimits(draft.wipLimits);
        if (!limits) return { ok: false, errorKey: 'queryAdmin.viewKind.wipLimitsInvalid' };
        metadata['wip_limits'] = limits;
      }
      break;
    }
    case 'calendar':
    case 'timeline':
      if (!draft.startField.trim() || !draft.endField.trim()) return { ok: false, errorKey: 'queryAdmin.viewKind.datesRequired' };
      set('start_field', draft.startField);
      set('end_field', draft.endField);
      set('color_field', draft.colorField);
      break;
    case 'map':
      if (!draft.locationField.trim()) return { ok: false, errorKey: 'queryAdmin.viewKind.locationRequired' };
      set('location_field', draft.locationField);
      set('label_field', draft.labelField);
      set('color_field', draft.colorField);
      break;
  }
  return { ok: true, metadata };
}

/** `limits` with another number for `state` (none when it is empty), written the way the draft keeps it. */
export function withLimit(limits: Readonly<Record<string, number>>, state: string, most: string): string {
  const next = { ...limits };
  if (/^\d+$/.test(most.trim())) next[state] = Number(most);
  else delete next[state];
  return Object.entries(next).map(([key, limit]) => `${key}=${limit}`).join(', ');
}
