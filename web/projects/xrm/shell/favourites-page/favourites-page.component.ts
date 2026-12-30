import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { MenuService, humanise } from '@attome/xrm/core/admin/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { FavouritesService, MAX_PINNED } from '@attome/xrm/shell';
import type { FavouriteItem, FavouriteList, RecentItem } from '@attome/xrm/shell';

/**
 * The pages and records somebody keeps at hand (B9-T3): their own lists and
 * their teams', in the order they put them, with the pinned ones that open on
 * Ctrl+1 to 9, and the records they opened lately. A page or a record is
 * added from the search ("Add this page to favourites") or with a record's
 * star.
 */
@Component({
  selector: 'xrm-favourites-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  styleUrls: ['./favourites-page.component.css'],
  templateUrl: './favourites-page.component.html',
})
export class FavouritesPageComponent {
  protected readonly favourites = inject(FavouritesService);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);

  /** The list and index being dragged. */
  readonly dragging = signal<{ listId: string; index: number } | null>(null);

  constructor() {
    this.favourites.reload();
  }

  open(item: Pick<FavouriteItem, 'kind' | 'entity' | 'ref'>): void {
    this.favourites.open(item);
  }

  openRecent(item: RecentItem): void {
    this.open({ kind: 'record', entity: item.entity, ref: item.record_id });
  }

  itemLabel(item: FavouriteItem): string {
    return item.label || (item.entity ? this.typeName(item.entity) : item.ref);
  }

  /** What kind of record it is, in the menu's words. */
  typeName(entity: string): string {
    return this.menu.listName(entity) ?? this.names.type(entity)?.name ?? humanise(entity);
  }

  icon(item: Pick<FavouriteItem, 'kind'>): string {
    return item.kind === 'record' ? 'las la-file-alt' : item.kind === 'view' ? 'las la-list' : 'las la-link';
  }

  pinIndex(item: FavouriteItem): number {
    return this.favourites.pinned().findIndex(p => p.id === item.id) + 1;
  }

  canPin(list: FavouriteList, item: FavouriteItem): boolean {
    return item.pinned || list.items.filter(i => i.pinned).length < MAX_PINNED;
  }

  // ── Drag to reorder, within one list ──────────────────────────────────────
  onDragStart(list: FavouriteList, index: number, event: DragEvent): void {
    this.dragging.set({ listId: list.id, index });
    event.dataTransfer?.setData('text/plain', String(index));
  }

  onDragOver(list: FavouriteList, event: DragEvent): void {
    if (this.dragging()?.listId === list.id) event.preventDefault();
  }

  onDrop(list: FavouriteList, index: number, event: DragEvent): void {
    event.preventDefault();
    const from = this.dragging();
    this.dragging.set(null);
    if (from && from.listId === list.id && from.index !== index) {
      this.favourites.move(list, from.index, index);
    }
  }

  /** Keyboard reordering for those who do not drag: Alt+Up / Alt+Down. */
  onItemKeydown(list: FavouriteList, index: number, event: KeyboardEvent): void {
    if (!event.altKey) return;
    if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault();
      this.favourites.move(list, index, index - 1);
    } else if (event.key === 'ArrowDown' && index < list.items.length - 1) {
      event.preventDefault();
      this.favourites.move(list, index, index + 1);
    }
  }
}
