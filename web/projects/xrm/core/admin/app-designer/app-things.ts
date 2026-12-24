import { Injectable, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, compareText } from '@attome/base';
import { stateText } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { AdminService, type EntityMeta, MenuService, OPENS_ICONS, listedType } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ViewAdminService, type ViewDetail } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary, titleOf } from '@attome/xrm/model';
import type { Observable } from 'rxjs';

import type { Target } from './app-doc';

/** What an entry can open, as a person says it. */
export const OPENS = ['page', 'list', 'new', 'dashboard', 'report', 'link'] as const;
export type Opens = (typeof OPENS)[number];

/** Something there is to open. */
export interface Thing {
  key: string;
  name: string;
  note: string;
  icon: string;
  target: Target;
  /** People do not see it yet: only a draft of it exists. */
  waiting: boolean;
}

const NEW_RECORD = /^\/xrm\/entity\/([a-z][a-z0-9_]*)\/form$/;
/** Lists that show inside a record. */
const INSIDE_A_RECORD = / \(Related\)$/;
/** Most dashboards or reports to choose from. */
const MOST = 200;

/** Which things a target is one of, and which one. */
export function placeOf({ kind, target = '', url = '' }: Target, isPage: (route: string) => boolean): { opens: Opens; key: string } {
  switch (kind) {
    case 'view': return { opens: 'list', key: target };
    case 'form': return { opens: 'new', key: `form:${target}` };
    case 'dashboard': case 'report': return { opens: kind, key: target };
    case 'url': {
      const type = NEW_RECORD.exec(url)?.[1];
      return type ? { opens: 'new', key: type } : { opens: isPage(url) ? 'page' : 'link', key: url };
    }
    // Nothing opens a flow, so an entry for one is a page that is not there.
    default: return { opens: 'page', key: target };
  }
}

/** Everything an app's menu can lead to, by its real name; each kind is read once it is wanted. */
@Injectable()
export class AppThings {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly model = inject(ModelService);
  private readonly views = inject(ViewAdminService);
  private readonly records = inject(EntityService);
  private readonly admin = inject(AdminService);
  private readonly menu = inject(MenuService);

  private readonly pages = signal<readonly ObjectSummary[] | null>(null);
  private readonly lists = signal<readonly ViewDetail[] | null>(null);
  private readonly types = signal<readonly EntityMeta[] | null>(null);
  private readonly forms = signal<readonly ObjectSummary[] | null>(null);
  private readonly dashboards = signal<readonly EntityRecord[] | null>(null);
  private readonly reports = signal<readonly EntityRecord[] | null>(null);
  readonly errors = signal<Partial<Record<Opens | 'form', string>>>({});
  private readonly asked = new Set<string>();

  /** The pages of the product, which everybody finds in the whole menu. */
  private readonly places = computed(() => new Map(this.menu.pages().filter(page => !listedType(page.route)).map(page => [page.route, page] as const)));

  private readonly all: Record<Opens, () => readonly Thing[] | null> = {
    page: computed(() => {
      const custom = this.pages()?.filter(page => page.page_type !== 'record' && page.page_type !== 'portal').map((page): Thing => ({
        key: page.id, name: this.names.shipped(titleOf(page, this.lang.current())), note: this.note('customPage', !page.published), icon: OPENS_ICONS['page'],
        target: { kind: 'page', target: page.id }, waiting: !page.published,
      }));
      return custom ? [...this.sorted(custom), ...[...this.places().values()].map((page): Thing => ({
        key: page.route, name: page.name, note: page.where.join(' \u203a '), icon: page.icon, target: { kind: 'url', url: page.route }, waiting: false,
      }))] : null;
    }),
    list: computed(() => {
      const lists = this.lists()?.filter(view => view.is_active && view.scope !== 'personal' && !INSIDE_A_RECORD.test(view.name));
      return lists ? this.sorted(lists.map((view): Thing => ({
        key: view.id, name: this.names.shipped(view.name, view.entity_name), note: this.names.label(view.entity_name), icon: OPENS_ICONS['view'],
        target: { kind: 'view', target: view.id }, waiting: false,
      }))) : null;
    }),
    new: computed(() => {
      const types = this.types();
      return types ? this.sorted(types.map(({ logicalname }): Thing => ({
        key: logicalname, name: this.lang.translate('xrmForm.newOf', { name: this.names.label(logicalname) }), note: '', icon: OPENS_ICONS['form'],
        target: { kind: 'url', url: `/xrm/entity/${logicalname}/form` }, waiting: false,
      }))) : null;
    }),
    dashboard: computed(() => this.dashboards()?.map((one): Thing => {
      const waiting = one.data['lifecycle_status'] !== 'published';
      return { ...this.fromRecord(one, 'dashboard'), note: waiting ? stateText(this.lang, String(one.data['lifecycle_status'] ?? '')) : '', waiting };
    }) ?? null),
    report: computed(() => this.reports()?.map(one => this.fromRecord(one, 'report')) ?? null),
    link: () => [],
  };

