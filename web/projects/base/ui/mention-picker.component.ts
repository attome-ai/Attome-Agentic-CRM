import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe } from '@attome/base';
import { Subject, catchError, of, switchMap, timer } from 'rxjs';
import { ActiveMention, MentionCandidate, MentionSearch, WrittenMentions, activeMention } from './mentions';
import { hidePopover, placeBeside, showPopover } from './top-layer';

type Editor = HTMLTextAreaElement | HTMLInputElement;

let nextId = 0;

/**
 * Naming people, teams and records in any text field. Point `target` at a
 * textarea or input; typing `@` and a few letters there lists matches from
 * `search`, and choosing one (click, Enter or Tab) writes its name. The text
 * is saved with `written.toIds(…)`. Arrow keys move, Escape closes. The field
 * gets an `input` event, so whatever it is bound to sees the change.
 */
@Component({
  selector: 'base-mention-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div #panel class="menu combo-list" role="listbox" popover="manual" [id]="listId" [attr.aria-label]="'mentionPicker.label' | translate"
         [attr.data-testid]="open() ? 'mention-list' : null">
      @if (open()) {
        @for (c of candidates(); track c.kind + c.id; let i = $index) {
          <div role="option" tabindex="-1" data-testid="mention-option" [id]="listId + '-' + i" [attr.aria-selected]="i === active()"
               (mousedown)="$event.preventDefault()" (click)="choose(c)" (keydown.enter)="choose(c)">
            <span class="combo-label" dir="auto">{{ c.label }}</span>
            <span class="combo-note" dir="auto">{{ c.detail || ('mentionPicker.kind.' + c.kind | translate) }}</span>
          </div>
        } @empty {
          @if (searching()) { <p class="combo-none">{{ 'mentionPicker.searching' | translate }}</p> }
          @else { <p class="combo-none" data-testid="mention-none">{{ 'mentionPicker.none' | translate }}</p> }
        }
      }
    </div>
  `,
  styles: ':host { display: contents; }',
})
export class MentionPickerComponent {
  /** The field to watch. */
  readonly target = input.required<Editor>();
  /** Where candidates come from. */
  readonly search = input.required<MentionSearch>();
  /** The names written into the field so far. */
  readonly written = input.required<WrittenMentions>();
  /** Wait this long after typing stops before looking up. */
  readonly debounceMs = input(150);

  /** A name was put into the text. */
  readonly mentioned = output<MentionCandidate>();

  readonly open = signal(false);
  readonly searching = signal(false);
  readonly candidates = signal<MentionCandidate[]>([]);
  readonly active = signal(0);
  readonly listId = `mentions-${++nextId}`;

  private current: ActiveMention | null = null;
  private readonly queries = new Subject<string>();
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly follow = () => placeBeside(this.target(), this.panel().nativeElement, 'start');

  constructor() {
    this.queries.pipe(
      switchMap(query => timer(this.debounceMs()).pipe(
        switchMap(() => this.search()(query).pipe(catchError(() => of([] as MentionCandidate[])))),
      )),
      takeUntilDestroyed(),
    ).subscribe(found => {
      this.searching.set(false);
      this.candidates.set(found);
      this.active.set(0);
    });

    effect(onCleanup => {
      const field = this.target();
      field.setAttribute('aria-autocomplete', 'list');
      field.setAttribute('aria-controls', this.listId);
      const onInput = () => this.onInput(field);
      const onKey = (event: Event) => this.onKeydown(event as KeyboardEvent, field);
      const onBlur = () => this.close(field);
      field.addEventListener('input', onInput);
      field.addEventListener('keydown', onKey);
      field.addEventListener('blur', onBlur);
      onCleanup(() => {
        field.removeEventListener('input', onInput);
        field.removeEventListener('keydown', onKey);
        field.removeEventListener('blur', onBlur);
      });
    });
    inject(DestroyRef).onDestroy(() => this.stopFollowing());
  }

  /** Writes `c`'s name where the `@query` is. */
  choose(c: MentionCandidate): void {
    const field = this.target();
    const at = this.current;
    if (!at) return;
    const name = `${this.written().write(c)} `;
    const end = at.start + 1 + at.query.length;
    field.value = field.value.slice(0, at.start) + name + field.value.slice(end);
    const caret = at.start + name.length;
    field.setSelectionRange(caret, caret);
    this.close(field);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    this.mentioned.emit(c);
  }

  private onInput(field: Editor): void {
    const found = activeMention(field.value, field.selectionStart ?? field.value.length);
    this.current = found;
    if (!found) {
      this.close(field);
      return;
    }
    if (!this.open()) {
      this.open.set(true);
      field.setAttribute('aria-expanded', 'true');
      showPopover(this.panel().nativeElement);
      this.follow();
      window.addEventListener('resize', this.follow);
      window.addEventListener('scroll', this.follow, true);
    }
    this.searching.set(true);
    this.queries.next(found.query);
  }

  private onKeydown(event: KeyboardEvent, field: Editor): void {
    if (!this.open()) return;
    const count = this.candidates().length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (count) this.move((this.active() + (event.key === 'ArrowDown' ? 1 : -1) + count) % count, field);
        event.preventDefault();
        break;
      case 'Enter':
      case 'Tab': {
        const c = this.candidates()[this.active()];
        if (c) {
          event.preventDefault();
          this.choose(c);
        }
        break;
      }
      case 'Escape':
        event.preventDefault();
        this.close(field);
        break;
    }
  }

  private move(to: number, field: Editor): void {
    this.active.set(to);
    field.setAttribute('aria-activedescendant', `${this.listId}-${to}`);
    this.panel().nativeElement.querySelector(`#${this.listId}-${to}`)?.scrollIntoView?.({ block: 'nearest' });
  }

  private close(field: Editor): void {
    this.current = null;
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
    if (!this.open()) return;
    this.open.set(false);
    this.searching.set(false);
    this.candidates.set([]);
    hidePopover(this.panel().nativeElement);
    this.stopFollowing();
  }

  private stopFollowing(): void {
    window.removeEventListener('resize', this.follow);
    window.removeEventListener('scroll', this.follow, true);
  }
}
