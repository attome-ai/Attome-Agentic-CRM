import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, StatusComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { ModelService } from '@attome/xrm/model';
import { forkJoin, map, of, switchMap, takeWhile, timer } from 'rxjs';

import { partOf } from './agent-draft';

/** One question of a test and how it went (`eval_suite::CaseOutcome`). */
interface TestCase { name: string; passed: boolean; failures: readonly string[] }

/** `GET /api/v1/admin/ai/eval-runs/{id}` (`eval_runner::EvalRun`). */
interface TestRun { status: string; error?: string | null; outcome?: { cases: readonly TestCase[] } | null }

const TONES: Record<string, Tone> = { running: 'info', passed: 'good', failed: 'danger', error: 'warning' };

/** The tests of one agent: each asks it something and checks what it does and says. */
@Component({
  selector: 'xrm-agent-tests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, StatusComponent, TranslatePipe],
  template: `
    <details class="card" data-testid="agent-tests" (toggle)="open.set($any($event.target).open)">
      <summary>{{ 'agentDesigner.tests' | translate }}</summary>
      <div class="field-stack">
        <p class="hint">{{ 'agentDesigner.testsHint' | translate }}</p>
        @if (tests.error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        @else if (!tests.value()) { <base-message kind="loading" [rows]="2" /> }
        @else {
          @for (test of tests.value(); track test.id) {
            @let run = runs()[test.id];
            <section class="field-stack" [attr.data-test-of]="test.id">
              <div class="section-header">
                <h3>{{ test.name }}</h3>
                <div class="btn-row-inline">
                  @if (run) { <base-status data-run-state [tone]="tones[run.status] ?? 'neutral'" [label]="'agentDesigner.runState.' + run.status | translate" /> }
                  <button type="button" class="btn btn-sm" data-run [disabled]="run?.status === 'running'" (click)="start(test.id)"><i class="las la-play flip-rtl" aria-hidden="true"></i>{{ 'agentDesigner.run' | translate }}</button>
                </div>
              </div>
              @if (run?.error; as text) { <p class="field-error" data-run-error>{{ text }}</p> }
              @if (run?.outcome?.cases; as cases) {
                <p data-score>{{ 'agentDesigner.score' | translate: { n: format.number(passed(cases)), all: format.number(cases.length) } }}</p>
                <ul class="plain-list">
                  @for (one of cases; track $index) {
                    <li [attr.data-case]="one.name"><i [class]="one.passed ? 'las la-check-circle' : 'las la-times-circle'" [attr.data-tone]="one.passed ? 'good' : 'danger'" aria-hidden="true"></i>
                      <span class="sr-only">{{ 'agentDesigner.runState.' + (one.passed ? 'passed' : 'failed') | translate }}:</span> <span dir="auto">{{ one.name }}</span>
                      @for (why of one.failures; track $index) { <span class="hint" dir="ltr">{{ why }}</span> }</li>
                  }
                </ul>
              }
            </section>
          } @empty { <p class="muted" data-none>{{ 'agentDesigner.noTests' | translate }}</p> }
        }
      </div>
    </details>
  `,
  styles: `
    .plain-list { display: grid; gap: .375rem; margin: 0; padding: 0; list-style: none; }
    .plain-list i[data-tone='good'] { color: var(--color-success); }
    .plain-list i[data-tone='danger'] { color: var(--color-danger); }
    .plain-list .hint { display: block; margin-inline-start: 1.375rem; overflow-wrap: anywhere; }
    p { margin: 0; }
  `,
})
export class AgentTestsComponent {
  private readonly sdk = inject(SdkService);
  private readonly model = inject(ModelService);
  private readonly lang = inject(LangService);
  private readonly ended = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);
  protected readonly tones = TONES;

  readonly agent = input.required<string>();
  protected readonly open = signal(false);

  /** A test says which agent it is for inside itself, so each one is read; that waits until somebody looks. */
  protected readonly tests = answerTo(() => (this.open() ? this.agent() : null), agent => this.model.all('eval_suite').pipe(
    switchMap(all => (all.length ? forkJoin(all.map(one => this.model.object('eval_suite', one.id))) : of([]))),
    map(all => all.filter(one => partOf(one.doc)['agent'] === agent)),
  ));
  /** How the last run of each went. */
  protected readonly runs = signal<Readonly<Record<string, TestRun>>>({});

  protected passed(cases: readonly TestCase[]): number { return cases.filter(one => one.passed).length; }

  /** Starts it and follows it to its end. */
  protected start(test: string): void {
    const take = (run: TestRun) => this.runs.update(all => ({ ...all, [test]: run }));
    take({ status: 'running' });
    this.sdk.post<{ run_id: string }>(`/api/v1/admin/ai/eval-suites/${encodeURIComponent(test)}/runs`, { body: {} }).pipe(
      switchMap(({ run_id }) => timer(0, 3000).pipe(switchMap(() => this.sdk.get<TestRun>(`/api/v1/admin/ai/eval-runs/${encodeURIComponent(run_id)}`)))),
      takeWhile(run => run.status === 'running', true),
      takeUntilDestroyed(this.ended),
    ).subscribe({ next: take, error: (e: ApiError) => take({ status: 'error', error: this.lang.errorText(e) }) });
  }
}
