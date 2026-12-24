import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { type IntegrationClient, IntegrationClientsService } from './integration-clients.service';

/** Signing in with a token the other system signs itself: the public key that checks it, and what its access may cover. */
@Component({
  selector: 'xrm-client-tokens',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <section class="card">
      <div class="section-header"><div><h2>{{ 'integrationClients.tokens.title' | translate }}</h2><p class="muted">{{ 'integrationClients.tokens.lead' | translate }}</p></div>
        <button type="button" class="btn" data-change-tokens (click)="open()">{{ (client().oauth_public_key_set ? 'integrationClients.tokens.change' : 'integrationClients.tokens.add') | translate }}</button></div>
      <base-outcome [work]="work" />
      <dl class="facts">
        <dt>{{ 'integrationClients.tokens.key' | translate }}</dt><dd data-key-state>{{ (client().oauth_public_key_set ? 'integrationClients.tokens.set' : 'integrationClients.tokens.none') | translate }}</dd>
        <dt>{{ 'integrationClients.tokens.scopes' | translate }}</dt><dd dir="ltr">{{ client().oauth_scopes.join(' ') || '—' }}</dd>
      </dl>
    </section>
    @if (editing()) {
      <base-modal side testId="client-tokens" [open]="true" [heading]="'integrationClients.tokens.title' | translate" (closed)="editing.set(false)">
        <form id="client-tokens" class="field-stack" (submit)="$event.preventDefault(); save()">
          @if (client().oauth_public_key_set) { <label class="checkbox-row"><input type="checkbox" data-remove-key [checked]="remove()" (change)="remove.set($any($event.target).checked)" />{{ 'integrationClients.tokens.remove' | translate }}</label> }
          @if (!remove()) {
            <label class="field"><span>{{ 'integrationClients.tokens.key' | translate }}</span>
              <textarea rows="6" dir="ltr" spellcheck="false" data-key placeholder="-----BEGIN PUBLIC KEY-----" [value]="key()" (input)="key.set($any($event.target).value)"></textarea>
              <span class="hint">{{ (client().oauth_public_key_set ? 'integrationClients.tokens.keyKept' : 'integrationClients.tokens.keyHint') | translate }}</span></label>
          }
          <label class="field"><span>{{ 'integrationClients.tokens.scopes' | translate }}</span>
            <input dir="ltr" autocomplete="off" data-scopes [value]="scopes()" (input)="scopes.set($any($event.target).value)" /><span class="hint">{{ 'integrationClients.tokens.scopesHint' | translate }}</span></label>
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="editing.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="client-tokens" class="btn btn-primary" data-save-tokens [disabled]="work.busy() || !dirty()">{{ 'integrationClients.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class ClientTokensComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly lang = inject(LangService);

  readonly client = input.required<IntegrationClient>();
  readonly saved = output<void>();

  protected readonly editing = signal(false);
  protected readonly remove = signal(false);
  protected readonly key = signal('');
  protected readonly scopes = linkedSignal(() => this.client().oauth_scopes.join(' '));
  protected readonly dirty = computed(() => this.remove() || !!this.key().trim() || this.scopes().trim() !== this.client().oauth_scopes.join(' '));
  protected readonly work = pageWork();

  protected open(): void {
    this.work.clear();
    this.remove.set(false);
    this.key.set('');
    this.scopes.set(this.client().oauth_scopes.join(' '));
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    const key = this.remove() ? '' : this.key().trim() || undefined;
    const done = await this.work.run(this.service.change(this.client(), {
      ...(key !== undefined ? { oauth_public_key_pem: key } : {}), oauth_scopes: this.scopes().split(/\s+/).filter(Boolean),
    }), this.lang.translate('integrationClients.saved'));
    if (!done) return;
    this.editing.set(false);
    this.saved.emit();
  }
}
