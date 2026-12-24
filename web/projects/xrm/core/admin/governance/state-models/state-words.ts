import { Injectable, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import { choiceText } from '@attome/xrm';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames, PrivilegeNames } from '@attome/xrm/core/shipped-names';

import { type Move, type RecordKind, type StateModel, type StateModelRow, StateModelsService } from './state-models.service';

type Follows = Pick<StateModelRow, 'entity_logicalname' | 'state_field'>;

/**
 * The states of a model, in the order its field offers them: also one that a
 * move, or a new record, still names though the field no longer offers it. Pure.
 */
export function statesOf(choices: readonly string[], model: Pick<StateModel, 'initial_state' | 'transitions'>): string[] {
  return [...new Set([...choices, model.initial_state, ...model.transitions.flatMap(move => [move.from_state, move.to_state, move.pending_state ?? '', move.on_reject_state ?? ''])])].filter(Boolean);
}

/** How a state model, its states and its moves are written. */
@Injectable({ providedIn: 'root' })
export class StateWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly fields = inject(FieldNames);
  private readonly types = inject(EntityNames);
  private readonly privileges = inject(PrivilegeNames);
  private readonly service = inject(StateModelsService);
  private readonly kindsOf = signal<ReadonlyMap<string, readonly RecordKind[]>>(new Map());
  private readonly asked = new Set<string>();

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`stateModels.${key}`, params); }

  /** A shipped name in the reader's language. */
  name(text: string): string { return this.types.shipped(text); }
  type(model: Pick<StateModelRow, 'entity_logicalname'>): string { return this.types.label(model.entity_logicalname); }
  field(model: Follows, field = model.state_field): string { return this.fields.of(model.entity_logicalname, field); }
  state(model: Follows, state: string): string { return this.fields.choice(model.entity_logicalname, model.state_field, state); }
  states(model: StateModel): string[] { return statesOf(this.offered(model), model); }
  /** What the field offers now, and `also` a state that has to stay in the list. */
  offered(model: Follows, also = ''): string[] {
    return [...new Set([...this.fields.choices(model.entity_logicalname, model.state_field) ?? [], also])].filter(Boolean);
  }
  /** A reason by its label, where the field that keeps it offers it as a choice. */
  reason(model: StateModel, reason: string): string { return this.fields.choice(model.entity_logicalname, model.reason_field ?? '', reason); }
  reasonChoices(model: StateModel): readonly string[] | null {
    return model.reason_field ? this.fields.choices(model.entity_logicalname, model.reason_field) : null;
  }

  /** The kinds a record type has, by name: asked for once, none until they are here. */
  kinds(entity: string): { code: string; name: string }[] {
    if (!this.asked.has(entity)) {
      this.asked.add(entity);
      queueMicrotask(() => this.service.kinds(entity).subscribe({
        next: kinds => this.kindsOf.update(all => new Map(all).set(entity, kinds)),
        // Whoever wants them next may ask again.
        error: () => this.asked.delete(entity),
      }));
    }
    const arabic = this.lang.current() === 'ar';
    return (this.kindsOf().get(entity) ?? []).map(kind => ({ code: kind.code, name: (arabic && kind.label_ar) || kind.label_en }));
  }

  /** The one kind of record a model is for; nothing when it is for all of them. */
  kind(model: StateModelRow): string {
    const code = model.record_type;
    return code ? this.kinds(model.entity_logicalname).find(kind => kind.code === code)?.name ?? choiceText(code, null, this.lang.current()) : '';
  }

  list(words: readonly string[]): string { return this.format.list(words); }
  who(move: Move): string { return move.required_privilege ? this.privileges.of(move.required_privilege) : this.say('move.everybody'); }

  /** What a move asks or does beyond changing the state. */
  also(move: Move): { key: 'approval' | 'auto' | 'when' | 'runs'; words: string; more: string }[] {
    const runs = move.exit_actions.length + move.entry_actions.length;
    return ([
      ['approval', !!move.approval_plan, ''],
      ['auto', !!move.auto_condition, move.auto_condition ?? ''],
      ['when', !!move.guard_expression, move.guard_expression ?? ''],
      ['runs', runs > 0, ''],
    ] as const).filter(([, on]) => on).map(([key, , more]) => ({ key, more, words: this.say(`move.is.${key}`, { count: runs, n: this.format.number(runs) }) }));
  }

  /** Why the server refused; `conflict` names this page's words for "there is one already". */
  fault(error: unknown, conflict: string): string {
    const { kind, code } = error as ApiError;
    return kind === 'conflict' && (!code || code === 'conflict') ? this.say(conflict) : this.lang.errorText(error as ApiError);
  }
}
