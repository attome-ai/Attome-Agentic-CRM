import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService, targetOf } from '@attome/xrm/core/entity/data';
import { type RightCondition, RightConditionWords, RightConditionsComponent } from '@attome/xrm/core/entity/list';
import { FieldsPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { concat, last, of } from 'rxjs';

import { PortalRightFieldsComponent } from './portal-right-fields.component';
import { MOST_CONDITIONS, PORTAL_PERSON, PortalWords, PortalsService, type RoleView, canBeOpened } from './portals.service';
import { ACTIONS, type Action, type Draft, type Link, draftOf, isFile, leadsToThemself, linksOf, rightOf, sameLink } from './right-draft';

/** What one role of a portal may do with the records of one type: which of them, what with them, and which fields. */
@Component({
  selector: 'xrm-portal-right',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldsPickerComponent, MessageComponent, ModalComponent, OutcomeComponent, PortalRightFieldsComponent, RightConditionsComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side wide testId="portal-right" [open]="true" [heading]="type() ? names.label(type()!) : ('portalAdmin.right.new' | translate)" [lead]="'portalAdmin.right.lead' | translate: { role: role().name }" (closed)="closed.emit()">
      <form id="portal-right" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (!type()) {
          <div class="field"><label for="right-type">{{ 'portalAdmin.right.type' | translate }}</label>
            <xrm-type-picker required inputId="right-type" testId="right-type" [only]="free()" [value]="chosen()" (valueChange)="chosen.set($event)" /></div>
        }
        @if (schema.error() ?? person.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
        @else if (chosen(); as about) {
          @if (known(); as fields) {
            @if (!role().is_visitor) {
              <fieldset class="choice-cards"><legend>{{ 'portalAdmin.right.which' | translate }}</legend>
                <label><input type="radio" name="right-whose" value="theirs" [disabled]="!links().length" [checked]="now().theirs" (change)="patch({ theirs: true })" /><strong>{{ 'portalAdmin.right.whose.theirs' | translate }}</strong><span class="hint">{{ (links().length ? 'portalAdmin.right.whoseHint.theirs' : 'portalAdmin.right.whoseHint.none') | translate }}</span></label>
                <label><input type="radio" name="right-whose" value="all" [checked]="!now().theirs" (change)="patch({ theirs: false })" /><strong>{{ 'portalAdmin.right.whose.all' | translate }}</strong><span class="hint">{{ 'portalAdmin.right.whoseHint.all' | translate }}</span></label>
              </fieldset>
              @if (now().theirs) {
                <fieldset class="bare field-stack"><legend class="visually-hidden">{{ 'portalAdmin.right.whose.theirs' | translate }}</legend>
                  @for (link of links(); track $index) {
                    <label class="checkbox-row"><input type="checkbox" [attr.data-link]="link.field" [checked]="has(link)" (change)="tie(link, $any($event.target).checked)" />{{ words.theirs(about, link.field, link.ref) }}</label>
                  }
                </fieldset>
              }
            }
            <section class="field-stack">
              <h3>{{ (now().theirs ? 'portalAdmin.right.andOnly' : 'portalAdmin.right.onlyThose') | translate }}</h3>
              <xrm-right-conditions [entity]="about" [conditions]="now().fixed" [most]="most - (now().theirs ? now().links.length : 0)" (added)="patch({ fixed: now().fixed.concat($event) })" (removed)="untie($event)" />
              @if (!conditions()) { <p class="hint" data-needed>{{ 'portalAdmin.right.needed' | translate }}</p> }
            </section>
            <fieldset><legend>{{ 'portalAdmin.right.may' | translate }}</legend>
              <div class="form-row-2">
                @for (action of actions; track action) {
                  <label class="checkbox-row"><input type="checkbox" [attr.data-can]="action" [disabled]="!allowed().includes(action)" [checked]="can(action)" (change)="allow(action, $any($event.target).checked)" />{{ 'rights.operation.' + action | translate }}</label>
                }
              </div>
              @if (allowed().length < actions.length) { <p class="hint">{{ (role().is_visitor ? 'portalAdmin.right.visitorsMay' : 'portalAdmin.right.allMay') | translate }}</p> }
            </fieldset>
            @if (can('add')) {
              @if (teamless()) { <p class="notice" data-tone="warning" data-teamless>{{ 'portalAdmin.right.teamless' | translate }}</p> }
              @if (keepers().length) {
                <label class="field"><span>{{ 'portalAdmin.right.keeper' | translate }}</span>
                  <select data-keeper (change)="patch({ keeper: $any($event.target).value || null })">
                    @if (!tied()) { <option value="" [selected]="!keeper()">{{ 'portalAdmin.right.nowhere' | translate }}</option> }
                    @for (field of keepers(); track field.name) { <option [value]="field.name" [selected]="keeper() === field.name">{{ field.display_name }}</option> }
                  </select><span class="hint">{{ 'portalAdmin.right.keeperHint' | translate }}</span></label>
              }
            }
            <section class="field-stack">
              <h3>{{ 'portalAdmin.right.fields' | translate }}</h3>
              <p class="hint">{{ 'portalAdmin.right.fieldsHint' | translate }}</p>
              <xrm-portal-right-fields [type]="about" [schema]="fields" [fields]="now().fields" [writes]="can('add') || can('change')" (changed)="patch({ fields: $event })" />
            </section>
            @for (one of closedTargets(); track one.field) { <p class="notice" data-tone="warning" data-closed>{{ 'portalAdmin.right.closed' | translate: one }}</p> }
            @if (unfilled(); as text) { <p class="notice" data-tone="warning" data-unfilled>{{ 'portalAdmin.right.unfilled' | translate: { fields: text } }}</p> }
            <details [open]="now().find.length > 0"><summary>{{ 'portalAdmin.right.find' | translate }}</summary>
              <div class="field-stack"><p class="hint">{{ 'portalAdmin.right.findHint' | translate }}</p>
                <xrm-fields-picker [entity]="about" [except]="unfindable()" inputId="right-find" testId="right-find" [label]="'portalAdmin.right.find' | translate" [names]="now().find" (namesChange)="patch({ find: $event })" />
                @if (now().find.length === 1 || now().find.length > 4) { <p class="field-error" data-find-count>{{ 'portalAdmin.right.findCount' | translate }}</p> }</div>
            </details>
            @if (role().is_visitor) {
              <section class="notice" data-tone="warning" data-exposure><div class="field-stack">
                <strong>{{ 'portalAdmin.right.exposed' | translate }}</strong>
                <span>{{ (can('see') ? 'portalAdmin.right.exposedAll' : now().find.length ? 'portalAdmin.right.exposedOne' : 'portalAdmin.right.exposedNone') | translate: { rows: rowsText(), fields: fieldsText() } }}</span>
                <label class="checkbox-row"><input type="checkbox" required data-understood [checked]="understood()" (change)="understood.set($any($event.target).checked)" />{{ 'portalAdmin.right.understood' | translate }}</label>
              </div></section>
            }
          } @else { <base-message kind="loading" /> }
        }
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="portal-right" class="btn btn-primary" data-save-right [disabled]="work.busy() || !ready()">{{ 'portalAdmin.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: 'h3 { font-size: var(--text-body); margin: 0; }',
})
export class PortalRightComponent {
  private readonly service = inject(PortalsService);
  private readonly entities = inject(EntityService);
  private readonly types = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly sentences = inject(RightConditionWords);
  protected readonly words = inject(PortalWords);
  protected readonly names = inject(EntityNames);

  readonly portal = input.required<string>();
  readonly role = input.required<RoleView>();
  /** The record type whose right is changed; nothing for one more. */
  readonly type = input<string | null>(null);
  /** The portal has no team that could own what its people add. */
  readonly teamless = input(false);
  readonly saved = output<string>();
  readonly closed = output<void>();

  protected readonly most = MOST_CONDITIONS;
  protected readonly actions = ACTIONS;
  protected readonly turn = signal(0);
  protected readonly work = pageWork();
  protected readonly understood = signal(false);
  protected readonly chosen = linkedSignal<string | null>(() => this.type());
  protected readonly schema = answerTo(() => { const about = this.chosen(); return about ? { about, turn: this.turn() } : null; }, ({ about }) => this.entities.getSchema(about));
  protected readonly person = answerTo(() => this.turn() + 1, () => this.entities.getSchema(PORTAL_PERSON));
  private readonly kept = answerTo(() => this.portal(), portal => this.service.addedBy(portal));
  private readonly all = answerTo(() => 1, () => this.types.listEntities());
  /** The record types that can still be opened to this role. */
  protected readonly free = computed(() => {
    const open = new Set(this.role().grants.map(right => right.entity));
    return this.all.value()?.map(type => type.logicalname).filter(name => canBeOpened(name) && !open.has(name)) ?? [];
  });
  /** The chosen type's fields, once everything the panel is built from is here. */
  protected readonly known = computed(() => {
    const schema = this.schema.value();
    return schema && !this.schema.loading() && this.person.value() && (this.kept.value() || this.kept.error()) ? schema : null;
  });
  private readonly stored = computed(() => this.role().grants.find(right => right.entity === this.chosen()));
  /** Every way to the signed-in person, and those this right uses although they are gone from the fields. */
  protected readonly links = computed<Link[]>(() => {
    const [about, schema, person] = [this.chosen(), this.known(), this.person.value()];
    if (!about || !schema || !person || this.role().is_visitor) return [];
    const found = linksOf(about, schema, person);
    return [...found, ...this.start().links.filter(link => !found.some(one => sameLink(one, link)))];
  });

  private readonly start = computed<Draft>(() => {
    const [about, schema, person, stored] = [this.chosen(), this.known(), this.person.value(), this.stored()];
    const kept = this.kept.value()?.find(one => one.entity === about);
    if (stored) return draftOf(stored, kept?.portal_user_field ?? null);
    const first = about && schema && person && !this.role().is_visitor ? linksOf(about, schema, person).slice(0, 1) : [];
    const name = schema?.primary_name_attribute;
    return {
      can: ['see'], theirs: first.length > 0, links: first, fixed: [], find: [],
      fields: name ? [{ field: name, can_read: true, can_write: false, can_filter: false, allow_sensitive: false }] : [],
      keeper: kept ? kept.portal_user_field : this.toThemself()[0]?.name ?? null,
    };
  });
  /** What was changed since; another record type starts afresh. */
  private readonly changes = linkedSignal<string | null, Partial<Draft>>({ source: () => this.chosen(), computation: () => ({}) });
  protected readonly now = computed<Draft>(() => ({ ...this.start(), ...this.changes() }));
  protected readonly allowed = computed<readonly Action[]>(() => (this.role().is_visitor ? ['see', 'add'] : this.now().theirs ? ACTIONS : ['see']));
  protected readonly conditions = computed(() => this.now().fixed.length + (this.now().theirs ? this.now().links.length : 0));

  /** The fields that hold a person of the portal. */
  private readonly toThemself = computed(() => this.schema.value()?.fields.filter(field => field.field_type === 'lookup' && targetOf(field) === PORTAL_PERSON) ?? []);
  /** The fields that decide whose record it is: whoever adds one has to be kept in them, or could not see it themself. */
  protected readonly tied = computed(() => this.now().theirs && this.now().links.some(leadsToThemself));
  protected readonly keepers = computed(() => (this.role().is_visitor ? [] : this.tied() ? this.toThemself().filter(field => this.now().links.some(link => leadsToThemself(link) && link.field === field.name)) : this.toThemself()));
  protected readonly keeper = computed(() => {
    const [wanted, offered] = [this.now().keeper, this.keepers()];
    return offered.some(field => field.name === wanted) ? wanted : this.tied() ? offered[0]?.name ?? null : null;
  });

  /** Fields that lead to records this role cannot see: the server refuses them. */
  protected readonly closedTargets = computed(() => {
    const about = this.chosen();
    return this.now().fields.filter(one => one.can_read || one.can_write).flatMap(({ field }) => {
      const one = this.schema.value()?.fields.find(({ name }) => name === field);
      const target = one?.field_type === 'lookup' ? targetOf(one) : null;
      if (!one || !target || target === PORTAL_PERSON) return [];
      const open = target === about ? this.can('see') : this.role().grants.some(right => right.entity === target && right.can_read);
      return open ? [] : [{ field: one.display_name, type: this.names.label(target) }];
    });
  });
  /** Fields that tie a new record to the person, but that nobody could fill in. */
  protected readonly unfilled = computed(() => {
    const { theirs, links, fields } = this.now();
    if (!theirs || !this.can('add')) return '';
    const missing = links.filter(link => !leadsToThemself(link) && link.field !== 'id' && !fields.some(one => one.field === link.field && one.can_write));
    return this.format.list(missing.map(link => this.schema.value()?.fields.find(({ name }) => name === link.field)?.display_name ?? link.field));
  });
  protected readonly unfindable = computed(() => [...this.now().find, ...(this.schema.value()?.fields.filter(field => field.is_sensitive || isFile(field)).map(field => field.name) ?? [])]);

  protected readonly ready = computed(() => {
    const now = this.now();
    const secret = new Set(this.known()?.fields.filter(field => field.is_sensitive).map(field => field.name));
    const finds = now.find.length;
    return !!this.known() && this.conditions() > 0 && this.conditions() <= MOST_CONDITIONS && !this.closedTargets().length
      && (this.allowed().some(action => this.can(action)) || finds > 0) && now.fields.every(one => one.allow_sensitive || !secret.has(one.field))
      && (!finds || (finds >= 2 && finds <= 4 && now.fields.some(one => one.can_read))) && (!this.role().is_visitor || this.understood());
  });

  protected patch(change: Partial<Draft>): void {
    this.changes.update(changes => ({ ...changes, ...change }));
    // What visitors get to see is another thing now.
    this.understood.set(false);
  }
  protected can(action: Action): boolean { return this.now().can.includes(action) && this.allowed().includes(action); }
  protected allow(action: Action, on: boolean): void { this.patch({ can: ACTIONS.filter(one => (one === action ? on : this.now().can.includes(one))) }); }
  protected has(link: Link): boolean { return this.now().links.some(one => sameLink(one, link)); }
  protected tie(link: Link, on: boolean): void { this.patch({ links: this.links().filter(one => (sameLink(one, link) ? on : this.has(one))) }); }
  protected untie(index: number): void { this.patch({ fixed: this.now().fixed.filter((_, at) => at !== index) }); }
  protected rowsText(): string { return this.format.list(this.now().fixed.map((one: RightCondition) => this.sentences.of(this.chosen() ?? '', one))) || '—'; }
  protected fieldsText(): string {
    return this.format.list(this.now().fields.filter(one => one.can_read).map(one => this.schema.value()?.fields.find(({ name }) => name === one.field)?.display_name ?? one.field)) || this.lang.translate('portalAdmin.right.noField');
  }

  protected async save(): Promise<void> {
    const about = this.chosen();
    if (!about || !this.ready()) return;
    const before = this.kept.value()?.find(one => one.entity === about)?.portal_user_field ?? null;
    // Who added a record is kept for the whole portal, whatever the role; only what was looked at is changed.
    const keeps = this.can('add') && this.keepers().length > 0 && this.keeper() !== before;
    const steps = concat(keeps ? this.service.setAddedBy(this.portal(), about, this.keeper()) : of(undefined), this.service.open(this.portal(), this.role().id, about, rightOf(this.now(), this.allowed()))).pipe(last());
    if (await this.work.run(steps)) this.saved.emit(about);
  }
}
