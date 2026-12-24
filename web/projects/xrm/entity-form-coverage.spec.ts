import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ATTOME_CONFIG, provideAttomeI18n } from '@attome/base';
import { provideXrmI18n } from '@attome/xrm/core/i18n';
import { xrmEn } from '@attome/xrm/core/i18n-en';
import type { EntityRouteOverride, EntityRouteRegistry } from '@attome/xrm/core/entity';
import { registerSecurityEntityForms } from '@attome/xrm/core/security/registration';
import { registerCoreEntityForms } from '@attome/xrm/core/entity/registration';
import { registerWorkflowEntityForms } from '@attome/xrm/workflow/registration';
import { registerDashboardEntityForms } from '@attome/xrm/dashboard/registration';
import { registerDashboardLayoutForms } from '@attome/xrm/dashboard/layout-forms';
import { registerDashboardModelingForms } from '@attome/xrm/dashboard/modeling-forms';
import { registerProjectEntityForms } from '@attome/xrm/project/registration';
import { registerNotificationEntityForms } from '@attome/xrm/notification';
import { registerAuditEntityForms } from '@attome/xrm/audit';
import { registerWebcrawlEntityForms } from '@attome/xrm/webcrawl/registration';
import { registerIntegrationEntityForms } from '@attome/xrm/integration';
import { registerGrcEntityForms } from '@attome/xrm/grc';
import { registerAiEntityForms } from '@attome/xrm/ai';
import { registerReportEntityForms } from '@attome/xrm/report';
import { registerS2sEntityForms } from '@attome/xrm/s2s';
import { registerSearchEntityForms } from '@attome/xrm/search';
import { registerServiceEntityForms } from '@attome/xrm/service';
import { registerPortalEntityForms } from '@attome/xrm/portal';
import { registerBillingEntityForms } from '@attome/xrm/verticals/billing';
import { registerContractManagementEntityForms } from '@attome/xrm/verticals/contract-management';
import { registerCrmEntityForms } from '@attome/xrm/verticals/crm';
import { registerFinanceEntityForms } from '@attome/xrm/verticals/finance';
import { registerHumanResourcesEntityForms } from '@attome/xrm/verticals/human-resources';
import { registerSalesEntityForms } from '@attome/xrm/verticals/sales';
import { registerVendorSupplierEntityForms } from '@attome/xrm/verticals/vendor-supplier';

/**
 * Every record type the platform brings has its own form in code:
 *
 *  1. every entity declared in `changesets/platform/*.json` gets a
 *     `formComponent` (or `loadFormComponent`) from one of the module registration functions below,
 *     or has a page of its own;
 *  2. every such entity is named in the host app's loader table
 *     (`web/src/app/attome-metadata-form-loaders.ts`) — `ensureLoaded` only runs
 *     a module's registration for a logicalname listed there, so an entity
 *     missing from it opens in the plain default form instead of its own;
 *  3. every `extends EngineFormBase` component has its template in a file beside
 *     it, and no styles of its own: how a form looks is the shared stylesheet's
 *     matter, so all of them look the same.
 *
 * A new module's registration function must be added to REGISTRATIONS below;
 * until it is, check 1 fails for that module's entities.
 */
const REGISTRATIONS: ((r: EntityRouteRegistry) => void)[] = [
  registerSecurityEntityForms, registerCoreEntityForms, registerWorkflowEntityForms,
  registerDashboardEntityForms, registerDashboardLayoutForms, registerDashboardModelingForms,
  registerProjectEntityForms, registerNotificationEntityForms, registerAuditEntityForms,
  registerWebcrawlEntityForms, registerIntegrationEntityForms, registerGrcEntityForms,
  registerAiEntityForms, registerReportEntityForms, registerS2sEntityForms,
  registerSearchEntityForms, registerServiceEntityForms, registerPortalEntityForms,
  registerContractManagementEntityForms, registerCrmEntityForms, registerFinanceEntityForms,
  registerHumanResourcesEntityForms, registerSalesEntityForms, registerBillingEntityForms,
  registerVendorSupplierEntityForms,
];

