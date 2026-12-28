import { Location } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, newId, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import {
  CanvasComponent, DesignChecksComponent, DesignerComponent, PartDirective, PartSettingsComponent, PartsComponent, ToolListComponent, designError,
} from '@attome/xrm/canvas';
import type { CanvasNode, DesignCheck, DesignDevice, PartField, Tool } from '@attome/xrm/canvas';
import { AdminService, fieldTypeIcon } from '@attome/xrm/core/admin/data';
import type { AttributeMeta, EntityDetail } from '@attome/xrm/core/admin/data';
import { PlanSectionComponent, gridClass } from '@attome/xrm/core/entity/plan-form';
import type { PlanRelated } from '@attome/xrm/core/entity/plan-form';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { ModelService } from '@attome/xrm/model';
import type { ModelCommand } from '@attome/xrm/model';

import {
  DesignDoc, DesignNode, FormCheck, FormDoc, MOST_COLUMNS, checkForm, fits, fromDesign, placedFields, toDesign,
} from './form-doc';
import { ChosenForms, FormUse, opensRecords } from './form-use.service';

type Language = 'en' | 'ar';
/** A lookup of another record type that points at this one. */
type Link = EntityDetail['referenced_by'][number];

/** Field types that take a whole row of the form. */
const WIDE: ReadonlySet<string> = new Set(['file', 'rich_text']);

/**
 * A12-T3 — the form designer, at `/xrm/admin/forms/:id/design` (`new` with
 * `?entity=<id>` starts one): a record form as people see it, its tabs,
 * sections, fields and lists moved and named in place. The record type's
 * other fields, tabs and sections, and the lists of records that point at it
 * are on the left; the settings of the chosen part, what is left to fix, and
 * which form records open with are on the right.
 *
 * Save writes the draft (`POST /api/v1/admin/model/form/{id}/commands`)
 * against its content hash; Publish saves first. A record type's first form
 * is named after it, which makes it the form its records open with where the
 * web app has none built in; any published form can be chosen instead
 * (`forms.runtime_entities`).
 */
@Component({
  selector: 'xrm-form-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent, DesignChecksComponent, DesignerComponent, MessageComponent, PartDirective, PartSettingsComponent, PartsComponent, PlanSectionComponent,
    ReactiveFormsModule, RouterLink, ToolListComponent, TranslatePipe,
  ],
  templateUrl: './form-designer.component.html',
  styleUrl: './form-designer.component.css',
})
export class FormDesignerComponent {
  private readonly model = inject(ModelService);
  private readonly admin = inject(AdminService);
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly forms = inject(FormUse);
  private readonly location = inject(Location);

  /** The form (route parameter); `new` starts one. */
  readonly id = input.required<string>();
  /** The record type a new form is for (`?entity=<id>`). */
  readonly entity = input<string | null>(null);
  /** What a new form is called (`?called=`); without it, it becomes its record type's own form. */
  readonly called = input<string | null>(null);

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly devices: readonly DesignDevice[] = ['desktop', 'phone'];
  protected readonly device = signal<DesignDevice>('desktop');
  protected readonly language = signal<Language | null>(null);
  protected readonly preview = signal<boolean | null>(false);
  protected readonly palettes = ['fields', 'layout', 'lists'] as const;
  protected readonly palette = signal<(typeof this.palettes)[number]>('fields');
  protected readonly direction = computed(() => (this.language() === 'ar' ? 'rtl' : 'ltr'));
  protected readonly fits = fits;

  /** The form's own id; a new one has it from the start. */
  private objectId = '';
  readonly initial = signal<DesignDoc | null>(null);
  readonly current = signal<DesignDoc | null>(null);
  /** The stored document, for what the tree does not carry (record type, kind, targeting). */
  private readonly base = signal<FormDoc | null>(null);
  private readonly hash = signal('');
  private readonly savedName = signal('');
  protected readonly name = signal('');
  protected readonly state = signal<string | null>(null);
  protected readonly version = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  /** There is no such form, and no record type to start one for. */
  protected readonly missing = signal(false);

  private readonly detail = signal<EntityDetail | null>(null);
  private readonly schemas = signal<Partial<Record<Language, EntitySchema>>>({});
  private readonly chosenForms = signal<ChosenForms | null>(null);
  /** Whether it was published before: only then can records open with it. */
  protected readonly published = signal(false);

  // ── What the record type has ─────────────────────────────────

