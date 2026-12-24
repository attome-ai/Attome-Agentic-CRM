import { Injectable, inject, signal } from '@angular/core';
import type { ApiError } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { type DashboardLifecycleAction, type DashboardParameter, DashboardService, declaredParameter } from '@attome/xrm/dashboard/data';
import { type Observable, catchError, firstValueFrom, forkJoin, map, of, throwError } from 'rxjs';

import { type Board, type BoardPage, allFilters, boardOf, filterData, filtersOf, pageData, rootSection, sequences, widgetData } from './dashboard-doc';

/** What a dashboard is beside its pages. */
export interface About {
  id: string;
  name: string;
  name_ar: string;
  /** `draft`, `review`, `approved`, `published` or `archived`. */
  status: string;
  version: number;
  visibility: string;
  /** People see a published version of it. */
  live: boolean;
}

type Kind = 'dashboard_page' | 'dashboard_section' | 'dashboard_widget' | 'dashboard_parameter';

/** A record as the server has it: only what the designer writes is compared. */
interface Kept { kind: Kind; version: number; data: Record<string, unknown>; page?: string; sequence?: number | null }

/** What is deleted, the last ones first that others hang on. */
const GONE_FIRST: readonly Kind[] = ['dashboard_parameter', 'dashboard_widget', 'dashboard_section', 'dashboard_page'];
const AT_ONCE = 4;

/** What puts a dashboard back to a draft, whose pages may change; nothing for one that is a draft. */
const REOPENS: Readonly<Record<string, DashboardLifecycleAction>> = { review: 'reject', approved: 'start-revision', published: 'start-revision' };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * A dashboard's records as the server has them, and what it takes to make
 * them say what was designed. Each write is remembered as soon as it is
 * done, so a save that stopped half way goes on from there, and undoing a
 * deletion that was saved makes the record anew.
 */
@Injectable()
export class DashboardStore {
  private readonly api = inject(DashboardService);
  private readonly entities = inject(EntityService);

  readonly about = signal<About | null>(null);
  /** The records there are, by their id. */
  private kept = new Map<string, Kept>();
  /** The record of each part that got one here; one that was loaded has its record's id. */
  private readonly records = signal<ReadonlyMap<string, string>>(new Map());
  /** The section each page keeps its widgets in. */
  private sections = new Map<string, string>();

  /** The stored record of a page, a widget or a filter; null for one that was never saved. */
  recordOf(part: string): string | null {
    const id = this.records().get(part) ?? part;
    return this.kept.has(id) ? id : null;
  }

  load(id: string): Observable<Board> {
    return forkJoin([
      this.api.loadTree(id),
      this.entities.list('dashboard_parameter', { filters: [{ field: 'dashboard_id', op: 'eq', value: id }], sorts: [{ field: 'created_at', dir: 'asc' }], limit: 200 }),
    ]).pipe(map(([tree, { data: rows }]) => {
      const parameters: DashboardParameter[] = rows.map(row => declaredParameter(row.id, row.data));
      const board = boardOf(tree, parameters);
      const { data, row_version } = tree.dashboard;
      this.about.set({
        id, name: String(data['name'] ?? ''), name_ar: String(data['name_ar'] ?? ''), status: String(data['lifecycle_status'] ?? 'draft'), version: row_version,
        visibility: String(data['visibility'] ?? 'private'), live: !!data['published_version_id'],
      });
      this.records.set(new Map());
      this.sections = new Map();
      this.kept = new Map();
      const pages = new Map(board.root.children.map(page => [page.id, page]));
      for (const record of tree.pages) {
        const [page, sequence] = [pages.get(record.id), Number(record.data['sequence'] ?? NaN)];
        if (page) this.kept.set(record.id, { kind: 'dashboard_page', version: record.row_version, data: pageData(page), sequence: Number.isFinite(sequence) ? sequence : null });
        const root = rootSection(tree, record.id);
        if (root) this.sections.set(record.id, root.id);
      }
      for (const section of tree.sections) {
        const page = String(section.data['page_id'] ?? '');
        this.kept.set(section.id, { kind: 'dashboard_section', version: section.row_version, data: {}, page });
        const shown = this.sections.get(page) === section.id;
        for (const record of tree.widgetsBySection.get(section.id) ?? []) {
          const [on, widget] = [pages.get(page), pages.get(page)?.children.find(one => one.id === record.id)];
          this.kept.set(record.id, shown && on && widget
            ? { kind: 'dashboard_widget', version: record.row_version, data: widgetData(widget, on, section.id, filterNames(board, on)) }
            // No page shows the widgets of another section; they go when their page goes.
            : { kind: 'dashboard_widget', version: record.row_version, data: {}, page });
        }
      }
      rows.forEach((row, at) => this.kept.set(row.id, { kind: 'dashboard_parameter', version: row.row_version, data: filterData(board.filters[at], id, board.filters[at].page) }));
      return board;
    }));
  }

