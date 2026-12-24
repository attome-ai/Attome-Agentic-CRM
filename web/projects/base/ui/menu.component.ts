import { booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, Directive, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { hidePopover, placeBeside, showPopover } from './top-layer';

/** A button and the panel it opens, in the top layer. */
@Directive()
abstract class Opens {
  readonly label = input.required<string>();
  readonly icon = input('');
  /** Only the icon shows; the label becomes the button's name and tooltip. */
  readonly iconOnly = input(false, { transform: booleanAttribute });
  /** Shown on the button instead of the label (a person's initial, say); the label still names it. */
  readonly short = input('');
  readonly buttonClass = input('btn');
  readonly panelClass = input('');
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Which edge of the button the panel lines up with. */
  readonly align = input<'start' | 'end'>('end');
  readonly testId = input('');
  readonly opened = output<void>();
  readonly closed = output<void>();

  readonly isOpen = signal(false);
  /** Whether the label stands on the button. */
  protected readonly named = computed(() => !this.iconOnly() && !this.short());
  protected readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  protected readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private size: ResizeObserver | null = null;
  private readonly follow = () => { if (this.isOpen()) placeBeside(this.trigger().nativeElement, this.panel().nativeElement, this.align()); };

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopFollowing());
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen() || this.disabled()) return;
    const panel = this.panel().nativeElement;
    showPopover(panel);
    this.isOpen.set(true);
    this.follow();
    window.addEventListener('resize', this.follow);
    window.addEventListener('scroll', this.follow, true);
    // What it holds is drawn after it opens, and may still grow when its data arrives.
    if (typeof ResizeObserver !== 'undefined') {
      this.size = new ResizeObserver(this.follow);
      this.size.observe(panel);
    }
    this.opened.emit();
    this.focusFirst(panel);
  }

  close(returnFocus = true): void {
    if (!this.isOpen()) return;
    hidePopover(this.panel().nativeElement);
    this.settle();
    if (returnFocus) this.trigger().nativeElement.focus();
  }

  /** The browser closed it (Escape, or a click elsewhere). */
  onToggle(event: Event): void {
    if ((event as ToggleEvent).newState === 'closed') this.settle();
  }

  protected abstract focusFirst(panel: HTMLElement): void;

  private settle(): void {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.stopFollowing();
    this.closed.emit();
  }

  private stopFollowing(): void {
    this.size?.disconnect();
    this.size = null;
    window.removeEventListener('resize', this.follow);
    window.removeEventListener('scroll', this.follow, true);
  }
}

/**
 * A menu of actions: `<base-menu label="More"><button role="menuitem">…`.
 * Arrow keys move, Home and End jump, Escape closes, picking closes.
 */
@Component({
  selector: 'base-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'menu-host' },
  template: `
    <button #trigger type="button" [class]="buttonClass()" [disabled]="disabled()" [attr.aria-expanded]="isOpen()"
            [attr.aria-haspopup]="popupKind" [attr.aria-label]="named() ? null : label()" [attr.title]="named() ? null : label()"
            [attr.data-testid]="testId() || null" (click)="toggle()" (keydown.arrowDown)="$event.preventDefault(); open()">
      @if (icon()) { <i [class]="icon()" aria-hidden="true"></i> }
      @if (short(); as text) { <span aria-hidden="true">{{ text }}</span> }
      @if (named()) { <span>{{ label() }}</span><i class="las la-angle-down menu-caret" aria-hidden="true"></i> }
    </button>
    <div #panel [class]="'menu ' + panelClass()" role="menu" popover="auto" tabindex="-1" [attr.aria-label]="label()"
         (toggle)="onToggle($event)" (keydown)="onKeydown($event)" (click)="onPick($event)"><ng-content /></div>
  `,
})
export class MenuComponent extends Opens {
  readonly popupKind = 'menu';

  onKeydown(event: KeyboardEvent): void {
    const items = this.items();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = event.key === 'ArrowDown' ? (at + 1) % items.length
      : event.key === 'ArrowUp' ? (at - 1 + items.length) % items.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : -1;
    if (event.key === 'Tab') this.close(false);
    if (to < 0 || !items.length) return;
    event.preventDefault();
    items[to].focus();
  }

  onPick(event: Event): void {
    const item = (event.target as HTMLElement).closest?.('[role^="menuitem"]');
    if (item && !item.hasAttribute('data-keep-open')) this.close();
  }

  protected focusFirst(): void {
    this.items()[0]?.focus();
  }

  private items(): HTMLElement[] {
    return [...this.panel().nativeElement.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')];
  }
}

/** A small form or card a button opens. It stays open until it is dismissed. */
@Component({
  selector: 'base-popover',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'menu-host' },
  template: `
    <button #trigger type="button" [class]="buttonClass()" [disabled]="disabled()" [attr.aria-expanded]="isOpen()"
            [attr.aria-haspopup]="popupKind" [attr.aria-label]="named() ? null : label()" [attr.title]="named() ? null : label()"
            [attr.data-testid]="testId() || null" (click)="toggle()" (keydown.arrowDown)="$event.preventDefault(); open()">
      @if (icon()) { <i [class]="icon()" aria-hidden="true"></i> }
      @if (short(); as text) { <span aria-hidden="true">{{ text }}</span> }
      @if (named()) { <span>{{ label() }}</span><i class="las la-angle-down menu-caret" aria-hidden="true"></i> }
    </button>
    <div #panel [class]="'menu popover ' + panelClass()" role="dialog" popover="auto" tabindex="-1" [attr.aria-label]="label()" (toggle)="onToggle($event)">
      @if (isOpen()) { <ng-content /> }
    </div>
  `,
})
export class PopoverComponent extends Opens {
  readonly popupKind = 'dialog';

  protected focusFirst(panel: HTMLElement): void {
    setTimeout(() => {
      const first = panel.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea, button, a[href]');
      (first ?? panel).focus();
    });
  }
}
