import { inject, Injectable } from '@angular/core';
import { ApiComponents, Page, SdkService } from '@attome/base';
import { Observable } from 'rxjs';

/** One person's working hours, bookings and logged hours over a stretch of days. */
export type CapacityRow = ApiComponents['schemas']['CapacityRow'];

export interface CapacityQuery {
  /** The first and the last day (`YYYY-MM-DD`), both included. */
  from: string;
  to: string;
  team?: string | null;
  skill?: string;
  page: number;
  page_size: number;
}

@Injectable({ providedIn: 'root' })
export class ResourceCapacityService {
  private readonly sdk = inject(SdkService);

  /** `GET /api/v1/resources/capacity` (M72): one page of people, by name. */
  getCapacity({ from, to, team, skill, page, page_size }: CapacityQuery): Observable<Page<CapacityRow>> {
    return this.sdk.get<Page<CapacityRow>>('/api/v1/resources/capacity', { query: {
      from, to, page: String(page), page_size: String(page_size), ...(team ? { team } : {}), ...(skill ? { skill } : {}),
    } });
  }
}
