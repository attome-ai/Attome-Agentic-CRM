import { Injectable, inject, signal } from '@angular/core';
import { SdkService } from '@attome/base';

/**
 * A12-T5: which entities open a published metadata form
 * (`forms.runtime_entities`, `GET /api/v1/model/entities/{entity}/runtime-form`)
 * instead of their hand-written form. Asked once per entity per session.
 *
 * AA14-T6: kept apart from the dispatcher's `RuntimeFormSwitch` (which loads
 * the renderer) so the route's environment initializer can ask on a form URL
 * while the screen's code is still downloading; the router then finds the
 * answer known or in flight instead of asking only once it exists.
 */
@Injectable({ providedIn: 'root' })
export class RuntimeFormAnswers {
  private readonly sdk = inject(SdkService);
  /** Entity to its form id, `null` when not switched; absent while unknown. */
  private readonly forms = signal<ReadonlyMap<string, string | null>>(new Map());
  private readonly asked = new Set<string>();

  /** The entity's form id, `null` when it keeps its own form, `undefined` until known. */
  formFor(entity: string): string | null | undefined {
    const known = this.forms().get(entity);
    if (known !== undefined || this.asked.has(entity)) return known;
    this.ask(entity);
    return undefined;
  }

  /** Starts the question for `entity` now, if it was never asked. */
  ask(entity: string): void {
    if (this.asked.has(entity)) return;
    this.asked.add(entity);
    this.sdk.get<{ form_id: string }>(`/api/v1/model/entities/${encodeURIComponent(entity)}/runtime-form`).subscribe({
      next: answer => this.set(entity, typeof answer?.form_id === 'string' ? answer.form_id : null),
      // Not switched (404), or not answerable: the entity keeps its form.
      error: () => this.set(entity, null),
    });
  }

  private set(entity: string, form: string | null): void {
    this.forms.update(map => new Map(map).set(entity, form));
  }
}
