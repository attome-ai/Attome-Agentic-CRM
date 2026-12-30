import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, output, signal } from '@angular/core';
import { LangService, MomentPipe, TranslatePipe, VersionConflictState } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { FieldText, fieldShape } from '@attome/xrm/core/entity/data';

/** Per attribute: keep the value typed here, or take the other writer's. */
export type ConflictChoice = 'mine' | 'theirs';
export type ConflictChoices = Record<string, ConflictChoice>;

/** One row of the dialog. */
interface ConflictRow {
  name: string;
  label: string;
  mine: string;
  theirs: string;
  by: string | null;
  at: string | null;
}

/**
 * A16-T3: a save refused because someone else changed the record since it
 * was loaded. Lists each attribute they changed, with the value typed here
 * and theirs (who, when), and asks per attribute: keep mine or take theirs
 * ("keep mine" by default, nothing when it is `undecided`). Confirming answers `resolve` with the choices;
 * cancelling answers `cancelled`. Neither touches the values on screen: the
 * form decides. Changes to fields this person may not read are only counted.
 */
@Component({
  selector: 'xrm-conflict-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, MomentPipe, TranslatePipe],
  template: `
    <base-modal [open]="true" wide testId="conflict-dialog" [heading]="'conflictDialog.title' | translate"
                [lead]="'conflictDialog.intro' | translate" (closed)="cancelled.emit()">
      @if (rows().length > 1) {
        <div class="btn-row-inline">
          <button type="button" class="btn btn-sm" data-conflict-all="mine" (click)="pickAll('mine')">{{ 'conflictDialog.allMine' | translate }}</button>
          <button type="button" class="btn btn-sm" data-conflict-all="theirs" (click)="pickAll('theirs')">{{ 'conflictDialog.allTheirs' | translate }}</button>
        </div>
      }
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">{{ 'conflictDialog.field' | translate }}</th>
              <th scope="col">{{ 'conflictDialog.yours' | translate }}</th>
              <th scope="col">{{ 'conflictDialog.theirs' | translate }}</th>
            </tr>
          </thead>
          <tbody>
            @for (row of rows(); track row.name) {
              <tr [attr.data-conflict-row]="row.name">
                <th scope="row">{{ row.label }}</th>
                <td>
                  <label class="checkbox-row">
                    <input type="radio" [name]="'conflict-' + row.name" [attr.data-conflict-pick]="row.name + ':mine'"
                           [checked]="choices()[row.name] === 'mine'" (change)="pick(row.name, 'mine')" />
                    <span dir="auto">{{ row.mine }}</span>
                  </label>
                </td>
                <td>
                  <label class="checkbox-row">
                    <input type="radio" [name]="'conflict-' + row.name" [attr.data-conflict-pick]="row.name + ':theirs'"
                           [checked]="choices()[row.name] === 'theirs'" (change)="pick(row.name, 'theirs')" />
                    <span dir="auto">{{ row.theirs }}</span>
                  </label>
                  @if (row.by || row.at) { <span class="hint">{{ row.by }} {{ row.at | moment }}</span> }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (details().hiddenChanges > 0) {
        <p class="hint" data-conflict-hidden>{{ 'conflictDialog.hidden' | translate: { count: details().hiddenChanges } }}</p>
      }
      <ng-container modalActions>
        <button type="button" class="btn" data-conflict-cancel (click)="cancelled.emit()">{{ 'conflictDialog.cancel' | translate }}</button>
        <button type="button" class="btn-primary" data-conflict-confirm [disabled]="!decided()" (click)="confirm()">{{ 'conflictDialog.confirm' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class ConflictDialogComponent {
  private readonly lang = inject(LangService);
  private readonly words = inject(FieldText);

  /** What the 409 said changed. */
  readonly details = input.required<VersionConflictState>();
  /** The values on the form now. */
  readonly mine = input<Readonly<Record<string, unknown>>>({});
  /** The record type's fields: their names, and how their values read. */
  readonly fields = input<readonly FieldSchema[]>([]);
  /** Nothing is chosen beforehand: the values were typed a while ago, and neither side's may go by itself. */
  readonly undecided = input(false, { transform: booleanAttribute });

  /** Confirmed, with a choice for every listed attribute. */
  readonly resolve = output<ConflictChoices>();
  /** Closed without saving; the typed values stay as they are. */
  readonly cancelled = output<void>();

  readonly choices = signal<ConflictChoices>({});

  readonly rows = computed<ConflictRow[]>(() => {
    const mine = this.mine();
    const fields = new Map(this.fields().map(field => [field.name, field]));
    const read = (field: FieldSchema | undefined, name: string, value: unknown) =>
      this.words.of(value, field ? fieldShape(field) : { name }, mine) || this.lang.translate('conflictDialog.empty');
    return this.details().changedAttributes.map(change => {
      const field = fields.get(change.name);
      return {
        name: change.name,
        label: field?.display_name || change.name,
        mine: read(field, change.name, mine[change.name]),
        theirs: read(field, change.name, change.their_value),
        by: change.changed_by,
        at: change.changed_at,
      };
    });
  });

  protected readonly decided = computed(() => this.rows().every(row => this.choices()[row.name]));

  constructor() {
    // Another conflict starts from the beginning.
    effect(() => {
      if (this.undecided()) this.choices.set({});
      else this.pickAll('mine');
    });
  }

  protected pickAll(choice: ConflictChoice): void {
    this.choices.set(Object.fromEntries(this.details().changedAttributes.map(change => [change.name, choice])));
  }

  pick(name: string, choice: ConflictChoice): void {
    this.choices.update(current => ({ ...current, [name]: choice }));
  }

  confirm(): void {
    this.resolve.emit({ ...this.choices() });
  }
}
