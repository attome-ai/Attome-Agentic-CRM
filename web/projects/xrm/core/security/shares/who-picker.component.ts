import { ChangeDetectionStrategy, Component, computed, model, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';

const KINDS = ['person', 'team'] as const;

/** Who somebody means, the way the server wants to be told: a person by email, a team by name. */
export type Who = { user_email: string } | { team_name: string };

/** One person or one team, found by name. */
@Component({
  selector: 'xrm-who-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, TranslatePipe],
  template: `
    <div class="seg" role="group" [attr.aria-label]="'recordShares.who' | translate">
      @for (one of kinds; track one) { <button type="button" [attr.data-kind]="one" [attr.aria-pressed]="kind() === one" (click)="turn(one)">{{ 'recordShares.' + one | translate }}</button> }
    </div>
    @if (kind() === 'person') { <xrm-record-picker required testId="who-person" [label]="'recordShares.person' | translate" (chosen)="take($event)" /> }
    @else { <xrm-record-picker required entity="team" testId="who-team" [label]="'recordShares.team' | translate" (chosen)="take($event)" /> }
  `,
  styles: ':host { display: grid; gap: .5rem; }',
})
export class WhoPickerComponent {
  readonly who = model<Who | null>(null);
  protected readonly kinds = KINDS;
  protected readonly kind = signal<(typeof KINDS)[number]>('person');
  protected readonly isPerson = computed(() => this.kind() === 'person');

  protected turn(kind: (typeof KINDS)[number]): void {
    this.kind.set(kind);
    this.who.set(null);
  }

  protected take(option: ComboOption | null): void {
    // Somebody without a name is listed by their email.
    this.who.set(!option ? null : this.isPerson() ? { user_email: option.note ?? option.label } : { team_name: option.label });
  }
}
