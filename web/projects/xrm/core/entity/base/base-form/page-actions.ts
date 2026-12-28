import { Injector, computed, effect, inject, runInInjectionContext, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { CommandRegistry, LangService } from '@attome/base';
import type { ApiError } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityRouteRegistry, EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import type { RecordAction } from '@attome/xrm/core/entity/data';
import type { Outcome } from '@attome/xrm/core/entity/kit';
import { firstValueFrom } from 'rxjs';

import type { EngineFormBase } from '../xrm-form.base';

/** The page the actions stand on. */
interface ActionPage {
  form(): EngineFormBase;
  /** A saved record nobody is changing. */
  atRest(): boolean;
  say(outcome: Outcome | null): void;
}

/**
 * What can be done with the record on the page beside changing its fields:
 * the actions its type declares (`recordActions` of its registration), those
 * that fit the record and that this person may do. The rest of the page draws
 * them and says what came of one. Made where `inject()` works.
 */
export class PageActions {
  private readonly injector = inject(Injector);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly lang = inject(LangService);

  private readonly declared = signal<readonly RecordAction[]>([]);
  /** The one that is being done. */
  readonly running = signal<string | null>(null);

  /** While somebody types, only what saves the record first. */
  private readonly offered = computed<readonly RecordAction[]>(() => {
    const declared = this.declared();
    const values = declared.length ? this.page.form().recordValue() : {};
    if (!declared.length || values['is_active'] === false) return [];
    const rights = this.injector.get(AccessService);
    const resting = this.page.atRest();
    return declared.filter(action => (resting || action.savesFirst) && (!action.needs || rights.hasPrivilege(action.needs)) && action.fits(values));
  }, { equal: (one, other) => one.length === other.length && one.every((action, at) => action === other[at]) });
  readonly main = computed(() => this.offered().find(action => action.place === 'main') ?? null);
  readonly beside = computed(() => this.offered().filter(action => action.place === 'button'));
  readonly inMenu = computed(() => this.offered().filter(action => action.place === 'menu'));

  constructor(private readonly page: ActionPage) {
    effect(onCleanup => {
      const entity = this.page.form().name();
      const load = this.registry.get(entity)?.recordActions;
      untracked(() => this.declared.set([]));
      if (!load) return;
      let wanted = true;
      onCleanup(() => { wanted = false; });
      load().then(
        make => { if (wanted) this.declare(runInInjectionContext(this.injector, make)); },
        (error: unknown) => console.error(`[record-page] the actions of ${entity} did not load`, error),
      );
    });
    // The search (Ctrl+K) offers them too.
    effect(onCleanup => {
      const offered = this.offered();
      if (!offered.length) return;
      onCleanup(this.injector.get(CommandRegistry).register(...offered.map(action => (
        { id: `record.${action.key}`, labelKey: action.labelKey, icon: action.icon, context: true, run: () => void this.run(action) }))));
    });
  }

  private declare(actions: readonly RecordAction[]): void {
    if (actions.some(action => action.needs)) this.injector.get(AccessService).ready().subscribe();
    this.declared.set(actions);
  }

  async run(action: RecordAction): Promise<void> {
    if (this.running()) return;
    const form = this.page.form();
    this.page.say(null);
    this.running.set(action.key);
    try {
      const id = await form.saveFirst();
      if (!id) return;
      // As it is now: its lines may have changed its totals, or somebody else its state.
      const stored = await firstValueFrom(this.injector.get(EntityService).get(form.name(), id));
      const result = await action.run({ id, values: stored.data, version: stored.row_version });
      if (!result) return;
      if (result.open) {
        await this.injector.get(Router).navigate(entityFormRoute(result.open.entity), { queryParams: { id: result.open.id } });
        return;
      }
      form.refresh();
      this.page.say({ tone: result.tone ?? 'good', text: result.text ?? '', link: result.link });
    } catch (error) {
      if (!(error as ApiError | null)?.kind) console.error(error);
      form.refresh();
      this.page.say({ tone: 'danger', text: this.lang.errorText(error as ApiError) });
    } finally {
      this.running.set(null);
    }
  }
}
