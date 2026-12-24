import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { actionWords } from '@attome/xrm/core/shipped-names';

import type { ActionSummary } from '../../services/ai-actions.service';
import { RISKS, riskWords } from '../../words';

/**
 * The actions of this deployment, to tick some of them: what only reads first,
 * what cannot be undone last. It shows what it is given and says what was
 * ticked; what the list means (above all "nothing" beside "no list") is the
 * form's matter. Actions beyond the policy's limit stay in the list and say so:
 * a policy may name them, they are refused all the same.
 */
@Component({
  selector: 'xrm-capability-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  template: `
    @if (!loaded()) { <base-message kind="loading" [rows]="3" /> }
    @else if (!actions().length) { <p class="muted" data-none>{{ 'aiActionPicker.none' | translate }}</p> }
    @else {
      <input type="search" class="search" data-find [attr.aria-label]="'aiActionPicker.find' | translate" [placeholder]="'aiActionPicker.find' | translate" [value]="typed()" (input)="typed.set($any($event.target).value)" (keydown.enter)="$event.preventDefault()" />
      @for (group of groups(); track group.risk) {
        <details class="card" [attr.data-risk]="group.risk" [open]="!!typed().trim()">
          <summary>{{ words(group.risk) }} <span class="hint">{{ group.count }}</span></summary>
          @if (group.risk === 'consequential') { <p class="hint">{{ 'aiActionPicker.approved' | translate }}</p> }
          @if (group.beyond) { <p class="notice" data-tone="warning" data-beyond><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'aiActionPicker.beyond' | translate }}</p> }
          <ul>
            @for (one of group.shown; track one.id) {
              <li><label class="checkbox-row"><input type="checkbox" [attr.data-pick]="one.id" [checked]="ticked().has(one.id)" [disabled]="disabled()" (change)="tick(one.id, $any($event.target).checked)" /><span>{{ one.name }} <code class="hint" dir="ltr">{{ one.id }}</code></span></label></li>
            }
          </ul>
        </details>
      } @empty { <p class="muted" data-no-match>{{ 'ui.nothingFound' | translate }}</p> }
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    ul { display: grid; gap: .25rem 1rem; margin: 0; padding: 0; list-style: none; }
    p { margin: 0 0 .75rem; }
    code { overflow-wrap: anywhere; }
    @media (min-width: 60rem) { ul { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  `,
})
export class CapabilityPickerComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The actions there are, as `GET /api/v1/actions` gives them. */
  readonly actions = input<ActionSummary[]>([]);
  /** The ones ticked. */
  readonly selected = input<string[]>([]);
  /** False while they are on their way: "none" is never shown too early. */
  readonly loaded = input(false);
  /** The most the policy allows (`risk_ceiling`); null = no limit, as for a pack. */
  readonly ceiling = input<string | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The next selection. */
  readonly selectionChange = output<string[]>();

  protected readonly typed = signal('');
  protected readonly ticked = computed(() => new Set(this.selected()));
  private readonly named = computed(() => this.actions().map(one => ({ id: one.id, risk: one.risk.toLowerCase(), name: actionWords(one.id) })).sort((a, b) => compareText(a.name, b.name)));

  protected readonly groups = computed(() => {
    const wanted = this.typed().trim().toLowerCase();
    // An unknown limit marks nothing: a guess would grey out what is allowed.
    const most = RISKS.findIndex(one => one === this.ceiling()?.trim().toLowerCase());
    return RISKS.map((risk, rank) => {
      const all = this.named().filter(one => one.risk === risk);
      return {
        risk,
        beyond: most >= 0 && rank > most,
        count: this.lang.translate('aiActionPicker.chosen', { n: this.format.number(all.filter(one => this.ticked().has(one.id)).length), all: this.format.number(all.length) }),
        shown: wanted ? all.filter(one => one.name.toLowerCase().includes(wanted) || one.id.includes(wanted)) : all,
      };
    }).filter(group => group.shown.length);
  });

  protected words(risk: string): string { return riskWords(this.lang, risk); }

  protected tick(id: string, on: boolean): void {
    const rest = this.selected().filter(one => one !== id);
    this.selectionChange.emit(on ? [...rest, id] : rest);
  }
}
