import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import type { RuleField } from '@attome/xrm/core/admin/conditions';
import { AudienceRoleOption, BusinessRule, BusinessRulesService, RuleTestRequest, RuleTestResponse } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';

const WHO = ['unscoped', 'staff', 'portal', 'integration', 'system'] as const;
type Who = typeof WHO[number];

/** Tries the saved rule on a record for somebody, and says what would happen. Nothing is changed. */
@Component({
  selector: 'xrm-rule-trial',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, ShippedNamePipe, TranslatePipe],
  template: `
    <section class="card field-stack" data-testid="rule-trial">
      <h2>{{ 'businessRules.trial.title' | translate }}</h2>
      <p class="hint">{{ (changed() || !rule() ? 'businessRules.trial.unsaved' : 'businessRules.trial.hint') | translate }}</p>
      @if (rule(); as saved) {
        <label class="field"><span>{{ 'businessRules.trial.as' | translate }}</span>
          <select data-testid="trial-as" (change)="who.set($any($event.target).value)">
            @for (one of everyone; track one) { <option [value]="one" [selected]="one === who()">{{ 'businessRules.trial.who.' + one | translate }}</option> }
          </select>
        </label>
        @if (who() === 'portal') {
          <label class="field"><span>{{ 'businessRules.trial.role' | translate }}</span>
            <select (change)="portalRole.set($any($event.target).value)">
              <option value="" [selected]="!portalRole()">{{ 'businessRules.trial.chooseRole' | translate }}</option>
              @for (role of portalRoles(); track role.id) { <option [value]="role.id" [selected]="role.id === portalRole()">{{ role.portal }}: {{ role.name }}</option> }
            </select>
          </label>
        }
        @if (who() === 'staff' || who() === 'integration') {
          <fieldset class="bare"><legend>{{ 'businessRules.trial.roles' | translate }}</legend>
            @for (role of staffRoles(); track role.id) {
              <label class="checkbox-row"><input type="checkbox" [value]="role.id" [checked]="roles().includes(role.id)" (change)="toggle(role.id)" />{{ role.name | shippedName: 'role' }}</label>
            }
          </fieldset>
        }
        <div class="field"><label for="trial-record">{{ 'businessRules.trial.record' | translate }}</label>
          <xrm-record-picker inputId="trial-record" [entity]="saved.entity_logicalname" (chosen)="read($event?.value)" />
          <span class="hint">{{ 'businessRules.trial.recordHint' | translate }}</span>
        </div>
        <details data-advanced>
          <summary>{{ 'businessRules.trial.values' | translate }}</summary>
          <textarea rows="8" class="mono-input" dir="ltr" spellcheck="false" data-testid="trial-values" [attr.aria-label]="'businessRules.trial.values' | translate" [value]="values()"
                    (input)="values.set($any($event.target).value)"></textarea>
        </details>
        <button type="button" class="btn" data-testid="trial-run" [disabled]="busy()" (click)="run()">{{ 'businessRules.trial.run' | translate }}</button>
        @if (fault(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (result(); as end) {
          <div role="status" data-testid="trial-result">
            <p>{{ (end.applies ? 'businessRules.trial.applies' : 'businessRules.trial.appliesNot') | translate }} {{ 'businessRules.trial.outcome.' + end.condition | translate }}</p>
            <ul>@for (line of happened(); track $index) { <li dir="auto">{{ line }}</li> } @empty { <li>{{ 'businessRules.trial.nothing' | translate }}</li> }</ul>
            @if (end.trace.length) {
              <details data-advanced>
                <summary>{{ 'businessRules.trial.trace' | translate }}</summary>
                <ol>@for (step of end.trace; track $index) { <li dir="ltr"><code>{{ step.expr }}</code> = {{ step.value }}</li> }</ol>
              </details>
            }
          </div>
        }
      }
    </section>
  `,
  styles: `
    p { margin: 0; }
    ul, ol { margin: .5rem 0; padding-inline-start: 1.25rem; }
    button { justify-self: start; }
  `,
})
export class RuleTrialComponent {
  private readonly service = inject(BusinessRulesService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly destroyed = inject(DestroyRef);

  readonly rule = input.required<BusinessRule | null>();
  /** The rule on the page differs from the saved one, which is the one that is tried. */
  readonly changed = input(false);
  readonly staffRoles = input<readonly AudienceRoleOption[]>([]);
  readonly portalRoles = input<readonly AudienceRoleOption[]>([]);
  readonly fields = input<readonly RuleField[]>([]);

  protected readonly everyone = WHO;
  readonly who = signal<Who>('unscoped');
  protected readonly roles = signal<readonly string[]>([]);
  protected readonly portalRole = signal('');
  readonly values = signal('{}');
  protected readonly busy = signal(false);
  protected readonly fault = signal('');
  readonly result = signal<RuleTestResponse | null>(null);

  /** What would happen, one sentence each. */
  readonly happened = computed(() => {
    const [end, rule] = [this.result(), this.rule()];
    if (!end || !rule) return [];
    const say = (key: string, values: Record<string, string>) => this.lang.translate(`businessRules.${key}`, values);
    const set = Object.entries(end.set_values);
    return [
      ...end.policies_fired.flatMap(at => rule.policies.slice(at, at + 1)).filter(({ type }) => type !== 'error' && type !== 'set_value')
        .map(({ type, field, value }) => say(`then.did.${type}`, { field: type.endsWith('_tag') ? String(value ?? '') : this.label(field) })),
      ...end.errors.map(({ field, message }) => `${field ? say('then.did.errorOn', { field: this.label(field) }) : say('then.did.error', {})}: ${message ?? ''}`),
      ...set.map(([field, value]) => say('trial.set', { field: this.label(field), value: typeof value === 'string' ? value : JSON.stringify(value) })),
      ...(end.error ? [end.error] : []),
    ];
  });

  constructor() {
    // What an earlier version of the rule did says nothing of this one.
    effect(() => {
      this.rule();
      untracked(() => this.result.set(null));
    });
  }

  private label(name: string | null | undefined): string { return this.fields().find(field => field.name === name)?.label ?? name ?? ''; }

  protected toggle(id: string): void { this.roles.update(held => (held.includes(id) ? held.filter(one => one !== id) : [...held, id])); }

  /** The values of a record take the place of those it was tried with. */
  read(id: string | undefined): void {
    const entity = this.rule()?.entity_logicalname;
    if (!id || !entity) return;
    this.fault.set('');
    this.entities.get(entity, id).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: record => this.values.set(JSON.stringify(record.data, null, 2)),
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  run(): void {
    const id = this.rule()?.id;
    const record = valuesIn(this.values());
    if (!id) return;
    this.fault.set(record ? '' : this.lang.translate('businessRules.trial.notValues'));
    this.result.set(null);
    if (!record) return;
    this.busy.set(true);
    this.service.test(id, { record, ...this.whom() }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: result => {
        this.busy.set(false);
        this.result.set(result);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.fault.set(this.lang.errorText(e));
      },
    });
  }

  private whom(): Pick<RuleTestRequest, 'as'> {
    switch (this.who()) {
      case 'staff': return { as: { role_ids: [...this.roles()] } };
      case 'portal': return { as: { portal_role_id: this.portalRole() || null } };
      case 'integration': return { as: { role_ids: [...this.roles()], interactive: false } };
      case 'system': return { as: { system: true } };
      default: return {};
    }
  }
}

function valuesIn(text: string): Record<string, never> | null {
  try {
    const parsed: unknown = JSON.parse(text || '{}');
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, never> : null;
  } catch {
    return null;
  }
}
