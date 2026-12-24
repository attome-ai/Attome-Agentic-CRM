import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, linkedSignal, output, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { GrantConditionsComponent } from './grant-conditions.component';
import { ALL, type Levels, OPERATIONS, type Operation, type Own, RULES, type Rights, RightsWords, UNIT, levelReach, openLevels, ownOf, withOwn } from './levels';

/** What was changed about one record type: which permissions are new or gone, and the levels when they moved. */
export interface RightsChange { entity: string; add: string[]; remove: string[]; levels: Levels | null }

interface Draft { rights: ReadonlySet<string>; levels: Levels }

/** Everything somebody may do with one record type, and how far each of it reaches. */
@Component({
  selector: 'xrm-type-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GrantConditionsComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="type-rights" [open]="true" [heading]="types.label(entity())" [lead]="'rights.lead' | translate" (closed)="closed.emit()">
      <form id="type-rights" class="field-stack" (submit)="$event.preventDefault(); save()">
        <fieldset class="bare field-stack" [disabled]="readonly()">
          @for (operation of operations(); track operation) {
            @let rule = rules[operation];
            @let level = levelOf(operation);
            <div class="right" [attr.data-operation]="operation">
              <label class="field"><span>{{ words.say('operation.' + operation) }}</span>
                <select data-level (change)="setLevel(operation, $any($event.target).value)">
                  @if (operation !== 'export' || !rights().follows) { <option value="no" [selected]="level === 'no'">{{ words.say('no') }}</option> }
                  @if (!rule.level) { <option value="like" [selected]="level === 'like'">{{ words.say('like.yes') }}</option> }
                  @if (rule.follows) { <option value="like" [selected]="level === 'like'">{{ words.say('like.change') }}</option> }
                  @if (rule.given && rights().follows) { <option value="like" [selected]="level === 'like'">{{ words.say(operation === 'export' ? 'like.see' : 'like.change') }}</option> }
                  @for (one of levels(operation); track one) { <option [value]="one" [selected]="level === '' + one">{{ words.say('levelLong.' + one) }}</option> }
                </select></label>
              @if (owns() && rule.own; as key) {
                @if (level !== 'no' && level !== '3') {
                  <label class="field"><span>{{ words.say('own.label') }}</span>
                    <select data-own (change)="setOwn(key, $any($event.target).value)">
                      @for (own of owners; track own) { <option [value]="own" [selected]="ownWord(key) === own">{{ words.say('own.long.' + own) }}</option> }
                    </select></label>
                }
              }
              @if (below() && rule.below; as key) {
                @if (level === '2') {
                  <label class="checkbox-row"><input type="checkbox" data-below [checked]="draft().levels[key] !== false" (change)="setBelow(key, $any($event.target).checked)" />{{ words.say('below') }}</label>
                }
              }
              @if (conditions() && rule.own && level !== 'no') {
                @if (grantOf(rule.right); as grant) {
                  <div class="only"><p class="hint">{{ words.say('condition.lead') }}</p><xrm-grant-conditions [entity]="entity()" [grant]="grant" (changed)="conditioned.emit()" /></div>
                }
              }
            </div>
          }
          @if (known().has(entity() + '.hard_delete')) {
            <label class="checkbox-row"><input type="checkbox" data-purge [checked]="draft().rights.has('hard_delete')" (change)="allow('hard_delete', $any($event.target).checked)" />{{ words.say('operation.purge') }}</label>
          }
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ (readonly() ? 'ui.close' : 'work.keep') | translate }}</button>
        @if (!readonly()) { <button type="submit" form="type-rights" class="btn btn-primary" data-save [disabled]="busy() || !dirty()">{{ 'rights.save' | translate }}</button> }
      </ng-container>
    </base-modal>
  `,
  styles: `
    .right { border-block-end: 1px solid var(--color-border); display: grid; gap: .75rem; padding-block-end: 1rem; }
    .only { border-inline-start: 2px solid var(--color-border); display: grid; gap: .5rem; padding-inline-start: .75rem; }
  `,
})
export class TypeRightsComponent {
  protected readonly types = inject(EntityNames);
  protected readonly words = inject(RightsWords);

  readonly entity = input.required<string>();
  readonly rights = input.required<Rights>();
  /** The permissions there are, by code. */
  readonly known = input.required<ReadonlySet<string>>();
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Whether it can say something about a person's own records: a role can, a permission set cannot. */
  readonly owns = input(false, { transform: booleanAttribute });
  readonly conditions = input(false, { transform: booleanAttribute });
  /** Whether organizations below a person's own can be left out. */
  readonly below = input(false, { transform: booleanAttribute });
  readonly busy = input(false);
  readonly failed = input<string | null>(null);
  readonly saved = output<RightsChange>();
  readonly conditioned = output();
  readonly closed = output();

  protected readonly rules = RULES;
  protected readonly owners: readonly Own[] = ['no', 'own', 'under'];
  protected readonly operations = computed(() => OPERATIONS.filter(one => this.known().has(`${this.entity()}.${RULES[one].right}`)));

  private readonly given = computed<Draft>(() => {
    const [entity, { granted, levels }] = [this.entity(), this.rights()];
    const start = `${entity}.`;
    return {
      rights: new Set([...granted.keys()].filter(code => code.startsWith(start)).map(code => code.slice(start.length))),
      levels: { ...openLevels(), ...levels.get(entity) },
    };
  });
  /** What is chosen here stays when a condition is added meanwhile. */
  protected readonly draft = linkedSignal<string, Draft>({ source: this.entity, computation: () => untracked(this.given) });
  protected readonly dirty = computed(() => {
    const change = this.change();
    return !!change.add.length || !!change.remove.length || !!change.levels;
  });

  private readonly change = computed<RightsChange>(() => {
    const [entity, before, now] = [this.entity(), this.given(), this.draft()];
    const code = (right: string) => `${entity}.${right}`;
    const moved = (Object.keys(now.levels) as (keyof Levels)[]).some(key => now.levels[key] !== before.levels[key]);
    return {
      entity,
      add: [...now.rights].filter(right => !before.rights.has(right)).map(code),
      remove: [...before.rights].filter(right => !now.rights.has(right)).map(code),
      levels: moved ? now.levels : null,
    };
  });

  /** The levels to choose from. */
  protected levels(operation: Operation): number[] {
    const rule = RULES[operation];
    return !rule.level ? [] : rule.barred ? [1, UNIT, ALL] : [0, 1, UNIT, ALL];
  }

  /** The choice shown for an operation: `no`, `like` or the level. */
  protected levelOf(operation: Operation): string {
    const [{ rights, levels }, rule] = [this.draft(), RULES[operation]];
    if (!rights.has(rule.right)) return 'no';
    const reach = levelReach(levels, operation, this.rights().follows);
    return reach.level === null ? 'no' : reach.like ? 'like' : `${reach.level}`;
  }

  protected setLevel(operation: Operation, choice: string): void {
    const rule = RULES[operation];
    // Handing over needs the permission to change, and exporting the one to see: giving them up leaves those alone.
    const shared = operation === 'hand' || operation === 'export';
    if (!shared || choice !== 'no') this.allow(rule.right, choice !== 'no');
    if (rule.level && (shared || choice !== 'no')) this.patch({ [rule.level]: choice === 'like' ? (rule.given ? 0 : null) : choice === 'no' ? 0 : Number(choice) });
  }

  protected allow(right: string, on: boolean): void {
    this.draft.update(({ rights, levels }) => {
      const next = new Set(rights);
      if (on) next.add(right); else next.delete(right);
      return { rights: next, levels };
    });
  }

  protected patch(levels: Partial<Levels>): void { this.draft.update(draft => ({ ...draft, levels: { ...draft.levels, ...levels } })); }
  protected setBelow(key: keyof Levels, on: boolean): void { this.patch({ [key]: on }); }
  protected ownWord(key: 'read' | 'write' | 'delete'): Own { return ownOf(this.draft().levels, key); }
  protected setOwn(key: 'read' | 'write' | 'delete', own: Own): void { this.draft.update(draft => ({ ...draft, levels: withOwn(draft.levels, key, own) })); }
  protected grantOf(right: string): string | null { return this.rights().granted.get(`${this.entity()}.${right}`)?.id || null; }
  protected save(): void { if (this.dirty()) this.saved.emit(this.change()); }
}
