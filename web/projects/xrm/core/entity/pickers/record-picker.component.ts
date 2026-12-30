import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe } from '@attome/base';
import { ChoosesValue, ComboComponent, ComboOption, choosesValue } from '@attome/base/ui';
import type { ListFilter } from '@attome/xrm';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, Subject, catchError, debounceTime, of, switchMap } from 'rxjs';
import { RecordSearch } from './record-search';

/**
 * A person or another record, found by name: `<xrm-record-picker [(value)]="userId" />`
 * finds a colleague, `entity="account"` a customer. The value is the record's
 * id; what a person sees is its name.
 */
@Component({
  selector: 'xrm-record-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  providers: [choosesValue(() => RecordPickerComponent)],
  template: `
    <base-combo remote [options]="options()" [value]="value()" (valueChange)="take($event)" [text]="name()" [loading]="loading()" [failed]="failed()" (retry)="look(words())"
                [disabled]="isDisabled()" [required]="required()" [adds]="adds()" [invalid]="invalid()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
                [placeholder]="placeholder() || ((entity() === person ? 'pickers.person' : 'pickers.record') | translate)"
                (searched)="look($event)" (chosen)="chosen.emit($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class RecordPickerComponent extends ChoosesValue {
  private readonly records = inject(RecordSearch);
  private readonly names = inject(RecordNames);
  readonly person = PERSON;

  readonly entity = input(PERSON);
  /** Only records these conditions let through. */
  readonly only = input<readonly ListFilter[]>([]);
  /** Finds them in another way: among the products of a price list. */
  readonly find = input<((text: string) => Observable<ComboOption[]>) | null>(null);
  readonly required = input(false, { transform: booleanAttribute });
  /** Each choice is added to something else; the field itself is empty again. */
  readonly adds = input(false, { transform: booleanAttribute });
  readonly invalid = input(false);
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly chosen = output<ComboOption | null>();

  readonly options = signal<ComboOption[]>([]);
  readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly words = signal('');
  /** The chosen record's name, when the list does not hold it. */
  readonly name = computed(() => {
    const id = this.value();
    return id ? this.names.record(this.entity(), id) ?? '' : '';
  });
  private readonly asked = new Subject<string>();

  constructor() {
    super();
    this.asked.pipe(
      debounceTime(200),
      switchMap(text => (this.find()?.(text) ?? this.records.find(this.entity(), text, this.only())).pipe(catchError(() => of(null)))),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(options => {
      this.options.set(options ?? []);
      this.failed.set(!options);
      this.loading.set(false);
    });
  }

  look(text: string): void {
    this.words.set(text);
    this.loading.set(true);
    this.options.set([]);
    this.asked.next(text.trim());
  }
}
