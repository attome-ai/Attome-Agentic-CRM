import { Injectable, inject } from '@angular/core';
import { LangService } from '@attome/base';

/** The ways to sign in with a name of their own; any other is the company's own sign-in. */
const WAYS = new Set(['password', 'passkey', 'google']);
/** What a sign-in may be confirmed with. */
const STEPS = new Set(['passkey', 'totp', 'recovery_code', 'email_code']);

/** Where somebody is signed in, and how, in words. */
@Injectable({ providedIn: 'root' })
export class SessionWords {
  private readonly lang = inject(LangService);

  /** `chrome/windows` is "Chrome, Windows". */
  device(label: string | null | undefined): string {
    if (!label) return this.lang.translate('mySessions.unknownDevice');
    return label.split('/').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(', ');
  }

  /** `password+totp` is "Password, then authenticator app". */
  method(code: string | null | undefined): string {
    if (!code) return '';
    const [way, step] = code.split('+');
    const first = this.lang.translate(`mySessions.method.${WAYS.has(way) ? way : 'other'}`);
    return step && STEPS.has(step) ? this.lang.translate('mySessions.both', { first, then: this.lang.translate(`mySessions.step.${step}`) }) : first;
  }
}
