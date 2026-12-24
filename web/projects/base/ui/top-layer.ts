/**
 * Opening things in the browser's top layer, where no card, list or scroll
 * area can cut them off. A test DOM has neither `showModal` nor
 * `showPopover`; there the element is only marked open.
 */
export function showModalDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  focusFirstField(dialog);
}

/**
 * A form in a dialog is ready to be typed into. On a touch screen it waits
 * for a tap: the keyboard would cover what the dialog says.
 */
function focusFirstField(dialog: HTMLDialogElement): void {
  if (globalThis.matchMedia?.('(pointer: coarse)').matches) return;
  for (const field of dialog.querySelectorAll<HTMLElement>('.dialog-body :is(input, select, textarea):not(:disabled)')) {
    field.focus();
    if (document.activeElement === field) return;
  }
}

export function closeModalDialog(dialog: HTMLDialogElement): void {
  if (!dialog.open && !dialog.hasAttribute('open')) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

export function showPopover(panel: HTMLElement): void {
  if (typeof panel.showPopover === 'function') panel.showPopover();
  else panel.setAttribute('data-open', '');
}

export function hidePopover(panel: HTMLElement): void {
  if (typeof panel.hidePopover === 'function') {
    if (panel.matches(':popover-open')) panel.hidePopover();
  } else panel.removeAttribute('data-open');
}

/** The gap between a button and what it opens, and between that and the window's edge. */
const GAP = 6;
const EDGE = 8;

/**
 * Puts `panel` under `trigger` (above it when there is no room), lined up
 * with the trigger's start or end in the reading direction, inside the window.
 */
export function placeBeside(trigger: HTMLElement, panel: HTMLElement, align: 'start' | 'end'): void {
  const at = trigger.getBoundingClientRect();
  const size = panel.getBoundingClientRect();
  const view = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  const rtl = getComputedStyle(trigger).direction === 'rtl';
  const toRight = (align === 'start') !== rtl;
  const x = toRight ? at.left : at.right - size.width;
  const below = at.bottom + GAP;
  const above = at.top - GAP - size.height;
  const y = below + size.height > view.height - EDGE && above >= EDGE ? above : below;
  panel.style.inset = 'auto';
  panel.style.left = `${Math.max(EDGE, Math.min(x, view.width - size.width - EDGE))}px`;
  panel.style.top = `${Math.max(EDGE, Math.min(y, view.height - size.height - EDGE))}px`;
}
