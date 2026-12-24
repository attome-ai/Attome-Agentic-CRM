import { inject, Injectable } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import { map, type Observable } from 'rxjs';

type Schemas = ApiComponents['schemas'];
export type StateModelRow = Schemas['StateModelListItem'];
/** A state model with the moves it allows. */
export type StateModel = Schemas['StateModelDetail'];
/** One allowed move from a state to another. */
export type Move = Schemas['TransitionListItem'];
export type HistoryChange = Schemas['RecordHistoryChange'];
export type HistoryPage = Schemas['CursorPage_RecordHistoryChange'];
/** One kind of a record type, where it has kinds. */
export type RecordKind = Schemas['RecordTypeOption'];
export type ModelStart = Schemas['CreateStateModelBody'];

/** What can be changed of a model. */
export type ModelChange = Partial<Omit<Schemas['UpdateStateModelBody'], 'row_version'>>;
/** What a move is made of. */
export type MoveBody = Omit<Required<Schemas['CreateTransitionBody']>, 'approval_plan'> & Pick<Schemas['CreateTransitionBody'], 'approval_plan'>;

/** An action the system can run, by its id. */
export interface RunnableAction { id: string; description: string }

/** The most changes of a record's state read at once. */
export const HISTORY_READ = 200;

/**
 * State models and their moves (`/api/v1/admin/state-models`, M07). The
 * server replaces everything it is sent and clears what is left out, so a
 * change always goes together with all the rest.
 */
@Injectable({ providedIn: 'root' })
export class StateModelsService {
  private readonly sdk = inject(SdkService);
  private readonly base = '/api/v1/admin/state-models';

  list(): Observable<StateModelRow[]> { return this.sdk.get<Page<StateModelRow>>(this.base).pipe(map(page => page.items)); }
  get(id: string): Observable<StateModel> { return this.sdk.get<StateModel>(`${this.base}/${id}`); }
  create(body: ModelStart): Observable<StateModel> { return this.sdk.post<StateModel>(this.base, { body }); }
  remove(id: string): Observable<void> { return this.sdk.delete(`${this.base}/${id}`); }

  update(model: StateModel, change: ModelChange): Observable<StateModel> {
    const { name, state_field, initial_state, is_active, locked_states = [], reason_field = null, reasons = [], row_version } = model;
    return this.sdk.patch<StateModel>(`${this.base}/${model.id}`, {
      body: { name, state_field, initial_state, is_active, locked_states, reason_field, reasons, ...change, row_version },
    });
  }

  addMove(model: string, body: MoveBody): Observable<Move> { return this.sdk.post<Move>(`${this.base}/${model}/transitions`, { body }); }
  updateMove(move: Move, body: MoveBody): Observable<Move> {
    return this.sdk.patch<Move>(`${this.base}/${move.model_ref}/transitions/${move.id}`, { body: { ...body, row_version: move.row_version } });
  }
  removeMove(move: Move): Observable<void> { return this.sdk.delete(`${this.base}/${move.model_ref}/transitions/${move.id}`); }

  /** The kinds a record type has; none for most. */
  kinds(entity: string): Observable<RecordKind[]> {
    return this.sdk.get<Page<RecordKind>>(`/api/v1/${encodeURIComponent(entity)}/record-types`).pipe(map(page => page.items));
  }

  actions(): Observable<RunnableAction[]> { return this.sdk.get<{ items: RunnableAction[] }>('/api/v1/actions').pipe(map(all => all.items)); }

  /** What happened to one field of a record, the newest first, as far as this person may see it. */
  history(entity: string, record: string, field: string): Observable<HistoryPage> {
    return this.sdk.get<HistoryPage>(`/api/v1/${encodeURIComponent(entity)}/${encodeURIComponent(record)}/history`, {
      query: { field, page_size: String(HISTORY_READ) },
    });
  }
}
