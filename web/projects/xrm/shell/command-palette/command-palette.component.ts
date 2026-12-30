import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, output, signal, untracked, viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router } from '@angular/router';
import { CommandRegistry, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, closeModalDialog, showModalDialog } from '@attome/base/ui';
import { HOME_ROUTE, MenuService, humanise } from '@attome/xrm/core/admin/data';
import { FavouritesService, type Kept, entityFormRoute, keptAs } from '@attome/xrm/core/entity/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import {
  DEBOUNCE_MS, MIN_QUERY_LENGTH, SearchHit, SearchPassage, SearchPassageComponent, SearchService, groupHits,
} from '@attome/xrm/search/omni';
import { Subscription } from 'rxjs';
import { ScanFindComponent } from '../scan-find/scan-find.component';
import { PaletteUses, entityMatchesPrefix, isQuestion, nameMatch, parsePaletteQuery, rankByUse } from './palette';

/** One line of the search: what it is, and what picking it does. */
interface PaletteItem {
  id: string;
  name: string;
  /** Where a page stands, or what a record says about itself. */
  note: string;
  /** The text a record was found by, where its name does not have the words. */
  passage?: SearchPassage;
  icon: string;
  /** The open page's own command. */
  context?: boolean;
  /** The search stays open and says what came of it. */
  stays?: boolean;
  run: () => void;
}

interface PaletteGroup {
  id: string;
  /** Empty for a line that stands alone: asking the copilot, every result. */
  name: string;
  items: (PaletteItem & { at: number })[];
}

/** The most records and pages one search lists. */
const MAX_RECORDS = 10;
const MAX_PAGES = 6;
const MAX_COMMANDS = 6;
const MAX_RECENT = 8;

/**
 * The app's one search (Ctrl+K, double Shift, or the field in the top bar):
 * records, pages and commands in one list. Empty, it offers the open page's
 * commands, what this person pinned and what they opened lately, and to keep
 * the open page as a favourite. `>` lists commands only and `acc:` searches
 * the accounts only. A question is also offered to the copilot.
 *
 * The focus stays in the field; the arrow keys move the marked line and Enter
 * opens it (the ARIA combobox pattern).
 */
