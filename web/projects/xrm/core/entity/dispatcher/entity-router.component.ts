import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, linkedSignal, signal, Type, untracked } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MessageComponent } from '@attome/base/ui';
import { EntityRouteRegistry, RecordChangeNotifier, readRecordAddress, resolveEntityUrlPath } from '@attome/xrm/core/entity/data';
import { PageNotFoundComponent } from '@attome/xrm/core/generic/components';
import { combineLatest } from 'rxjs';

import { MissingFormPageComponent } from './pages/missing-form-page.component';
import { RuntimeFormSwitch } from './runtime-form-switch';

// Paths already warned about as ambiguous, so the warning fires once per
// path per session rather than on every change-detection pass.
const warnedAmbiguousPaths = new Set<string>();

// No server round-trip: which record type an address means is resolved here
// (entity-url.utils.ts). The canonical address is `/xrm/entity/{logicalname}`
// with `/list`, `/form` or nothing after it; `/xrm/{prefix}/{entity}/list`
// still resolves, to whichever candidate has a form registered. A record type
// that does not exist is not checked here: its list or form says so when the
// server answers. An address that names no records at all gets the shared
// "Page not found" page.
@Component({
  selector:   'attome-metadata-router',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [MessageComponent, NgComponentOutlet, PageNotFoundComponent],
  styles: [':host { display: block; width: 100%; height: 100%; position: relative; }'],
  template: `
    @for (page of pages(); track page.key) {
      <ng-container
        [ngComponentOutlet]="page.component"
        [ngComponentOutletInputs]="page.inputs"
      />
    } @empty {
      @if (!address()) { <xrm-page-not-found /> }
      @else if (listPageFailed()) { <base-message kind="error" (retry)="loadListPage()" /> }
      @else { <base-message kind="loading" /> }
    }
  `,
})
export class EntityRouterComponent {
  private readonly route    = inject(ActivatedRoute);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly runtimeForms = inject(RuntimeFormSwitch);

  private readonly routeState = toSignal(
    combineLatest([this.route.url, this.route.queryParams]),
    { requireSync: true },
  );

  /** What the address asks for; `null` when it names no records. */
  protected readonly address = computed(() => {
    const [urlSegments, queryParams] = this.routeState();
    return readRecordAddress(urlSegments.map(s => s.path), (queryParams['id'] as string | undefined) ?? null);
  });

  private readonly resolution = computed(() =>
    resolveEntityUrlPath(this.address()?.urlPath ?? '', name => this.registry.isRegistered(name)));

  private readonly logicalname = computed(() => this.resolution().logicalname);

  /** The record that was just made, and the page it was made on. */
  private readonly made = signal<{ id: string; on: number } | null>(null);

  /**
   * Which page instance is on screen. A form reads its schema and record once,
   * when it is created, and entities share one form component (the plan form),
   * so another entity or another record gets a new instance. A new record that
   * has just been saved (no id, then its id) keeps its form; one that somebody
   * picks while an empty form is open does not.
   */
  protected readonly pageKey = linkedSignal<{ form: boolean; name: string; id: string | null; made: { id: string; on: number } | null }, number>({
    source: () => ({ form: this.address()?.action === 'form', name: this.logicalname(), id: this.address()?.id ?? null, made: this.made() }),
    computation: (now, before) => {
      if (!before) return 0;
      const was = before.source;
      const saved = was.id === null && now.made?.id === now.id && now.made?.on === before.value;
      const same = now.form
        ? was.form && was.name === now.name && (was.id === now.id || saved)
        : !was.form;
      return same ? before.value : before.value + 1;
    },
  });

