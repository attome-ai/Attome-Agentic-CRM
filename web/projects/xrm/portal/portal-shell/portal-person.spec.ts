import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { PortalPrivacyComponent } from './portal-privacy.component';
import { PortalProfileComponent, profileFields } from './portal-profile.component';
import { PortalSiteService } from './portal-site.service';

describe('PortalPrivacyComponent (R1-T2)', () => {
  const existing = { id: 'r1', request_type: 'access', status: 'pending', requested_at: '2026-10-30T10:00:00Z', due_at: '2026-11-29T10:00:00Z', fulfilled_at: null };

  it('lists the requests and files one with the password given again', () => {
    const get = vi.fn(() => of([existing]));
    let wrong = true;
    const post = vi.fn(() => wrong ? throwError(() => apiErrorOf(422, { error: 'validation_failed', message: 'the password is wrong' }, null))
      : of({ ...existing, id: 'r2', request_type: 'erasure' }));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    TestBed.inject(PortalSiteService).keyword.set('acme');
    const fixture = TestBed.createComponent(PortalPrivacyComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(get).toHaveBeenCalledWith('/acme/api/v1/me/privacy-requests');
    expect(root.querySelector('[data-request-id="r1"]')?.textContent).toContain('29 Nov 2026');

    fixture.componentInstance.type.set('erasure');
    fixture.componentInstance.password.set('secret');
    fixture.detectChanges();
    root.querySelector<HTMLElement>('[data-request]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('portalSite.wrongPassword');
    wrong = false;
    root.querySelector<HTMLElement>('[data-request]')!.click();
    fixture.detectChanges();
    expect(post).toHaveBeenLastCalledWith('/acme/api/v1/me/privacy-requests', { request_type: 'erasure', password: 'secret' });
    expect(fixture.componentInstance.password()).toBe('');
    expect(root.querySelector('[data-request-id="r2"]')).not.toBeNull();
  });
});

describe('PortalProfileComponent (G12-T1)', () => {
  const ME = {
    id: 'u1', name: 'Sara', email: 'sara@acme.test', username: null, row_version: 4,
    profile: { job_title: 'Buyer', wants_news: false },
    fields: [
      { name: 'job_title', label: 'Job title', field_type: 'text', required: false, writable: true, lookup_entity: null, options: null },
      { name: 'wants_news', label: 'Send me news', field_type: 'bool', required: false, writable: true, lookup_entity: null, options: null },
    ],
  };

  // regression: the profile named its fields by their technical names.
  it('names the fields in words and saves only what changed', () => {
    const patch = vi.fn((_path: string, body: Record<string, unknown>) => of({ ...ME, row_version: 5, profile: { ...ME.profile, ...body } }));
    TestBed.configureTestingModule({ providers: pageProviders({ get: vi.fn(() => of(ME)), patch }) });
    TestBed.inject(PortalSiteService).keyword.set('acme');
    const fixture = TestBed.createComponent(PortalProfileComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect([...root.querySelectorAll('label')].map(label => label.textContent?.trim())).toEqual(['Job title', 'Send me news']);
    const save = root.querySelector<HTMLButtonElement>('[data-save]')!;
    expect(save.disabled).toBe(true);
    const input = root.querySelector<HTMLInputElement>('#pf-job_title')!;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('#pf-wants_news')!.click();
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
    save.click();
    fixture.detectChanges();
    expect(patch).toHaveBeenCalledWith('/acme/api/v1/me', { job_title: null, wants_news: true }, 4);
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(save.disabled).toBe(true);
  });

  it('shows a field the portal says nothing of by its own name in words', () => {
    expect(profileFields({ ...ME, fields: undefined }).map(field => [field.name, field.field_type])).toEqual([['job_title', 'text'], ['wants_news', 'text']]);
    expect(profileFields(null)).toEqual([]);
  });
});
