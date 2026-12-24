import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import type { CustomerTestRunResult } from './customer-test.model';

/** How a run ended and, when it failed, what was not as expected. */
@Component({
  selector: 'xrm-test-result',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @let run = result();
    <div class="notice" data-testid="test-result" [attr.data-tone]="run.passed ? 'good' : 'danger'" role="status">
      <i [class]="run.passed ? 'las la-check-circle' : 'las la-exclamation-circle'" aria-hidden="true"></i>
      <div>
        <p>{{ (run.passed ? 'customerTestsPage.didPass' : 'customerTestsPage.didFail') | translate: { name: run.name } }}</p>
        @if (run.failures.length) { <ul>@for (line of run.failures; track $index) { <li dir="auto">{{ line }}</li> }</ul> }
      </div>
    </div>
  `,
  styles: ':host { display: block; } p { margin: 0; } ul { margin-block: .25rem 0; padding-inline-start: 1.25rem; }',
})
export class TestResultComponent {
  readonly result = input.required<CustomerTestRunResult>();
}
