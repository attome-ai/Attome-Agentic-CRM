import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, compareText } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type Thing, thingOf } from './lineage-rows';
import { LineageWords } from './lineage-words';
import { type ImpactBreaking, type ImpactChange, LineageService } from './lineage.service';

/** The most lines shown before a person asks for all of them. */
const BRIEF = 10;

interface Affected extends Thing { depth: number; direct: boolean }

/**
 * What a change to a record type or a field does to everything that uses it,
 * shown before the change is made: first what would stop working (the server
 * refuses such a change), then all that uses it, the nearest first.
 */
@Component({
  selector: 'xrm-lineage-impact',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  template: `
    <section class="field-stack" aria-labelledby="impact-title" data-impact>
      <h3 id="impact-title">{{ 'lineage.impact.title' | translate }}</h3>
      @if (report(); as found) {
        @if (breaking().length) {
          <div class="notice" data-tone="danger" role="alert">
            <i class="las la-exclamation-circle" aria-hidden="true"></i>
            <div>
              {{ words.count('impact.breaking', breaking().length) }}
              <ul data-impact-breaking>@for (one of breaking(); track one.key) { <li>{{ one.label }} <span class="badge">{{ words.kind(one) }}</span></li> }</ul>
            </div>
          </div>
        }
        @if (affected().length) {
          <p>{{ words.count('impact.affected', affected().length) }}</p>
          <ul class="row-list" data-impact-affected>
            @for (one of drawn(); track one.key) {
              <li><span class="row-text">{{ one.label }}
                <span class="row-note">{{ one.depth > 1 ? words.count('impact.away', one.depth) : ((one.direct ? 'lineage.impact.direct' : 'lineage.impact.wholeType') | translate) }}</span></span>
                <span class="badge">{{ words.kind(one) }}</span></li>
            }
          </ul>
          @if (drawn().length < affected().length) { <button type="button" class="btn-text" data-impact-all (click)="all.set(true)">{{ 'lineage.impact.all' | translate: { n: format.number(affected().length) } }}</button> }
        } @else { <p class="muted" data-impact-none>{{ 'lineage.impact.none' | translate }}</p> }
        @if (found.hidden) { <p class="hint" data-impact-hidden>{{ words.count('hidden', found.hidden) }}</p> }
      } @else if (found.error(); as text) {
        <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
      } @else { <base-message kind="loading" [rows]="2" /> }
    </section>
  `,
})
export class ImpactPanelComponent {
  private readonly service = inject(LineageService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(LineageWords);

  readonly entity = input.required<string>();
  readonly attribute = input<string | null>(null);
  readonly change = input<ImpactChange>('other');

  protected readonly turn = signal(0);
  private readonly asked = computed(() => ({ entity: this.entity(), attribute: this.attribute(), change: this.change() }));
  protected readonly found = answerTo(() => ({ ...this.asked(), turn: this.turn(), locale: this.lang.intlLocale() }), ({ entity, attribute, change }) => this.service.impact(entity, attribute, change));
  protected readonly report = computed(() => (this.found.error() ? null : this.found.value()));
  /** Another question starts with the short list again. */
  protected readonly all = linkedSignal({ source: this.asked, computation: () => false });

  protected readonly breaking = computed(() => {
    const things = (this.report()?.breaking ?? []).map(one => this.named(one));
    return [...new Map(things.map(thing => [thing.key, thing])).values()];
  });
  /** A dashboard stands once for all its widgets. */
  protected readonly affected = computed(() => {
    const things = new Map<string, Affected>();
    for (const one of this.report()?.affected ?? []) {
      const thing = this.named(one);
      const known = things.get(thing.key);
      things.set(thing.key, { ...thing, depth: Math.min(known?.depth ?? one.depth, one.depth), direct: (known?.direct ?? false) || one.attribute_level || !this.attribute() });
    }
    return [...things.values()].sort((a, b) => a.depth - b.depth || compareText(a.label, b.label));
  });
  protected readonly drawn = computed(() => (this.all() ? this.affected() : this.affected().slice(0, BRIEF)));

  private named({ from_kind, from_ref, from_label, part_of }: ImpactBreaking): Thing {
    const thing = thingOf({ key: `${from_kind}:${from_ref}`, label: from_label, part_of });
    return { ...thing, label: this.words.name(thing) };
  }
}
