import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormControl, FormRecord, ReactiveFormsModule } from '@angular/forms';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FieldInputComponent } from '@attome/xrm/core/entity/fields';
import { fieldValidators } from '@attome/xrm/core/entity/shared';
import { answerTo } from '@attome/xrm/core/query/data';

/** A few fields of a record type on a web page; sending them adds a record, as its own form would. */
@Component({
  selector: 'xrm-content-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldInputComponent, MessageComponent, ReactiveFormsModule, TranslatePipe],
  template: `
    @if (type.error(); as message) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
    } @else if (type.value()) {
      <form class="field-stack" [formGroup]="form()" (ngSubmit)="send()">
        @for (field of asked(); track field.name) { <attome-field-input [field]="field" [entityName]="entity()" /> }
        @if (outcome(); as came) {
          <p class="notice" [attr.data-tone]="came.good ? 'good' : 'danger'" [attr.role]="came.good ? 'status' : 'alert'"><i class="las {{ came.good ? 'la-check-circle' : 'la-exclamation-circle' }}" aria-hidden="true"></i>{{ came.text }}</p>
        }
        <div><button type="submit" class="btn-primary" [disabled]="busy()">{{ busy() ? ('webPage.sending' | translate) : label() || ('webPage.send' | translate) }}</button></div>
      </form>
    } @else if (entity()) {
      <base-message kind="loading" [rows]="3" />
    }
  `,
  styles: `form { max-inline-size: 28rem; }`,
})
export class ContentFormComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);

  readonly entity = input.required<string>();
  /** The names of the fields it asks for, in order. */
  readonly fields = input.required<readonly string[]>();
  readonly label = input('');

  protected readonly type = answerTo(
    () => (this.entity() ? { name: this.entity(), language: this.lang.current() } : null),
    ({ name }) => this.entities.getSchema(name));
  protected readonly asked = computed(() => {
    const known = this.type.value()?.fields ?? [];
    return this.fields().flatMap(name => known.filter(field => field.name === name));
  });
  private readonly turn = signal(0);
  protected readonly form = computed(() => {
    this.turn();
    return new FormRecord(Object.fromEntries(this.asked().map(field => [field.name, new FormControl<unknown>(null, fieldValidators(field))])));
  });
  protected readonly busy = signal(false);
  protected readonly outcome = signal<{ good: boolean; text: string } | null>(null);

  protected send(): void {
    const form = this.form();
    form.markAllAsTouched();
    if (this.busy() || form.invalid) return;
    this.busy.set(true);
    this.outcome.set(null);
    this.sdk.post(`/api/v1/${this.entity()}`, { body: form.getRawValue() }).subscribe({
      next: () => {
        this.busy.set(false);
        this.turn.update(turn => turn + 1);
        this.outcome.set({ good: true, text: this.lang.translate('webPage.sent') });
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.outcome.set({ good: false, text: this.lang.errorText(e) });
      },
    });
  }
}
