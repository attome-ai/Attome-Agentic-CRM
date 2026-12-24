import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { LinkedListComponent, LinkedRecord } from '@attome/xrm/core/entity/pickers';
import { Observable, finalize, forkJoin } from 'rxjs';

interface TeamRole {
  id: string;
  role_id: string;
  role_name: string;
}

/**
 * The roles everybody in a team gets (D-133). They are given and taken away
 * through the security routes and not as records: those also drop what the
 * members' sessions remember of their rights.
 */
@Component({
  selector: 'xrm-team-roles-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LinkedListComponent, TranslatePipe],
  template: `
    <xrm-linked-list entity="role" [links]="links()" [addLabel]="'teamRoles.addRoles' | translate" [emptyText]="'teamRoles.empty' | translate"
                     [busy]="busy()" [problem]="problem()" [(adding)]="adding" (add)="add($event)" (remove)="remove($event)" />
  `,
})
export class TeamRolesPanelComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  readonly teamId = input.required<string>();

  readonly links = signal<LinkedRecord[] | null>(null);
  readonly busy = signal(false);
  readonly problem = signal('');
  readonly adding = signal(false);

  constructor() {
    effect(() => {
      this.teamId();
      untracked(() => { this.links.set(null); this.load(); });
    });
  }

  load(): void {
    this.sdk.getAllPages<TeamRole>(this.route()).subscribe({
      next: roles => this.links.set(roles.map(role => ({ id: role.role_id, name: role.role_name }))),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }

  add(roles: string[]): void {
    this.change(roles.map(role_id => this.sdk.post(this.route(), { body: { role_id } })));
  }

  remove(role: LinkedRecord): void {
    this.change([this.sdk.delete(`${this.route()}/${role.id}`)]);
  }

  private route(): string {
    return `/api/v1/admin/security/teams/${this.teamId()}/roles`;
  }

  private change(requests: Observable<unknown>[]): void {
    this.busy.set(true);
    this.problem.set('');
    forkJoin(requests).pipe(finalize(() => { this.busy.set(false); this.load(); })).subscribe({
      complete: () => this.adding.set(false),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }
}
