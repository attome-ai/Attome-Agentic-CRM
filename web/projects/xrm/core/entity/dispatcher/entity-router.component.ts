import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, linkedSignal, signal, Type, untracked } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { combineLatest } from 'rxjs';

import { MissingFormPageComponent } from './pages/missing-form-page.component';
import { EntityRouteRegistry, resolveEntityUrlPath } from '@attome/xrm/core/entity/data';
import { RuntimeFormSwitch } from './runtime-form-switch';

type EntityAction = 'list' | 'form';

// Paths already warned about as ambiguous, so the warning fires once per
// path per session rather than on every change-detection pass.
const warnedAmbiguousPaths = new Set<string>();

// No server round-trip: URL -> logical name is resolved synchronously
// (entity-url.utils.ts). Logical names do NOT all start with 'xrm_' —
// `trd_*` trading entities, prefix-less vertical entities (`account`) and
// three-letter project prefixes (`bmd_*`) exist too — so the canonical URL is
// `/xrm/{module}/{entity}` for `xrm_*` names and `/xrm/entity/{logicalname}`
// for every other name. A non-canonical `/xrm/{prefix}/{entity}` path still
// resolves: `resolveEntityUrlPath` prefers whichever candidate
// (`xrm_{prefix}_{entity}`, then `{prefix}_{entity}`) has a form registered
// in `EntityRouteRegistry`, and falls back to the `xrm_` reading. An invalid
// entity name is not pre-checked here and instead surfaces as
// query/execute's own error response (a hardened, privilege-gated path per
// D-036).
@Component({
  selector:   'attome-metadata-router',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [NgComponentOutlet],
  styleUrls:  ['../../../styles/xrm-form.css'],
  styles: [':host { display: block; width: 100%; height: 100%; position: relative; }'],
  template: `
    @for (page of pages(); track page.key) {
      <ng-container
        [ngComponentOutlet]="page.component"
        [ngComponentOutletInputs]="page.inputs"
      />
    } @empty {
      <div class="xf-loading">
        <i class="las la-circle-notch" style="animation:xf-spin .9s linear infinite"></i>
      </div>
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

  private readonly resolution = computed(() => {
    const [urlSegments] = this.routeState();
    const parts = urlSegments.map(s => s.path);
    // Everything before the last segment (the 'list'/'form' action keyword)
    // is the entity URL path relative to '/xrm/' ('core/entity/info',
    // 'entity/trd_symbol', …) — this route matches under the 'xrm' parent
    // path (app.routes.ts), which isn't part of `route.url`, so it's
    // prepended back on before resolving to a logical name.
    const urlPath = `xrm/${parts.slice(0, -1).join('/')}`;
    return {
      urlPath,
      ...resolveEntityUrlPath(urlPath, name => this.registry.isRegistered(name)),
    };
  });

  private readonly logicalname = computed(() => this.resolution().logicalname);

  /**
   * Which page instance is on screen. A form reads its schema and record once,
   * when it is created, and entities share one form component (the plan form),
   * so another entity or another record gets a new instance. A new record that
   * has just been saved (no id, then its id) keeps its form.
   */
  protected readonly pageKey = linkedSignal<{ form: boolean; name: string; id: string | null }, number>({
    source: () => {
      const [urlSegments, queryParams] = this.routeState();
      return {
        form: urlSegments.at(-1)?.path === 'form',
        name: this.logicalname(),
        id: (queryParams['id'] as string | undefined) ?? null,
      };
    },
    computation: (now, before) => {
      if (!before) return 0;
      const was = before.source;
      const same = now.form
        ? was.form && was.name === now.name && (was.id === now.id || was.id === null)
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
    effect(() => {
      const { urlPath, logicalname, ambiguous } = this.resolution();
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
      const [urlSegments] = this.routeState();
      const logicalname = this.logicalname();
      if ((urlSegments.at(-1)?.path ?? 'list') !== 'list' || this.registry.isPending(logicalname)) return;
      if (this.registry.get(logicalname)?.listComponent || untracked(this.listPage) !== null) return;
      untracked(() => this.loadListPage());
    });
    // AA14-T6: a form route imports its form only now, once the entity's
    // registration (above) has said where it lives.
    effect(() => {
      const [urlSegments] = this.routeState();
      const logicalname = this.logicalname();
      if (urlSegments.at(-1)?.path !== 'form' || this.registry.isPending(logicalname)) return;
      untracked(() => this.registry.loadForm(logicalname));
    });
  }

  /** AA14-T6: the generic list page (core/entity/list-page) once imported. */
  private readonly listPage = signal<Type<unknown> | null>(null);
  private listPageLoading = false;

  private loadListPage(): void {
    if (this.listPageLoading) return;
    this.listPageLoading = true;
    import('@attome/xrm/core/entity/list-page')
      .then(m => this.listPage.set(m.EntityListPageComponent))
      .catch((err: unknown) => {
        // The spinner stays; a reload retries. Logged so a failed chunk is seen.
        console.error('[entity-router] the record list failed to load', err);
        this.listPageLoading = false;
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
    const [urlSegments, queryParams] = this.routeState();
    const parts  = urlSegments.map(s => s.path);
    const action = (parts.at(-1) ?? 'list') as EntityAction;
    const logicalname = this.logicalname();
    const editId = queryParams['id'] as string | undefined ?? null;

    if (this.registry.isPending(logicalname)) return null;

    const override = this.registry.get(logicalname);

    if (action === 'list') {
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
