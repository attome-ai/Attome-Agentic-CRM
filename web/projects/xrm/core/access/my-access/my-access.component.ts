import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';

interface SecurityContext {
  user_id:    string;
  is_admin:   boolean;
  privileges: string[];
}

/** The permissions of one area: `sales.quote.approve` is "Quote approve" under "Sales". */
export interface AccessArea {
  name: string;
  permissions: { key: string; name: string }[];
}

/** Permission codes as words, by area. */
export function accessAreas(privileges: readonly string[]): AccessArea[] {
  const areas = new Map<string, AccessArea>();
  for (const key of [...privileges].sort()) {
    const dot = key.indexOf('.');
    const area = dot > 0 ? key.slice(0, dot) : key;
    if (!areas.has(area)) areas.set(area, { name: humanise(area), permissions: [] });
    areas.get(area)?.permissions.push({ key, name: humanise(dot > 0 ? key.slice(dot + 1) : key) });
  }
  return [...areas.values()];
}

/** What the signed-in person may do, in words. */
@Component({
  selector:   'xrm-my-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  styleUrl: './my-access.component.css',
  templateUrl: './my-access.component.html',
})
export class MyAccessComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly ctx     = signal<SecurityContext | null>(null);
  readonly error   = signal<string | null>(null);
  readonly areas   = computed(() => accessAreas(this.ctx()?.privileges ?? []));

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.error.set(null);
    this.sdk.get<SecurityContext>('/api/v1/admin/security/whoami').subscribe({
      next:  c => this.ctx.set(c),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
