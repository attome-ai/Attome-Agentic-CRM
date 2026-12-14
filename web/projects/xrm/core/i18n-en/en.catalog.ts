// English catalog for @attome/xrm (NGB-5.2c, D-761); Arabic is the lazy
// `@attome/xrm/core/i18n-ar` entry point and mirrors this key-for-key.
//
// AA14-T6: the strings live in two parts, `first` (what the shell, the
// dashboard and the record list and form show) and `rest`, so the first render
// waits only for the first part; add a string to the part that already holds
// its namespace. This is both, for tests and the Arabic parity checks.
import { xrmEnFirst } from '@attome/xrm/core/i18n-en/first';
import { xrmEnRest } from '@attome/xrm/core/i18n-en/rest';

export const xrmEn = { ...xrmEnFirst, ...xrmEnRest };
