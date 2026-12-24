import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { type ApiError, BrandService, LangService, LocalFormat, SdkService, TranslatePipe, UnsavedWork, compareText } from '@attome/base';
import { ComboComponent, type ComboOption, MessageComponent } from '@attome/base/ui';
import {
  CanvasComponent, type CanvasNode, type DesignCheck, DesignChecksComponent, type DesignDevice, DesignerComponent, PartDirective, type PartField, PartSettingsComponent,
  PartsComponent, type Tool, ToolListComponent, type ToolPicture, designError,
} from '@attome/xrm/canvas';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';
import { catchError, forkJoin, map, of } from 'rxjs';

import { EmailBlockComponent } from './email-block.component';
import {
  type Email, type EmailCheck, type EmailDoc, type EmailNode, MOST_COLUMNS, NARROWEST, READERS, type Reader, TALLEST_SPACE, UNSUBSCRIBE, USUAL_COLOUR, USUAL_WIDTH, WIDEST,
  blockOf, checkEmail, fits, fromDoc, isUnsubscribe, newPart, readDesign, toDoc, widestPicture,
} from './email-design';
import { STARTERS, starterBlocks } from './email-starters';

/** The record type designs are kept in (marketing pack). */
export const DESIGNS = 'marketing_email_design';
/** Where the list of them is. */
export const DESIGN_LIST = '/xrm/marketing/email-designer';

const DEVICES: readonly DesignDevice[] = ['desktop', 'phone'];
/** What can be added, each drawn on a field of 48 by 28. */
const DRAWN: Readonly<Record<string, ToolPicture>> = {
  heading: { solid: 'M6 8h30v7H6z', soft: 'M6 19h20v3H6z' },
  text: { soft: 'M6 5h36v3H6zM6 11h34v3H6zM6 17h36v3H6zM6 23h22v3H6z' },
  image: { soft: 'M6 2h36v24H6z', solid: 'M10 22l9-11 6 7 4-4 9 8zM31 6a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0z' },
  button: { solid: 'M12 7h24a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3z' },
  columns: { soft: 'M5 3h17v22H5zM26 3h17v22H26z' },
  divider: { line: 'M5 14h38' },
  spacer: { line: 'M8 4h32M8 24h32M24 9v10M21 11l3-3 3 3M21 17l3 3 3-3' },
  unsubscribe: { soft: 'M12 9h24v4H12z', line: 'M12 17h24' },
};
/** Where the words of a part are kept. */
const WORDS: Readonly<Record<string, string>> = { heading: 'text', text: 'text', button: 'label', image: 'alt' };
/** Kinds of fields that read well in a sentence. */
const SAYS: ReadonlySet<string> = new Set(['text', 'number']);

/**
 * E2-T1: the email designer, at `/xrm/marketing/email-designer/:id` (`new`
 * starts one, `?from=` with a ready design, `?copy=` with another email's):
 * the email drawn as the server writes it, its parts added from the left,
 * and the settings of the chosen part, or of the email itself, on the right.
 * What keeps it from being sent is listed there. The preview is the server's
 * own (`POST /api/v1/marketing/emails/preview`), for a contact or a lead, in
 * a frame that runs nothing.
 *
 * It is kept as a `marketing_email_design` record, whose `design` a campaign
 * or a journey sends (`attome_marketing::email_render::EmailDesign`).
 */
@Component({
  selector: 'xrm-email-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CanvasComponent, ComboComponent, DesignChecksComponent, DesignerComponent, EmailBlockComponent, MessageComponent, PartDirective, PartSettingsComponent, PartsComponent,
    RecordPickerComponent, RouterLink, ToolListComponent, TranslatePipe,
  ],
  templateUrl: './email-designer.component.html',
  styleUrl: './email-designer.component.css',
})
export class EmailDesignerComponent {
  private readonly records = inject(EntityService);
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly brand = inject(BrandService);
  private readonly types = inject(EntityNames);
  private readonly people = inject(RecordNames);
  private readonly location = inject(Location);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The email (route parameter); `new` starts one. */
  readonly id = input.required<string>();
  /** The ready design a new one starts with, or the email it is a copy of. */
  readonly from = input<string | undefined>(undefined);
  readonly copy = input<string | undefined>(undefined);

  protected readonly canvas = viewChild(CanvasComponent);
  protected readonly list = DESIGN_LIST;
  protected readonly devices = DEVICES;
  protected readonly device = signal<DesignDevice>('desktop');
  protected readonly preview = signal<boolean | null>(false);
  protected readonly narrowest = NARROWEST;
  protected readonly widest = WIDEST;