  protected readonly entityId = computed(() => this.base()?.entity ?? '');
  protected readonly entityName = computed(() => this.detail()?.logicalname ?? '');
  protected readonly typeName = computed(() => (this.entityName() ? this.names.type(this.entityName())?.name ?? this.detail()?.name ?? '' : ''));
  /** Whether the record type's fields are here, so that one which is not among them is gone. */
  protected readonly known = computed(() => !!this.detail());
  private readonly attributes = computed(() => new Map((this.detail()?.attributes ?? []).filter(a => a.is_active).map(a => [a.id, a] as const)));
  private readonly links = computed<readonly Link[]>(() => this.detail()?.referenced_by ?? []);
  /** The fields as the record form gets them, in the language shown. */
  private readonly schemaFields = computed(() => {
    const schema = this.schemas()[this.language() ?? 'en'] ?? this.schemas().en ?? this.schemas().ar;
    return new Map((schema?.fields ?? []).map(f => [f.id, f] as const));
  });

  protected fieldName(id: string | undefined): string {
    const field = this.attributes().get(id ?? '');
    return field ? this.schemaFields().get(field.id)?.display_name || field.name || field.logicalname : '';
  }

  // ── The form ─────────────────────────────────────────────────

  /** Its tabs; `null` for a form without. */
  protected readonly tabs = computed(() => {
    const parts = this.current()?.root.children ?? [];
    return parts.some(part => part.type === 'tab') ? parts : null;
  });
  private readonly pickedTab = signal(0);
  protected readonly openTab = computed(() => Math.min(this.pickedTab(), Math.max(0, (this.tabs()?.length ?? 1) - 1)));
  protected readonly openPath = computed(() => (this.tabs() ? `/root/children/${this.openTab()}` : null));

  /** What a tab, a section or a list is called in the language shown. */
  protected partName(node: DesignNode): string {
    const props = node.props ?? {};
    const arabic = typeof props['label_ar'] === 'string' ? props['label_ar'].trim() : '';
    if (this.language() === 'ar' && arabic) return arabic;
    return typeof props['label'] === 'string' ? props['label'].trim() : '';
  }

  /** The link a list follows. */
  private linkOf(node: DesignNode): Link | undefined {
    return this.links().find(link => (node.via ? link.attribute_id === node.via : link.entity_id === node.entity));
  }

  private linkName(link: Link): string {
    return this.names.type(link.entity)?.name ?? link.entity_name;
  }

  protected listName(node: DesignNode): string {
    const link = this.linkOf(node);
    return this.partName(node) || (link ? this.linkName(link) : '');
  }

  /** What any part is called, for the settings, for screen readers and as a place to move to. */
  protected readonly nameOf = (node: CanvasNode): string => {
    const part = node as DesignNode;
    switch (part.type) {
      case 'field': return this.fieldName(part.attribute) || this.lang.translate('formDesigner.fieldGone');
      case 'related': return this.listName(part);
      case 'form': return this.heading();
      default: return this.partName(part) || this.lang.translate('names.unnamed');
    }
  };

  /** A field that needs the full width, and every list, take a row of their own; lists come after the fields. */
  protected readonly placeOf = (node: CanvasNode): string => {
    const part = node as DesignNode;
    if (part.type === 'related') return 'grid-column: 1 / -1; order: 1';
    const field = this.attributes().get(part.attribute ?? '');
    const many = !!(field?.options as { multi?: boolean } | null | undefined)?.multi;
    return field && (WIDE.has(field.field_type) || many) ? 'grid-column: 1 / -1' : '';
  };

  protected fieldOf(node: DesignNode): AttributeMeta | undefined {
    return this.attributes().get(node.attribute ?? '');
  }

  protected iconOf(type: string): string {
    return fieldTypeIcon(type);
  }

  protected gridOf(node: DesignNode): string {
    return gridClass(Number(node.props?.['columns'] ?? 1));
  }

  protected sectionNote(node: DesignNode): string {
    const columns = Number(node.props?.['columns'] ?? 1);
    return [
      this.lang.translate('formDesigner.columnsOf', { count: columns }),
      ...(node.props?.['when'] === 'any_filled' ? [this.lang.translate('formDesigner.whenFilled')] : []),
      ...(node.props?.['folded'] ? [this.lang.translate('formDesigner.folded')] : []),
    ].join(' · ');
  }

  // ── What can be added ────────────────────────────────────────

