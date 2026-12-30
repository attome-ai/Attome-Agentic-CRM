import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ATTOME_CONFIG, type ApiError, LangService, LocalFormat, TranslatePipe, UnsavedWork, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboComponent, type ComboOption, MenuComponent, MessageComponent } from '@attome/base/ui';
import {
  CanvasComponent, type CanvasNode, type DesignCheck, DesignChecksComponent, type DesignDevice, DesignerComponent, PartDirective, type PartField, PartSettingsComponent,
  PartsComponent, type Tool, ToolListComponent, type ToolPicture, Wanted, designError,
} from '@attome/xrm/canvas';
import { ContentBlockViewComponent } from '@attome/xrm/content/view';
import { RichTextEditorComponent } from '@attome/xrm/core/entity/fields';
import { FieldsPickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { QueryAdminService, answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { type Observable, firstValueFrom, forkJoin } from 'rxjs';

import { WEB_PAGES } from '../list/web-pages.component';
import { SeoService } from '../seo/seo.service';
import { type Block, ContentAdminService, type PageDetail } from '../services/content-admin.service';
import {
  MOST_COLUMNS, PARTS, type PageCheck, type PageDoc, type PageFacts, type PagePart, blockOf, blocksOf, checkPage, factsOf, fits, hasTitle, isBare, newPart, saysFirst, toDoc, whatIs,
} from '../web-page';
import { PageSearchComponent } from './page-search.component';
import { SaveTemplateComponent } from './save-template.component';

const DEVICES: readonly DesignDevice[] = ['desktop', 'tablet', 'phone'];
/** What can be added, each drawn on a field of 48 by 28. */
const DRAWN: Readonly<Record<(typeof PARTS)[number], ToolPicture>> = {
  heading: { solid: 'M6 8h30v7H6z', soft: 'M6 19h20v3H6z' },
  rich_text: { soft: 'M6 5h36v3H6zM6 11h34v3H6zM6 17h36v3H6zM6 23h22v3H6z' },
  image: { soft: 'M6 2h36v24H6z', solid: 'M10 22l9-11 6 7 4-4 9 8zM31 6a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0z' },
  alert: { soft: 'M5 6h38v16H5z', solid: 'M5 6h3v16H5zM13 12h22v4H13z' },
  columns: { soft: 'M5 3h17v22H5zM26 3h17v22H26z' },
  banner: { soft: 'M4 2h40v24H4z', solid: 'M13 7h22v4H13zM17 15h14v6H17z' },
  price: { soft: 'M12 1h24v26H12z', solid: 'M18 6h12v3H18zM16 13h16v7H16z' },
  quote: { solid: 'M6 7h7v7l-3 4H7l2-4H6zM15 7h7v7l-3 4h-3l2-4h-3z', soft: 'M26 8h16v3H26zM26 14h16v3H26zM26 20h9v3h-9z' },
  data_table: { solid: 'M5 3h38v5H5z', soft: 'M5 11h38v3H5zM5 17h38v3H5zM5 23h38v3H5z' },
  chart: { solid: 'M9 15h6v9H9zM20 8h6v16h-6zM31 12h6v12h-6z', line: 'M5 25h38' },
  form: { line: 'M7 3h34v6H7zM7 12h34v6H7z', solid: 'M7 21h15v5H7z' },
};
/** Parts whose content is records: only people who are signed in see them. */
const STAFF_ONLY: ReadonlySet<string> = new Set(['data_table', 'chart', 'form']);

/** The four things a page is saved as, each by itself, each as it was last kept. */
type Piece = 'page' | 'review' | 'search' | 'related';

/**
 * A web page under edit, at `/xrm/admin/content/pages/:id`: the page drawn as
 * it is read, its parts added from the left, and the settings of the chosen
 * part, or of the page itself, on the right. Saving keeps a draft; visitors
 * go on seeing the published version until somebody publishes.
 */
@Component({
  selector: 'xrm-web-page-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent, ComboComponent, ContentBlockViewComponent, DesignChecksComponent, DesignerComponent, FieldsPickerComponent, MenuComponent, MessageComponent, PageSearchComponent,
    PartDirective, PartSettingsComponent, PartsComponent, ReactiveFormsModule, RecordPickerComponent, RichTextEditorComponent, RouterLink, SaveTemplateComponent, ToolListComponent,
    TranslatePipe, TypePickerComponent,
  ],
  templateUrl: './web-page-editor.component.html',
  styleUrl: './web-page-editor.component.css',
})
export class WebPageEditorComponent {
  private readonly service = inject(ContentAdminService);
  private readonly seo = inject(SeoService);
  private readonly queryAdmin = inject(QueryAdminService);
  private readonly types = inject(EntityNames);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly lang = inject(LangService);
  private readonly site = inject(ATTOME_CONFIG).apiUrl;
  protected readonly format = inject(LocalFormat);

  /** The page (route parameter). */
  readonly id = input.required<string>();

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly devices = DEVICES;
  protected readonly device = signal<DesignDevice>('desktop');
  protected readonly preview = signal<boolean | null>(false);

  /** The page as the server has it now, apart from what is under edit. */
  protected readonly page = signal<PageDetail | null>(null);
  protected readonly initial = signal<PageDoc | null>(null);
  readonly current = signal<PageDoc | null>(null);
  private kept: Record<Piece, string> | null = null;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missing = signal(false);
  private readonly deleted = signal(false);
  protected readonly savingTemplate = signal(false);

  protected readonly back = computed(() => { const space = this.page()?.content_space_id; return space ? `${WEB_PAGES}?space=${space}` : WEB_PAGES; });
  protected readonly online = computed(() => { const page = this.page(); return page?.status === 'published' ? new URL(page.url_path, this.site || location.origin).href : null; });
  protected readonly dirty = computed(() => !this.deleted() && (this.canvas()?.stack().dirty() ?? false));
  /** Since when the version visitors see is online, while the draft says something else. */
  protected readonly behind = computed(() => {
    const page = this.page();
    if (page?.status !== 'published' || !page.published_at) return null;
    return this.dirty() || JSON.stringify(page.blocks_draft) !== JSON.stringify(page.blocks_published) ? this.format.moment(page.published_at) : null;
  });

  // ── The page itself ──────────────────────────────────────────

  protected readonly facts = computed<PageFacts>(() => factsOf(this.current() ?? { root: { type: 'page', props: { title: '', address: '', reviewBy: '', related: [], search: {} } } }));
  protected readonly blocks = computed<Block[]>(() => { const doc = this.current(); return doc ? blocksOf(doc) : []; });

  protected tell(key: 'title' | 'address' | 'reviewBy', event: Event, typing = false): void { this.setFact(key, (event.target as HTMLInputElement).value, typing); }
  protected setFact(key: keyof PageFacts, value: unknown, typing = false): void { this.canvas()?.setProp('/root', key, value, typing); }
  protected endTyping(): void { this.canvas()?.stack().endTyping(); }

  /** Which of the page's own sections somebody opened: what they show is read then. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  protected look(section: string, event: Event): void {
    if ((event.target as HTMLDetailsElement).open) this.opened.update(opened => new Set([...opened, section]));
  }

  protected readonly stats = answerTo(() => (this.opened().has('stats') ? this.id() : null), id => this.service.stats(id));

  private readonly turn = signal(0);
  protected readonly siblings = answerTo(() => {
    const space = this.opened().has('related') && this.page()?.content_space_id;
    return space ? { space, turn: this.turn() } : null;
  }, ({ space }) => this.service.pages(space));
  protected askAgain(): void { this.turn.update(turn => turn + 1); }
  protected readonly relatable = computed<ComboOption[] | null>(() => {
    const taken = new Set([this.id(), ...this.facts().related.map(({ id }) => id)]);
    return this.siblings.value()?.filter(({ id }) => !taken.has(id)).map(({ id, title, url_path }) => ({ value: id, label: title, note: url_path }))
      .sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale())) ?? null;
  });
  protected relate(option: ComboOption | null): void {
    if (option) this.setFact('related', [...this.facts().related, { id: option.value, title: option.label }]);
  }
  protected unrelate(id: string): void { this.setFact('related', this.facts().related.filter(one => one.id !== id)); }

  // ── Its parts ────────────────────────────────────────────────

  protected readonly fits = fits;
  protected readonly isBare = (part: PagePart) => isBare(part);
  protected readonly blockOf = (part: PagePart) => blockOf(part);
  protected readonly whatIs = (part: PagePart) => whatIs(part);
  protected readonly tools = computed<Tool[]>(() => PARTS.map(key => ({
    key, icon: '', picture: DRAWN[key], label: this.say(`parts.${key}`), note: STAFF_ONLY.has(key) ? this.lang.translate('webPage.staffOnly') : '',
    make: () => { const doc = this.current(); return newPart(key, key === 'heading' && doc && !hasTitle(doc) ? this.facts().title : undefined); },
  })));

  protected onChanged(doc: unknown): void {
    this.current.set(doc as PageDoc);
    this.notice.set(null);
  }

  /** What a part is called: after its words, else after what it is. */
  protected readonly nameOf = (node: CanvasNode | PagePart): string => {
    const part = node as PagePart;
    if (part.type === 'page') return this.facts().title;
    if (part.type === 'column') return this.say('columnNo', { n: this.format.number((this.canvas()?.placed().find(one => one.node === node)?.index ?? 0) + 1) });
    return saysFirst(part).slice(0, 60) || this.say(`parts.${whatIs(part)}`);
  };

  protected readonly part = computed(() => (this.canvas()?.focus()?.node as PagePart | undefined) ?? null);
  protected readonly partFields = computed<PartField[]>(() => {
    const part = this.part();
    const say = (key: string): string => this.say(`field.${key}`);
    switch (part ? whatIs(part) : null) {
      case 'heading': {
        const level = part?.props?.['level'];
        const levels = [1, 2, 3, ...(typeof level === 'number' && level > 3 ? [level] : [])];
        return [
          { key: 'text', label: say('text') },
          { key: 'level', kind: 'choice', label: say('level'), hint: say('levelHint'), choices: levels.map(value => ({ value, label: say(value > 3 ? 'smaller' : `levels.${value}`) })) },
        ];
      }
      case 'image': return [{ key: 'src', ltr: true, label: say('picture'), hint: say('pictureHint') }, { key: 'alt', label: say('alt'), hint: say('altHint') }];
      case 'alert': return [
        { key: 'message', kind: 'long', label: say('text') },
        { key: 'variant', kind: 'choice', label: say('kind'), choices: ['info', 'success', 'warning', 'danger'].map(value => ({ value, label: say(`kinds.${value}`) })) },
      ];
      case 'banner': return [
        { key: 'heading', label: say('heading') }, { key: 'body', kind: 'long', label: say('text') },
        { key: 'button_label', label: say('button') }, { key: 'href', ltr: true, label: say('leadsTo'), hint: say('leadsToHint') },
      ];
      case 'price': return [{ key: 'plan_name', label: say('plan') }, { key: 'price', label: say('price'), hint: say('priceHint') }, { key: 'description', kind: 'long', label: say('about') }];
      case 'quote': return [{ key: 'quote', kind: 'long', label: say('quote') }, { key: 'author', label: say('author') }];
      case 'data_table': return [{ key: 'page_size', kind: 'number', label: say('rows'), min: 1, max: 100 }];
      case 'form': return 'marketing_form_id' in (part?.props ?? {}) ? [] : [{ key: 'submit_label', label: say('button') }];
      default: return [];
    }
  });

  /** Sets one thing of the chosen part. */
  protected set(key: string, value: unknown): void {
    const path = this.canvas()?.focus()?.path;
    if (path) this.canvas()?.setProp(path, key, value);
  }
  protected text(key: string): string { const value = this.part()?.props?.[key]; return typeof value === 'string' ? value : ''; }

  /** The words of a text, in the editor for formatted text: what is written there goes to the page, and undoing brings it back. */
  protected readonly words = new FormGroup({ html: new FormControl<string | null>(null) });

  protected readonly queries = new Wanted(() => this.queryAdmin.listQueries(), this.lang);
  protected readonly queryChoices = computed<ComboOption[] | null>(() => this.queries.all()?.filter(({ is_active }) => is_active)
    .map(({ id, name, entity_logical_name: type }) => ({ value: id, label: this.types.shipped(name, type), note: type ? this.types.label(type) : null }))
    .sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale())) ?? null);

  protected readonly formFields = computed(() => { const fields = this.part()?.props?.['fields']; return Array.isArray(fields) ? fields as string[] : []; });
  /** Another record type has other fields. */
  protected setType(entity: string | null): void {
    const path = this.canvas()?.focus()?.path;
    if (!path || (entity ?? '') === this.text('entity')) return;
    this.canvas()?.exec([{ op: 'set', path: `${path}/props/entity`, value: entity ?? '' }, { op: 'set', path: `${path}/props/fields`, value: [] }]);
  }

  protected readonly roomForColumn = computed(() => { const part = this.part(); return part?.type === 'columns' && (part.children?.length ?? 0) < MOST_COLUMNS; });
  protected addColumn(): void {
    const focus = this.canvas()?.focus();
    if (focus) this.canvas()?.exec({ op: 'add', path: `${focus.path}/children/${(focus.node as PagePart).children?.length ?? 0}`, value: newPart('column') }, focus.path);
  }

  // ── What is left to do ───────────────────────────────────────

  private readonly checks = computed(() => { const doc = this.current(); return doc ? checkPage(doc) : []; });
  protected readonly todo = computed(() => this.checks().map(check => this.worded(check)));

  private worded({ key, level, path, part }: PageCheck): DesignCheck {
    return { key, level, words: this.say(`check.${key}`, { name: part ? this.nameOf(part) : '' }), ...(path ? { show: () => this.show(path) } : {}) };
  }
  private show(path: string): void {
    this.preview.set(false);
    this.canvas()?.select(path);
  }
  /** Leads to the part a finding of the search check is about. */
  protected showBlock(id: string): void {
    const found = this.canvas()?.placed().find(({ node }) => (node as PagePart).id === id);
    if (found) this.show(found.path);
  }
  /** Whether something on the page keeps it from being saved; says so. */
  private stopped(): boolean {
    if (!this.checks().some(({ level }) => level === 'error')) return false;
    this.notice.set(null);
    this.error.set(this.say('fixFirst'));
    return true;
  }

  constructor() {
    inject(UnsavedWork).watch(() => this.dirty());
    effect(() => { const id = this.id(); untracked(() => this.load(id)); });
    effect(() => { const type = this.part()?.type; if (type === 'data_table' || type === 'chart') untracked(() => this.queries.need()); });
    const html = this.words.controls.html;
    effect(() => {
      const value = this.part()?.type === 'rich_text' ? this.text('html') : '';
      untracked(() => { if ((html.value ?? '') !== value) html.setValue(value || null); });
    });
    html.valueChanges.pipe(takeUntilDestroyed()).subscribe(value => {
      const focus = this.canvas()?.focus();
      if (focus?.node['type'] === 'rich_text' && (value ?? '') !== this.text('html')) this.canvas()?.setProp(focus.path, 'html', value ?? '', true);
    });
  }

  // ── Opening ──────────────────────────────────────────────────

  protected load(id: string): void {
    this.error.set(null);
    this.notice.set(null);
    this.missing.set(false);
    this.deleted.set(false);
    this.page.set(null);
    this.initial.set(null);
    this.current.set(null);
    this.opened.set(new Set());
    this.preview.set(false);
    forkJoin({ page: this.service.page(id), related: this.service.related(id), search: this.seo.pageSeo(id) }).subscribe({
      next: ({ page, related, search }) => {
        const doc = toDoc({
          title: page.title, address: page.url_path, reviewBy: page.review_by ?? '', related: related.map(({ id: other, title }) => ({ id: other, title })), search: search.settings,
        }, page.blocks_draft);
        this.kept = this.pieces(doc);
        this.page.set(page);
        this.initial.set(doc);
        this.current.set(doc);
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  // ── Saving ───────────────────────────────────────────────────

  private pieces(doc: PageDoc): Record<Piece, string> {
    const { title, address, reviewBy, related, search } = factsOf(doc);
    return {
      page: JSON.stringify([title.trim(), address.trim(), blocksOf(doc)]), review: reviewBy, search: JSON.stringify(search), related: JSON.stringify(related.map(({ id }) => id)),
    };
  }

  /**
   * Sends what changed, one after the other: each carries the version the one
   * before it made. What has arrived is remembered, so that after a failure
   * only the rest is sent again.
   */
  private async send(id: string, doc: PageDoc): Promise<void> {
    const [now, kept] = [this.pieces(doc), this.kept!];
    const { title, address, reviewBy, related, search } = factsOf(doc);
    const version = (): number => this.page()!.row_version;
    const piece = async <T>(name: Piece, ask: () => Observable<T>, then: (answer: T) => void): Promise<void> => {
      if (now[name] === kept[name]) return;
      then(await firstValueFrom(ask()));
      kept[name] = now[name];
    };
    await piece('page', () => this.service.update(id, { title: title.trim(), url_path: address.trim(), blocks: blocksOf(doc) }, version()), page => this.page.set(page));
    await piece('review', () => this.service.setReviewBy(id, reviewBy || null, version()), page => this.page.set(page));
    await piece('search', () => this.seo.savePageSeo(id, search, version()), ({ row_version }) => this.page.update(page => page && { ...page, row_version }));
    await piece('related', () => this.service.setRelated(id, related.map(one => one.id)), () => undefined);
  }

  protected async save(): Promise<boolean> {
    const [doc, stack] = [this.current(), this.canvas()?.stack()];
    if (!doc || !stack || this.busy() || this.stopped()) return false;
    const pending = stack.pending().length;
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      await this.send(this.id(), doc);
      stack.saved(pending);
      this.notice.set(this.say('saved'));
      return true;
    } catch (failed) {
      const error = failed as ApiError;
      this.error.set(error.kind === 'conflict' && error.code !== 'version_conflict' ? this.say('addressTaken') : designError(this.lang, error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected async publish(): Promise<void> {
    if (this.busy() || this.stopped() || (this.dirty() && !await this.save())) return;
    const id = this.id();
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const { status } = await firstValueFrom(this.service.publish(id));
      this.page.set(await firstValueFrom(this.service.page(id)));
      this.notice.set(this.say(status === 'published' ? 'published' : 'sentForApproval'));
    } catch (failed) {
      this.error.set(this.lang.errorText(failed as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  protected keepAsTemplate(): void {
    if (!this.stopped()) this.savingTemplate.set(true);
  }
  protected templateKept(name: string): void {
    this.savingTemplate.set(false);
    this.error.set(null);
    this.notice.set(this.say('templateSaved', { name }));
  }

  protected async remove(): Promise<void> {
    const [title, back] = [this.page()?.title ?? '', this.back()];
    const sure = await this.dialogs.confirm({
      title: this.say('deleteAsk', { title }), message: this.say(this.online() ? 'deleteOnline' : 'deleteDraft'), confirmText: this.say('delete'), variant: 'danger',
    });
    if (!sure) return;
    this.service.remove(this.id()).subscribe({
      next: () => { this.deleted.set(true); void this.router.navigateByUrl(back); },
      error: (e: ApiError) => { this.notice.set(null); this.error.set(this.lang.errorText(e)); },
    });
  }

  private say(key: string, args?: Record<string, string>): string { return this.lang.translate(`webPages.${key}`, args); }
}
