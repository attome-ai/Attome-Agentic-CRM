import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FavouritesService } from '@attome/xrm/core/entity/data';
import { describe, expect, it, vi } from 'vitest';
import { recordProviders } from '../../../../testing/record';
import { RecordToolsComponent } from './record-tools.component';

describe('RecordToolsComponent', () => {
  // regression: the page of favourites said to add a record, and nothing did.
  it('keeps the record as a favourite and takes it out again, and says so', async () => {
    const kept = signal(false);
    const toggle = vi.fn(async () => { kept.update(on => !on); return kept(); });
    TestBed.configureTestingModule({
      imports: [RecordToolsComponent],
      providers: [...recordProviders({ entity: 'widget', fields: [] }).providers, { provide: FavouritesService, useValue: { holding: () => (kept() ? {} : null), toggle } }],
    });
    const fixture = TestBed.createComponent(RecordToolsComponent);
    fixture.componentRef.setInput('entity', 'widget');
    fixture.componentRef.setInput('recordId', 'r1');
    const said: (string | null)[] = [];
    fixture.componentInstance.said.subscribe(outcome => said.push(outcome?.text ?? null));
    fixture.detectChanges();
    const star = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="record-favourite"]')!;
    const press = async () => { star().click(); await fixture.whenStable(); fixture.detectChanges(); };

    expect(star().textContent).toContain('shell.keepFavourite');
    await press();
    expect(toggle).toHaveBeenCalledWith({ kind: 'record', entity: 'widget', ref: 'r1' }, null);
    expect(star().textContent).toContain('shell.dropFavourite');
    await press();
    expect(said).toEqual([null, 'shell.favouriteAdded', null, 'shell.favouriteGone']);
  });
});
