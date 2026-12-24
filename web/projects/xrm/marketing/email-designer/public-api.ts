// @attome/xrm/marketing/email-designer — E2-T1: the emails that campaigns and
// journeys send: the list of them, and the designer that makes one, producing
// the block JSON the server renders (E2-T2).
export { EmailDesignListComponent } from './email-design-list.component';
export { DESIGNS, DESIGN_LIST, EmailDesignerComponent } from './email-designer.component';
export { emailDesignerAr, emailDesignerEn } from './email-designer.i18n';
export { checkEmail, fromDoc, isReady, readDesign, toDoc } from './email-design';
export type { DynamicBlock, Email, EmailBlock, EmailCheck, EmailDesign, EmailDoc, EmailFault, EmailLanguage, EmailNode, Reader } from './email-design';
export { STARTERS, starterBlocks } from './email-starters';
export type { Starter } from './email-starters';