  // Side-effecting (triggers `EntityRouteRegistry`'s lazy `import()`, and
  // logs an ambiguous path), so it's a constructor effect rather than folded
  // into `resolved` — a `computed()` must stay pure. `ensureLoaded` itself is
  // idempotent per logicalname, so re-running this for the same entity (any
  // unrelated change detection pass) is a cheap no-op.
  constructor() {
    inject(RecordChangeNotifier).created.pipe(takeUntilDestroyed())
      .subscribe(({ recordId }) => this.made.set({ id: recordId, on: this.pageKey() }));
    effect(() => {
      const address = this.address();
      const { logicalname, ambiguous } = this.resolution();
      if (!address) return;
      const { urlPath } = address;
      untracked(() => {
        if (ambiguous.length > 0 && !warnedAmbiguousPaths.has(urlPath)) {
          warnedAmbiguousPaths.add(urlPath);
          console.warn(
            `[attome-metadata-router] /${urlPath} matches the registered entities ${ambiguous.join(', ')};`
            + ` opening ${logicalname}. Link to /xrm/entity/<logicalname> for the other.`,
          );
        }
        this.registry.ensureLoaded(logicalname);
      });
    });
    // AA14-T6: a list route imports the generic list page only now, unless
    // the entity brings its own list.
    effect(() => {
      const logicalname = this.logicalname();
      if (this.address()?.action !== 'list' || this.registry.isPending(logicalname)) return;
      if (this.registry.get(logicalname)?.listComponent || untracked(this.listPage) !== null) return;
      untracked(() => this.loadListPage());
    });
    // AA14-T6: a form route imports its form only now, once the entity's
    // registration (above) has said where it lives.
    effect(() => {
      const logicalname = this.logicalname();
      if (this.address()?.action !== 'form' || this.registry.isPending(logicalname)) return;
      untracked(() => this.registry.loadForm(logicalname));
    });
  }

  /** AA14-T6: the generic list page (core/entity/list-page) once imported. */
  private readonly listPage = signal<Type<unknown> | null>(null);
  protected readonly listPageFailed = signal(false);
  private listPageLoading = false;

  protected loadListPage(): void {
    if (this.listPageLoading) return;
    this.listPageLoading = true;
    this.listPageFailed.set(false);
    import('@attome/xrm/core/entity/list-page')
      .then(m => this.listPage.set(m.EntityListPageComponent))
      .catch((err: unknown) => {
        console.error('[entity-router] the record list failed to load', err);
        this.listPageLoading = false;
        this.listPageFailed.set(true);
      });
  }

  /**
   * `null` while the current entity's override loader (if it has one) is
   * still in flight — the template shows a small spinner instead of
   * dispatching to the generic list (or the missing-form page) and then
   * swapping to the bespoke one a moment later. `registry.isPending`/`registry.get` both read signals
   * internally, so this recomputes correctly once the loader resolves.
   */
  readonly resolved = computed(() => {
    const address = this.address();
    const logicalname = this.logicalname();
    if (!address || this.registry.isPending(logicalname)) return null;
    const editId = address.id;

    const override = this.registry.get(logicalname);

    if (address.action === 'list') {
      const list = override?.listComponent ?? this.listPage();
      if (!list) return null;
      return {
        component: list as Type<unknown>,
        inputs:    { name: logicalname },
      };
    }
    // A12-T5: an entity's metadata form opens in the plan form, the shared
    // base form laid out by the form's plan: always when the deployment
    // named it (`forms.runtime_entities`), else when the entity has no
    // hand-written form.
    const runtimeForm = this.runtimeForms.formFor(logicalname);
    if (runtimeForm === undefined) return null;
    const ownForm = !!(override?.formComponent || override?.loadFormComponent);
    if (runtimeForm && (runtimeForm.source === 'setting' || !ownForm)) {
      this.runtimeForms.loadRenderer();
      const renderer = this.runtimeForms.renderer();
      if (!renderer) return null;
      return {
        component: renderer,
        inputs:    { name: logicalname, id: editId, formId: runtimeForm.formId },
      };
    }
    // Neither a published form nor one in code: the default form, every field
    // the person's schema has, on the same base form.
    if (!ownForm) {
      this.runtimeForms.loadRenderer();
      const renderer = this.runtimeForms.renderer();
      if (!renderer) return null;
      return {
        component: renderer,
        inputs:    { name: logicalname, id: editId, formId: null },
      };
    }
    // The missing-form page is left for a form in code that failed to load.
    const form = this.registry.formComponent(logicalname);
    if (form === undefined) return null;
    return {
      component: (form ?? MissingFormPageComponent) as Type<unknown>,
      inputs:    { name: logicalname, id: editId },
    };
  });

  /**
   * The page on screen with its instance key, or none while it loads. The key
   * is part of the item because Angular reads the key of the shown item again
   * when it compares: `track pageKey()` would always match itself.
   */
  protected readonly pages = computed(() => {
    const page = this.resolved();
    return page ? [{ ...page, key: this.pageKey() }] : [];
  });
}
