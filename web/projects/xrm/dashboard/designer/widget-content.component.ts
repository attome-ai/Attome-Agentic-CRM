import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { ComboComponent } from '@attome/base/ui';
import { OrderedChoiceComponent } from '@attome/xrm/canvas';
import { DashboardService } from '@attome/xrm/dashboard/data';

import { DashboardDesign } from './dashboard-design';
import type { Settings } from './dashboard-doc';

const TEXTS = [{ key: 'content', language: 'en' }, { key: 'content_ar', language: 'ar' }] as const;

/** Which metrics a widget shows, what a text says, or by which rules a table is drawn. */
@Component({
  selector: 'xrm-widget-content',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, OrderedChoiceComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @switch (design.kind()?.shows) {
      @case ('metrics') {
        @if (design.kind()?.type === 'scorecard') {
          <xrm-ordered-choice testId="widget-metrics" [label]="'dashboardDesigner.metrics' | translate" [adding]="'dashboardDesigner.addMetric' | translate"
                              [options]="design.sources.metricOptions() ?? []" [chosen]="config().metric_refs ?? []" (changed)="design.setConfig({ metric_refs: $event })" />
        } @else {
          @for (chosen of [config().metric_ref ?? '']; track chosen) {
            <div class="field"><label for="widget-metric">{{ 'dashboardDesigner.metric' | translate }}</label>
              <base-combo required inputId="widget-metric" testId="widget-metric" [options]="design.sources.metricOptions() ?? []" [loading]="design.sources.metrics.waiting()"
                          [value]="chosen || null" [text]="design.sources.metricName(chosen)" (chosen)="$event && design.setConfig({ metric_ref: $event.value })" /></div>
          }
        }
        @if (design.sources.metrics.error(); as words) {
          <p class="field-error" role="alert">{{ words }} <button type="button" class="btn-link" (click)="design.sources.metrics.need()">{{ 'ui.tryAgain' | translate }}</button></p>
        }
        @else if (design.sources.metricOptions()?.length === 0) { <p class="hint">{{ 'dashboardDesigner.noMetrics' | translate }}</p> }
      }
      @case ('text') {
        @for (text of texts; track text.key) {
          <label class="field"><span>{{ 'dashboardDesigner.text.' + text.language | translate }}</span>
            <textarea rows="5" dir="auto" [attr.lang]="text.language" [attr.data-text]="text.language" [value]="config()[text.key] ?? ''"
                      (input)="write(text.key, $any($event.target).value)" (blur)="design.endTyping()"></textarea></label>
        }
      }
      @case ('rules') {
        <label class="field"><span>{{ 'dashboardDesigner.rules' | translate }}</span>
          <textarea rows="16" dir="ltr" class="mono-input" spellcheck="false" data-testid="widget-rules" [value]="rules()" (change)="check($any($event.target).value)"></textarea>
          <span class="hint">{{ 'dashboardDesigner.rulesHint' | translate }}</span></label>
        @for (fault of faults(); track fault) { <p class="field-error" role="alert" dir="auto">{{ fault }}</p> }
      }
    }
  `,
  styles: `p { margin: 0; }`,
})
export class WidgetContentComponent {
  protected readonly design = inject(DashboardDesign);
  private readonly api = inject(DashboardService);
  private readonly lang = inject(LangService);

  protected readonly texts = TEXTS;
  protected readonly config = computed<Settings>(() => this.design.widget()?.props.config ?? {});

  protected write(key: (typeof TEXTS)[number]['key'], text: string): void { this.design.setConfig({ [key]: text || undefined }, true); }

  // ── Rules ────────────────────────────────────────────────────

  private readonly stored = computed(() => (Object.keys(this.config()).length ? JSON.stringify(this.config(), null, 2) : ''));
  /** What somebody wrote, also while it cannot be read. */
  protected readonly rules = linkedSignal(() => this.stored());
  protected readonly faults = signal<readonly string[]>([]);

  /** Takes the rules once they can be read; the server says whether they mean anything. */
  protected check(written: string): void {
    this.rules.set(written);
    let config: unknown;
    try {
      config = JSON.parse(written || '{}');
    } catch {
      config = null;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) { this.faults.set([this.lang.translate('dashboardDesigner.notJson')]); return; }
    const kind = this.design.kind()?.type;
    this.api.validateWidgetConfig(config, kind).subscribe({
      next: ({ valid, errors }) => {
        this.faults.set(valid ? [] : errors ?? []);
        if (valid) this.design.change({ config: config as Settings });
      },
      error: (e: ApiError) => this.faults.set([this.lang.errorText(e)]),
    });
  }
}
