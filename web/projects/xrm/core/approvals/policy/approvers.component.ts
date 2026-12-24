import { ChangeDetectionStrategy, Component, inject, input, model, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

/** Whom a person can name as an approver, with the record type to pick from. */
const KINDS = [
  { key: 'person', token: 'user', entity: PERSON },
  { key: 'roleMembers', token: 'role', entity: 'role' },
  { key: 'teamMembers', token: 'team', entity: 'team' },
  { key: 'manager', token: 'position:manager_of_requester', entity: null },
  { key: 'owner', token: 'owner', entity: null },
  { key: 'ownerManager', token: 'owner_manager', entity: null },
] as const;
type Kind = (typeof KINDS)[number]['key'];

/**
 * Who has to approve: people, everybody with a role or in a team, or whoever
 * stands in a place, such as the manager of the person who asks. Kept as the
 * server's approver tokens (`user:<id>`, `role:<id>`, `owner`), shown by name.
 */
@Component({
  selector: 'xrm-approvers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, TranslatePipe],
  template: `
    @if (tokens().length) {
      <ul class="chip-list">
        @for (token of tokens(); track token) {
          <li class="chip">
            <span dir="auto">{{ name(token) }}</span>
            <button type="button" class="chip-remove" [attr.aria-label]="'approvers.remove' | translate: { name: name(token) }" (click)="remove(token)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ul>
    }
    <div class="approver-add">
      <select [attr.aria-label]="'approvers.add' | translate" [attr.data-testid]="testId() || null" [value]="kind()" (change)="choose($any($event.target))">
        <option value="">{{ 'approvers.add' | translate }}</option>
        @for (one of kinds; track one.key) { <option [value]="one.key">{{ 'approvers.kind.' + one.key | translate }}</option> }
      </select>
      @if (source(); as entity) {
        <xrm-record-picker [entity]="entity" required [label]="'approvers.kind.' + kind() | translate" (chosen)="picked($event)" />
      }
    </div>
  `,
  styles: `
    :host { display: grid; gap: .5rem; }
    .approver-add { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .5rem; }
  `,
})
export class ApproversComponent {
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);

  readonly tokens = model<readonly string[]>([]);
  readonly testId = input('');

  readonly kinds = KINDS;
  readonly kind = signal<Kind | ''>('');
  /** The record type the next approver is picked from. */
  readonly source = signal<string | null>(null);

  choose(select: HTMLSelectElement): void {
    const kind = KINDS.find(one => one.key === select.value);
    if (kind && !kind.entity) {
      this.add(kind.token);
      this.reset();
      select.value = '';
      return;
    }
    this.kind.set(kind?.key ?? '');
    this.source.set(kind?.entity ?? null);
  }

  picked(option: ComboOption | null): void {
    const kind = KINDS.find(one => one.key === this.kind());
    if (!option || !kind) return;
    this.add(`${kind.token}:${option.value}`);
    this.reset();
  }

  remove(token: string): void {
    this.tokens.update(tokens => tokens.filter(one => one !== token));
  }

  name(token: string): string {
    return approverName(token, this.names, this.lang);
  }

  private add(token: string): void {
    this.tokens.update(tokens => tokens.includes(token) ? tokens : [...tokens, token]);
  }

  private reset(): void {
    this.kind.set('');
    this.source.set(null);
  }
}

/** An approver token in words: a person's name, "Everybody with the role Sales manager". */
export function approverName(token: string, names: RecordNames, lang: Pick<LangService, 'translate'>): string {
  const at = token.indexOf(':');
  const kind = at < 0 ? token : token.slice(0, at);
  const rest = at < 0 ? '' : token.slice(at + 1);
  const named = (entity: string): string => {
    const name = names.record(entity, rest);
    return name === undefined ? '…' : name || lang.translate('names.record');
  };
  switch (kind) {
    case 'user': return named(PERSON);
    case 'role': return lang.translate('approvers.role', { name: named('role') });
    case 'team': return lang.translate('approvers.team', { name: named('team') });
    case 'queue': return lang.translate('approvers.queue', { name: named('service_work_queue') });
    case 'role_name': return lang.translate('approvers.role', { name: rest });
    case 'position': return lang.translate('approvers.kind.manager');
    case 'owner': return lang.translate('approvers.kind.owner');
    case 'owner_manager': return lang.translate('approvers.kind.ownerManager');
    case 'manager_chain': return lang.translate('approvers.chain', { count: Number(rest) });
    case 'attribute': return lang.translate('approvers.field', { name: rest.replace(/_(?:id|ref)$/, '').replaceAll('_', ' ') });
    default: return token;
  }
}
