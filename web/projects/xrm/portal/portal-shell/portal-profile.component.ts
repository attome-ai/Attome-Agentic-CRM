import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';

import { type Entered, PortalFieldComponent, enteredOf, valueFor } from './portal-field.component';
import { type PortalField, type PortalMe, PortalSiteService } from './portal-site.service';

/** The fields of a profile, as the portal describes them; by their names alone when it says nothing of them. Pure. */
export function profileFields(me: PortalMe | null): PortalField[] {
  const names = Object.keys(me?.profile ?? {}).filter(name => name !== 'id');
  return names.map(name => me!.fields?.find(field => field.name === name) ?? {
    name, label: null, field_type: 'text', required: false, writable: true, lookup_entity: null, options: null,
  });
}

/** G12-T1 — the signed-in person's profile (`/p/:keyword/profile`): name, email and the fields the portal lets them edit. */
@Component({
  selector: 'xrm-portal-profile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, PortalFieldComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'portal-profile' },
  template: `
    @if (me(); as person) {
      <base-page-header [heading]="person.name" [lead]="person.email ?? person.username ?? ''" />
      <form class="card" (submit)="$event.preventDefault(); save()">
        <h2>{{ 'portalSite.details' | translate }}</h2>
        @if (fields().length) {
          <div class="form-row-2">
            @for (field of fields(); track field.name) {
              <xrm-portal-field [field]="field" [inputId]="'pf-' + field.name" [value]="draft()[field.name] ?? ''" (valueChange)="edit(field.name, $event)" />
            }
          </div>
        } @else { <p class="muted">{{ 'portalSite.noDetails' | translate }}</p> }
        @if (saved()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'portalSite.saved' | translate }}</p> }
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        @if (fields().length) {
          <button type="submit" class="btn-primary" [disabled]="busy() || !changed()" data-save>{{ (busy() ? 'portalSite.saving' : 'portalSite.save') | translate }}</button>
        }
      </form>
    } @else if (error(); as message) {
      <div class="card"><base-message kind="error" [text]="message" (retry)="load()" /></div>
    } @else {
      <div class="card"><base-message kind="loading" [rows]="4" /></div>
    }
  `,
  styles: `.card { max-inline-size: 48rem; }`,
})
export class PortalProfileComponent {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly me = signal<PortalMe | null>(null);
  readonly draft = signal<Readonly<Record<string, Entered>>>({});
  readonly fields = computed(() => profileFields(this.me()));
  /** The fields somebody wrote in. */
  protected readonly changes = computed(() => {
    const person = this.me();
    return this.fields().filter(field => String(this.draft()[field.name] ?? '') !== String(enteredOf(field, person?.profile[field.name], this.format)));
  });
  protected readonly changed = computed(() => this.changes().length > 0);
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      // What the fields are called follows the reader's language.
      this.lang.current();
      untracked(() => this.load());
    });
  }

  protected load(): void {
    const keyword = this.site.keyword();
    if (!keyword) return;
    this.error.set(null);
    this.site.me(keyword).subscribe({
      next: person => this.show(person, true),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Shows the profile; what somebody is writing outlasts a new reading of it. */
  private show(person: PortalMe, keep: boolean): void {
    const kept = keep ? Object.fromEntries(this.changes().map(({ name }) => [name, this.draft()[name]])) : {};
    this.me.set(person);
    this.draft.set({ ...Object.fromEntries(profileFields(person).map(field => [field.name, enteredOf(field, person.profile[field.name], this.format)])), ...kept });
  }

  edit(field: string, value: Entered): void {
    this.draft.update(d => ({ ...d, [field]: value }));
    this.saved.set(false);
  }

  save(): void {
    const person = this.me();
    const keyword = this.site.keyword();
    if (!person || !keyword || this.busy() || !this.changed()) return;
    const changes = Object.fromEntries(this.changes().map(field => [field.name, valueFor(field, this.draft()[field.name], this.format) ?? null]));
    this.busy.set(true);
    this.saved.set(false);
    this.error.set(null);
    this.site.updateProfile(keyword, changes, person.row_version).subscribe({
      next: updated => {
        this.busy.set(false);
        this.saved.set(true);
        this.show(updated, false);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
