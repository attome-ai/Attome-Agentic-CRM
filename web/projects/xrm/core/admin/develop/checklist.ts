/** T1-T2: one thing an app needs (`GET /api/v1/admin/apps/{id}/checklist`). */
export interface ChecklistItem {
  area: 'data' | 'screens' | 'rules' | 'access' | 'tests' | 'docs';
  done: boolean;
  required: boolean;
  detail: string;
  /** The page that puts it right. */
  fix: string;
}

export interface EntityChecklist {
  entity: string;
  ready: boolean;
  items: ChecklistItem[];
}

export interface AppChecklist {
  app: string;
  ready: boolean;
  entities: EntityChecklist[];
}

/** Catalogue keys, spelled out so the catalogue coverage check sees each one. */
export const AREA_KEYS: Readonly<Record<ChecklistItem['area'], string>> = {
  data: 'dataModel.area_data',
  screens: 'dataModel.area_screens',
  rules: 'dataModel.area_rules',
  access: 'dataModel.area_access',
  tests: 'dataModel.area_tests',
  docs: 'dataModel.area_docs',
};

/** What is missing before a publish: required and not done. Pure. */
export function openItems(checklist: Pick<AppChecklist, 'entities'>): number {
  return checklist.entities.reduce((n, type) => n + type.items.filter(item => item.required && !item.done).length, 0);
}
