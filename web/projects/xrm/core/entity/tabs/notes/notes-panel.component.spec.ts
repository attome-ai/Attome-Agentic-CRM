import { TestBed } from '@angular/core/testing';
import type { ApiError } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FileUploadService } from '@attome/xrm/core/entity/kit';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { NotesPanelComponent } from './notes-panel.component';

const CONFLICT: ApiError = { kind: 'version_conflict', message: 'stale row_version', status: 409 };

const row = (id: string, data: Record<string, unknown>, row_version = 0) =>
  ({ id, entity_id: 'e', created_at: '2026-08-14T10:42:00Z', updated_at: '2026-08-14T10:42:00Z', row_version, data: { id, created_by: 'user-2', ...data } });

const NOTE = row('note-1', { title: 'Document check', note_text: 'All papers are here', attachments: [{ name: 'document.pdf', size_bytes: 102400 }] });
// A reply moved out of the note: its file is still on the note.
const REPLY = row('reply-1', { note_id: 'note-1', note_text: 'First reply', attachments: '[{"name":"old.pdf","key":"note/note-1/files/old"}]', files: [] }, 2);

describe('NotesPanelComponent', () => {
  const entities = { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), getSchema: vi.fn() };
  const dialog = { confirm: vi.fn(), error: vi.fn() };
  const storage = { getDownloadUrl: vi.fn() };
  const post = vi.fn();
  let allowed: string[] | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    allowed = undefined;
    entities.getSchema.mockImplementation(() => of({ allowed_actions: allowed }));
    entities.list.mockImplementation((entity: string) => of({ data: entity === 'note' ? [NOTE] : [REPLY], meta: { total: 1, limit: 50, offset: 0 } }));
    entities.create.mockReturnValue(of({ id: 'note-2', row_version: 3 }));
    entities.update.mockReturnValue(of({ id: 'note-1' }));
    entities.delete.mockReturnValue(of(undefined));
    dialog.confirm.mockResolvedValue(true);
    storage.getDownloadUrl.mockReturnValue(of({ download_url: 'https://store.example/signed', expires_in_secs: 300 }));
    post.mockReturnValue(of(undefined));
    TestBed.configureTestingModule({
      imports: [NotesPanelComponent],
      providers: [
        ...pageProviders({ post }),
        { provide: EntityService, useValue: entities },
        { provide: DialogService, useValue: dialog },
        { provide: FileUploadService, useValue: storage },
      ],
    });
  });

  function render(run = vi.fn()) {
    const fixture = TestBed.createComponent(NotesPanelComponent);
    fixture.componentRef.setInput('entityName', 'account');
    fixture.componentRef.setInput('recordId', 'acc-1');
    const panel = fixture.componentInstance;
    (panel as unknown as { pipeline: { run: unknown } }).pipeline.run = run;
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const q = <T extends HTMLElement = HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
    const write = (id: string, text: string) => {
      const box = q<HTMLTextAreaElement>(id)!;
      box.dispatchEvent(new Event('focus'));
      box.value = text;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      return box;
    };
    /** Saves the box a text stands in, and waits for it. */
    const save = async (id: string) => {
      q(id)!.closest('xrm-note-composer')!.querySelector<HTMLButtonElement>('[data-testid="note-save"]')!.click();
      await vi.waitFor(() => expect(panel.saving()).toBeNull());
      fixture.detectChanges();
    };
    return { fixture, panel, el, q, write, save, run };
  }

  const file = () => new File(['hello'], 'contract.pdf', { type: 'application/pdf' });

  it('shows every note with who wrote it, its files and the replies below it', () => {
    const { q } = render();
    const note = q('note')!;
    expect(note.textContent).toContain('name of user-2');
    expect(note.textContent).toContain('Document check');
    expect(note.textContent).toContain('All papers are here');
    expect(note.textContent).toContain('document.pdf');
    expect(note.querySelector('[data-testid="note-reply-item"]')?.textContent).toContain('First reply');
    expect(entities.list).toHaveBeenCalledWith('note_reply', expect.objectContaining({
      filters: [{ field: 'entity_name', op: 'eq', value: 'account' }, { field: 'record_id', op: 'eq', value: 'acc-1' }],
    }));
  });

  it('shows the notes to somebody who may not read replies, but does not hide that replies are missing', () => {
    const answer = (kind: string) => (entity: string) => (entity === 'note'
      ? of({ data: [NOTE], meta: { total: 1, limit: 50, offset: 0 } }) : throwError(() => ({ kind, message: 'x' })));
    entities.list.mockImplementation(answer('forbidden'));
    expect(render().q('note')?.textContent).toContain('Document check');
    entities.list.mockImplementation(answer('internal'));
    const { el, q } = render();
    expect(q('note')).toBeNull();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('saves a new note under its first words and empties the box', async () => {
    const { q, write, save } = render();
    write('note-text', '**Call** back tomorrow\nbefore noon');
    await save('note-text');
    expect(entities.create).toHaveBeenCalledWith('note', {
      entity_name: 'account', record_id: 'acc-1', title: 'Call back tomorrow', note_text: '**Call** back tomorrow\nbefore noon',
    });
    expect(q<HTMLTextAreaElement>('note-text')!.value).toBe('');
    expect(post).not.toHaveBeenCalled();
  });

  it('tells the people a new note names', async () => {
    const { panel } = render();
    await panel.add({ text: 'Ask @[user:u7]', files: [], kept: [] });
    expect(post).toHaveBeenCalledWith('/api/v1/account/acc-1/mentions', { text: 'Ask @[user:u7]' });
  });

  it('uploads a new note\'s files once it exists and stores their keys', async () => {
    const { panel, run } = render(vi.fn().mockResolvedValue({ kind: 'clean', finalKey: 'note/note-2/files/k1' }));
    await panel.add({ text: '', files: [file()], kept: [] });
    expect(entities.create).toHaveBeenCalledWith('note', expect.objectContaining({ title: 'contract.pdf', note_text: 'contract.pdf' }));
    expect(run).toHaveBeenCalledWith({ entityName: 'note', recordId: 'note-2', fieldName: 'files' }, expect.any(File));
    const [entity, id, values, version] = entities.update.mock.calls[0];
    expect([entity, id, version]).toEqual(['note', 'note-2', 3]);
    expect(values.files).toEqual(['note/note-2/files/k1']);
    expect(JSON.parse(values.attachments)[0]).toMatchObject({ name: 'contract.pdf', key: 'note/note-2/files/k1' });
  });

  it('keeps the note and names a file that was refused', async () => {
    const { fixture, panel, q } = render(vi.fn().mockResolvedValue({ kind: 'rejected', message: 'infected' }));
    await panel.add({ text: 'With a bad file', files: [file()], kept: [] });
    fixture.detectChanges();
    expect(entities.update).not.toHaveBeenCalled();
    expect(q('notes-left-out')?.textContent).toContain('contract.pdf: infected');
  });

  it('sends a reply as its own record without touching the note', async () => {
    const { fixture, q, write, save } = render();
    q('note-reply')!.click();
    fixture.detectChanges();
    write('reply-text', 'A reply');
    await save('reply-text');
    expect(entities.create).toHaveBeenCalledWith('note_reply', { note_id: 'note-1', entity_name: 'account', record_id: 'acc-1', note_text: 'A reply' });
    expect(entities.update).not.toHaveBeenCalled();
    expect(q('reply-text')).toBeNull();
  });

  it('changes a note: its own title, its files, and those its replies left on it', async () => {
    const { fixture, q, write, save } = render();
    q('note-edit')!.click();
    fixture.detectChanges();
    const title = q<HTMLInputElement>('note-title')!;
    title.value = 'Papers';
    title.dispatchEvent(new Event('input'));
    write('note-edit-text', 'All papers are signed');
    await save('note-edit-text');
    expect(entities.update).toHaveBeenCalledWith('note', 'note-1', {
      title: 'Papers', note_text: 'All papers are signed',
      attachments: JSON.stringify([{ name: 'document.pdf', size_bytes: 102400 }]),
      files: ['note/note-1/files/old'],
    }, 0);
    expect(q('note-edit-text')).toBeNull();
  });

  it('changes a reply at its row version', async () => {
    const { panel } = render();
    const reply = panel.notes()![0].replies[0];
    await panel.change(reply, { draft: { text: 'Better', files: [], kept: [] }, title: '' });
    expect(entities.update).toHaveBeenCalledWith('note_reply', 'reply-1', { note_text: 'Better', attachments: '[]', files: [] }, 2);
  });

  it('keeps what was typed when somebody else was faster, and says so', async () => {
    entities.update.mockReturnValue(throwError(() => CONFLICT));
    const { fixture, q, write, save } = render();
    q('note-edit')!.click();
    fixture.detectChanges();
    write('note-edit-text', 'My version');
    entities.list.mockImplementation((entity: string) => of({
      data: entity === 'note' ? [row('note-1', { note_text: 'Their version' }, 5)] : [], meta: { total: 1, limit: 50, offset: 0 },
    }));
    await save('note-edit-text');
    expect(q('note-problem')?.textContent).toContain('notes.conflict');
    expect(q<HTMLTextAreaElement>('note-edit-text')!.value).toBe('My version');
    entities.update.mockReturnValue(of({}));
    await save('note-edit-text');
    expect(entities.update).toHaveBeenLastCalledWith('note', 'note-1', expect.objectContaining({ note_text: 'My version' }), 5);
  });

  it('keeps the text of a reply that could not be sent', async () => {
    entities.create.mockReturnValue(throwError(() => ({ kind: 'internal', message: 'x', status: 500 })));
    const { fixture, q, write, save } = render();
    q('note-reply')!.click();
    fixture.detectChanges();
    write('reply-text', 'A reply');
    await save('reply-text');
    expect(q('note-problem')?.textContent).toContain('words for the error');
    expect(q<HTMLTextAreaElement>('reply-text')!.value).toBe('A reply');
  });

  it('writes in one box of the list at a time, and asks before what is typed there goes', async () => {
    const { fixture, panel, q, write } = render();
    q('note-reply')!.click();
    fixture.detectChanges();
    write('reply-text', 'On its way');
    // The box at the top stays, so writing there asks nothing.
    write('note-text', 'Another matter');
    // Pressed again: it is open already.
    q('note-reply')!.click();
    expect(dialog.confirm).not.toHaveBeenCalled();
    dialog.confirm.mockResolvedValue(false);
    panel.startEdit(panel.notes()![0]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect([q<HTMLTextAreaElement>('reply-text')?.value, !!q('note-edit-text')]).toEqual(['On its way', false]);
    dialog.confirm.mockResolvedValue(true);
    panel.startEdit(panel.notes()![0]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect([!!q('reply-text'), !!q('note-edit-text'), q<HTMLTextAreaElement>('note-text')!.value]).toEqual([false, true, 'Another matter']);
    // A changed title is something typed too, and is gone once its writer agreed.
    dialog.confirm.mockClear();
    const title = () => q<HTMLInputElement>('note-title')!;
    title().value = 'Papers';
    title().dispatchEvent(new Event('input'));
    q('note-cancel')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect([dialog.confirm.mock.calls.length, !!q('note-title')]).toEqual([1, false]);
    panel.startEdit(panel.notes()![0]);
    fixture.detectChanges();
    expect(title().value).toBe('Document check');
  });

  it('deletes a note and a reply only after asking', async () => {
    const { panel } = render();
    const [note] = panel.notes()!;
    await panel.removeNote(note);
    expect(dialog.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'notes.deleteNoteAsk', variant: 'danger' }));
    expect(entities.delete).toHaveBeenLastCalledWith('note', 'note-1');
    dialog.confirm.mockResolvedValue(false);
    await panel.removeReply(note.replies[0]);
    expect(entities.delete).toHaveBeenCalledTimes(1);
  });

  it('opens a file where it is kept: on the note, or on the reply', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { panel } = render();
    const reply = panel.notes()![0].replies[0];
    panel.openReplyFile(reply, { name: 'old.pdf', key: 'note/note-1/files/old' });
    expect(storage.getDownloadUrl).toHaveBeenLastCalledWith('note', 'note-1', 'files', 'note/note-1/files/old');
    panel.openReplyFile({ ...reply, files: ['k9'] }, { name: 'new.pdf', key: 'k9' });
    expect(storage.getDownloadUrl).toHaveBeenLastCalledWith('note_reply', 'reply-1', 'files', 'k9');
    expect(open).toHaveBeenCalledWith('https://store.example/signed', '_blank', 'noopener');
    open.mockRestore();
  });

  it('says that a file saved without its content cannot be opened', () => {
    const { q } = render();
    q('note-open-file')!.click();
    expect(storage.getDownloadUrl).not.toHaveBeenCalled();
    expect(dialog.error).toHaveBeenCalledWith({ title: 'notes.notOpened document.pdf', message: 'notes.neverKept' });
  });

  it('offers nobody what they may not do', () => {
    allowed = [];
    const { q } = render();
    for (const id of ['note-text', 'note-edit', 'note-delete', 'note-reply', 'note-resolve']) expect(q(id), id).toBeNull();
    expect(q('note-copy')).not.toBeNull();
  });

  it('has a way to try again when the notes cannot be read', () => {
    entities.list.mockReturnValue(throwError(() => ({ kind: 'internal', message: 'x', status: 500 })));
    const { q } = render();
    expect(q('message-error')?.textContent).toContain('words for the error');
    entities.list.mockClear();
    q('try-again')!.click();
    expect(entities.list).toHaveBeenCalledWith('note', expect.anything());
  });
});