/** The repository root: the nearest ancestor of the test's cwd holding `changesets/platform/`. */
function repoRoot(): string {
  let dir = process.cwd();
  while (!existsSync(join(dir, 'changesets', 'platform'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no changesets/platform/ above ${process.cwd()}`);
    dir = parent;
  }
  return dir;
}

/** Record types whose form is a page with an address of its own, ahead of the general one. */
const OWN_PAGES = new Set(['role']);
/** Forms with a part no other form has, styled where it stands. */
const OWN_STYLES = ['ai-agent-policy-form', 'ai-capability-pack-form', 'ai-provider-form'];

interface BundleEntity { bundle: string; logicalname: string }

function bundleEntities(root: string): BundleEntity[] {
  const files = readdirSync(join(root, 'changesets', 'platform'))
    .filter(f => f.endsWith('.json'))
    .map(f => join('changesets', 'platform', f));
  const out: BundleEntity[] = [];
  for (const file of files) {
    const changeset = JSON.parse(readFileSync(join(root, file), 'utf8')) as {
      operations: { op: string; target: { entity?: string } }[];
    };
    for (const o of changeset.operations) {
      if (o.op === 'create_entity' && o.target.entity) out.push({ bundle: file, logicalname: o.target.entity });
    }
  }
  return out;
}

function componentFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) componentFiles(p, out);
    else if (e.name.endsWith('.component.ts')) out.push(p);
  }
  return out;
}

describe('entity form coverage', () => {
  const root = repoRoot();
  const entities = bundleEntities(root);

  it('reads the platform changesets', () => {
    expect(entities.length).toBeGreaterThan(100);
  });

  it('registers a form component for every entity', () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        provideAttomeI18n(), provideXrmI18n(xrmEn),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
      ],
    });
    const withForm = new Set<string>();
    const registry = {
      register(logicalname: string, override: EntityRouteOverride): void {
        if (override.formComponent || override.loadFormComponent) withForm.add(logicalname);
      },
    } as unknown as EntityRouteRegistry;
    TestBed.runInInjectionContext(() => {
      for (const register of REGISTRATIONS) register(registry);
    });

    const missing = entities.filter(e => !withForm.has(e.logicalname) && !OWN_PAGES.has(e.logicalname)).map(e => `${e.logicalname} (${e.bundle})`);
    expect(missing).toEqual([]);
  });

  it('lists every entity in the host app loader table', () => {
    // AA14-T6: the verticals' entities are in their own table beside it.
    const loaders = ['attome-metadata-form-loaders.ts', 'vertical-entity-modules.ts']
      .map(file => readFileSync(join(root, 'web', 'src', 'app', file), 'utf8')).join('\n');
    const missing = entities.filter(e => !loaders.includes(`'${e.logicalname}'`)).map(e => `${e.logicalname} (${e.bundle})`);
    expect(missing).toEqual([]);
  });

  it('gives every form its own template and no styles of its own', () => {
    const xrmRoot = join(root, 'web', 'projects', 'xrm');
    const forms = componentFiles(xrmRoot).filter(f => /\bextends EngineFormBase\b/.test(readFileSync(f, 'utf8')));
    expect(forms.length).toBeGreaterThan(100);

    const problems: string[] = [];
    for (const ts of forms) {
      const source = readFileSync(ts, 'utf8');
      const stem = basename(ts, '.ts');
      const rel = ts.slice(xrmRoot.length + 1).split('\\').join('/');
      if (!existsSync(join(dirname(ts), `${stem}.html`))) problems.push(`${rel}: no ${stem}.html`);
      if (!source.includes(`templateUrl: './${stem}.html'`)) problems.push(`${rel}: templateUrl is not './${stem}.html'`);
      if (/\bstyle(s|Urls?):/.test(source) && !OWN_STYLES.some(name => stem.startsWith(name))) problems.push(`${rel}: brings its own styles`);
    }
    expect(problems).toEqual([]);
  });
});
