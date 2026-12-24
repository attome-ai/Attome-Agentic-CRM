/*
 * @attome/base/ui — the parts every screen is built from. Their look is in
 * projects/base/styles/ui.css, loaded once for the whole app.
 */
export { AddressPipe }                               from './address.pipe';
export { AmountComponent, parseAmount }              from './amount.component';
export { MessageComponent }                          from './message.component';
export type { MessageKind }                          from './message.component';
export { StatusComponent, stateText, statusTone }    from './status.component';
export type { Tone }                                 from './status.component';
export { MenuComponent, PopoverComponent }           from './menu.component';
export { ModalComponent }                            from './modal.component';
export { ChoosesValue, ComboComponent, choosesValue } from './combo.component';
export type { ComboOption }                          from './combo.component';
export { CopyComponent }                             from './copy.component';
export { FileDropComponent }                        from './file-drop.component';
export { DueDayComponent }                           from './due-day.component';
export { CellDirective, DataTableComponent, PagerComponent, RowActionsDirective } from './data-table.component';
export type { DataColumn }                           from './data-table.component';
export { MentionPickerComponent }                    from './mention-picker.component';
export { WrittenMentions, mentionParts, mentionToken } from './mentions';
export type { MentionCandidate, MentionSearch, Mentioned } from './mentions';
export { MonthComponent, addMonths, monthDays }      from './month.component';
export type { MonthEntry }                           from './month.component';
export { PageHeaderComponent }                       from './page-header.component';
export { OutcomeComponent, PageWork, pageWork }      from './page-work';
export { PeriodBarComponent }                        from './period-bar.component';
export { PickListComponent }                         from './pick-list.component';
export type { PickChoice }                           from './pick-list.component';
export { PublicPageComponent }                       from './public-page.component';
export { SecretOnceComponent }                       from './secret-once.component';
export { showModalDialog, closeModalDialog }         from './top-layer';
