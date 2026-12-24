import { Injectable, type Signal, computed, inject } from '@angular/core';
import { LangService, SdkService, compareText } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { Wanted } from '@attome/xrm/canvas';
import { AdminService, BusinessRulesService, MenuService, listedType } from '@attome/xrm/core/admin/data';
import { PORTAL_PLACES, recordAddress } from '@attome/xrm/core/page-runtime';
import { QueryAdminService, ViewAdminService } from '@attome/xrm/core/query/data';
import { EntityNames, actionWords } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary, titleOf } from '@attome/xrm/model';
import { map } from 'rxjs';

import { type Found, type NamedThing, type SourceKind, isOnPortal } from './page-doc';

/** A flow somebody can start (`GET /api/v1/workflow/definitions`). */
interface Flow { id: string; name: string; is_active: boolean; published_version: number | null }

/** Lists that show inside a record. */
const INSIDE_A_RECORD = / \(Related\)$/;
/** The address of a page made here, in the app and on a web portal. */
const CUSTOM_PAGE = /^\/xrm\/pages\/([0-9a-f-]{36})(?:\?|$)/;
const PORTAL_PAGE = /^\/p\/-\/([a-z0-9-]+)(?:\/\{id\})?$/;
const NEW_RECORD = /^\/xrm\/entity\/([a-z][a-z0-9_]*)\/form$/;

/** What a page can show and lead to, by its real name; each kind is read once it is wanted. */
@Injectable()
export class PageSources {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly menu = inject(MenuService);
  private readonly model = inject(ModelService);
  private readonly admin = inject(AdminService);
  private readonly viewAdmin = inject(ViewAdminService);
  private readonly queryAdmin = inject(QueryAdminService);
  private readonly rules = inject(BusinessRulesService);
  private readonly sdk = inject(SdkService);

  readonly types = new Wanted(() => this.admin.listEntities(), this.lang);
  readonly views = new Wanted(() => this.viewAdmin.list(), this.lang);
  readonly queries = new Wanted(() => this.queryAdmin.listQueries(), this.lang);
  readonly flows = new Wanted(() => this.sdk.getAllPages<Flow>('/api/v1/workflow/definitions'), this.lang);
  readonly actions = new Wanted(() => this.sdk.get<{ items: { id: string }[] }>('/api/v1/actions').pipe(map(({ items }) => items)), this.lang);
  readonly components = new Wanted(() => this.model.all('component'), this.lang);
  readonly pages = new Wanted(() => this.model.all('page'), this.lang);
  readonly roles = new Wanted(() => this.rules.staffRoles(), this.lang);

  private readonly kept: Readonly<Record<NamedThing, readonly Wanted<unknown>[]>> = {
    entity: [this.types], view: [this.views], query: [this.queries], component: [this.components],
    start_flow: [this.flows], run_action: [this.actions], navigate: [this.pages],
  };

  /** Reads what is needed to name `what` and to offer others. */
  need(what: NamedThing): void { this.kept[what].forEach(one => one.need()); }
  errorOf(what: NamedThing): string | null { return this.kept[what].map(one => one.error()).find(words => !!words) ?? null; }

  /** What there is to choose from, by name; null while it is read. */
  readonly choices: Readonly<Record<Exclude<NamedThing, 'navigate'>, Signal<readonly ComboOption[] | null>>> = {
    entity: computed(() => {
      const types = this.types.all();
      // Two apps may call their own record types the same; there the API name tells them apart.
      const twice = new Set(types?.map(({ name }) => name).filter((name, at, all) => all.indexOf(name) !== at));
      return this.sorted(types?.map(({ logicalname, name }) => ({ value: logicalname, label: name || logicalname, note: twice.has(name) ? logicalname : '' })));
    }),
    view: computed(() => this.sorted(this.views.all()?.filter(view => view.is_active && view.scope !== 'personal' && !INSIDE_A_RECORD.test(view.name))
      .map(view => ({ value: view.id, label: this.names.shipped(view.name, view.entity_name), note: this.names.label(view.entity_name) })))),
    query: computed(() => this.sorted(this.queries.all()?.filter(query => query.is_active)
      .map(query => ({ value: query.id, label: this.names.shipped(query.name, query.entity_logical_name), note: query.entity_logical_name ? this.names.label(query.entity_logical_name) : '' })))),
    start_flow: computed(() => this.sorted(this.flows.all()?.filter(flow => flow.is_active)
      .map(flow => ({ value: flow.id, label: this.names.shipped(flow.name), note: flow.published_version ? '' : this.lang.translate('pageDesigner.notPublished') })))),
    run_action: computed(() => this.sorted(this.actions.all()?.map(({ id }) => ({ value: id, label: actionWords(id), note: '' })))),
    component: computed(() => this.sorted(this.components.all()?.filter(one => one.published).map(one => ({ value: one.id, label: this.titleOf(one), note: '' })))),
  };

