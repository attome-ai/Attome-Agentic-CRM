import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService, SdkService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { sdkFromApi } from '../../testing/sdk-from-api';
import { type RpaStep, describeStep } from './robot-words';
import { RpaEditorComponent, framePoint } from './rpa-editor.component';

const PNG = 'iVBORw0KGgo=';

describe('RpaEditorComponent (M16-T3)', () => {
  function create(steps: RpaStep[] = []) {
    const post = vi.fn((path: string, body: Record<string, unknown>) => {
      if (path.endsWith('/invoke')) {
        return of({ status: 'completed', result: {
          steps: [{ kind: 'goto', url: 'https://portal.example.com' }, { kind: 'fill', selector: '#p', value: '{{secret:password}}' }],
          valid: true, issue: null,
        } });
      }
      if (path.endsWith('/record')) {
        return of({ session: '0190a0b0-0000-7000-8000-000000000001', step: { kind: 'goto', url: body['url'] }, password: false, png_base64: PNG });
      }
      if (body['action'] === 'click') {
        return of({ session: null, step: { kind: 'click', selector: '#password' }, password: true, png_base64: PNG });
      }
      return of({ session: null, step: { kind: 'fill', selector: '#password', value: '{{secret:password}}' }, password: true, png_base64: PNG });
    });
    const del = vi.fn(() => of(undefined));
    TestBed.configureTestingModule({
      imports: [RpaEditorComponent],
      providers: [
        { provide: SdkService, useValue: sdkFromApi({ post, delete: del }) },
        {
          provide: LangService,
          useValue: { translate: (k: string) => k, current: signal('en'), isRtl: signal(false) },
        },
      ],
    });
    const fixture = TestBed.createComponent(RpaEditorComponent);
    fixture.componentRef.setInput('system', 'portal');
    fixture.componentRef.setInput('allowedHosts', ['portal.example.com']);
    fixture.componentRef.setInput('steps', steps);
    const emitted: RpaStep[][] = [];
    fixture.componentInstance.stepsChange.subscribe(s => {
      emitted.push(s);
      fixture.componentRef.setInput('steps', s);
    });
    fixture.detectChanges();
    return { fixture, post, del, emitted };
  }

  it('records a start, a click and a password typed as a secret', () => {
    const { fixture, post, emitted } = create();
    const c = fixture.componentInstance;
    c.start(' https://portal.example.com/login ');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/integrations/rpa/portal/record', {
      url: 'https://portal.example.com/login', allowed_hosts: ['portal.example.com'],
    });
    expect(c.session()).toBe('0190a0b0-0000-7000-8000-000000000001');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img')).not.toBeNull();

    c.clickFrame({
      detail: 1, clientX: 50, clientY: 40,
      currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 400 }) },
    } as unknown as MouseEvent);
    expect(post).toHaveBeenLastCalledWith(
      '/api/v1/admin/integrations/rpa/portal/record/0190a0b0-0000-7000-8000-000000000001',
      { action: 'click', x: 100, y: 80 },
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="rpa-password"]')).not.toBeNull();

    c.typeText('hunter2');
    const steps = emitted.at(-1)!;
    expect(steps.map(s => s.kind)).toEqual(['goto', 'click', 'fill']);
    expect(steps[2].value).toBe('{{secret:password}}');
    expect(JSON.stringify(steps)).not.toContain('hunter2');
  });

  it('keyboard activations of the view record nothing', () => {
    const { fixture, post } = create();
    const c = fixture.componentInstance;
    c.start('https://portal.example.com');
    post.mockClear();
    c.clickFrame({ detail: 0 } as MouseEvent);
    expect(post).not.toHaveBeenCalled();
  });

  it('edits the list by hand and stops the recording', () => {
    const steps: RpaStep[] = [{ kind: 'goto', url: 'https://a.example' }, { kind: 'click', selector: '#go' }];
    const { fixture, del, emitted } = create(steps);
    const c = fixture.componentInstance;
    expect(fixture.nativeElement.querySelectorAll('[data-testid="rpa-step"]').length).toBe(2);
    c.move(1, -1);
    expect(emitted.at(-1)!.map(s => s.kind)).toEqual(['click', 'goto']);
    c.remove(0);
    expect(emitted.at(-1)!.map(s => s.kind)).toEqual(['goto']);
    c.addScreenshot();
    expect(emitted.at(-1)!.at(-1)).toEqual({ kind: 'screenshot' });

    c.start('https://a.example');
    c.stop();
    expect(del).toHaveBeenCalledWith('/api/v1/admin/integrations/rpa/portal/record/0190a0b0-0000-7000-8000-000000000001');
    expect(c.session()).toBeNull();
  });

  it('drafts steps from a description for review before using them', () => {
    const { fixture, post, emitted } = create();
    const c = fixture.componentInstance;
    c.draft(' sign in and read the status ');
    expect(post).toHaveBeenCalledWith('/api/v1/actions/rpa.draft_steps/invoke', {
      args: { description: 'sign in and read the status', allowed_hosts: ['portal.example.com'] },
    });
    expect(emitted.length).toBe(0);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="rpa-proposal"]')).not.toBeNull();
    c.useProposal();
    expect(emitted.at(-1)!.map(s => s.kind)).toEqual(['goto', 'fill']);
    expect(c.proposal()).toBeNull();
  });

  it('adds a step of a kind, asks for what it needs, and keeps what is given', () => {
    const { fixture, emitted } = create([{ kind: 'click', selector: '#go' }]);
    const page: HTMLElement = fixture.nativeElement;
    const add = page.querySelector<HTMLSelectElement>('[data-testid="rpa-add"]')!;
    add.value = 'press';
    add.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect([emitted.at(-1), add.value]).toEqual([[{ kind: 'click', selector: '#go' }, { kind: 'press' }], '']);
    const asked = [...page.querySelectorAll<HTMLInputElement>('[data-part]')];
    expect(asked.map(one => one.dataset['part'])).toEqual(['selector', 'key']);
    asked[1].value = ' Enter ';
    asked[1].dispatchEvent(new Event('change'));
    expect(emitted.at(-1)?.at(-1)).toEqual({ kind: 'press', key: 'Enter' });
  });

  it('maps points and says steps in words', () => {
    expect(framePoint(10, 10, { left: 0, top: 0, width: 1280, height: 800 })).toEqual({ x: 10, y: 10 });
    expect(framePoint(-1, 10, { left: 0, top: 0, width: 1280, height: 800 })).toBeNull();
    const lang = { translate: (key: string, params?: Record<string, string>) => `${key} ${params?.['selector']}|${params?.['value']}|${params?.['key']}` };
    expect(describeStep(lang, { kind: 'press', key: 'Enter', selector: '#q' })).toBe('rpaEditor.says.press #q||Enter');
    // A secret goes by its name.
    expect(describeStep(lang, { kind: 'fill', selector: '#p', value: '{{secret:password}}' })).toBe('rpaEditor.says.secret #p|password|');
    expect(describeStep(lang, { kind: 'dance' })).toBe('dance');
  });
});
