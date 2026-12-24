import type { ConditionTree } from '@attome/xrm';
import type { QueryFilter } from '@attome/xrm/core/query/data';

export type PageType = 'app_home' | 'workspace' | 'custom' | 'record' | 'portal';

/** The page a web portal opens with. */
export const PORTAL_HOME = 'portal-home';
/** The places a web portal has of its own, by their address, and what each is called. */
export const PORTAL_PLACES: Readonly<Record<string, string>> = { shop: 'shop.title', community: 'portalCommunity.title' };
/** Addresses in a web portal that no page can take. */
export const PORTAL_PATHS: ReadonlySet<string> = new Set([
  'login', 'forgot-password', 'reset-password', 'accept-invitation', 'verify-signup', 'verify-email', 'two-step',
  'profile', 'consent', 'privacy', ...Object.keys(PORTAL_PLACES),
]);

/** The page kind's document (`attome_model::kinds::page`, T2-T1). */
export interface PageDoc {
  id?: string;
  name?: string;
  page_type: PageType;
  /** D1-T2: this record page is its record type's own. */
  default?: boolean;
  /** The record type of a record page, by id. */
  entity?: string;
  /** Who it is for: a web portal's visitors, its signed-in users, or staff. */
  audience?: 'public' | 'portal' | 'internal';
  title_en?: string;
  title_ar?: string;
  description_en?: string;
  description_ar?: string;
  seo_title?: string;
  seo_description?: string;
  root: PageNode;
}

export type PageNodeType =
  | 'container' | 'tabs' | 'text' | 'list' | 'form' | 'chart' | 'kanban' | 'map' | 'timeline'
  | 'metric' | 'button' | 'custom';

/** A condition the records of a part meet, with the operators of a list's own filters. */
export interface PageCondition {
  field: string;
  op: string;
  value?: string | number | boolean | string[];
}

/** What a part shows: a view, a stored query, the records of a type, or one record. */
export interface PageBinding {
  view?: string;
  query?: string;
  /** D1-T2: the records of a type, by its name in the API. */
  entity?: string;
  /** D1-T2: a lookup field of the listed records that must name the page's record. */
  related_by?: string;
  /** D1-T2: conditions on the records of a type. */
  where?: PageCondition[];
  /** `current` (the page's record), or the lookup field of it to follow, by id. */
  record?: string;
}

export interface PageEvent {
  on: 'load' | 'click' | 'select' | 'submit' | 'change';
  do: 'start_flow' | 'run_action' | 'navigate';
  target: string;
}

/** T2-T2: when a part shows. Everything given must hold. */
export interface PageVisibility {
  /** Shown only to holders of one of these roles (by name). */
  roles?: string[];
  /** Shown only on these screen sizes. */
  devices?: Device[];
  /** Shown only when this condition holds on the page's record (the A11 condition shape). */
  when?: ConditionTree;
}

/** What the parts of a page can be told besides their data. A custom part takes what its component asks for. */
export interface PageProps extends Record<string, unknown> {
  visible?: PageVisibility;
  /** A section's parts stand side by side. */
  layout?: 'row' | 'column';
  /** The columns of a list, the fields of a record's details, or the figures of a chart; the usual ones when absent. */
  fields?: string[];
  /** How many rows a list shows at once. */
  rows?: number;
  chart?: 'bar' | 'line' | 'area' | 'donut';
  /** The date a timeline goes by. */
  date?: string;
  /** A button that is the page's main one. */
  primary?: boolean;
}

export interface PageNode {
  id: string;
  type: PageNodeType;
  props?: PageProps;
  binding?: PageBinding;
  events?: PageEvent[];
  children?: PageNode[];
  component?: string;
}

export type Device = 'phone' | 'tablet' | 'desktop';

/** The screen size class for a viewport width in CSS pixels. Pure. */
export function deviceOf(width: number): Device {
  if (width <= 720) return 'phone';
  return width < 1024 ? 'tablet' : 'desktop';
}

/** What visibility is decided against. */
export interface VisibilityContext {
  roles: readonly string[];
  device: Device;
  /** Evaluates a condition on the page's record; `null` when it cannot (no record). */
  holds: (when: ConditionTree) => boolean | null;
}

/**
 * Whether `node` shows. A role list needs one of the caller's roles; a
 * device list needs the current size; a condition needs to hold on the
 * record, and a condition that cannot be decided (no record yet) hides the
 * part rather than showing something it should not. Pure.
 */
export function isVisible(node: PageNode, ctx: VisibilityContext): boolean {
  const v = node.props?.visible;
  if (!v) return true;
  if (v.roles?.length && !v.roles.some(r => ctx.roles.includes(r))) return false;
  if (v.devices?.length && !v.devices.includes(ctx.device)) return false;
  if (v.when && ctx.holds(v.when) !== true) return false;
  return true;
}

/** A localised prop (`<key>_en` / `<key>_ar`), falling back to the other language. Pure. */
export function textProp(props: Record<string, unknown> | undefined, key: string, arabic: boolean): string {
  const en = props?.[`${key}_en`];
  const ar = props?.[`${key}_ar`];
  const pick = arabic ? (ar || en) : (en || ar);
  return typeof pick === 'string' ? pick : '';
}

/** A navigate target with `{id}` filled from the selected row or the page's record; `null` for one that leads outside. Pure. */
export function fillTarget(target: string, id: string | null): string | null {
  if (!staysInside(target)) return null;
  if (target.includes('{id}')) return id ? target.replace(/\{id\}/g, encodeURIComponent(id)) : null;
  return target;
}

/** Whether an address leads to a page of this app. Pure. */
export function staysInside(target: string): boolean {
  return target.startsWith('/') && !target.startsWith('//') && !target.includes(':') && !target.includes('\\');
}

/** D1-T2: what narrows the records a part shows. The server takes every value as text, a yes or no too. Pure. */
export function bindingFilters(binding: PageBinding, recordId: string | null): QueryFilter[] {
  const related = binding.related_by && recordId ? [{ field: binding.related_by, op: 'eq', value: recordId }] : [];
  const own = (binding.where ?? []).map(({ field, op, value }) =>
    value === undefined ? { field, op } : { field, op, value: Array.isArray(value) ? value : String(value) });
  return [...related, ...own];
}