  /** What `what` is called where the choices do not hold it: a list made for one record type's own page. */
  nameOf(what: NamedThing, key: string): string {
    switch (what) {
      case 'entity': return this.names.label(key);
      case 'navigate': return this.addressName(key);
      case 'view': {
        const view = this.views.all()?.find(one => one.id === key);
        return view ? this.names.shipped(view.name, view.entity_name) : '';
      }
      case 'component': {
        const one = this.components.all()?.find(({ id }) => id === key);
        return one ? this.titleOf(one) : '';
      }
      default: return this.choices[what]()?.find(({ value }) => value === key)?.label ?? '';
    }
  }

  /** A title for a part that shows what `kind` and `key` name: several records of a type are called as in the menu. */
  titleFor(kind: SourceKind, key: string): string {
    return kind === 'entity' ? this.menu.listName(key) || this.names.label(key) : this.nameOf(kind, key);
  }

  /** The record type a view lists. */
  typeOfView(id: string): string | null { return this.views.all()?.find(one => one.id === id)?.entity_name ?? null; }

  /** Whether something a page names is there, as far as that is known. */
  found(what: NamedThing, key: string): Found {
    const is = (all: readonly unknown[] | null, one: boolean | undefined): Found => (!all ? 'unknown' : one === undefined ? 'gone' : one ? 'there' : 'waiting');
    switch (what) {
      case 'entity': return is(this.types.all(), this.types.all()?.some(one => one.logicalname === key && one.is_active !== false) || undefined);
      case 'view': return is(this.views.all(), this.views.all()?.some(one => one.id === key && one.is_active) || undefined);
      case 'query': return is(this.queries.all(), this.queries.all()?.some(one => one.id === key && one.is_active) || undefined);
      case 'run_action': return is(this.actions.all(), this.actions.all()?.some(one => one.id === key) || undefined);
      case 'start_flow': {
        const flow = this.flows.all()?.find(one => one.id === key && one.is_active);
        return is(this.flows.all(), flow && !!flow.published_version);
      }
      // The parts of a web portal's shop are always there.
      case 'component': return key.includes('.') ? 'there' : is(this.components.all(), this.components.all()?.find(one => one.id === key)?.published);
      case 'navigate': {
        const [custom, named] = [CUSTOM_PAGE.exec(key)?.[1], PORTAL_PAGE.exec(key)?.[1]];
        if (!custom && (!named || named in PORTAL_PLACES)) return 'unknown';
        return is(this.pages.all(), this.pages.all()?.find(one => (custom ? one.id === custom : one.name === named))?.published);
      }
    }
  }

  // ── Where a page can lead ────────────────────────────────────

  /**
   * The addresses a button can open, or a row of `entity`'s records: the
   * menu's pages and the ones made here, in the app; the portal's own pages
   * on a web portal. A page of one record is offered where there is one.
   */
  addresses(onPortal: boolean, entity: string | null): ComboOption[] {
    const [named, note] = [(page: ObjectSummary) => this.titleOf(page), this.lang.translate('pageDesigner.madePage')];
    const pages = (this.pages.all() ?? []).filter(page => page.page_type !== 'record' || (!!entity && page.entity === entity));
    if (onPortal) {
      return [
        ...pages.filter(page => isOnPortal(page) && !(page.name in PORTAL_PLACES))
          .map(page => ({ value: `/p/-/${page.name}${page.page_type === 'record' ? '/{id}' : ''}`, label: named(page), note })),
        ...Object.entries(PORTAL_PLACES).map(([place, key]) => ({ value: `/p/-/${place}`, label: this.lang.translate(key), note: '' })),
      ];
    }
    return [
      ...(this.sorted(pages.filter(page => !isOnPortal(page)).map(page => ({
        value: page.page_type === 'record' ? `/xrm/pages/${page.id}?entity=${entity}&record={id}` : `/xrm/pages/${page.id}`, label: named(page), note,
      }))) ?? []),
      ...this.menu.pages().map(page => ({ value: page.route, label: listedType(page.route) ? this.names.label(listedType(page.route) ?? '') : page.name, note: page.where.join(' \u203a ') })),
    ];
  }

  private addressName(address: string): string {
    const [custom, named, type] = [CUSTOM_PAGE.exec(address)?.[1], PORTAL_PAGE.exec(address)?.[1], NEW_RECORD.exec(address)?.[1]];
    const page = custom || named ? this.pages.all()?.find(one => (custom ? one.id === custom : one.name === named)) : undefined;
    if (page) return this.titleOf(page);
    if (named && named in PORTAL_PLACES) return this.lang.translate(PORTAL_PLACES[named]);
    if (type) return this.lang.translate('xrmForm.newOf', { name: this.names.label(type) });
    return this.menu.pages().find(one => one.route === address)?.name ?? '';
  }

  titleOf(one: ObjectSummary): string { return this.names.shipped(titleOf(one, this.lang.current())); }

  private sorted(options: ComboOption[] | undefined): ComboOption[] | null {
    const locale = this.lang.intlLocale();
    return options?.sort((a, b) => compareText(a.label, b.label, locale)) ?? null;
  }
}

/** Whether an address is a record's own form, where a row leads by itself. */
export function opensRecord(address: string, entity: string | null): boolean {
  return !!entity && address === recordAddress(entity, '{id}').replace('%7Bid%7D', '{id}');
}
