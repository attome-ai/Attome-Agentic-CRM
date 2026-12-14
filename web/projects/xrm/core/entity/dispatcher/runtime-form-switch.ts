import { Injectable, Type, inject, signal } from '@angular/core';
import { RuntimeFormAnswers } from '@attome/xrm/core/entity/data';
import type { RuntimeFormAnswer } from '@attome/xrm/core/entity/data';

/**
 * A12-T5: whether an entity's record pages open a published metadata form
 * instead of its hand-written form (`RuntimeFormAnswers` asks the server), and
 * the plan form that lays it out, which loads only when an entity is switched.
 */
@Injectable({ providedIn: 'root' })
export class RuntimeFormSwitch {
  private readonly answers = inject(RuntimeFormAnswers);
  /** The plan form (`@attome/xrm/core/entity/plan-form`), once loaded. */
  readonly renderer = signal<Type<unknown> | null>(null);
  private rendererLoading = false;

  /** The entity's metadata form, `null` when it has none, `undefined` until known. */
  formFor(entity: string): RuntimeFormAnswer | null | undefined {
    return this.answers.formFor(entity);
  }

  /** Starts loading the plan form, once; `renderer` holds it when it has arrived. */
  loadRenderer(): void {
    if (this.renderer() || this.rendererLoading) return;
    this.rendererLoading = true;
    import('@attome/xrm/core/entity/plan-form')
      .then(m => this.renderer.set(m.PlanFormComponent as Type<unknown>))
      .catch((err: unknown) => {
        // The router keeps its spinner; the next ask retries.
        console.error('[runtime-form] the plan form failed to load', err);
        this.rendererLoading = false;
      });
  }
}