  /** What there is of one kind; null while it is read. */
  of(opens: Opens): readonly Thing[] | null { return this.all[opens](); }

  /** What an entry opens: undefined while that is not known, null when it is gone. */
  opened(target: Target): { opens: Opens; key: string; thing: Thing | null | undefined } {
    const { opens, key } = placeOf(target, route => this.places().has(route));
    if (opens === 'link') return { opens, key, thing: undefined };
    if (key.startsWith('form:')) {
      // The records of the form's type are what it adds.
      const form = this.forms()?.find(one => one.id === target.target);
      const type = form?.entity;
      const thing = type ? this.of('new')?.find(one => one.key === type) : this.forms() ? null : undefined;
      return { opens, key: type ?? key, thing };
    }
    const things = this.of(opens);
    return { opens, key, thing: things ? things.find(one => one.key === key) ?? null : undefined };
  }

  /** Reads what is needed to name `opens`. */
  need(opens: Opens | 'form'): void {
    if (this.asked.has(opens)) return;
    this.asked.add(opens);
    switch (opens) {
      case 'page': return this.read(opens, this.model.all('page'), this.pages);
      case 'list': return this.read(opens, this.views.list(), this.lists);
      case 'new': return this.read(opens, this.admin.listEntities(), this.types);
      case 'form': return this.read(opens, this.model.all('form'), this.forms);
      case 'dashboard': case 'report': {
        const into = opens === 'dashboard' ? this.dashboards : this.reports;
        this.records.list(`attome_${opens}`, { limit: MOST, sorts: [{ field: 'name', dir: 'asc' }] }).subscribe({
          next: found => into.set(found.data), error: (e: ApiError) => this.failed(opens, e),
        });
      }
    }
  }

  retry(opens: Opens): void {
    this.asked.delete(opens);
    this.errors.update(({ [opens]: _gone, ...others }) => others);
    this.need(opens);
  }

  private read<T>(opens: Opens | 'form', answer: Observable<readonly T[]>, into: { set: (value: readonly T[]) => void }): void {
    answer.subscribe({ next: found => into.set(found), error: (e: ApiError) => this.failed(opens, e) });
  }

  private failed(opens: Opens | 'form', e: ApiError): void { this.errors.update(errors => ({ ...errors, [opens]: this.lang.errorText(e) })); }

  private fromRecord({ id, data }: EntityRecord, kind: 'dashboard' | 'report'): Thing {
    const name = String((this.lang.current() === 'ar' && data['name_ar']) || data['name'] || '');
    return { key: id, name: this.names.shipped(name) || this.lang.translate('names.unnamed'), note: '', icon: OPENS_ICONS[kind], target: { kind, target: id }, waiting: false };
  }

  private note(key: string, waiting: boolean): string {
    return [this.lang.translate(`appDesigner.${key}`), ...(waiting ? [this.lang.translate('appDesigner.notPublished')] : [])].join(' \u00b7 ');
  }

  private sorted(things: Thing[]): Thing[] {
    const locale = this.lang.intlLocale();
    return things.sort((a, b) => compareText(a.note, b.note, locale) || compareText(a.name, b.name, locale));
  }
}
