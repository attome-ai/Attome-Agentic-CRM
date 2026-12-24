import type { LangService } from '@attome/base';

import type { WebhookSecret } from './webhooks.service';

/** The signing secret in the two forms the other system may want it in. */
export function secretParts(secret: WebhookSecret, lang: LangService): { name: string; value: string; note?: string }[] {
  const say = (key: string) => lang.translate(`webhooksPage.secret.${key}`);
  return [
    { name: say('plain'), value: secret.webhook_secret },
    { name: say('standard'), value: secret.webhook_secret_standard, note: say('standardHint') },
  ];
}
