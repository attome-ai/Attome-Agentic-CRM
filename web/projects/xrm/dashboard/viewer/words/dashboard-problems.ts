import type { LangService } from '@attome/base';
import type { HealthCheckResponse } from '@attome/xrm/dashboard/data';

/** The problems the server can name (`publish_gate.rs`, `health.rs`) that have words of their own here. */
const KNOWN: ReadonlySet<string> = new Set([
  'aggregate_only_without_data', 'broken_reference', 'declarative_actions_not_executed', 'drill_levels_unused', 'drill_through_bad_route',
  'drill_through_parameter_undeclared', 'drill_through_target_missing', 'drill_through_without_target', 'invalid_aggregate_only',
  'invalid_data_definition', 'invalid_declarative_config', 'invalid_drill_levels', 'invalid_drill_through', 'metric_without_snapshot',
  'missing_metric', 'newer_query_version', 'page_without_root_section', 'query_not_publishable', 'tree_over_bounds', 'undeclared_parameter',
  'unlistened_variable', 'unsupported_widget_type', 'version_dependency_inactive',
]);

/** Something that keeps a dashboard from being published (`blocks`), or is worth a look, and where: the ids of its page and its widget. */
export interface DashboardProblem { blocks: boolean; words: string; page: string | null; widget: string | null }

/** What the server found when it checked a dashboard, in words and each once. */
export function problemsOf(found: HealthCheckResponse, lang: LangService): DashboardProblem[] {
  const say = (code: string, message: string): string => (KNOWN.has(code) ? lang.translate(`dashboardForm.problems.${code}`) : message);
  const all: DashboardProblem[] = [
    ...found.blocking.map(one => ({ blocks: true, words: say(one.code, one.message), page: one.page_id ?? null, widget: one.widget_id ?? null })),
    // What is broken now is mostly also what would keep it from being published; once is enough.
    ...found.broken.map(one => ({ blocks: true, words: say('broken_reference', ''), page: null, widget: one.widget_id })),
    ...found.warnings.map(one => ({ blocks: false, words: say(one.code, one.message), page: one.page_id ?? null, widget: one.widget_id ?? null })),
  ];
  const seen = new Set<string>();
  return all.filter(({ words, widget, page }) => {
    const key = `${widget ?? page} ${words}`;
    return !seen.has(key) && !!seen.add(key);
  });
}
