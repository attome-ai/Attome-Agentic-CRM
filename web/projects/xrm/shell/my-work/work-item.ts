/** The record an item is about, under the name this person may read. */
export interface WorkSubject {
  entity: string;
  record_id: string;
  name?: string | null;
}

/** Something this person may do with an item, and the route that does it. */
export interface WorkAction {
  key: string;
  method: string;
  route: string;
}

/** One thing that waits for the signed-in person (`GET /api/v1/my-work`). */
export interface WorkItem {
  provider: string;
  source_entity: string;
  record_id: string;
  title: string;
  /** What is asked for, as a code: an approval's action, an activity's type. */
  kind?: string | null;
  /** The item's own number (a ticket's). */
  reference?: string | null;
  about?: WorkSubject | null;
  asked_by?: string | null;
  since?: string | null;
  due_date?: string | null;
  priority?: string | null;
  state: string;
  actions: WorkAction[];
  row_version?: number | null;
}

/** Where work comes from, in the order the page offers it. */
export const WORK_SOURCES = ['approvals', 'activities', 'service', 'project', 'decisions'] as const;
export type WorkSource = (typeof WORK_SOURCES)[number];

const ACTIVITY_ICONS: Record<string, string> = {
  call: 'la-phone', phone_call: 'la-phone', meeting: 'la-users', visit: 'la-map-marker', email: 'la-envelope',
};
const SOURCE_ICONS: Record<string, string> = {
  approvals: 'la-check-circle', service: 'la-ticket-alt', project: 'la-project-diagram',
  decisions: 'la-balance-scale', activities: 'la-tasks',
};

/** The icon of an item: an activity's own kind, else where the item comes from. */
export function workIcon(item: Pick<WorkItem, 'provider' | 'kind'>): string {
  const own = item.provider === 'activities' ? ACTIVITY_ICONS[item.kind ?? '']
    : item.kind === 'timesheet' ? 'la-clock' : undefined;
  return `las ${own ?? SOURCE_ICONS[item.provider] ?? 'la-tasks'}`;
}

/** When an item asks for attention: by when it is due, or since when it waits. */
export function wantedAt(item: Pick<WorkItem, 'due_date' | 'since'>): number | null {
  const at = item.due_date ?? item.since;
  return at ? new Date(at).getTime() : null;
}

/** Whether an item is to be dealt with today: due by the end of the day, or waiting already. */
export function isForToday(item: Pick<WorkItem, 'due_date' | 'since'>, now: Date): boolean {
  const at = wantedAt(item);
  if (at === null) return false;
  const end = new Date(now);
  end.setHours(24, 0, 0, 0);
  return at < end.getTime();
}

/** How close an item's due time is, for the words beside it. */
export type DueState = 'late' | 'soon' | 'today' | 'later';

export function dueState(due: number, now: Date): DueState {
  const left = due - now.getTime();
  if (left < 0) return 'late';
  if (left < 60 * 60_000) return 'soon';
  return isForToday({ due_date: new Date(due).toISOString() }, now) ? 'today' : 'later';
}

/** The page of an item: a request and a week's timesheet have their own, everything else is a record. */
export function workLink(item: Pick<WorkItem, 'provider' | 'source_entity' | 'record_id'>): { path: string[]; query: Record<string, string> } {
  if (item.source_entity === 'project_timesheet') return { path: ['/xrm/project/timesheet/week'], query: { sheet: item.record_id } };
  return item.provider === 'approvals'
    ? { path: ['/xrm/my-work/approvals', item.record_id], query: {} }
    : { path: ['/xrm/entity', item.source_entity, 'form'], query: { id: item.record_id } };
}
