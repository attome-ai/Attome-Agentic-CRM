import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import type { DialogService } from '@attome/base/dialog';
import type { Tone } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import type { MappingProblem, TypeMapping } from './model-mapping';
import type { LoadStatus, MoveLoad } from './moves.service';

const TONES: Record<LoadStatus | 'writing', Tone> = { queued: 'info', running: 'info', writing: 'info', loaded: 'good', failed: 'danger', rolled_back: 'neutral' };
/** The products records can be read from; brand names, the same in every language. */
const PRODUCTS: Readonly<Record<string, string>> = {
  salesforce: 'Salesforce', dynamics: 'Microsoft Dynamics 365', hubspot: 'HubSpot', zoho: 'Zoho CRM', odoo: 'Odoo',
};

/** How a move from another system is written. */
@Injectable({ providedIn: 'root' })
export class MoveWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);
  private readonly names = inject(RecordNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`moves.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number, params: Record<string, string> = {}): string { return this.say(key, { ...params, count, n: this.format.number(count) }); }

  product(kind: string): string { return PRODUCTS[kind] ?? kind; }
  person(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.record'); }
  kind(type: string): string { return this.lang.translate(`fieldTypes.${type}`); }
  type(name: string): string { return this.types.label(name); }
  field(entity: string, name: string): string { return this.fields.of(entity, name); }
  choice(entity: string, field: string, value: string): string { return this.fields.choice(entity, field, value); }
  /** That other fields there go into the same field here. */
  together(names: readonly string[]): string { return this.say('together', { fields: this.format.list([...names]) }); }

  /** Where a load is: `writing` once everything was read and not everything is written. */
  state(load: MoveLoad): LoadStatus | 'writing' { return load.status === 'loaded' && load.unfinished > 0 ? 'writing' : load.status; }
  tone(state: LoadStatus | 'writing'): Tone { return TONES[state]; }
  isRunning(load: MoveLoad): boolean { return ['queued', 'running', 'writing'].includes(this.state(load)); }

  /** Where the records of a type go. */
  becomes({ action, target, source_label }: TypeMapping): string {
    return action === 'skip' ? this.say('leftOut') : action === 'create' ? this.say('asNewType', { name: source_label }) : this.say('goesInto', { type: this.type(target) });
  }

  problem({ fault, target }: MappingProblem): string { return this.say(`fault.${fault}`, { name: target }); }

  asksToDelete(dialogs: DialogService, name: string): Promise<boolean> {
    return dialogs.confirm({ title: this.say('deleteAsk', { name }), message: this.say('deleteText'), confirmText: this.say('delete'), variant: 'danger' });
  }

  /** What went wrong when somebody pressed a button. */
  refused(error: unknown): string {
    const { kind, status } = error as ApiError;
    return kind === 'version_conflict' ? this.say('changedMeanwhile') : status === 409 ? this.say('movedOn') : this.lang.errorText(error as ApiError);
  }
}
