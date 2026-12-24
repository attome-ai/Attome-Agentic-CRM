import { TestBed } from '@angular/core/testing';
import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { LangService, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepsUnsavedWork, leaves } from './unsaved-work.guard';

describe('leaves', () => {
  it('is another page, and another record on the same page', () => {
    expect(leaves('/xrm/entity/account/form?id=1', '/xrm/entity/contact/list')).toBe(true);
    expect(leaves('/xrm/entity/account/form?id=1', '/xrm/entity/account/form?id=2')).toBe(true);
    expect(leaves('/xrm/admin/queries/builder?id=1', '/xrm/admin/queries/builder?id=2')).toBe(true);
  });

  it('is not the next page of a list, or its other order', () => {
    expect(leaves('/xrm/entity/account/list?view=a', '/xrm/entity/account/list?view=a&page=2')).toBe(false);
    expect(leaves('/xrm/entity/account/list', '/xrm/entity/account/list?sort=-name')).toBe(false);
  });
});

describe('keepsUnsavedWork', () => {
  const confirm = vi.fn();
  const holds = vi.fn(() => true);

  beforeEach(() => {
    confirm.mockReset().mockResolvedValue(false);
    holds.mockReset().mockReturnValue(true);
    TestBed.configureTestingModule({ providers: [
      { provide: UnsavedWork, useValue: { any: holds } },
      { provide: LangService, useValue: { translate: (key: string) => key } },
      { provide: DialogService, useValue: { confirm } },
    ] });
  });

  const leave = (from: string, to: string) => TestBed.runInInjectionContext(() => keepsUnsavedWork(
    null, {} as ActivatedRouteSnapshot, { url: from } as RouterStateSnapshot, { url: to } as RouterStateSnapshot,
  ));

  it('lets a page go that holds nothing', async () => {
    holds.mockReturnValue(false);
    expect(await leave('/xrm/a', '/xrm/b')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before unsaved work is lost, and stays or goes as told', async () => {
    expect(await leave('/xrm/a', '/xrm/b')).toBe(false);
    confirm.mockResolvedValue(true);
    expect(await leave('/xrm/a', '/xrm/b')).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('does not ask when the same list turns its page', async () => {
    expect(await leave('/xrm/a', '/xrm/a?page=2')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
