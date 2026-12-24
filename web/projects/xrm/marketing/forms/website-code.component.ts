import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { CopyComponent } from '@attome/base/ui';
import { type WebsiteForm, websiteCode } from './website-form';

/** A form as visitors see it, and the code that puts it on a website. */
@Component({
  selector: 'xrm-website-code',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <section class="xf-section">
      <div class="xf-section-header"><h2 class="xf-section-title">{{ 'marketingForm.preview' | translate }}</h2></div>
      <div class="xf-section-body field-stack">
        <p class="hint">{{ 'marketingForm.previewHint' | translate }}</p>
        <div class="card field-stack seen" inert data-testid="form-preview">
          @for (one of website().questions; track one.name) {
            <div class="field">
              <label dir="auto" [for]="'seen-' + $index">{{ one.name }}</label>
              @if (one.kind === 'choice') { <select [id]="'seen-' + $index"><option></option></select> } @else { <input [id]="'seen-' + $index" [type]="one.kind" /> }
            </div>
          }
          @for (one of website().purposes; track one.key) { <label class="checkbox-row"><input type="checkbox" /><span dir="auto">{{ one.label }}</span></label> }
          <button type="button" class="btn btn-primary">{{ website().texts.send }}</button>
        </div>
      </div>
    </section>
    <section class="xf-section">
      <div class="xf-section-header"><h2 class="xf-section-title">{{ 'marketingForm.code' | translate }}</h2><base-copy class="xf-section-header-action" [text]="code()" /></div>
      <div class="xf-section-body field-stack">
        <p class="hint">{{ 'marketingForm.codeHint' | translate }}</p>
        <pre dir="ltr" tabindex="0" data-testid="form-code">{{ code() }}</pre>
      </div>
    </section>
  `,
  styles: `
    .seen { max-inline-size: 26rem; }
    .seen .btn { justify-self: start; }
    pre { max-block-size: 20rem; }
  `,
})
export class WebsiteCodeComponent {
  readonly website = input.required<WebsiteForm>();
  protected readonly code = computed(() => websiteCode(this.website()));
}
