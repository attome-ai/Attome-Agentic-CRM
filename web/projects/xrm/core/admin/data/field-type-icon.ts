/** The icon of each kind of field, the same wherever fields are listed or drawn. */
const ICONS: Readonly<Record<string, string>> = {
  text: 'la-font', number: 'la-hashtag', currency: 'la-coins', date: 'la-calendar', date_time: 'la-calendar-check',
  time: 'la-clock', bool: 'la-toggle-on', choice: 'la-list-ul', lookup: 'la-link', file: 'la-paperclip', image: 'la-image',
  icon: 'la-icons', color: 'la-palette', formula: 'la-calculator', rollup: 'la-layer-group', rich_text: 'la-align-left',
  geolocation: 'la-map-marker', json: 'la-code',
};

/** The icon class for a field type. Pure. */
export function fieldTypeIcon(type: string): string {
  return `las ${ICONS[type] ?? 'la-font'}`;
}
