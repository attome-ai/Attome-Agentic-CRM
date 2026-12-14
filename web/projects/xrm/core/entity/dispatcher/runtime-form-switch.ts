import { Injectable, Type, inject, signal } from '@angular/core';
import { RuntimeFormAnswers } from '@attome/xrm/core/entity/data';

/**
 * A12-T5: whether an entity's record pages open a published metadata form
 * instead of its hand-written form (`RuntimeFormAnswers` asks the server), and
 * the metadata form renderer, which loads only when an entity is switched.
 */
@Injectable({ providedIn: 'root' })
export class RuntimeFormSwitch {
  private readonly answers = inject(RuntimeFormAnswers);
  /** The metadata form renderer, once loaded. */
  readonly renderer = signal<Type<unknown> | null>(null);
  private rendererLoading = false;

  /** The entity's form id, `null` when it keeps its own form, `undefined` until known. */
  formFor(entity: string): string | null | undefined {
    const form = this.answers.formFor(entity);
    if (form) this.loadRenderer();
    return form;
  }

  private loadRenderer(): void {
    if (this.renderer() || this.rendererLoading) return;
    this.rendererLoading = true;
    import('@attome/xrm/model')
      .then(m => this.renderer.set(m.FormRendererComponent as Type<unknown>))
      .catch((err: unknown) => {
        // The router keeps its spinner; the next ask retries.
        console.error('[runtime-form] the form renderer failed to load', err);
        this.rendererLoading = false;
      });
  }
}