  readonly initial = signal<EmailDoc | null>(null);
  readonly current = signal<EmailDoc | null>(null);
  /** The record it is kept in; a new one has none until it is saved. */
  private readonly recordId = signal<string | null>(null);
  private readonly rowVersion = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missing = signal(false);

  // ── The email itself ─────────────────────────────────────────

  protected readonly email = computed<Email>(() => fromDoc(this.current() ?? { root: { type: 'email' } }));

  /** What the email is set to, as it stands in its field. */
  protected said(key: 'name' | 'subject' | 'width' | 'colour'): string { return String(this.current()?.root.props?.[key] ?? ''); }

  protected tell(key: 'name' | 'subject' | 'language' | 'colour', event: Event, typing = false): void {
    this.canvas()?.setProp('/root', key, (event.target as HTMLInputElement | HTMLSelectElement).value, typing);
  }
  protected widen(event: Event): void {
    const box = event.target as HTMLInputElement;
    const width = Math.min(WIDEST, Math.max(NARROWEST, Math.round(box.valueAsNumber) || USUAL_WIDTH));
    box.value = String(width);
    this.canvas()?.setProp('/root', 'width', width);
  }
  protected endTyping(): void { this.canvas()?.stack().endTyping(); }

  // ── What can be added ────────────────────────────────────────

  protected readonly fits = fits;
  protected readonly blockOf = (node: EmailNode) => blockOf(node);
  protected readonly tools = computed<Tool[]>(() => Object.entries(DRAWN).map(([key, picture]) => ({
    key, picture, icon: '', label: this.say(`blocks.${key}`),
    make: () => (key === 'unsubscribe'
      ? { type: 'button', props: { label: this.say('stop'), href: UNSUBSCRIBE, plain: true } } satisfies EmailNode
      : newPart(key as EmailNode['type'])),
  })));

  protected onChanged(doc: unknown): void {
    this.current.set(doc as EmailDoc);
    this.notice.set(null);
  }

  /** What a part is called: after its words, else after what it is. */
  protected readonly nameOf = (node: CanvasNode | EmailNode): string => {
    const { type, props } = node as EmailNode;
    if (type === 'column') return this.say('columnNo', { n: this.format.number((this.canvas()?.placed().find(part => part.node === node)?.index ?? 0) + 1) });
    const said = props?.[WORDS[type] ?? ''];
    return (typeof said === 'string' && said.trim().split('\n')[0].slice(0, 60)) || this.say(`blocks.${type}`);
  };

  /** How many versions a part has beside the usual one; none for a part that is the same for everybody. */
  protected versions(node: EmailNode): number {
    const block = node.type === 'dynamic' ? blockOf(node) : null;
    return block?.type === 'dynamic' ? block.variants?.length ?? 0 : 0;
  }
  protected counted(count: number): { count: number; n: string } { return { count, n: this.format.number(count) }; }

  // ── The chosen part ──────────────────────────────────────────

  protected readonly part = computed(() => (this.canvas()?.focus()?.node as EmailNode | undefined) ?? null);
  protected readonly unsubscribes = computed(() => isUnsubscribe(this.part()?.props?.['href']));
  protected readonly partFields = computed<PartField[]>(() => {
    const part = this.part();
    const say = (key: string): string => this.say(key);
    switch (part?.type) {
      case 'heading': return [
        { key: 'text', label: say('text') },
        { key: 'level', kind: 'choice', label: say('size'), choices: [1, 2, 3].map(value => ({ value, label: say(`sizes.${value}`) })) },
      ];
      case 'text': return [{ key: 'text', kind: 'long', label: say('text'), hint: say('textHint') }];
      case 'image': return [
        { key: 'src', ltr: true, label: say('picture'), hint: say('pictureHint') },
        { key: 'alt', label: say('alt'), hint: say('altHint') },
        { key: 'href', ltr: true, label: say('leadsTo'), hint: say('pictureLinkHint') },
        { key: 'full', kind: 'switch', label: say('full') },
        ...(part.props?.['full'] === false ? [{ key: 'width', kind: 'number', label: say('pictureWidth'), min: 20, max: widestPicture(this.email().design.width ?? USUAL_WIDTH) } as const] : []),
      ];
      case 'button': return [
        { key: 'label', label: say('label') },
        ...(this.unsubscribes() ? [] : [{ key: 'href', ltr: true, label: say('leadsTo'), hint: say('addressHint') }]),
        { key: 'plain', kind: 'switch', label: say('plain') },
      ];
      case 'spacer': return [{ key: 'height', kind: 'number', label: say('height'), min: 4, max: TALLEST_SPACE }];
      default: return [];
    }
  });

  /** The link gets an address of its own again. */
  protected leadElsewhere(): void {
    const path = this.canvas()?.focus()?.path;
    if (path) this.canvas()?.setProp(path, 'href', '');
  }

