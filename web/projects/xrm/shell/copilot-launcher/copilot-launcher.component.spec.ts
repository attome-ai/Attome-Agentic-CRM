import { TestBed } from '@angular/core/testing';
import { CopilotPanelComponent } from '@attome/xrm/ai/chat';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import { CopilotLauncherComponent } from './copilot-launcher.component';

describe('CopilotLauncherComponent', () => {
  function create() {
    TestBed.configureTestingModule({ imports: [CopilotLauncherComponent], providers: pageProviders({ get: () => of({ items: [] }) }) });
    TestBed.overrideComponent(CopilotPanelComponent, { set: { template: '' } });
    const fixture = TestBed.createComponent(CopilotLauncherComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, launcher: fixture.componentInstance, el, panel: () => el.parentElement!.querySelector<HTMLElement>('attome-ai-copilot-panel') };
  }

  it('brings the panel with the first press, and only hides it afterwards', async () => {
    const { fixture, launcher, el, panel } = create();
    expect(panel()).toBeNull();
    el.querySelector('button')!.click();
    await vi.waitFor(() => expect(launcher.open()).toBe(true));
    fixture.detectChanges();
    const first = panel();
    expect(first?.hidden).toBe(false);
    expect(el.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');

    launcher.toggle();
    expect(first?.hidden).toBe(true);
    launcher.toggle();
    expect(panel()).toBe(first);
    expect(first?.hidden).toBe(false);
  });

  it('hands a question from the search to the panel (B10-T3)', async () => {
    const { launcher } = create();
    const ask = vi.spyOn(CopilotPanelComponent.prototype, 'ask');
    await launcher.ask('Who owes us most?');
    expect(ask).toHaveBeenCalledWith('Who owes us most?');
  });
});
