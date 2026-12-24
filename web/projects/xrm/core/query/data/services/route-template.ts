/**
 * The address a view gives a column's cells, filled in with the row's values:
 * `/xrm/entity/account/form?id={{account_ref}}`. `null` when a value is
 * missing or the address leads outside the app. Pure.
 */
export function resolveRouteTemplate(template: string, row: Readonly<Record<string, unknown>>): string | null {
  if (!template.startsWith('/')) return null;
  let missing = false;
  // `{id}` is how the first views were written.
  const route = template.replace(/\{\{([a-zA-Z_]\w*)\}\}|\{(id)\}/g, (_all, name?: string, id?: string) => {
    const value = row[name ?? id ?? ''];
    if (value === null || value === undefined) missing = true;
    return encodeURIComponent(String(value ?? ''));
  });
  return missing || route.includes('{{') ? null : route;
}
