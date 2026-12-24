import { ChangeDetectionStrategy, Component, booleanAttribute, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EntityService } from '@attome/xrm/core/entity/data';

/**
 * The button that opens an empty form of `entity`: `<xrm-add-record entity="forecast_period">Add a period</xrm-add-record>`.
 * Somebody who may not add one does not see it.
 */
@Component({
  selector: 'xrm-add-record',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (allowed()) {
      <a [class]="main() ? 'btn-primary' : 'btn'" [routerLink]="['/xrm/entity', entity(), 'form']" [queryParams]="values()" [attr.data-testid]="testId() || null">
        <i class="las la-plus" aria-hidden="true"></i><ng-content />
      </a>
    }
  `,
  styles: ':host { display: contents; }',
})
export class AddRecordComponent {
  private readonly entities = inject(EntityService);

  readonly entity = input.required<string>();
  /** The page's one main button. */
  readonly main = input(false, { transform: booleanAttribute });
  /** What the new record starts with: `{ project_id: id }`. */
  readonly values = input<Readonly<Record<string, string>>>({});
  readonly testId = input('');
  readonly allowed = signal(false);

  constructor() {
    effect(onCleanup => {
      const request = this.entities.getSchema(this.entity()).subscribe({
        next: schema => this.allowed.set((schema.allowed_actions ?? ['create']).includes('create')),
        error: () => this.allowed.set(false),
      });
      onCleanup(() => request.unsubscribe());
    });
  }
}
