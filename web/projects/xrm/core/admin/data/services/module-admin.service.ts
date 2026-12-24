import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { SdkService } from '@attome/base';

export interface RuntimeModule {
  name: string;
  enabled: boolean;
  /** Y4-T5: its engine's version; absent when no engine owns the module. */
  version?: string | null;
  /** Y4-T5: the modules that must be on while this one is on. */
  depends_on?: string[];
  /** Y4-T5: people who changed its records in 30 days; absent when unknown. */
  active_users_30d?: number | null;
}

export interface ModuleConfiguration {
  enabled: boolean;
  modules: RuntimeModule[];
}

/**
 * The Modules page's client. The route keeps its historical
 * `/api/v1/admin/license/…` path on the server; since D-778 it switches
 * modules on and off and checks no licence.
 */
@Injectable({ providedIn: 'root' })
export class ModuleAdminService {
  private readonly sdk = inject(SdkService);

  getModuleConfiguration(): Observable<ModuleConfiguration> {
    return this.sdk.get<ModuleConfiguration>('/api/v1/admin/license/modules');
  }

  updateModuleConfiguration(enabled: boolean, modules: string[]): Observable<ModuleConfiguration> {
    return this.sdk.put<ModuleConfiguration>('/api/v1/admin/license/modules', { body: { enabled, modules } });
  }
}