  protected readonly roomForColumn = computed(() => { const part = this.part(); return part?.type === 'columns' && (part.children?.length ?? 0) < MOST_COLUMNS; });
  protected addColumn(): void {
    const focus = this.canvas()?.focus();
    if (focus) this.canvas()?.exec({ op: 'add', path: `${focus.path}/children/${(focus.node as EmailNode).children?.length ?? 0}`, value: newPart('column') }, focus.path);
  }

  // ── Values of the reader ─────────────────────────────────────

  private readonly fields = answerTo(() => this.lang.current(), () => forkJoin(READERS.map(reader =>
    this.records.getSchema(reader).pipe(map(schema => schema.fields), catchError(() => of(null))))));
  /** What is known about a reader: what each value is called, and about whom it is known. */
  private readonly values = computed(() => {
    const values = new Map<string, { label: string; readers: Reader[]; says: boolean }>();
    this.fields.value()?.forEach((fields, at) => fields?.forEach(field => {
      const value = values.get(field.name) ?? { label: field.display_name, readers: [], says: SAYS.has(field.field_type) && !field.is_sensitive };
      value.readers.push(READERS[at]);
      values.set(field.name, value);
    }));
    return values;
  });
  protected readonly names = computed<Record<string, string>>(() => ({
    ...Object.fromEntries([...this.values()].map(([name, { label }]) => [name, label])), unsubscribe_url: this.say('unsubscribeAddress'),
  }));
  protected readonly choices = computed<ComboOption[]>(() => [...this.values()].filter(([, { says }]) => says)
    .map(([value, { label, readers }]) => ({ value, label, note: readers.length < READERS.length ? this.say('onlyOf', { type: this.types.label(readers[0]) }) : null }))
    .sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale())));
  protected readonly hasWords = computed(() => !!WORDS[this.part()?.type ?? '']);
  /** Counts what was put in: the next choice starts with an empty field. */
  protected readonly put = signal(0);

  /** Where somebody was last writing. */
  private caret: { path: string; key: string; at: number } | null = null;
  protected left(event: FocusEvent): void {
    const box = event.target as HTMLInputElement | HTMLTextAreaElement;
    const [key, path] = [box.dataset['prop'], this.canvas()?.focus()?.path];
    if (key && path && key === WORDS[this.part()?.type ?? '']) this.caret = { path, key, at: box.selectionStart ?? box.value.length };
  }

  /** Puts a value where somebody was writing, else at the end of the part's words. */
  protected insertValue(name: string): void {
    const focus = this.canvas()?.focus();
    const key = WORDS[this.part()?.type ?? ''];
    if (!focus || !key) return;
    const words = String(this.part()?.props?.[key] ?? '');
    const at = this.caret?.path === focus.path ? Math.min(this.caret.at, words.length) : words.length;
    const value = `{{ ${name} }}`;
    this.canvas()?.setProp(focus.path, key, words.slice(0, at) + value + words.slice(at));
    this.caret = { path: focus.path, key, at: at + value.length };
    this.put.update(count => count + 1);
  }

  // ── What is left to do ───────────────────────────────────────

  private readonly checks = computed(() => {
    const doc = this.current();
    const all = this.fields.value()?.every(Boolean);
    return doc ? checkEmail(doc, all ? new Map([...this.values()].map(([name, { readers }]) => [name, readers])) : null) : [];
  });
  protected readonly todo = computed(() => this.checks().map(check => this.worded(check)));
  /** What keeps it from being drawn at all: everything but a subject. */
  protected readonly inTheWay = computed(() => this.checks().filter(({ key, level }) => level === 'error' && key !== 'noSubject').map(check => this.worded(check)));

  private worded({ key, level, path, node, value }: EmailCheck): DesignCheck {
    return {
      key, level, words: this.say(`check.${key}`, { name: node ? this.nameOf(node) : '', value: value ?? '' }),
      ...(path ? { show: () => { this.preview.set(false); this.canvas()?.select(path); } } : {}),
    };
  }

  // ── Preview ──────────────────────────────────────────────────

  protected readonly readers = READERS.map(value => ({ value, label: computed(() => this.types.label(value)) }));
  protected readonly reader = signal<Reader>('contact');
  private readonly newest = answerTo(() => (this.preview() ? this.reader() : null),
    reader => this.records.list(reader, { limit: 1, sorts: [{ field: 'modified_at', dir: 'desc' }] }).pipe(map(({ data }) => ({ reader, id: data.at(0)?.id ?? null }))));
  /** Whom it is shown for: the one that changed last, until somebody takes another. */
  protected readonly person = linkedSignal<string | null>(() => { const found = this.newest.value(); return found?.reader === this.reader() ? found.id : null; });
  protected readonly nobody = computed(() => { const found = this.newest.value(); return found?.reader === this.reader() && !found.id && !this.person(); });
  protected readonly personName = computed(() => this.people.record(this.reader(), this.person()) ?? '');
  private readonly turn = signal(0);
  protected readonly shown = answerTo(() => {
    const person = this.person();
    this.turn();
    return this.preview() && person && !this.inTheWay().length ? { design: this.email().design, entity: this.reader(), person_id: person } : null;
  }, body => this.sdk.post<{ html: string }>('/api/v1/marketing/emails/preview', { body }));
  /** Shown in a frame with an empty sandbox: no script, no form, nothing of this page. */
  protected readonly frame = computed(() => { const html = this.shown.value()?.html; return html ? this.sanitizer.bypassSecurityTrustHtml(html) : null; });
  protected askAgain(): void { this.turn.update(turn => turn + 1); }

  // ── Saving ───────────────────────────────────────────────────

  private readonly own = answerTo(() => DESIGNS, type => this.records.getSchema(type));
  protected readonly mayChange = computed(() => this.own.value()?.allowed_actions?.includes(this.recordId() ? 'update' : 'create') ?? true);
  private readonly changed = computed(() => this.canvas()?.stack().dirty() ?? false);
  protected readonly dirty = computed(() => this.mayChange() && (this.changed() || !this.recordId()));

  constructor() {
    inject(UnsavedWork).watch(() => this.mayChange() && this.changed());
    effect(() => {
      const [id, from, copy] = [this.id(), this.from(), this.copy()];
      untracked(() => this.load(id, from, copy));
    });
  }

  protected save(): void {
    const stack = this.canvas()?.stack();
    if (!this.current() || !stack || this.busy()) return;
    const { name, subject, language, design } = this.email();
    if (!name) {
      this.error.set(this.say('nameNeeded'));
      this.canvas()?.select(null);
      afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('[data-email="name"]')?.focus(), { injector: this.injector });
      return;
    }
    const pending = stack.pending().length;
    const id = this.recordId();
    const data = { name, subject: subject || null, locale: language, design: JSON.stringify(design) };
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    (id ? this.records.update(DESIGNS, id, data, this.rowVersion() ?? undefined) : this.records.create(DESIGNS, data)).subscribe({
      next: record => {
        const stops = this.todo().filter(({ level }) => level === 'error').length;
        stack.saved(pending);
        this.recordId.set(record.id);
        this.rowVersion.set(record.row_version);
        this.busy.set(false);
        this.notice.set(stops ? this.say('savedUnfinished', this.counted(stops)) : this.say('saved'));
        // A reload opens the email that was just made, not another new one.
        if (!id) this.location.replaceState(`${DESIGN_LIST}/${record.id}`);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(designError(this.lang, e));
      },
    });
  }

  // ── Opening ──────────────────────────────────────────────────

  protected load(id: string, from?: string, copy?: string): void {
    this.error.set(null);
    this.notice.set(null);
    this.missing.set(false);
    this.initial.set(null);
    this.current.set(null);
    this.preview.set(false);
    this.recordId.set(null);
    this.rowVersion.set(null);
    if (id === 'new' && !copy) {
      const starter = STARTERS.find(one => one === from);
      this.start({
        name: starter ? this.say(`starters.${starter}.name`) : '', subject: starter ? this.say(`starters.${starter}.subject`) : '', language: this.lang.current() === 'ar' ? 'ar' : 'en',
        design: { blocks: starter ? starterBlocks(starter, key => this.lang.translate(key)) : [], primary_colour: this.brand.current()?.variables['--color-primary'] ?? USUAL_COLOUR },
      });
      return;
    }
    this.records.get(DESIGNS, copy && id === 'new' ? copy : id).subscribe({
      next: ({ id: record, row_version, data }) => {
        const text = (key: string): string => String(data[key] ?? '');
        const design = readDesign(data['design']);
        if (!design) this.error.set(this.say('unreadable'));
        if (id !== 'new') {
          this.recordId.set(record);
          this.rowVersion.set(row_version);
        }
        this.start({
          name: id === 'new' ? this.say('copyOf', { name: text('name') }) : text('name'), subject: text('subject'),
          language: data['locale'] === 'ar' || design?.dir === 'rtl' ? 'ar' : 'en', design: design ?? { blocks: [] },
        });
      },
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  private start(email: Email): void {
    const doc = toDoc(email);
    this.initial.set(doc);
    this.current.set(doc);
  }

  private say(key: string, args?: Record<string, string | number>): string { return this.lang.translate(`emailDesigner.${key}`, args); }
}
