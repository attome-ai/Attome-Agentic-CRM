/**
 * The page on which a definition is looked at or changed; null when it has
 * none of its own. The catalogue, the lineage and the changes each name some
 * kinds their own way. Pure.
 */
export function definitionAddress(kind: string, id: string): string | null {
  switch (kind) {
    case 'query':
    case 'stored_query':
    case 'saved_query': return `/xrm/admin/queries/${id}`;
    case 'view': return `/xrm/admin/views/${id}`;
    case 'workflow':
    case 'flow': return `/xrm/entity/workflow_definition/form?id=${id}`;
    case 'dashboard': return `/xrm/dashboard/view?id=${id}`;
    case 'metric': return `/xrm/entity/dashboard_metric_definition/form?id=${id}`;
    case 'report': return `/xrm/entity/attome_report/form?id=${id}`;
    case 'content': return `/xrm/admin/content/pages/${id}`;
    case 'option_set': return `/xrm/model/option-sets?id=${id}`;
    case 'dependency': return `/xrm/model/dependencies?id=${id}`;
    case 'navigation': return `/xrm/admin/apps/${id}/design`;
    case 'form': return `/xrm/admin/forms/${id}/design`;
    case 'page': return `/xrm/admin/pages/${id}/design`;
    case 'agent': return '/xrm/model/agents';
    case 'prompt_override': return '/xrm/model/prompts';
    case 'flow_template': return '/xrm/admin/workflow/templates';
    case 'entity_settings': return '/xrm/admin/entity-settings';
    default: return null;
  }
}
