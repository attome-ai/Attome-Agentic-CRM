import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { DomainWords } from './domain-words';
import { type DomainPolicy, DomainsService, ENFORCEMENT_KINDS, type Enforcement, type EnforcementKind, type PolicyMutation } from './domains.service';
import { PolicyTargetComponent } from './policy-target.component';

/** These hold for a record type as a whole. */
const WHOLE: readonly EnforcementKind[] = ['retention', 'residency'];

interface Line extends Enforcement { key: number }
type Texts = Record<'name_en' | 'name_ar' | 'body_en' | 'body_ar', string>;

/** Writes a policy, or changes one: its text in both languages and what makes sure of it. */
@Component({
  selector: 'xrm-policy-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, PolicyTargetComponent, TranslatePipe],
  template: `
    <base-modal wide testId="policy-form" [open]="true" [heading]="policy() ? words.policy(policy()!) : ('governanceDomains.addPolicy' | translate)" (closed)="closed.emit()">
      <form id="policy-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <div class="form-row-2">
          <label class="field"><span>{{ 'governanceDomains.policyName' | translate }}</span>
            <input required maxlength="200" data-policy-name [value]="texts().name_en" (input)="fill({ name_en: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'governanceDomains.policyNameAr' | translate }}</span>
            <input dir="rtl" lang="ar" maxlength="200" data-policy-name-ar [value]="texts().name_ar" (input)="fill({ name_ar: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'governanceDomains.policyText' | translate }}</span>
            <textarea rows="6" maxlength="20000" data-policy-text [value]="texts().body_en" (input)="fill({ body_en: $any($event.target).value })"></textarea></label>
          <label class="field"><span>{{ 'governanceDomains.policyTextAr' | translate }}</span>
            <textarea rows="6" dir="rtl" lang="ar" maxlength="20000" [value]="texts().body_ar" (input)="fill({ body_ar: $any($event.target).value })"></textarea></label>
        </div>
        <fieldset><legend>{{ 'governanceDomains.enforced' | translate }}</legend>
          <div class="field-stack">
            <p class="hint">{{ 'governanceDomains.enforcedHint' | translate }}</p>
            @for (line of lines(); track line.key) {
              <div class="with-buttons" [attr.data-line]="line.kind">
                <div class="field grow"><label [for]="'policy-kind-' + line.key">{{ 'governanceDomains.by' | translate }}</label>
                  <select [id]="'policy-kind-' + line.key" (change)="set(line, { kind: $any($event.target).value })">
                    @for (kind of kinds; track kind) { <option [value]="kind" [selected]="kind === line.kind">{{ 'governanceDomains.kind.' + kind | translate }}</option> }
                  </select></div>
                <xrm-policy-target [inputId]="'policy-' + line.key" [fields]="!whole(line.kind)" [target]="line.target_ref" (targetChange)="set(line, { target_ref: $event })" />
                <button type="button" class="icon-btn" data-line-out [attr.aria-label]="words.say('removeLine')" (click)="drop(line)"><i class="las la-times" aria-hidden="true"></i></button>
              </div>
            }
            <div class="btn-row-inline"><button type="button" class="btn btn-sm" data-line-add (click)="add()">{{ 'governanceDomains.addLine' | translate }}</button></div>
          </div>
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="policy-form" class="btn btn-primary" data-policy-save [disabled]="busy()">{{ (policy() ? 'governanceDomains.save' : 'governanceDomains.createPolicy') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class PolicyFormComponent {
  private readonly service = inject(DomainsService);
  protected readonly words = inject(DomainWords);

  /** The domain a new policy belongs to. */
  readonly domain = input.required<string>();
  /** The policy to change; without one a new one is written. */
  readonly policy = input<DomainPolicy | null>(null);
  readonly saved = output<DomainPolicy>();
  readonly closed = output();

  protected readonly kinds = ENFORCEMENT_KINDS;
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  private readonly typed = signal<Partial<Texts>>({});
  private readonly changed = signal<readonly Line[] | null>(null);
  private last = 0;

  protected readonly texts = computed<Texts>(() => {
    const own = this.policy();
    return { name_en: own?.name_en ?? '', name_ar: own?.name_ar ?? '', body_en: own?.body_en ?? '', body_ar: own?.body_ar ?? '', ...this.typed() };
  });
  private readonly given = computed<readonly Line[]>(() => (this.policy()?.enforcements ?? []).map((one, at) => ({ ...one, key: -1 - at })));
  protected readonly lines = computed(() => this.changed() ?? this.given());

  protected whole(kind: EnforcementKind): boolean { return WHOLE.includes(kind); }

  protected fill(part: Partial<Texts>): void {
    this.typed.update(typed => ({ ...typed, ...part }));
    this.failed.set(null);
  }

  protected add(): void { this.changed.set([...this.lines(), { kind: 'retention', target_ref: '', key: ++this.last }]); }
  protected drop(line: Line): void { this.changed.set(this.lines().filter(one => one.key !== line.key)); }
  protected set(line: Line, part: Partial<Enforcement>): void {
    const next = { ...line, ...part };
    // A field means nothing to what holds for the whole record type.
    if (this.whole(next.kind) && !this.whole(line.kind)) next.target_ref = next.target_ref.split('.')[0];
    this.changed.set(this.lines().map(one => (one.key === line.key ? next : one)));
  }

  protected async save(): Promise<void> {
    const [own, texts] = [this.policy(), this.texts()];
    if (this.busy() || !texts.name_en.trim()) return;
    const body: PolicyMutation = {
      name_en: texts.name_en.trim(), name_ar: texts.name_ar.trim(), body_en: texts.body_en.trim(), body_ar: texts.body_ar.trim(),
      enforcements: this.lines().filter(one => one.target_ref).map(({ kind, target_ref }) => ({ kind, target_ref })),
    };
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(own ? this.service.updatePolicy(own, body) : this.service.createPolicy(this.domain(), body)));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'notNow'));
    } finally {
      this.busy.set(false);
    }
  }
}
