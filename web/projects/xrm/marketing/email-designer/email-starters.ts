import { type EmailBlock, UNSUBSCRIBE } from './email-design';

/** The ready designs a new email can start from. */
export const STARTERS = ['announcement', 'newsletter', 'invitation', 'offer', 'comeback'] as const;
export type Starter = (typeof STARTERS)[number];

/**
 * What a ready design starts with: its parts, with words to write over in
 * the language of whoever starts it. Where a button leads is left open, and
 * the designer says so. Pure.
 */
export function starterBlocks(starter: Starter, translate: (key: string) => string): EmailBlock[] {
  const say = (key: string): string => translate(`emailDesigner.starters.${starter}.${key}`);
  const heading = (key = 'heading', level = 1): EmailBlock => ({ type: 'heading', text: say(key), level });
  const text = (key = 'text'): EmailBlock => ({ type: 'text', text: say(key) });
  const button = (plain = false): EmailBlock => ({ type: 'button', label: say('button'), href: '', ...(plain ? { plain } : {}) });
  const space = (height: number): EmailBlock => ({ type: 'spacer', height });
  const parts: Readonly<Record<Starter, () => EmailBlock[]>> = {
    announcement: () => [heading(), text(), button()],
    newsletter: () => [
      heading(), text(), { type: 'divider' },
      { type: 'columns', columns: [[heading('first', 3), text('story'), button(true)], [heading('second', 3), text('story'), button(true)]] },
      { type: 'divider' }, text('end'),
    ],
    invitation: () => [heading(), text(), { type: 'columns', columns: [[heading('when', 3), text('day')], [heading('where', 3), text('place')]] }, button()],
    offer: () => [heading(), text(), button(), text('until')],
    comeback: () => [heading(), text(), button()],
  };
  return [
    space(16), ...parts[starter](), space(16), { type: 'divider' },
    { type: 'text', text: translate('emailDesigner.why') }, { type: 'button', label: translate('emailDesigner.stop'), href: UNSUBSCRIBE, plain: true }, space(16),
  ];
}
