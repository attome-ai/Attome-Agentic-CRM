import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SdkService, LangService, ThemeService, UserPreferencesService } from '@attome/base';
import { Observable, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { PersonalSettingsPageComponent, labelKey, optionKey } from './personal-settings-page.component';
import { PersonalSettingsService, REDUCED_MOTION_CLASS, SIMPLE_MODE_CLASS, TEXT_LARGE_CLASS } from '@attome/xrm/shell';
import { menuProviders } from '../../testing/menu';
import { sdkFromApi } from '../../testing/sdk-from-api';

const ITEMS = [
  { key: 'core.locale', value: 'en-US', source: 'default' },
  { key: 'core.calendar', value: 'gregorian', source: 'default' },
  { key: 'core.digits', value: 'latn', source: 'default' },
  { key: 'core.time_zone', value: 'Asia/Dubai', source: 'organization' },
  { key: 'core.theme', value: 'auto', source: 'default' },
  { key: 'core.text_size', value: 'normal', source: 'default' },
  { key: 'core.reduced_motion', value: false, source: 'default' },
];

class StubApi {
  puts: { path: string; body: unknown }[] = [];
  items = ITEMS;
  get(): Observable<unknown> { return of({ items: this.items }); }
  put(path: string, body: { value: unknown }): Observable<unknown> {
    this.puts.push({ path, body });
    return of({ key: path.split('/').pop(), value: body.value, source: 'user' });
  }
}

function setup() {
  const api = new StubApi();
  const languages = [{ code: 'en', intl: 'en-US' }, { code: 'ar', intl: 'ar-SA' }];
  const lang = {
    current: signal('en'), set: vi.fn(async () => undefined), translate: (k: string) => k, intlLocale: signal('en-US'),
    languages, language: (code: string) => languages.find(l => l.code === code),
  };
  const theme = { mode: signal('auto'), setMode: vi.fn() };
  TestBed.configureTestingModule({
    imports: [PersonalSettingsPageComponent],
    providers: [
      ...menuProviders(),
      UserPreferencesService,
      { provide: SdkService, useValue: sdkFromApi(api) },
      { provide: LangService, useValue: lang },
      { provide: ThemeService, useValue: theme },
    ],
  });
  const fixture = TestBed.createComponent(PersonalSettingsPageComponent);
  fixture.detectChanges();
  return {
    fixture, api, lang, theme,
    component: fixture.componentInstance,
    prefs: TestBed.inject(UserPreferencesService),
    svc: TestBed.inject(PersonalSettingsService),
  };
}

describe('PersonalSettingsPageComponent', () => {
  it('applies a value set by the organization, and leaves unchosen ones to the language', () => {
    const { prefs, lang } = setup();
    expect(prefs.timezone()).toBe('Asia/Dubai');
    expect(prefs.calendar()).toBeNull();
    expect(lang.set).not.toHaveBeenCalled();
  });

  it('saves a calendar choice and applies it at once', () => {
    const { component, api, prefs } = setup();
    component.save('core.calendar', 'hijri');
    expect(api.puts[0]).toEqual({ path: '/api/v1/settings/me/core.calendar', body: { value: 'hijri' } });
    expect(prefs.calendar()).toBe('hijri');
  });

  it('switches the language without a reload', () => {
    const { component, lang } = setup();
    component.save('core.locale', 'ar-SA');
    expect(lang.set).toHaveBeenCalledWith('ar');
  });

  it('keeps a language picked in the profile menu over the deployment\'s, after a reload', () => {
    const { svc, api, lang } = setup();
    api.items = [{ key: 'core.locale', value: 'ar-AE', source: 'deployment' }];
    svc.start();
    expect(lang.set).toHaveBeenLastCalledWith('ar');

    svc.chooseLanguage('en');
    expect(lang.set).toHaveBeenLastCalledWith('en');
    expect(api.puts).toEqual([{ path: '/api/v1/settings/me/core.locale', body: { value: 'en-US' } }]);
    // What the server answers on the next load.
    api.items = [{ key: 'core.locale', value: 'en-US', source: 'user' }];
    svc.start();
    expect(lang.set).toHaveBeenLastCalledWith('en');
    svc.chooseLanguage('en');
    expect(api.puts).toHaveLength(1);
  });

  it('keeps a theme picked in the profile menu', () => {
    const { svc, api, theme } = setup();
    svc.chooseTheme('dark');
    expect(theme.setMode).toHaveBeenLastCalledWith('dark');
    expect(api.puts).toEqual([{ path: '/api/v1/settings/me/core.theme', body: { value: 'dark' } }]);
  });

  it('turns on large text and reduced motion on the document', () => {
    const { component } = setup();
    component.save('core.text_size', 'large');
    component.save('core.reduced_motion', true);
    expect(document.documentElement.classList.contains(TEXT_LARGE_CLASS)).toBe(true);
    expect(document.documentElement.classList.contains(REDUCED_MOTION_CLASS)).toBe(true);
  });

  it('simple mode hides the advanced actions (AK6-T2)', () => {
    const { component } = setup();
    component.save('core.simple_mode', true);
    expect(document.documentElement.classList.contains(SIMPLE_MODE_CLASS)).toBe(true);
    component.save('core.simple_mode', false);
    expect(document.documentElement.classList.contains(SIMPLE_MODE_CLASS)).toBe(false);
  });

  it('names labels and options from the catalogue', () => {
    expect(labelKey('core.time_zone')).toBe('settingsPage.time_zone');
    expect(optionKey('en-US')).toBe('settingsPage.option.en_US');
  });
});