  private readonly placed = computed(() => {
    const design = this.current();
    return design ? placedFields(design) : new Set<string>();
  });
  protected readonly fieldTools = computed<Tool[]>(() => [...this.attributes().values()].filter(a => !this.placed().has(a.id)).map(a => ({
    key: a.logicalname, label: this.fieldName(a.id), icon: fieldTypeIcon(a.field_type), note: this.lang.translate(`fieldTypes.${a.field_type}`),
    make: () => ({ type: 'field', attribute: a.id }),
  })));
  protected readonly layoutTools = computed<Tool[]>(() => [
    {
      key: 'section', label: this.lang.translate('formDesigner.section'), icon: 'las la-columns',
      note: this.lang.translate('formDesigner.sectionNote'), make: () => this.newSection(),
    },
    {
      key: 'tab', label: this.lang.translate('formDesigner.tab'), icon: 'las la-folder',
      note: this.lang.translate('formDesigner.tabNote'), make: () => this.newTab(), add: () => this.addTab(),
    },
  ]);
  protected readonly listTools = computed<Tool[]>(() => this.links().map(link => ({
    key: `${link.entity}.${link.attribute}`, label: this.linkName(link), icon: 'las la-list',
    note: this.lang.translate('formDesigner.through', { field: link.attribute_name || link.attribute }),
    make: () => ({ type: 'related', entity: link.entity_id, via: link.attribute_id, props: { label: '', label_ar: '' } }),
  })));

  private newSection(): DesignNode {
    return { type: 'section', props: { label: this.lang.translate('formDesigner.newSection'), label_ar: '', columns: 2, when: 'always' }, children: [] };
  }

  private newTab(): DesignNode {
    return { type: 'tab', props: { label: this.lang.translate('formDesigner.newTab'), label_ar: '' }, children: [this.newSection()] };
  }

  /** One more tab. On a form without tabs, what is on it becomes the first of two. */
  protected addTab(event?: Event): boolean {
    event?.stopPropagation();
    const parts = this.current()?.root.children ?? [];
    const canvas = this.canvas();
    if (!canvas) return false;
    if (this.tabs() || !parts.length) {
      const path = `/root/children/${parts.length}`;
      return canvas.exec({ op: 'add', path, value: this.newTab() }, path);
    }
    const said = this.lang.translate('xrmForm.tabs.details');
    const first: DesignNode = { type: 'tab', key: 'xrmForm.tabs.details', said, props: { label: said, label_ar: '' }, children: [...parts] };
    return canvas.exec({ op: 'set', path: '/root/children', value: [first, this.newTab()] }, '/root/children/1');
  }

  protected chooseTab(index: number, event: Event): void {
    event.stopPropagation();
    this.pickedTab.set(index);
    this.canvas()?.select(`/root/children/${index}`);
  }

  /** While something is dragged over a tab, that tab opens. */
  protected peek(index: number): void {
    this.pickedTab.set(index);
  }

  /** The tab holding what was chosen opens. */
  protected follow(paths: string[]): void {
    const tab = this.tabs() && paths.at(-1)?.match(/^\/root\/children\/(\d+)/);
    if (tab) this.pickedTab.set(Number(tab[1]));
  }

  protected onChanged(doc: unknown): void {
    this.current.set(doc as DesignDoc);
    this.notice.set(null);
  }

  // ── Settings of the chosen part ──────────────────────────────

  protected readonly part = computed(() => (this.canvas()?.focus()?.node as DesignNode | undefined) ?? null);
  protected readonly partNote = computed(() => {
    const part = this.part();
    if (part?.type === 'related') {
      const link = this.linkOf(part);
      return link ? this.lang.translate('formDesigner.listOf', { type: this.linkName(link), field: link.attribute_name || link.attribute }) : '';
    }
    return part && part.type !== 'form' && part.type !== 'field' ? this.lang.translate(`formDesigner.${part.type}`) : '';
  });
  protected readonly partFields = computed<PartField[]>(() => {
    const part = this.part();
    if (!part || part.type === 'field') return [];
    const say = (key: string, args?: Record<string, string | number>): string => this.lang.translate(`formDesigner.${key}`, args);
    const link = part.type === 'related' ? this.linkOf(part) : undefined;
    const fields: PartField[] = [
      { key: 'label', label: say('name'), ...(link ? { hint: say('listNameHint', { type: this.linkName(link) }) } : {}) },
      { key: 'label_ar', label: say('nameArabic'), hint: say('nameArabicHint') },
    ];
    if (part.type !== 'section') return fields;
    return [
      ...fields,
      { key: 'columns', label: say('columns'), kind: 'choice', choices: Array.from({ length: MOST_COLUMNS }, (_, i) => ({ value: i + 1, label: say('columnsOf', { count: i + 1 }) })) },
      { key: 'when', label: say('when'), kind: 'choice', choices: [{ value: 'always', label: say('whenAlways') }, { value: 'any_filled', label: say('whenFilled') }] },
      { key: 'folded', label: say('folded'), kind: 'switch', hint: say('foldedHint') },
    ];
  });

