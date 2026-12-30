import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { PopoverComponent } from '@attome/base/ui';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

/** A tag on a record (`TagView`). */
export interface RecordTag {
  id: string;
  name: string;
  colour: string | null;
  group_id: string | null;
  personal: boolean;
}

/** A suggestion while typing (`TagSuggestion`). */
export interface TagSuggestionItem {
  id: string;
  name: string;
  colour: string | null;
  personal: boolean;
  uses: number;
}

interface Page<T> { items: T[] }

/**
 * B4-T4: the tags under a record's name, each a link to the records that
 * carry it, and a small box to add one: it finds the existing tags (ignoring
 * case and Arabic diacritics) and makes a new one from what was typed. A
 * personal tag, which only its owner sees, wears a lock. Removing a shared
 * tag needs update access to the record, which the server checks.
 */
@Component({
  selector: 'xrm-record-tags',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PopoverComponent, RouterLink, TranslatePipe],
  template: `
    @if (!unknown()) {
      <ul class="chip-list" data-testid="record-tags" [attr.aria-label]="'recordTags.label' | translate">
        @for (tag of tags(); track tag.id) {
          <li class="chip" data-testid="record-tag" [style.--tag]="tag.colour">
            @if (tag.personal) { <i class="las la-lock" role="img" [attr.aria-label]="'recordTags.personal' | translate" [title]="'recordTags.personal' | translate"></i> }
            <a [routerLink]="['/xrm/tags', tag.id]" [queryParams]="{ name: tag.name }">{{ tag.name }}</a>
            <button type="button" class="chip-remove" [disabled]="busy()" [attr.aria-label]="'recordTags.remove' | translate: { tag: tag.name }" (click)="remove(tag)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
        <li>
          <base-popover #box icon="las la-tag" align="start" buttonClass="btn-text btn-sm" testId="record-tags-add"
                        [iconOnly]="tags().length > 0" [label]="'recordTags.add' | translate">
            <form class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); addTyped()">
              <label class="field">
                <span>{{ 'recordTags.find' | translate }}</span>
                <input type="text" data-testid="record-tags-input" autocomplete="off" maxlength="80" [value]="typed()" (input)="type($any($event.target).value)" />
              </label>
              @if (suggestions().length) {
                <ul class="chip-list">
                  @for (tag of suggestions(); track tag.id) {
                    <li><button type="button" class="btn btn-sm" [disabled]="busy()" [attr.data-suggestion]="tag.id" (click)="add({ tag_id: tag.id })">
                      @if (tag.personal) { <i class="las la-lock" aria-hidden="true"></i> }{{ tag.name }}
                    </button></li>
                  }
                </ul>
              }
              @if (typed().trim() && !known()) {
                <label class="checkbox-row"><input type="checkbox" [checked]="personal()" (change)="personal.set($any($event.target).checked)" />{{ 'recordTags.personal' | translate }}</label>
              }
              <button type="submit" class="btn-primary" data-testid="record-tags-save" [disabled]="busy() || !typed().trim()">
                {{ (known() ? 'recordTags.addNamed' : 'recordTags.create') | translate: { tag: typed().trim() } }}
              </button>
            </form>
          </base-popover>
        </li>
      </ul>
    }
    @if (error(); as message) { <p class="field-error" role="alert">{{ message }}</p> }
  `,
  styles: `
    ul { align-items: center; }
    .chip[style*='--tag'] { background: color-mix(in srgb, var(--tag) 16%, var(--color-bg-alt)); color: color-mix(in srgb, var(--tag) 45%, var(--color-text-primary)); }
    .chip > a { color: inherit; text-decoration: none; }
    .chip > a:hover { text-decoration: underline; }
  `,
})
export class RecordTagsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();

  readonly tags = signal<RecordTag[]>([]);
  /** The tags could not be read: then nothing is shown, rather than that there are none. */
  protected readonly unknown = signal(false);
  readonly typed = signal('');
  readonly personal = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);

  private readonly found = signal<TagSuggestionItem[]>([]);
  private readonly typing = new Subject<string>();
  /** The tags that fit what is typed and are not on the record yet. */
  readonly suggestions = computed(() => this.found().filter(tag => !this.tags().some(one => one.id === tag.id)));
  /** The tag of exactly this name. */
  readonly known = computed(() => {
    const name = this.typed().trim().toLowerCase();
    return this.found().find(tag => tag.name.toLowerCase() === name) ?? null;
  });

  constructor() {
    effect(onCleanup => {
      const sub = this.sdk.get<Page<RecordTag>>(this.path()).subscribe({
        next: page => { this.tags.set(page.items); this.unknown.set(false); },
        error: () => this.unknown.set(true),
      });
      onCleanup(() => sub.unsubscribe());
    });
    this.typing.pipe(
      debounceTime(200),
      switchMap(text => text.trim()
        ? this.sdk.get<Page<TagSuggestionItem>>('/api/v1/tags/suggest', { query: { q: text.trim() } }).pipe(catchError(() => of({ items: [] })))
        : of({ items: [] })),
      takeUntilDestroyed(),
    ).subscribe(page => this.found.set(page.items));
  }

  private path(): string {
    return `/api/v1/${encodeURIComponent(this.entity())}/${encodeURIComponent(this.recordId())}/tags`;
  }

  type(text: string): void {
    this.typed.set(text);
    this.typing.next(text);
  }

  /** The tag of the name typed, a new one when there is none. */
  addTyped(): void {
    const name = this.typed().trim();
    const known = this.known();
    if (name) this.add(known ? { tag_id: known.id } : { name, personal: this.personal() });
  }

  add(tag: { tag_id: string } | { name: string; personal: boolean }): void {
    if (this.busy()) return;
    this.begin();
    this.sdk.post<Page<RecordTag>>(this.path(), { body: tag }).subscribe({
      next: page => {
        this.tags.set(page.items);
        this.type('');
        this.busy.set(false);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  remove(tag: RecordTag): void {
    if (this.busy()) return;
    this.begin();
    this.sdk.delete(`${this.path()}/${encodeURIComponent(tag.id)}`).subscribe({
      next: () => {
        this.tags.update(all => all.filter(one => one.id !== tag.id));
        this.busy.set(false);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private begin(): void {
    this.busy.set(true);
    this.error.set(null);
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.error.set(this.lang.errorText(e));
  }
}
