import { Injectable, Type, signal, untracked } from '@angular/core';
import type { Observable } from 'rxjs';

import type { LineRulesFactory } from './line-rules';
import type { RecordActionsFactory, RecordOutcome, RecordStep } from './record-actions';
import type { RecordValues } from './record-page';

/**
 * Something the records of one type can do that no other can, offered once
 * some of them are ticked: turn down leads, archive dashboards.
 *
 * One that fits none of the ticked records is left out; one that fits only
 * some is there but off, so nobody has to guess which half was meant. Both
 * questions get the values of the ticked rows.
 */
export interface SelectionAction {
  key: string;
  labelKey: string;
  /** It takes something away: drawn in red, and its question warns. */
  danger?: boolean;
  /** Asks first. The text gets `{count}`, `{n}` (the same, written out) and `{choice}`. */
  confirmKey?: string;
  /** What it says when it worked, with the same values. */
  doneKey?: string;
  /** Asks which one: the reason a lead is turned down for. `run` gets its key. */
  choices?: readonly { key: string; labelKey: string }[];
  /** The most records it takes at once. */
  most?: number;
  isVisible?(rows: Record<string, unknown>[]): boolean;
  isEnabled?(rows: Record<string, unknown>[]): boolean;
  /** Does it to one record. It is called where `inject()` works. */
  run(id: string, choice: string | null): Observable<unknown>;
}

/**
 * Draws one list column's cells for an entity instead of the stock text cell,
 * keyed by the column's name (a query output column). The component must
 * declare a `row` input; the list binds the row's full record data to it —
 * every column the view's query returned, hidden ones included, so a
 * renderer can read helper columns the view keeps out of sight. A column the
 * current view does not return simply renders nothing extra.
 */
export type ListCellRenderers = Readonly<Record<string, Type<unknown>>>;

export interface EntityRouteOverride {
  listComponent?: Type<unknown>;
  /** Per-column cell renderers for the generic list (see `ListCellRenderers`). */
  cellRenderers?: ListCellRenderers;
  /** Where "New" leads when a new record starts on a page of its own (`/xrm/admin/workflow/definitions/new`). */
  newPage?: string;
  formComponent?: Type<unknown>;
  /**
   * The form, imported when a form route first opens it (AA14-T6). A
   * registration that names its form classes directly makes every route to
   * the entity, the list included, download every form of the module and the
   * record-form code they extend; this keeps a list to what a list shows.
   */
  loadFormComponent?: () => Promise<Type<unknown>>;
  /** The prices and sums of a type of document line, for the table that draws its lines on the document. */
  lines?: LineRulesFactory;
  /** What can be done with one record beside changing its fields, imported when a record opens. */
  recordActions?: () => Promise<RecordActionsFactory>;
  /** The way of a record when all goes well, from the first step to the last. One that left it (cancelled) shows no bar. */
  recordSteps?(values: RecordValues): readonly RecordStep[];
  /** What is made of such a record once it has come to the last of its steps. */
  becomes?: RecordOutcome;
  /** Extra bulk actions for this entity's selection toolbar. */
  selectionActions?: SelectionAction[];
  /**
   * Removes the stock "Delete selected" button. For an entity whose delete
   * needs side effects the generic soft delete does not perform, hiding it
   * and supplying a `selectionActions` replacement is the only way to keep
   * the weaker path from being reachable.
   */
  hideDeleteAction?: boolean;
}

/** Loads the module that registers one or more entities' overrides. Resolves
 * once `register(...)` has actually been called against the registry passed
 * in — the caller doesn't call it directly. */
export type EntityOverrideLoader = (registry: EntityRouteRegistry) => Promise<void>;

/**
 * Registry for custom entity page overrides — and, as of this file's most
 * recent change (bundle-size: see `chunk-budget.mjs`), for the *lazy
 * loaders* that populate it.
 *
 * Register by logical name (e.g. 'user_account') to replace the
 * default list or form page with a custom component:
 *
 *   inject(EntityRouteRegistry).register('user_account', {
 *     listComponent: CustomUserListComponent,
 *   });
 *
 * With ~30 registered entities now spanning every xrm module, eagerly
 * importing every module's override components at app-shell bootstrap (the
 * previous design: each module's `provide*EntityForms()` statically
 * imported and composed in `xrm-shell.routes.ts`'s `providers:` array) blew
 * past the 260KB lazy-chunk cap — every module's registration, and therefore
 * every module's bespoke form components, landed in one shared chunk merged
 * with `xrm-shell.routes.ts` itself. `registerLoader` instead lets the app's
 * composition root (`src/app/attome-metadata-form-loaders.ts`) register a lazy
 * `import()` per logicalname, deferred until `ensureLoaded` is actually
 * called for that logicalname — from `EntityRouterComponent`, once, when
 * that entity is first routed to.
 *
 * `overridesSignal`/`pendingSignal` are real Angular signals (not plain
 * fields) specifically so a *late* registration — one that lands after
 * `EntityRouterComponent`'s `resolved` computed has already run once for
 * this navigation — retroactively triggers a recompute instead of leaving
 * the generic dispatcher rendered until the next unrelated change detection.
 * `get()`/`isPending()` read those signals, so anything computed from them
 * (namely `resolved`) is correctly reactive to a loader resolving.
 */