  // ── What is left to fix ──────────────────────────────────────

  protected readonly checks = computed<FormCheck[]>(() => {
    const design = this.current();
    if (!design || !this.detail()) return [];
    const kind = this.base()?.form_kind ?? 'main';
    return checkForm(design, {
      fields: new Map([...this.attributes().values()].map(a => [a.id, { name: this.fieldName(a.id), required: a.is_required }] as const)),
      links: new Set(this.links().flatMap(link => [link.attribute_id, link.entity_id])),
      filled: kind === 'main' || kind === 'quick_create',
    });
  });

  protected readonly left = computed(() => this.checks().map(({ key, level, args, path }): DesignCheck => ({
    key, level, words: this.lang.translate(`formDesigner.check.${key}`, args), ...(path ? { show: () => this.canvas()?.select(path) } : {}),
  })));

  // ── Which form people see ────────────────────────────────────

  /** Named after its record type: its name is what makes it that type's form, so it stays. */
  protected readonly isOwn = computed(() => !!this.entityName() && this.name() === this.entityName());
  protected readonly use = computed<'this' | 'chosen' | 'soon' | 'other' | null>(() => {
    const entity = this.entityName();
    const chosen = this.chosenForms();
    const builtIn = entity ? this.forms.builtIn(entity) : undefined;
    if (!chosen || builtIn === undefined || (this.base()?.form_kind ?? 'main') !== 'main') return null;
    const form = { id: this.objectId, name: this.savedName(), entity, published: this.published() };
    if (opensRecords(form, chosen, builtIn)) return chosen[entity] ? 'chosen' : 'this';
    return opensRecords({ ...form, published: true }, chosen, builtIn) ? 'soon' : 'other';
  });

  protected useThis(form: boolean): void {
    this.busy.set(true);
    this.error.set(null);
    this.forms.choose(this.entityName(), form ? this.objectId : null).subscribe({
      next: chosen => { this.chosenForms.set(chosen); this.busy.set(false); },
      error: (e: ApiError) => this.failed(e),
    });
  }

  // ── Heading ──────────────────────────────────────────────────

  protected readonly heading = computed(() => (this.isOwn()
    ? this.lang.translate('formDesigner.formOf', { type: this.typeName() })
    : this.name()));
  protected readonly lead = computed(() => {
    const kind = this.lang.translate(`formDesigner.kind.${this.base()?.form_kind ?? 'main'}`);
    return this.isOwn() ? kind : [kind, this.typeName()].filter(Boolean).join(' · ');
  });

  // ── Preview ──────────────────────────────────────────────────

  /** The sections shown: those of the open tab, with the fields and lists the record form would draw. */
  protected readonly shownSections = computed(() => {
    const parts = this.current()?.root.children ?? [];
    const sections = this.tabs() ? parts[this.openTab()]?.children ?? [] : parts;
    const fields = this.schemaFields();
    return sections.map(section => ({
      heading: this.partName(section),
      columns: Number(section.props?.['columns'] ?? 1),
      folded: !!section.props?.['folded'],
      fields: (section.children ?? []).flatMap(part => fields.get(part.attribute ?? '') ?? []),
      lists: (section.children ?? []).flatMap((part): PlanRelated[] => {
        const link = part.type === 'related' ? this.linkOf(part) : undefined;
        return link ? [{ entity: link.entity, via: link.attribute, label: this.listName(part) }] : [];
      }),
    }));
  });
  /** Something to type into; nothing in it is saved. */
  protected readonly trial = computed(() => new FormGroup(Object.fromEntries(
    [...this.schemaFields().values()].map((f: FieldSchema) => [f.name, new FormControl<unknown>(f.field_type === 'bool' ? false : null)]),
  )));

  // ── Saving ───────────────────────────────────────────────────

