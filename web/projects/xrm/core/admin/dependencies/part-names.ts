import type { LangService } from '@attome/base';
import { humanise } from '@attome/xrm/core/admin/data';

/** A part of Attome or an outside service by its everyday name ("File storage" for `object_storage`). */
export function partName(name: string, lang: LangService): string {
  const key = `dependenciesAdmin.part.${name}`;
  const text = lang.translate(key);
  return text && text !== key ? text : humanise(name);
}
