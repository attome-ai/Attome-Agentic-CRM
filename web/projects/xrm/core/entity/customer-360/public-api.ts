/**
 * AA14-T6: the customer 360 panel (G15-T1), in its own entry point so the
 * record forms that do not show it do not download it with the core/entity
 * barrel; the account and contact forms load it once they have rendered.
 */
export { Customer360Component, SECTION_ROWS, sectionsFor } from './customer-360.component';
export type { Customer360Filter, Customer360Section } from './customer-360.component';
