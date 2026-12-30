import { Injectable, type Signal, computed, inject } from '@angular/core';
import { LangService, compareText } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { Wanted } from '@attome/xrm/canvas';
import { AdminService, humanise } from '@attome/xrm/core/admin/data';
import { QueryService, ViewAdminService } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary, titleOf } from '@attome/xrm/model';
import { type Observable, map } from 'rxjs';

import type { GivenAs } from '../flow-steps';
import { WorkflowAdminService } from '../services/workflow-admin.service';

/** Settings that are chosen from a list. */
export type Listed = Extract<GivenAs, 'flow' | 'list' | 'calendar' | 'purpose' | 'template' | 'system' | 'action' | 'event'>;

const LISTED: ReadonlySet<string> = new Set<Listed>(['flow', 'list', 'calendar', 'purpose', 'template', 'system', 'action', 'event']);
export const isListed = (as: GivenAs | undefined): as is Listed => !!as && LISTED.has(as);

type Row = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
/** Lists that show inside a record. */
const INSIDE_A_RECORD = / \(Related\)$/;

/** What a step's settings are chosen from, by the names people know; each list is read once a setting asks for it. */
@Injectable()
export class FlowLists {
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly service = inject(WorkflowAdminService);
  private readonly admin = inject(AdminService);
  private readonly model = inject(ModelService);
  private readonly queries = inject(QueryService);
  private readonly views = inject(ViewAdminService);

  /** The steps that apps bring; a flow cannot be drawn without their names, so the page reads them itself. */
  readonly apps = new Wanted(() => this.service.stepHandlers(), this.lang);
  private readonly flows = new Wanted(() => this.service.listDefinitions(true), this.lang);
  private readonly lists = new Wanted(() => this.views.list(), this.lang);
  private readonly calendars = new Wanted(() => this.admin.listCalendars(), this.lang);
  private readonly purposes = new Wanted(() => this.rows('audit_consent_purpose'), this.lang);
  private readonly templates = new Wanted(() => this.rows('notification_template'), this.lang);
  private readonly systems = new Wanted(() => this.rows('integration_system'), this.lang);
  private readonly actions = new Wanted(() => this.model.all('custom_action'), this.lang);
  private readonly events = new Wanted(() => this.model.all('business_event'), this.lang);

  private readonly kept: Readonly<Record<Listed, Wanted<unknown>>> = {
    flow: this.flows, list: this.lists, calendar: this.calendars, purpose: this.purposes, template: this.templates, system: this.systems, action: this.actions, event: this.events,
  };

  need(what: Listed): void { this.kept[what].need(); }
  errorOf(what: Listed): string | null { return this.kept[what].error(); }

  /** What there is to choose from; null while it is read. */
  readonly choices: Readonly<Record<Listed, Signal<readonly ComboOption[] | null>>> = {
    flow: computed(() => this.sorted(this.flows.all()?.map(flow => ({
      value: flow.logicalname, label: this.names.shipped(flow.name), note: flow.published_version ? '' : this.lang.translate('flowDesigner.notPublished'),
    })))),
    list: computed(() => this.sorted(this.lists.all()?.filter(view => view.is_active && view.scope !== 'personal' && !INSIDE_A_RECORD.test(view.name))
      .map(view => ({ value: view.id, label: this.names.shipped(view.name, view.entity_name), note: this.names.label(view.entity_name) })))),
    calendar: computed(() => this.sorted(this.calendars.all()?.filter(one => one.is_active)
      .map(one => ({ value: one.id, label: (this.lang.current() === 'ar' && one.name_ar) || this.names.shipped(one.name), note: one.is_default ? this.lang.translate('flowDesigner.usualOne') : '' })))),
    purpose: computed(() => this.sorted(this.purposes.all()?.map(row => ({ value: text(row['key']), label: text(row['description']) || humanise(text(row['key'])) })))),
    // A template has a row for each of its languages.
    template: computed(() => this.sorted([...new Set(this.templates.all()?.map(row => text(row['template_key'])))].map(key => ({ value: key, label: humanise(key.replace(/\./g, ' ')) })), this.templates)),
    system: computed(() => this.sorted(this.systems.all()?.map(row => ({ value: text(row['name']), label: text(row['name']), note: humanise(text(row['kind'])) })))),
    action: computed(() => this.sorted(this.actions.all()?.filter(one => one.published).map(one => ({ value: `custom.${one.name}`, label: this.titleOf(one) })))),
    event: computed(() => this.sorted(this.events.all()?.filter(one => one.published).map(one => ({ value: one.name, label: this.titleOf(one), note: one.entity ? this.names.label(one.entity) : '' })))),
  };

  /** What a chosen one is called; as it is stored while that is not known. */
  nameOf(what: Listed, value: string): string { return this.choices[what]()?.find(one => one.value === value)?.label ?? (what === 'list' || what === 'calendar' ? '' : value); }

  /** The record type that a list is of. */
  typeOfList(id: string): string | null { return this.lists.all()?.find(view => view.id === id)?.entity_name ?? null; }

  /** The definition of an action or an event that a step names. */
  madeHere(what: 'action' | 'event', value: string): ObjectSummary | null {
    return (what === 'action' ? this.actions.all()?.find(one => `custom.${one.name}` === value) : this.events.all()?.find(one => one.name === value)) ?? null;
  }

  private titleOf(one: ObjectSummary): string {
    const title = titleOf(one, this.lang.current());
    return title === one.name ? humanise(one.name) : this.names.shipped(title);
  }

  private rows(entity: string): Observable<Row[]> {
    return this.queries.execute({ entity, page_size: 200 }).pipe(map(answer => answer.data.records as Row[]));
  }

  private sorted(options: ComboOption[] | undefined, read?: Wanted<unknown>): ComboOption[] | null {
    if (!options || (read && !read.all())) return null;
    const locale = this.lang.intlLocale();
    return options.filter(one => !!one.value).sort((a, b) => compareText(a.label, b.label, locale));
  }
}