@Injectable({ providedIn: 'root' })
export class EntityRouteRegistry {
  private readonly overridesSignal = signal<ReadonlyMap<string, EntityRouteOverride>>(new Map());
  private readonly loaders = new Map<string, EntityOverrideLoader>();
  private readonly pendingSignal = signal<ReadonlySet<string>>(new Set());
  private readonly triggeredLoaders = new Set<string>();
  private readonly loadedForms = signal<ReadonlyMap<string, Type<unknown> | null>>(new Map());
  private readonly startedForms = new Set<string>();
  /** Forms asked for before their entity's registration arrived. */
  private readonly wantedForms = new Set<string>();

  register(logicalname: string, override: EntityRouteOverride): void {
    this.overridesSignal.update(overrides => {
      const next = new Map(overrides);
      next.set(logicalname, { ...next.get(logicalname), ...override });
      return next;
    });
    if (override.loadFormComponent && this.wantedForms.delete(logicalname)) this.loadForm(logicalname);
  }

  get(logicalname: string): EntityRouteOverride | null {
    return this.overridesSignal().get(logicalname) ?? null;
  }

  /**
   * The entity's form component: `null` when it has none, `undefined` while a
   * `loadFormComponent` import is in flight (call `loadForm` first). A failed
   * import reads as no form, after its error reaches the console, the same
   * as a failed override loader.
   */
  formComponent(logicalname: string): Type<unknown> | null | undefined {
    const override = this.get(logicalname);
    if (override?.formComponent) return override.formComponent;
    if (!override?.loadFormComponent) return null;
    const loaded = this.loadedForms();
    return loaded.has(logicalname) ? loaded.get(logicalname) ?? null : undefined;
  }

  /**
   * Starts `logicalname`'s `loadFormComponent` import, once. Asked before the
   * entity's registration has run, it starts when the registration arrives,
   * so a form URL can ask during route matching (AA14-T6).
   */
  loadForm(logicalname: string): void {
    if (this.startedForms.has(logicalname)) return;
    const override = untracked(() => this.get(logicalname));
    if (!override) {
      this.wantedForms.add(logicalname);
      return;
    }
    const load = override.loadFormComponent;
    if (!load) return;
    this.startedForms.add(logicalname);
    const settle = (form: Type<unknown> | null) =>
      this.loadedForms.update(loaded => new Map(loaded).set(logicalname, form));
    load().then(settle, (error: unknown) => {
      console.error(`[entity-route-registry] the form of ${logicalname} did not load`, error);
      settle(null);
    });
  }

  /**
   * Declares (but does not run) the lazy loader for `logicalname`'s override.
   * Called once per logicalname, up front, by the app's composition root —
   * cheap, since it's just populating a `Map<string, () => Promise<...>>`,
   * no `import()` happens until `ensureLoaded` actually triggers this loader.
   */
  registerLoader(logicalname: string, loader: EntityOverrideLoader): void {
    this.loaders.set(logicalname, loader);
  }

  /**
   * True when `logicalname` has a declared loader or a registered override —
   * the "this entity exists in code" test `EntityRouterComponent` uses to
   * pick between a URL's candidate logical names (`resolveEntityUrlPath`).
   * Reads the overrides signal, so a `computed()` calling it is reactive.
   */
  isRegistered(logicalname: string): boolean {
    return this.loaders.has(logicalname) || this.overridesSignal().has(logicalname);
  }

  /**
   * Triggers `logicalname`'s loader on first call; a no-op on every call
   * after (whether or not a loader was registered for it — an entity with no
   * bespoke override still only needs this checked once). Safe to call on
   * every route resolution, including ones that re-resolve the same entity.
   */
  ensureLoaded(logicalname: string): void {
    if (this.triggeredLoaders.has(logicalname)) return;
    this.triggeredLoaders.add(logicalname);
    const loader = this.loaders.get(logicalname);
    if (!loader) return;

    this.pendingSignal.update(pending => new Set(pending).add(logicalname));
    void loader(this).finally(() => {
      this.pendingSignal.update(pending => {
        const next = new Set(pending);
        next.delete(logicalname);
        return next;
      });
    });
  }

  /** True while `logicalname`'s loader (if any) is still in flight — the
   * signal `EntityRouterComponent.resolved` reads to hold off on the generic
   * fallback until a registered override has had its chance to load. */
  isPending(logicalname: string): boolean {
    return this.pendingSignal().has(logicalname);
  }
}
