import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { type BackupStatus, UsageComponent, backupTrouble } from './usage.component';

const USAGE = { modules_on: ['core', 'workflow'], users_active: 12, users_signed_in_30d: 9, contract_reference: null };
const BACKUP: BackupStatus = {
  enabled: true, runs_here: true, files: true, dir: '/srv/attome/backups', keep: 7, hour: 2, same_disk: true, archives: 3,
  latest: { name: 'attome-20200101-0200.dump', taken_at: '2020-01-01T02:00:00Z', size_bytes: 2_500_000, files: 4 },
  last_drill: { at: '2020-01-01T02:05:00Z', archive: 'attome-20200101-0200.dump', seconds: 30, passed: false, detail: 'no people in it' },
};

describe('UsageComponent', () => {
  async function open(backup: BackupStatus) {
    TestBed.configureTestingModule({
      imports: [UsageComponent],
      providers: pageProviders({ get: vi.fn((path: string) => of(path === '/api/v1/admin/backup' ? backup : USAGE)) }),
    });
    const fixture = TestBed.createComponent(UsageComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('counts people and modules, and puts what is wrong with the backups first', async () => {
    const page = await open(BACKUP);
    expect(['active', 'recent', 'modules'].map(name => page.querySelector(`[data-figure="${name}"] .figure-value`)?.textContent)).toEqual(['12', '9', '2']);
    expect(page.querySelectorAll('[data-testid="modules"] li')).toHaveLength(2);
    expect([...page.querySelectorAll('[data-trouble]')].map(one => one.getAttribute('data-trouble'))).toEqual(['late', 'sameDisk']);
    const backups = page.querySelector('[data-testid="backups"]')?.textContent;
    for (const part of ['2.5 MB', '/srv/attome/backups', '02:00', 'no people in it']) expect(backups).toContain(part);
  });

  it('knows when backups need attention', () => {
    const now = Date.parse('2020-01-02T02:00:00Z');
    expect(backupTrouble({ ...BACKUP, same_disk: false }, now)).toEqual([]);
    expect(backupTrouble(BACKUP, now + 13 * 3_600_000)).toEqual(['late', 'sameDisk']);
    expect(backupTrouble({ ...BACKUP, latest: null, same_disk: false }, now)).toEqual(['none']);
    expect(backupTrouble({ ...BACKUP, enabled: false }, now)).toEqual(['off']);
    expect(backupTrouble({ ...BACKUP, runs_here: false }, now)).toEqual([]);
  });
});
