import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe, absentAs } from '@attome/base';
import type { PageDoc } from '@attome/xrm/core/page-runtime';

import { type Entered, PortalFieldComponent, isBlank, valueFor } from './portal-field.component';
import { PortalPageData, inWords } from './portal-page-data';
import { type PortalEntityView, type PortalField, PortalSiteService } from './portal-site.service';

/** What a page offers to create (`root.props.create`): an entity and the fields asked for. */
export interface CreateTarget {
  entity: string;
  fields: string[];
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** The create target a page's root asks for (`props.create`), if well formed. Pure. */
export function createOf(doc: PageDoc | null): CreateTarget | null {
  const create = doc?.root?.props?.['create'] as Partial<CreateTarget> | undefined;
  if (!create || typeof create !== 'object' || typeof create.entity !== 'string' || !NAME.test(create.entity)) return null;
  const fields = Array.isArray(create.fields) ? create.fields.filter((f): f is string => typeof f === 'string' && NAME.test(f)) : [];
  return fields.length ? { entity: create.entity, fields } : null;
}

/** The fields of `view` to ask for, in `wanted` order: writable ones only. Pure. */
export function formFields(view: PortalEntityView | null, wanted: readonly string[]): PortalField[] {
  if (!view?.can_create) return [];
  return wanted
    .map(name => view.fields.find(f => f.name === name))
    .filter((f): f is PortalField => !!f && f.writable);
}

/**
 * AC11-T2 — a portal page's create form: the page's root
 * names an entity and the fields to ask for (`props.create`), and the form
 * shows those the portal user's plan lets them write, as the portal's own
 * metadata describes them (choices as a list, a lookup as the records of its
 * target the user can read). It creates the record through the portal's
 * record API, which checks every value against the plan.
 */
@Component({
  selector: 'xrm-portal-create-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PortalFieldComponent, TranslatePipe],
  template: `
    @if (fields().length) {
      <form class="card" (submit)="$event.preventDefault(); save()" data-testid="portal-create">
        <h2>{{ 'xrmForm.newOf' | translate: { name: title() } }}</h2>
        <div class="form-row-2">
          @for (field of fields(); track field.name) {
            <xrm-portal-field [field]="field" [inputId]="'pcf-' + field.name" [records]="choices()[field.name] ?? []" [failed]="unread().has(field.name)" (retry)="readChoices(field)"
                              [value]="values()[field.name] ?? ''" (valueChange)="set(field.name, $event)" />
          }
        </div>
        @if (done()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'portalSite.created' | translate }}</p> }
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        <button type="submit" class="btn-primary" [disabled]="busy() || !ready()" data-create>{{ (busy() ? 'portalSite.sending' : 'portalSite.submit') | translate }}</button>
      </form>
    }
  `,
  styles: `:host { display: block; max-inline-size: 48rem; }`,
})
export class PortalCreateFormComponent {
  private readonly data = inject(PortalPageData);
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly target = input.required<CreateTarget>();
  /** After a record is created, so the page can show it. */
  readonly created = output<void>();

  protected readonly view = signal<PortalEntityView | null>(null);
  readonly fields = computed(() => formFields(this.view(), this.target().fields));
  protected readonly title = computed(() => this.view()?.label || inWords(this.target().entity));
  readonly values = signal<Readonly<Record<string, Entered>>>({});
  protected readonly choices = signal<Readonly<Record<string, { id: string; name: string }[]>>>({});
  /** The fields whose choices could not be read. */
  protected readonly unread = signal<ReadonlySet<string>>(new Set());
  protected readonly ready = computed(() => this.fields().every(f => !f.required || !isBlank(this.values()[f.name])));
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const { entity } = this.target();
      // What the fields are called follows the reader's language.
      this.lang.current();
      untracked(() => this.load(entity));
    });
  }

  private load(entity: string): void {
    this.data.view(entity).subscribe({
      next: view => {
        this.view.set(view);
        formFields(view, this.target().fields).forEach(field => this.readChoices(field));
      },
      // Not the user's to create here: the form stays away.
      error: () => this.view.set(null),
    });
  }

  /** The records a link may name; none of a type this person may not read. */
  protected readChoices({ name, lookup_entity }: PortalField): void {
    if (!lookup_entity) return;
    this.unread.update(names => new Set([...names].filter(one => one !== name)));
    this.data.choices(lookup_entity).pipe(absentAs([])).subscribe({
      next: records => this.choices.update(all => ({ ...all, [name]: records })),
      error: () => this.unread.update(names => new Set([...names, name])),
    });
  }

  set(name: string, value: Entered): void {
    this.values.update(v => ({ ...v, [name]: value }));
    this.done.set(false);
  }

  save(): void {
    const keyword = this.site.keyword();
    if (!keyword || this.busy() || !this.ready()) return;
    const body: Record<string, unknown> = {};
    for (const f of this.fields()) {
      const value = valueFor(f, this.values()[f.name] ?? '', this.format);
      if (value !== undefined) body[f.name] = value;
    }
    this.busy.set(true);
    this.error.set(null);
    this.site.create(keyword, this.target().entity, body).subscribe({
      next: () => {
        this.busy.set(false);
        this.done.set(true);
        this.values.set({});
        this.created.emit();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