@Component({
  selector: 'xrm-command-palette',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ScanFindComponent, SearchPassageComponent, TranslatePipe],
  styleUrls: ['./command-palette.component.css'],
  templateUrl: './command-palette.component.html',
})
export class CommandPaletteComponent {
  private readonly registry = inject(CommandRegistry);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);
  private readonly search = inject(SearchService);
  private readonly favourites = inject(FavouritesService);
  private readonly uses = inject(PaletteUses);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);

  /** A question for the copilot. */
  readonly asked = output<string>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  readonly open = computed(() => this.registry.palette() !== null);
  readonly query = signal('');
  readonly active = signal(0);

  /** What the search index found for the text, and how it went. */
  readonly hits = signal<SearchHit[]>([]);
  readonly state = signal<'idle' | 'searching' | 'done' | 'failed'>('idle');
  /** Part of the index did not answer. */
  readonly incomplete = signal(false);
  /** No record has every word that was typed; these are the closest. */
  readonly closest = signal(false);
  /** What came of a command that leaves the search open. */
  protected readonly said = signal('');
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: Subscription | null = null;

  private readonly parsed = computed(() => parsePaletteQuery(this.query()));

  readonly groups = computed<PaletteGroup[]>(() => {
    const { scope, text } = this.parsed();
    const words = text.toLowerCase();
    const groups: { id: string; name: string; items: PaletteItem[] }[] = [];
    const add = (id: string, nameKey: string, items: PaletteItem[]): void => {
      if (items.length) groups.push({ id, name: nameKey && this.lang.translate(nameKey), items });
    };
    if (scope === 'all' && !words) {
      add('here', 'shell.paletteHere', this.commands('').filter(c => c.context));
      add('pinned', 'shell.pinned', this.pinned());
      add('recent', 'shell.recentRecords', this.recent());
      add('page', '', this.keepHere());
    } else if (scope === 'commands') {
      add('commands', 'shell.paletteCommands', this.byUse(this.commands(words)));
    } else {
      if (scope === 'all') {
        // A sentence is offered to the copilot, which answers it from the data.
        if (isQuestion(text)) add('ask', '', [this.question(text)]);
        const commands = this.byUse(this.commands(words));
        add('here', 'shell.paletteHere', commands.filter(c => c.context));
        add('pages', 'shell.palettePages', this.pagesNamed(words));
        for (const group of this.records()) groups.push(group);
        if (this.hits().length) add('all', '', [this.everything(text)]);
        add('commands', 'shell.paletteCommands', commands.filter(c => !c.context).slice(0, MAX_COMMANDS));
      } else {
        for (const group of this.records()) groups.push(group);
      }
    }
    let at = 0;
    return groups.map(group => ({ ...group, items: group.items.map(item => ({ ...item, at: at++ })) }));
  });
  private readonly lines = computed(() => this.groups().flatMap(group => group.items));
  /** The marked line, always one that exists. */
  readonly marked = computed(() => Math.min(this.active(), this.lines().length - 1));

  constructor() {
    effect(() => {
      const text = this.registry.palette();
      const dialog = this.dialog().nativeElement;
      untracked(() => {
        if (text === null) {
          closeModalDialog(dialog);
          this.stop();
          return;
        }
        this.type(text);
        showModalDialog(dialog);
        setTimeout(() => this.field()?.nativeElement.focus());
      });
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  close(): void {
    this.registry.closePalette();
  }

  type(text: string): void {
    this.query.set(text);
    this.active.set(0);
    this.said.set('');
    this.find();
  }

  /** Asks the search index once typing pauses; a newer text drops the older answer. */
  find(): void {
    this.stop();
    const { scope, text, entityPrefix } = this.parsed();
    if (scope === 'commands' || text.length < MIN_QUERY_LENGTH) {
      this.hits.set([]);
      this.state.set('idle');
      this.closest.set(false);
      this.incomplete.set(false);
      return;
    }
    this.state.set('searching');
    this.timer = setTimeout(() => {
      // One type is asked for by its beginning, which the index cannot do: other types' hits are dropped here.
      this.request = this.search.search(text, { pageSize: entityPrefix ? 50 : MAX_RECORDS }).subscribe({
        next: answer => {
          this.hits.set((answer.items ?? [])
            .filter(hit => !entityPrefix || entityMatchesPrefix(hit.entity_logicalname, entityPrefix))
            .slice(0, MAX_RECORDS));
          this.closest.set(!!answer.relaxed && this.hits().length > 0);
          this.incomplete.set((answer.degraded ?? []).length > 0);
          this.state.set('done');
        },
        error: () => {
          this.hits.set([]);
          this.closest.set(false);
          this.incomplete.set(false);
          this.state.set('failed');
        },
      });
    }, DEBOUNCE_MS);
  }

  onKeydown(event: KeyboardEvent): void {
    const count = this.lines().length;
    const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (move && count) {
      event.preventDefault();
      this.active.set((this.marked() + move + count) % count);
      this.list()?.nativeElement.querySelector(`#pal-${this.active()}`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const line = this.lines()[this.marked()];
      if (line) this.pick(line);
    }
  }

  pick(item: PaletteItem): void {
    this.uses.bump(item.id);
    if (!item.stays) this.close();
    item.run();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.request?.unsubscribe();
    this.request = null;
  }

  private byUse(items: PaletteItem[]): PaletteItem[] {
    return rankByUse(items, id => this.uses.count(id));
  }

  private commands(words: string): PaletteItem[] {
    const all: PaletteItem[] = this.registry.commands().map(command => ({
      id: `cmd:${command.id}`, name: this.lang.translate(command.labelKey), note: '',
      icon: command.icon ?? 'las la-play', context: command.context ?? false, run: command.run,
    }));
    return [...all, ...this.keepHere()].filter(command => !words || nameMatch(command.name, words) > 0);
  }

  /** The open page as a favourite; Home is at hand anyway. */
  private keepHere(): PaletteItem[] {
    const url = this.menu.url();
    if (!url.startsWith('/xrm/') || url.split('?')[0] === HOME_ROUTE) return [];
    const page = keptAs(url);
    return [{
      id: 'cmd:page.favourite', name: this.lang.translate(this.favourites.holding(page) ? 'shell.dropPage' : 'shell.keepPage'), note: '',
      icon: 'las la-star', stays: true, run: () => void this.keep(page),
    }];
  }

  /** A record is kept under the name it has by then, any other page under its title. */
  private async keep(page: Kept): Promise<void> {
    const title = page.kind === 'record' ? null : this.document.querySelector('h1')?.textContent?.trim() || page.ref;
    const kept = await this.favourites.toggle(page, title);
    if (kept !== null) this.said.set(this.lang.translate(kept ? 'shell.favouriteAdded' : 'shell.favouriteGone'));
  }

  private pagesNamed(words: string): PaletteItem[] {
    const found = this.menu.pages()
      .map(page => ({ page, match: nameMatch(page.name, words) }))
      .filter(entry => entry.match > 0)
      .sort((a, b) => b.match - a.match)
      .map(({ page }) => ({
        id: page.route, name: page.name, note: page.where.join(' / '), icon: page.icon,
        run: () => void this.router.navigateByUrl(page.route),
      }));
    return this.byUse(found).slice(0, MAX_PAGES);
  }

  /** The records found, by type; the type of the best match first. */
  private records(): { id: string; name: string; items: PaletteItem[] }[] {
    return groupHits(this.hits()).map(group => {
      const name = this.typeName(group.entity);
      return {
        id: `type:${group.entity}`, name,
        items: group.hits.map(hit => ({
          id: `rec:${hit.entity_logicalname}:${hit.record_id}`,
          name: hit.title || this.lang.translate('omniSearch.untitled'), note: hit.subtitle ?? '', passage: hit.passages?.[0],
          icon: this.typeIcon(group.entity), run: () => this.openRecord(hit.entity_logicalname, hit.record_id),
        })),
      };
    });
  }

  private pinned(): PaletteItem[] {
    return this.favourites.pinned().map((item, i) => ({
      id: `pin-${item.id}`, name: item.label || (item.entity ? this.typeName(item.entity) : item.ref), note: `Ctrl+${i + 1}`,
      icon: item.entity ? this.typeIcon(item.entity) : 'las la-link', run: () => this.favourites.open(item),
    }));
  }

  private recent(): PaletteItem[] {
    return this.favourites.recent().filter(item => !item.deleted).slice(0, MAX_RECENT).map(item => ({
      id: `recent-${item.entity}-${item.record_id}`, name: item.label || this.lang.translate('omniSearch.untitled'),
      note: this.typeName(item.entity), icon: this.typeIcon(item.entity), run: () => this.openRecord(item.entity, item.record_id),
    }));
  }

  private question(text: string): PaletteItem {
    return {
      id: 'cmd:copilot.ask', name: this.lang.translate('shell.paletteAsk', { text }),
      note: this.lang.translate('shell.paletteAskSub'), icon: 'las la-robot', run: () => this.asked.emit(text),
    };
  }

  /** Leads from the best ten to the page with every result. */
  private everything(text: string): PaletteItem {
    return {
      id: 'cmd:search.all', name: this.lang.translate('shell.paletteAll', { text }), note: '', icon: 'las la-search',
      run: () => void this.router.navigate(['/xrm/search'], { queryParams: { q: text } }),
    };
  }

  private typeName(entity: string): string {
    return this.menu.listName(entity) ?? this.names.type(entity)?.name ?? humanise(entity);
  }

  private typeIcon(entity: string): string {
    return this.menu.pages().find(page => page.route === `/xrm/entity/${entity}/list`)?.icon ?? 'las la-file-alt';
  }

  private openRecord(entity: string, id: string): void {
    void this.router.navigate(entityFormRoute(entity), { queryParams: { id } });
  }
}
