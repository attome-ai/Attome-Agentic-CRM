import { Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { ApiError } from '@attome/base';
import { DashboardService, type PageWidgetResult, type WidgetPreview } from '@attome/xrm/dashboard/data';
import { EMPTY, Subject, catchError, filter, map, mergeMap, of } from 'rxjs';

/** One widget as it is designed now, to be worked out by the server. */
export interface Question { id: string; dashboard: string; widget: WidgetPreview }

const AT_ONCE = 4;

/**
 * What the server answers for the widgets on the stage before they are
 * saved. A widget is asked about again only when what it says has changed;
 * until then, and while the next answer is on its way, it keeps the last.
 */
@Injectable()
export class WidgetAnswers {
  private readonly api = inject(DashboardService);
  private readonly answers = signal<ReadonlyMap<string, PageWidgetResult>>(new Map());
  private readonly asked = new Map<string, string>();
  private readonly last = new Map<string, Question & { key: string }>();
  private readonly questions = new Subject<Question & { key: string }>();

  constructor() {
    this.questions.pipe(
      // One that was asked differently in the meantime need not be answered.
      mergeMap(({ id, key, dashboard, widget }) => (this.asked.get(id) !== key ? EMPTY : this.api.previewWidget(dashboard, widget).pipe(
        map((data): PageWidgetResult => ({ widget_id: id, data })),
        catchError(({ status, code = '', message }: ApiError) => of<PageWidgetResult>({ widget_id: id, error: { status, code, message } })),
        filter(() => this.asked.get(id) === key),
      )), AT_ONCE),
      takeUntilDestroyed(),
    ).subscribe(result => this.answers.update(all => new Map(all).set(result.widget_id, result)));
  }

  of(id: string): PageWidgetResult | null { return this.answers().get(id) ?? null; }

  ask(questions: readonly Question[]): void {
    for (const question of questions) {
      const key = JSON.stringify([question.dashboard, question.widget]);
      if (this.asked.get(question.id) === key) continue;
      this.asked.set(question.id, key);
      this.last.set(question.id, { ...question, key });
      this.questions.next({ ...question, key });
    }
  }

  /** Whether anything was asked yet. */
  any(): boolean { return this.asked.size > 0; }

  /** Asks once more for a widget that could not be worked out. */
  again(id: string): void {
    const question = this.last.get(id);
    if (!question) return;
    this.answers.update(all => { const left = new Map(all); left.delete(id); return left; });
    this.questions.next(question);
  }

  /** Nothing is known any more: another dashboard, or the same one from the start. */
  forget(): void {
    this.asked.clear();
    this.last.clear();
    this.answers.set(new Map());
  }
}
