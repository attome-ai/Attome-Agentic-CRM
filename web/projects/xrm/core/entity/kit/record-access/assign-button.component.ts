import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { AssignRecordsComponent } from './assign-records.component';

/**
 * "Assign" for the records selected in a list. Only administrators see it;
 * the server refuses anybody else whatever is drawn here.
 */
@Component({
  selector: 'xrm-assign-button',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AssignRecordsComponent, TranslatePipe],
  template: `
    @if (allowed()) {
      <button type="button" class="btn" data-testid="record-assign" [disabled]="disabled() || !recordIds().length" (click)="isOpen.set(true)">
        <i class="las la-user-check" aria-hidden="true"></i>{{ 'recordAccess.assign' | translate }}
      </button>
      <xrm-assign-records [open]="isOpen()" [entity]="entity()" [recordIds]="recordIds()" (closed)="done($event)" />
    }
  `,
  styles: ':host { display: contents; }',
})
export class AssignButtonComponent {
  private readonly access = inject(AccessService);

  readonly entity = input.required<string>();
  readonly recordIds = input.required<readonly string[]>();
  readonly disabled = input(false);
  /** A record has a new owner. */
  readonly changed = output<void>();

  readonly allowed = signal(false);
  readonly isOpen = signal(false);

  constructor() {
    this.access.ready().subscribe(() => this.allowed.set(this.access.hasPrivilege('system.admin')));
  }

  done(changed: boolean): void {
    this.isOpen.set(false);
    if (changed) this.changed.emit();
  }
}
