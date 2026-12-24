import type { LocalFormat } from '@attome/base';

/** What `LocalFormat` does with a `datetime-local` field, for a viewer whose clock shows UTC. */
export const CLOCK: Pick<LocalFormat, 'toInput' | 'fromInput'> = {
  toInput: value => value ? new Date(value).toISOString().slice(0, 16) : '',
  fromInput: typed => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(typed) ? new Date(`${typed}Z`).toISOString() : null,
};
