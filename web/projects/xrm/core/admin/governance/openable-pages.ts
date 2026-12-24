import { Injectable, inject } from '@angular/core';
import { AccessService } from '@attome/xrm/core/access/data';
import { MenuService } from '@attome/xrm/core/admin/data';

/** Which pages the signed-in person may open, so that no link leads to a refusal: the records they may read, and what their menu holds. */
@Injectable({ providedIn: 'root' })
export class OpenablePages {
  private readonly access = inject(AccessService);
  private readonly menu = inject(MenuService);

  /** `address` itself when they may open it, else null. */
  only(address: string | null): string | null {
    const type = /^\/xrm\/entity\/([a-z][a-z0-9_]*)\//.exec(address ?? '')?.[1];
    return address && (type ? this.access.hasPrivilege(`${type}.read`) : this.menu.offers(address)) ? address : null;
  }
}