  private readonly renamed = computed(() => !!this.hash() && this.name().trim() !== this.savedName());
  private readonly changed = computed(() => (this.canvas()?.stack().dirty() ?? false) || this.renamed());
  protected readonly dirty = computed(() => this.changed() || !this.hash());

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      const id = this.id();
      untracked(() => this.load(id));
    });
    // The fields' names in the language shown.
    effect(() => {
      const entity = this.entityName();
      const language = this.language();
      if (entity && language) untracked(() => this.loadSchema(entity, language));
    });
  }

  protected rename(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  save(then?: () => void): void {
    const design = this.current();
    const base = this.base();
    const stack = this.canvas()?.stack();
    if (!design || !base || this.busy()) return;
    const doc = fromDesign(design, base);
    const isNew = !this.hash();
    const name = this.name().trim() || this.entityName();
    const count = stack?.pending().length ?? 0;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.model.saveDraft('form', this.objectId, this.hash(), isNew || this.renamed() ? name : null, commandsOf(doc, base, isNew)).subscribe({
      next: saved => {
        stack?.saved(count);
        this.base.set(doc);
        this.hash.set(saved.content_hash);
        this.version.set(saved.version_no);
        this.name.set(name);
        this.savedName.set(name);
        this.state.set('draft');
        this.busy.set(false);
        // A reload opens the form that was just made, not another new one.
        if (isNew) this.location.replaceState(`/xrm/admin/forms/${this.objectId}/design`);
        then?.();
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  publish(): void {
    const broken = this.checks().find(check => check.level === 'error');
    if (broken) {
      this.error.set(this.lang.translate('canvas.fixFirst'));
      if (broken.path) this.canvas()?.select(broken.path);
      return;
    }
    if (this.dirty()) this.save(() => this.publishSaved());
    else this.publishSaved();
  }

  private publishSaved(): void {
    this.busy.set(true);
    this.error.set(null);
    this.model.publish('form', this.objectId).subscribe({
      next: done => {
        this.busy.set(false);
        this.version.set(done.version_no);
        this.state.set('published');
        this.published.set(true);
        this.forms.changed(this.entityName());
        this.notice.set(this.lang.translate(this.use() === 'other' ? 'formDesigner.publishedUnseen' : 'formDesigner.publishedSeen'));
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  private failed(e: ApiError): void {
    this.busy.set(false);
    this.error.set(designError(this.lang, e, !this.hash() || this.renamed()));
  }

  // ── Opening ──────────────────────────────────────────────────

  protected load(id: string): void {
    this.error.set(null);
    this.missing.set(false);
    this.initial.set(null);
    this.language.set(this.lang.current() === 'ar' ? 'ar' : 'en');
    if (id === 'new') {
      this.start(newId());
      return;
    }
    this.model.object('form', id).subscribe({
      next: form => {
        this.objectId = id;
        this.name.set(form.name);
        this.savedName.set(form.name);
        this.hash.set(form.content_hash);
        this.version.set(form.version_no);
        this.state.set(form.state);
        this.published.set(form.state === 'published' || form.version_no > 1);
        this.open(form.doc as FormDoc);
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.start(id);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** A new form for the record type in the address, with one empty section. */
  private start(id: string): void {
    const entity = this.entity();
    if (!entity) {
      this.missing.set(true);
      return;
    }
    this.objectId = id;
    this.name.set(this.called() ?? '');
    this.savedName.set('');
    this.hash.set('');
    this.version.set(null);
    this.state.set('draft');
    this.published.set(false);
    this.open({ entity, form_kind: 'main', sections: [{ label: 'xrmForm.tabs.details', columns: 2, fields: [] }] });
  }

  private open(doc: FormDoc): void {
    const design = toDesign(doc, key => this.lang.translate(key));
    this.pickedTab.set(0);
    this.schemas.set({});
    this.base.set(doc);
    this.initial.set(design);
    this.current.set(design);
    this.admin.getEntity(doc.entity).subscribe({
      next: detail => {
        this.detail.set(detail);
        // The first form of a record type is named after it: that makes it the type's form.
        if (!this.name()) this.name.set(detail.logicalname);
        if (!this.savedName()) this.savedName.set(this.name());
        this.forms.look(detail.logicalname);
        this.forms.chosen().subscribe({ next: chosen => this.chosenForms.set(chosen), error: () => this.chosenForms.set(null) });
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  private loadSchema(entity: string, language: Language): void {
    if (this.schemas()[language]) return;
    this.sdk.get<EntitySchema>(`/api/v1/schema/${encodeURIComponent(entity)}`, { query: { locale: language } }).subscribe({
      next: schema => this.schemas.update(all => ({ ...all, [language]: schema })),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}

/** The commands that turn the stored document into `doc`. */
function commandsOf(doc: FormDoc, base: FormDoc, isNew: boolean): ModelCommand[] {
  if (isNew) return Object.entries(doc).map(([key, value]) => ({ op: 'set' as const, path: `/${key}`, value }));
  return [
    ...(doc.tabs ? [{ op: 'set' as const, path: '/tabs', value: doc.tabs }] : [{ op: 'set' as const, path: '/sections', value: doc.sections ?? [] }]),
    ...(doc.tabs && base.sections ? [{ op: 'remove' as const, path: '/sections' }] : []),
    ...(!doc.tabs && base.tabs ? [{ op: 'remove' as const, path: '/tabs' }] : []),
  ];
}