  /** Writes what is different on the server. What was written stays written when something later fails. */
  async save(board: Board): Promise<void> {
    await this.reopen();
    const about = this.about();
    if (!about) return;
    const used = new Set<string>();
    const pages = board.root.children;
    const order = sequences(pages.map(page => this.kept.get(this.recordOf(page.id) ?? '')?.sequence ?? null));
    for (const [at, page] of pages.entries()) used.add(await this.putPage(about.id, page, order[at]));
    await fourAtOnce([
      ...pages.flatMap(page => {
        const [section, nameOf] = [this.sections.get(this.recordOf(page.id) ?? '') ?? '', filterNames(board, page)];
        return page.children.map(widget => async () => { used.add(await this.put(widget.id, 'dashboard_widget', widgetData(widget, page, section, nameOf))); });
      }),
      ...allFilters(board).map(filter => async () => {
        used.add(await this.put(filter.id, 'dashboard_parameter', filterData(filter, about.id, filter.page && this.recordOf(filter.page))));
      }),
    ]);
    for (const kind of GONE_FIRST) {
      const gone = [...this.kept].filter(([id, one]) => one.kind === kind && !used.has(one.page ?? id));
      await fourAtOnce(gone.map(([id]) => async () => {
        // Somebody else may have deleted it in the meantime.
        await firstValueFrom(this.entities.delete(kind, id).pipe(catchError((e: ApiError) => (e.status === 404 ? of(undefined) : throwError(() => e)))), { defaultValue: undefined });
        this.kept.delete(id);
      }));
    }
  }

  /** Puts a dashboard that waits for approval, was approved or is in use back to a draft. What people see stays. */
  private async reopen(): Promise<void> {
    const about = this.about();
    const action = REOPENS[about?.status ?? ''];
    if (!about || !action) return;
    const { lifecycle_status, row_version } = await firstValueFrom(this.api.transition(about.id, action, about.version));
    this.about.set({ ...about, status: lifecycle_status, version: row_version });
  }

  /** A dashboard only its owner sees needs nobody's approval: what was saved is what they see. */
  async publishPersonal(): Promise<void> {
    const about = this.about();
    if (!about) return;
    const { lifecycle_status, row_version } = await firstValueFrom(this.api.publishPersonal(about.id, about.version));
    this.about.set({ ...about, status: lifecycle_status, version: row_version, live: true });
  }

  private async putPage(dashboard: string, page: BoardPage, sequence: number): Promise<string> {
    const data = pageData(page);
    const id = this.recordOf(page.id);
    if (!id) {
      const { name, name_ar, is_visible } = page.props;
      const made = await firstValueFrom(this.api.createPage(dashboard, { name, name_ar: name_ar || null, sequence, is_visible, settings: data['settings'] as string | null }));
      this.sections.set(made.id, made.root_section_id);
      this.remember(page.id, made.id);
      const { row_version } = await firstValueFrom(this.entities.get('dashboard_page', made.id));
      this.kept.set(made.id, { kind: 'dashboard_page', version: row_version, data, sequence });
      this.kept.set(made.root_section_id, { kind: 'dashboard_section', version: 0, data: {}, page: made.id });
      return made.id;
    }
    if (!this.sections.has(id)) {
      const { id: section } = await firstValueFrom(this.api.repairRootSection(dashboard, id));
      this.sections.set(id, section);
      this.kept.set(section, { kind: 'dashboard_section', version: 0, data: {}, page: id });
    }
    const kept = this.kept.get(id);
    if (kept) await this.change(id, kept, data, kept.sequence === sequence ? {} : { sequence });
    if (kept) kept.sequence = sequence;
    return id;
  }

  /** Makes the record of a part, or changes what is different in it. */
  private async put(part: string, kind: Kind, data: Record<string, unknown>): Promise<string> {
    const id = this.recordOf(part);
    const kept = id ? this.kept.get(id) : undefined;
    if (id && kept) {
      await this.change(id, kept, data);
      return id;
    }
    const made = await firstValueFrom(this.entities.create(kind, data));
    this.kept.set(made.id, { kind, version: made.row_version, data });
    this.remember(part, made.id);
    return made.id;
  }

  private async change(id: string, kept: Kept, data: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<void> {
    const patch = { ...Object.fromEntries(Object.entries(data).filter(([key, value]) => !same(value, kept.data[key]))), ...more };
    if (!Object.keys(patch).length) return;
    const { row_version } = await firstValueFrom(this.entities.update(kept.kind, id, patch, kept.version));
    kept.version = row_version;
    kept.data = data;
  }

  private remember(part: string, record: string): void {
    this.records.update(all => new Map(all).set(part, record));
  }
}

/** What the widgets of a page call each filter there is on it. */
export function filterNames(board: Board, page: BoardPage): (filter: string) => string | null {
  const names = new Map(filtersOf(board, page).map(({ id, name }) => [id, name]));
  return id => names.get(id) ?? null;
}

/** Runs all of these, a few at a time. The first fault is told once everything that had begun is done. */
async function fourAtOnce(work: readonly (() => Promise<void>)[]): Promise<void> {
  for (let at = 0; at < work.length; at += AT_ONCE) {
    const done = await Promise.allSettled(work.slice(at, at + AT_ONCE).map(one => one()));
    const failed = done.find(one => one.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
