import { Injectable, inject, signal } from '@angular/core';
import { SdkService } from '@attome/base';

/**
 * A12-T5: where an entity's metadata form comes from. `setting`: the
 * deployment named it in `forms.runtime_entities`, and it replaces any
 * hand-written form. `published`: the entity's own published main form, shown
 * when the web app has no hand-written form for the entity.
 */
export type RuntimeFormSource = 'setting' | 'published';

/** The metadata form an entity's record pages can open. */
export interface RuntimeFormAnswer {
  formId: string;
  source: RuntimeFormSource;
}

/**
 * A12-T5: which metadata form each entity has
 * (`GET /api/v1/model/entities/{entity}/runtime-form`). Asked once per entity
 * per session.
 *
 * AA14-T6: kept apart from the dispatcher's `RuntimeFormSwitch` (which loads
 * the renderer) so the route's environment initializer can ask on a form URL
 * while the screen's code is still downloading; the router then finds the
 * answer known or in flight instead of asking only once it exists.
 */
@Injectable({ providedIn: 'root' })
export class RuntimeFormAnswers {
  private readonly sdk = inject(SdkService);
  /** Entity to its metadata form, `null` when it has none; absent while unknown. */
  private readonly forms = signal<ReadonlyMap<string, RuntimeFormAnswer | null>>(new Map());
  private readonly asked = new Set<string>();
  /** The forms that turned out not to be there any more. */
  private readonly missing = new Set<string>();

  /** The entity's metadata form, `null` when it has none, `undefined` until known. */
  formFor(entity: string): RuntimeFormAnswer | null | undefined {
    const known = this.forms().get(entity);
    if (known !== undefined || this.asked.has(entity)) return known;
    this.ask(entity);
    return undefined;
  }

  /** Starts the question for `entity` now, if it was never asked. */
  ask(entity: string): void {
    if (this.asked.has(entity)) return;
    this.asked.add(entity);
    this.sdk.get<{ form_id: string; source?: RuntimeFormSource }>(
      `/api/v1/model/entities/${encodeURIComponent(entity)}/runtime-form`,
    ).subscribe({
      next: answer => this.set(entity, typeof answer?.form_id === 'string'
        ? { formId: answer.form_id, source: answer.source === 'setting' ? 'setting' : 'published' }
        : null),
      // No metadata form (404), or not answerable: the entity keeps its form.
      error: () => this.set(entity, null),
    });
  }

  /** The entity was given another form: the next record page asks again. */
  forget(entity: string): void {
    this.asked.delete(entity);
    this.forms.update(map => {
      const next = new Map(map);
      next.delete(entity);
      return next;
    });
  }

  /**
   * The form it answered with is not there any more: another took its place,
   * or none did. Asks again, so that the record opens with what there is now.
   * False when that was done for this form before: nobody asks in circles.
   */
  gone(entity: string, formId: string): boolean {
    if (this.missing.has(formId)) return false;
    this.missing.add(formId);
    this.forget(entity);
    return true;
  }

  private set(entity: string, form: RuntimeFormAnswer | null): void {
    this.forms.update(map => new Map(map).set(entity, form));
  }
}
