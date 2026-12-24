/** `metadata_label_admin::WorkbenchRow`. */
export interface WorkbenchRow {
  /** `entity:account`, `attribute:account.name` or `choice_option:account.status.active`. */
  key: string;
  source: string;
  target: string | null;
  /** `built_in`: nobody translated it here, and readers see the platform's own word. */
  status: 'untranslated' | 'stale' | 'draft' | 'reviewed' | 'built_in';
  owner_layer: string | null;
}

/** A name's own part in the list: what it is, and where it belongs. */
export interface LabelPlace { kind: 'entity' | 'attribute' | 'choice_option'; entity: string; field: string }

export function placeOf(key: string): LabelPlace {
  const [kind, ref] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const [entity, field = ''] = ref.split('.');
  return { kind: kind as LabelPlace['kind'], entity, field };
}

/** The `{…}` a translation leaves out or makes up; the server refuses it then. */
export function misplaced(source: string, target: string): string[] {
  const marks = (text: string): string[] => text.match(/\{[^}]*\}/g) ?? [];
  const [wanted, written] = [marks(source), marks(target)];
  return [...new Set([...wanted.filter(mark => !written.includes(mark)), ...written.filter(mark => !wanted.includes(mark))])];
}

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Translations as the XLIFF 2.0 document the import route reads. */
export function xliffOf(locale: string, units: readonly { key: string; source: string; target: string }[]): string {
  const unit = ({ key, source, target }: { key: string; source: string; target: string }): string =>
    `<unit id="${escaped(key)}"><segment><source>${escaped(source)}</source><target>${escaped(target)}</target></segment></unit>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + `<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="${escaped(locale)}">`
    + `<file id="attome-labels">${units.map(unit).join('')}</file></xliff>`;
}
