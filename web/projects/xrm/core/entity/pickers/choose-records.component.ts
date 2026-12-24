import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ModalComponent, type ComboOption } from '@attome/base/ui';
import { Subject, catchError, debounceTime, of, switchMap, tap } from 'rxjs';

import { RecordSearch } from './record-search';

/** How many records one search shows. */
const SHOWN = 50;

/**
 * Records of one type, found by name and ticked, to be added to something:
 * `<xrm-choose-records [open]="adding()" entity="role" [without]="ids()" [heading]="…" (chosen)="add($event)" (closed)="adding.set(false)" />`.
 * Whoever opened it adds them and closes it.
 */
@Component({
  selector: 'xrm-choose-records',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="heading()" testId="choose-records" (closed)="closed.emit()">
      <div class="field-stack">
        <input #text type="search" autofocus [attr.aria-label]="'ui.search' | translate" [placeholder]="'ui.search' | translate"
               (input)="look(text.value)" (keydown.enter)="$event.preventDefault()">
        @if (failed() || problem(); as why) {
          <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ why }}</p>
        }
        @if (!found()) {
          <p class="muted" role="status">{{ 'ui.loading' | translate }}</p>
        } @else if (!offered().length) {
          <p class="muted" role="status">{{ 'ui.nothingFound' | translate }}</p>
        } @else {
          <ul class="row-list" data-testid="choose-list">
            @for (option of offered(); track option.value) {
              <li>
                <label class="checkbox-row">
                  <input type="checkbox" [value]="option.value" [checked]="ticked().has(option.value)" (change)="toggle(option.value)">
                  <span class="row-text"><span>{{ option.label }}</span>@if (option.note) { <span class="row-note">{{ option.note }}</span> }</span>
                </label>
              </li>
            }
          </ul>
          @if (found()!.length >= shown) { <p class="hint">{{ 'pickers.narrow' | translate: { n: format.number(shown) } }}</p> }
        }
      </div>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="button" class="btn-primary" data-testid="choose-add" [disabled]="busy() || !ticked().size" (click)="chosen.emit([...ticked()])">
          {{ 'pickers.addChosen' | translate: { count: ticked().size, n: format.number(ticked().size) } }}
        </button>
      </ng-container>
    </base-modal>
  `,
  styles: `
    .row-list { max-block-size: 50vh; margin-inline: -1rem; overflow: auto; }
    .row-list > li { padding-block: .5rem; }
    .checkbox-row { flex: 1; min-inline-size: 0; }
    .row-text > :first-child { font-weight: 400; }
  `,
})
export class ChooseRecordsComponent {
  private readonly records = inject(RecordSearch);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly open = input.required<boolean>();
  readonly entity = input.required<string>();
  readonly heading = input.required<string>();
  /** Records that are not offered: the ones that are there already. */
  readonly without = input<readonly string[]>([]);
  /** While the chosen ones are being added, and why that failed. */
  readonly busy = input(false);
  readonly problem = input('');
  readonly chosen = output<string[]>();
  readonly closed = output<void>();

  protected readonly shown = SHOWN;
  protected readonly found = signal<ComboOption[] | null>(null);
  protected readonly failed = signal('');
  protected readonly ticked = signal<ReadonlySet<string>>(new Set());
  protected readonly offered = computed(() => {
    const there = new Set(this.without());
    return (this.found() ?? []).filter(option => !there.has(option.value));
  });
  private readonly asked = new Subject<string>();
  private readonly typed = new Subject<string>();

  constructor() {
    this.asked.pipe(
      tap(() => this.failed.set('')),
      switchMap(text => this.records.find(this.entity(), text, [], SHOWN).pipe(
        catchError((e: ApiError) => { this.failed.set(this.lang.errorText(e)); return of([]); }))),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(found => this.found.set(found));
    this.typed.pipe(debounceTime(250), takeUntilDestroyed()).subscribe(text => this.asked.next(text));
    effect(() => {
      if (!this.open()) return;
      this.entity();
      untracked(() => { this.found.set(null); this.ticked.set(new Set()); this.asked.next(''); });
    });
  }

  protected look(text: string): void {
    this.typed.next(text.trim());
  }

  protected toggle(id: string): void {
    this.ticked.update(all => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
}
