import { Injectable, inject } from '@angular/core';
import { Observable, map, switchMap, tap } from 'rxjs';
import { SettingsService } from '@attome/xrm/core/admin/data';
import { EntityRouteRegistry, RuntimeFormAnswers } from '@attome/xrm/core/entity/data';

/** The setting naming, per record type, the form its records open with. */
const SETTING = 'forms.runtime_entities';

/** The forms a deployment chose, by record type. */
export type ChosenForms = Readonly<Record<string, string>>;

/** What decides whether records open with a form. */
export interface FormFact {
  id: string;
  name: string;
  /** The record type, by its API name. */
  entity: string;
  published: boolean;
}

/**
 * Whether records open with this form: the deployment chose it, or it is the
 * record type's own (named after it) and the web app has none built in. Pure.
 */
export function opensRecords(form: FormFact, chosen: ChosenForms, builtIn: boolean): boolean {
  const named = chosen[form.entity];
  return named ? named === form.id : form.published && form.name === form.entity && !builtIn;
}

/** Which form the records of a type open with, and choosing another. */
@Injectable({ providedIn: 'root' })
export class FormUse {
  private readonly settings = inject(SettingsService);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly answers = inject(RuntimeFormAnswers);

  /** The forms this deployment chose. */
  chosen(): Observable<ChosenForms> {
    return this.settings.listAdminSettings().pipe(map(all => {
      const value = all.items.find(setting => setting.key === SETTING)?.value;
      return value && typeof value === 'object' ? value as ChosenForms : {};
    }));
  }

  /** Starts finding out whether the web app has a form of its own for `entity`; `builtIn` then says. */
  look(entity: string): void {
    this.registry.ensureLoaded(entity);
  }

  /** Whether the web app has a form of its own for `entity`; undefined until known. */
  builtIn(entity: string): boolean | undefined {
    if (this.registry.isPending(entity)) return undefined;
    const own = this.registry.get(entity);
    return !!(own?.formComponent || own?.loadFormComponent);
  }

  /** Another version of a form of `entity` was published: the next record asks which one it opens with. */
  changed(entity: string): void {
    this.answers.forget(entity);
  }

  /** Opens records of `entity` with `form`; `null` goes back to their usual form. */
  choose(entity: string, form: string | null): Observable<ChosenForms> {
    return this.chosen().pipe(
      switchMap(before => {
        const next: Record<string, string> = { ...before };
        if (form) next[entity] = form;
        else delete next[entity];
        return this.settings.putAdminSetting(SETTING, 'deployment', next).pipe(map(() => next));
      }),
      tap(() => this.changed(entity)),
    );
  }
}
