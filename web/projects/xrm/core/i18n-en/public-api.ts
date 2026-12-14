/*
 * @attome/xrm/core/i18n-en — xrm's whole English catalog, both of its parts
 * (AA14-T6): `first` and `rest` are their own entry points, which the app
 * loads apart (`provideXrmI18n()`). Must never import `@attome/xrm/core/i18n`,
 * which imports these entry points dynamically.
 */
export { xrmEn } from './en.catalog';
