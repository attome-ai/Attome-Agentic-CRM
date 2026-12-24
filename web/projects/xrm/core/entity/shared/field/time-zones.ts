import type { AbstractControl, ValidationErrors } from '@angular/forms';
import { isValidTimeZone } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';

/** Whether a field holds a time zone's name (`Asia/Riyadh`), so it is chosen from the list of them. */
export function holdsTimeZone(field: { name: string; field_type: string }): boolean {
  return field.field_type === 'text' && /(?:^|_)time_?zone$/.test(field.name);
}

let zones: readonly ComboOption[] | null = null;

/** Every time zone this browser knows; none in a browser that cannot list them. */
export function timeZoneOptions(): readonly ComboOption[] {
  return zones ??= (Intl.supportedValuesOf?.('timeZone') ?? []).map(zone => ({ value: zone, label: zone.replaceAll('_', ' ') }));
}

/** Blank is allowed (the browser's own zone); anything else must be a zone `Intl` accepts. */
export function timeZoneValidator(control: AbstractControl): ValidationErrors | null {
  const zone = typeof control.value === 'string' ? control.value.trim() : '';
  return zone === '' || isValidTimeZone(zone) ? null : { timezone: true };
}
