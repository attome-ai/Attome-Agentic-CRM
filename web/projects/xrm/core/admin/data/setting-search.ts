import type { SettingValueView } from './services/settings.service';
import { settingName } from './setting-names';

/** Whether a setting is meant by `text`: its name or description in either language, or its key. */
export function settingMatches(view: SettingValueView, text: string): boolean {
  const asked = text.trim().toLowerCase();
  return !asked || [view.key, settingName(view.key, 'en'), settingName(view.key, 'ar'), view.description, view.description_ar ?? '']
    .some(words => words.toLowerCase().includes(asked));
}
