import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';

import type {
  ColumnFormat,
  DeclarativeWidgetColumn,
  DeclarativeWidgetConfig,
} from './declarative-widget.types';
import { isSafeLinkTarget, resolveConditionalColor, substitutePlaceholders } from './declarative-widget.util';

/**
 * Renders a `declarative_widget`'s already-fetched query rows according to
 * its validated config — columns, per-column formatting, conditional
 * colors and links (M67 Phase 1, Step 1 only; see the
 * backend crate's `declarative_widget.rs` doc comment for the Step 2
 * boundary this component never crosses).
 *
 * **The one property this component exists to guarantee: no config string
 * — a label, a format pattern, a link template, a row value — is ever
 * interpreted as HTML.** Every dynamic value reaches the DOM through Angular
 * `{{ }}` text interpolation (auto-escaped) or a sanitized property binding
 * (`[href]`, `[style.*]`); this file contains no `[innerHTML]`,
 * `bypassSecurityTrustHtml`, `bypassSecurityTrustUrl`, `bypassSecurityTrustStyle`,
 * or `document.write`. See this directory's `.spec.ts` for the executable
 * proof. Data fetching (resolving `config.query_ref` via `QueryService`) is
 * the host page's job, same separation `attome-report`'s own
 * `WidgetRendererComponent` already uses between fetch and render — this
 * component is pure `config + rows -> DOM`, which is also what makes the
 * injection proof exhaustive rather than incidental.
 */
@Component({
  selector: 'xrm-declarative-widget-renderer',
  imports: [TranslatePipe],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './declarative-widget-renderer.component.html',
  styles: `
    :host { display: block; }
    p { margin: 0; padding: .75rem 1rem; }
    .marked { background: color-mix(in srgb, var(--mark) 16%, transparent); color: var(--color-text-primary); }
    .mark { flex: none; inline-size: .5rem; block-size: .5rem; border-radius: 50%; background: var(--mark); }
  `,
})
export class DeclarativeWidgetRendererComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly config = input.required<DeclarativeWidgetConfig>();
  readonly rows = input<readonly Record<string, unknown>[]>([]);

  // Dashboard 10/10 Phase 4.5: an `action` link renders as plain text. No host
  // ever invoked the action it named, so a button would promise something
  // that never happens; publish warns about such a config instead. In-place
  // actions arrive with Phase 6 through the authoritative Approval and State
  // routes.

  columnLabel(column: DeclarativeWidgetColumn): string {
    return this.lang.current() === 'ar' && column.label_ar ? column.label_ar : column.label;
  }

  /** It holds an amount or a count, which line up at the end. */
  isFigure({ format }: DeclarativeWidgetColumn): boolean { return format?.kind === 'number' || format?.kind === 'currency'; }

  cellDisplay(row: Record<string, unknown>, column: DeclarativeWidgetColumn): string {
    const raw = row[column.field];
    const format: ColumnFormat = column.format ?? { kind: 'text' };
    if (raw === null || raw === undefined || raw === '') return '';
    switch (format.kind) {
      case 'number': {
        const { decimals } = format;
        return Number.isNaN(Number(raw)) ? String(raw)
          : this.format.number(Number(raw), decimals != null ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : undefined);
      }
      case 'currency':
        return Number.isNaN(Number(raw)) ? String(raw) : this.format.money(Number(raw), format.currency_code);
      case 'date':
        return this.day(String(raw), format.pattern);
      default:
        return String(raw);
    }
  }

  /** A day as the product writes days; the longer forms name the month, or the weekday too. */
  private day(value: string, pattern: string | undefined): string {
    if (Number.isNaN(Date.parse(value))) return value;
    return ['long', 'full'].includes(pattern?.trim().toLowerCase() ?? '') ? this.format.fullDay(value) : this.format.day(value);
  }

  cellColor(row: Record<string, unknown>, column: DeclarativeWidgetColumn): string | null {
    return resolveConditionalColor(row, column.conditional_colors);
  }

  /** `null` when the column has no external link, or when the resolved
   * target fails [`isSafeLinkTarget`] (fail-safe: render as plain text
   * rather than a possibly-unsafe link) — re-checked here independent of
   * the backend's own write-time check (`validate_link_target`), so a
   * config from any source still cannot produce a `javascript:`/`data:`
   * `href`. */
  externalHref(row: Record<string, unknown>, column: DeclarativeWidgetColumn): string | null {
    if (column.link?.kind !== 'external') return null;
    const resolved = substitutePlaceholders(column.link.target, row);
    return isSafeLinkTarget(resolved) ? resolved : null;
  }
}
