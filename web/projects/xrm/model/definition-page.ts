import { Directive, OnInit, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, UnsavedWork, newId } from '@attome/base';
import { designError } from '@attome/xrm/canvas';
import { type Observable, map, of, switchMap, tap } from 'rxjs';

import { type ModelCommand, ModelService, type ObjectSummary, type ObjectVersion } from './model.service';

/**
 * What the pages of small definitions share: every one of a kind in a list,
 * the one the address names (`?id=`, or `new`) beside it, and one Save that
 * keeps it and puts it in use.
 */
@Directive()
export abstract class DefinitionPage implements OnInit {
  protected readonly lang = inject(LangService);
  protected readonly model = inject(ModelService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();

  readonly all = signal<readonly ObjectSummary[] | null>(null);
  readonly error = signal<string | null>(null);
  /** The one the page shows: what the address names, else the first. */
  readonly wanted = computed(() => this.id() || this.all()?.[0]?.id || null);
  readonly isNew = computed(() => this.wanted() === 'new');

  readonly reading = signal(false);
  readonly readError = signal<string | null>(null);
  readonly name = signal('');
  /** Its newest version is not in use. */
  readonly draft = signal(false);
  readonly saving = signal(false);
  readonly problem = signal<string | null>(null);
  /** It is in use since the last save, or only kept as a draft. */
  readonly done = signal(false);
  readonly kept = signal(false);

  private hash = '';
  /** The id a new one gets; it stays the same when a save has to be tried again. */
  private fresh = '';
  private readonly before = signal('');
  /** Something was read or started, and it is not as it was. */
  readonly changed = computed(() => !!this.wanted() && !this.reading() && !this.readError() && this.written() !== this.before());

  /** Draws the one that was read; `null` starts a new one. */
  protected abstract show(object: ObjectVersion | null): void;
  /** What is written, as text: when it differs from what was read, there is something to save. */
  protected abstract written(): string;
  /** Asked once it is kept and before it is used; `false` leaves it for later. */
  protected mayUse(_id: string): Observable<boolean> { return of(true); }
  /** The server has what was sent, also when it cannot be used yet. */
  protected afterKept(): void { /* Most pages need nothing of it. */ }
  /** It is in use now. */
  protected used(): void { /* Most pages stay as they are. */ }

  /** The kind of definition, as the server calls it. */
  protected abstract readonly kind: string;

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    effect(() => {
      this.wanted();
      untracked(() => this.read());
    });
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.error.set(null);
    this.model.all(this.kind).subscribe({
      next: all => this.all.set(all),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  pick(id: string): void {
    this.said(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id } });
  }

  read(): void {
    const id = this.wanted();
    this.problem.set(null);
    this.readError.set(null);
    this.reading.set(false);
    if (!id) return;
    if (id === 'new') {
      this.fresh = newId();
      this.take(null);
      return;
    }
    this.reading.set(true);
    this.model.object(this.kind, id).subscribe({
      next: object => {
        if (this.wanted() !== id) return;
        this.reading.set(false);
        this.take(object);
      },
      error: (e: ApiError) => {
        if (this.wanted() !== id) return;
        this.reading.set(false);
        this.readError.set(this.lang.errorText(e));
      },
    });
  }

  private take(object: ObjectVersion | null): void {
    this.name.set(object?.name ?? '');
    this.hash = object?.content_hash ?? '';
    this.draft.set(object?.state === 'draft');
    this.show(object);
    this.before.set(this.written());
  }

  private said(use: boolean | null): void {
    this.done.set(use === true);
    this.kept.set(use === false);
  }

  /** Says what is wrong, in the page's own words. */
  protected refuse(key: string, about: Record<string, string> = {}): void { this.problem.set(this.lang.translate(key, about)); }

  protected put(commands: ModelCommand[]): void {
    const wanted = this.wanted();
    if (!wanted || this.saving()) return;
    // A new one has its name as soon as its draft is kept, also when it could not be used yet.
    const fresh = this.isNew() && !this.hash;
    const id = this.isNew() ? this.fresh : wanted;
    this.saving.set(true);
    this.problem.set(null);
    this.said(null);
    this.model.saveDraft(this.kind, id, this.hash, fresh ? this.name().trim() : null, commands).pipe(
      tap(draft => {
        this.hash = draft.content_hash;
        this.afterKept();
      }),
      switchMap(() => this.mayUse(id)),
      switchMap(use => use ? this.model.publish(this.kind, id).pipe(map(() => true)) : of(false)),
    ).subscribe({
      next: use => {
        this.saving.set(false);
        this.draft.set(!use);
        if (use) this.used();
        this.before.set(this.written());
        this.said(use);
        this.load();
        if (this.isNew()) void this.router.navigate([], { relativeTo: this.route, queryParams: { id }, replaceUrl: true });
      },
      error: (e: ApiError) => {
        this.saving.set(false);
        this.problem.set(designError(this.lang, e, fresh));
      },
    });
  }
}
