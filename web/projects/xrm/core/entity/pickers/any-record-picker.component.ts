import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, inject, input, model, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { MenuService, listedType } from '@attome/xrm/core/admin/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, Subject, catchError, debounceTime, forkJoin, map, of, switchMap } from 'rxjs';
import { RecordSearch } from './record-search';

/** One record of any type. */
export interface RecordRef { entity: string; id: string }

/** How many records of each type one search shows. */
const EACH = 5;

/**
 * A record of one of several types, found by name in one box: what an activity
 * or a note is about. Each result says what it is. Without `among` it looks
 * through every record type the menu offers this person.
 */
@Component({
  selector: 'xrm-any-record-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    <base-combo remote [options]="options()" [value]="key()" [text]="name()" [loading]="loading()" [failed]="failed()" (retry)="look(words())" [disabled]="disabled()"
                [required]="required()" [invalid]="invalid()" [label]="label()" [inputId]="inputId()" [testId]="testId()"
                [placeholder]="placeholder() || ('pickers.record' | translate)" (searched)="look($event)" (chosen)="choose($event)" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class AnyRecordPickerComponent {
  private readonly records = inject(RecordSearch);
  private readonly names = inject(RecordNames);
  private readonly menu = inject(MenuService);

  readonly value = model<RecordRef | null>(null);
  /** The record types it may be, by API name. */
  readonly among = input<readonly string[]>([]);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly required = input(false, { transform: booleanAttribute });
  readonly invalid = input(false);
  readonly placeholder = input('');
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');

  protected readonly options = signal<ComboOption[]>([]);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly words = signal('');
  protected readonly key = computed(() => { const at = this.value(); return at ? `${at.entity}:${at.id}` : null; });
  protected readonly name = computed(() => {
    const at = this.value();
    if (!at) return '';
    const name = this.names.record(at.entity, at.id);
    const type = this.names.type(at.entity)?.name;
    return name ? (type ? `${name} (${type})` : name) : '';
  });
  private readonly types = computed(() => {
    const among = this.among();
    return among.length ? among : this.menu.pages().map(page => listedType(page.route)).filter(type => type !== null);
  });
  private readonly asked = new Subject<string>();

  constructor() {
    this.asked.pipe(
      debounceTime(250),
      switchMap(text => this.find(text)),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(options => {
      this.options.set(options ?? []);
      this.failed.set(!options);
      this.loading.set(false);
    });
  }

  protected look(text: string): void {
    this.words.set(text);
    this.loading.set(true);
    this.options.set([]);
    this.asked.next(text.trim());
  }

  protected choose(option: ComboOption | null): void {
    const [entity, id] = option?.value.split(':') ?? [];
    this.value.set(entity && id ? { entity, id } : null);
  }

  /** Every type at once; one that cannot be read adds nothing, null when none could be. With nothing typed only a short list of types is looked through. */
  private find(text: string): Observable<ComboOption[] | null> {
    const types = text ? this.types() : this.types().slice(0, 4);
    if (!types.length) return of([]);
    return forkJoin(types.map(entity => this.records.find(entity, text, [], EACH).pipe(
      map(found => found.map(({ value, label }) => ({ value: `${entity}:${value}`, label, note: this.names.type(entity)?.name ?? null }))),
      catchError(() => of(null)),
    ))).pipe(map(found => (found.some(Boolean) ? found.flatMap(options => options ?? []) : null)));
  }
}
