import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ComboComponent } from '@attome/base/ui';
import type { ComboOption } from '@attome/base/ui';
import { RecordSearch } from '@attome/xrm/core/entity/pickers';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

/** What a line is about: a record, or words where no record fits. */
export interface LineItem { record: string | null; words: string | null }

/**
 * A line's product, or a description of something that is none. Typing finds
 * products; what is typed and is no product's name stays as words.
 */
@Component({
  selector: 'xrm-line-item',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent],
  template: `
    <base-combo free remote [options]="options()" [value]="record() ?? words()" [text]="name()" [loading]="loading()" [required]="!!(record() ?? words())"
                [invalid]="invalid()" [label]="label()" [placeholder]="placeholder()"
                (searched)="look($event)" (valueChange)="take($event)" (focusout)="writing.emit(false)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class LineItemComponent {
  private readonly records = inject(RecordSearch);
  private readonly names = inject(RecordNames);

  readonly entity = input.required<string>();
  readonly record = input<string | null>(null);
  readonly words = input<string | null>(null);
  readonly label = input('');
  readonly placeholder = input('');
  readonly invalid = input(false);
  readonly chosen = output<LineItem>();
  /** Somebody is typing words that are not taken yet. */
  readonly writing = output<boolean>();

  protected readonly options = signal<ComboOption[]>([]);
  protected readonly loading = signal(false);
  protected readonly name = computed(() => {
    const id = this.record();
    return id ? this.names.record(this.entity(), id) ?? this.words() ?? '' : this.words() ?? '';
  });
  private readonly asked = new Subject<string>();
  /** Words that were taken before the search for them had answered: they may be a product's name after all. */
  private early: string | null = null;

  constructor() {
    this.asked.pipe(
      debounceTime(200),
      switchMap(text => this.records.find(this.entity(), text).pipe(catchError(() => of<ComboOption[]>([])))),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(options => {
      this.options.set(options);
      this.loading.set(false);
      const named = this.early ? this.named(this.early) : undefined;
      this.early = null;
      if (named) this.chosen.emit({ record: named.value, words: named.label });
    });
  }

  protected look(text: string): void {
    this.early = null;
    this.writing.emit(!!text.trim());
    this.loading.set(true);
    this.options.set([]);
    this.asked.next(text.trim());
  }

  protected take(value: string | null): void {
    const option = this.options().find(one => one.value === value) ?? (value ? this.named(value) : undefined);
    if (!option && value && this.loading()) this.early = value;
    this.chosen.emit(option ? { record: option.value, words: option.label } : { record: null, words: value });
  }

  private named(words: string): ComboOption | undefined {
    const name = words.trim().toLocaleLowerCase();
    return this.options().find(one => one.label.toLocaleLowerCase() === name);
  }
}
