import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiComponents, SdkService } from '@attome/base';

/** E13-T12: the generated wire types of the search routes (E13-T8). */
export type PageSeo = ApiComponents['schemas']['PageSeo'];
export type PageSeoView = ApiComponents['schemas']['PageSeoView'];
export type SeoFinding = ApiComponents['schemas']['SeoFinding'];
export type SeoAuditRun = ApiComponents['schemas']['SeoAuditRun'];
export type SeoTopic = ApiComponents['schemas']['SeoTopic'];
export type SeoTopicBody = ApiComponents['schemas']['SeoTopicBody'];
export type SeoRobotsView = ApiComponents['schemas']['SeoRobotsView'];

const ADMIN = '/api/v1/admin/content';

/** How pages are found: what each says to search engines and the check of it, topics, and robots.txt. */
@Injectable({ providedIn: 'root' })
export class SeoService {
  private readonly sdk = inject(SdkService);

  pageSeo(page: string): Observable<PageSeoView> { return this.sdk.get<PageSeoView>(`${ADMIN}/pages/${page}/seo`); }

  /** `rowVersion` is the page's own; the answer carries its next one. */
  savePageSeo(page: string, settings: PageSeo, rowVersion: number): Observable<PageSeoView> {
    return this.sdk.put<PageSeoView>(`${ADMIN}/pages/${page}/seo`, { body: settings }, { ifMatch: rowVersion });
  }

  /** What the last check of the page found. */
  findings(page: string): Observable<SeoFinding[]> { return this.sdk.getAllPages<SeoFinding>(`${ADMIN}/pages/${page}/seo/findings`); }

  audit(page: string): Observable<SeoAuditRun> { return this.sdk.post<SeoAuditRun>(`${ADMIN}/pages/${page}/seo/audit`, { body: {} }); }

  topics(): Observable<SeoTopic[]> { return this.sdk.getAllPages<SeoTopic>(`${ADMIN}/seo/topics`); }

  createTopic(body: SeoTopicBody): Observable<SeoTopic> { return this.sdk.post<SeoTopic>(`${ADMIN}/seo/topics`, { body }); }

  updateTopic(id: string, body: SeoTopicBody, rowVersion: number): Observable<SeoTopic> {
    return this.sdk.put<SeoTopic>(`${ADMIN}/seo/topics/${id}`, { body }, { ifMatch: rowVersion });
  }

  deleteTopic(id: string): Observable<void> { return this.sdk.delete(`${ADMIN}/seo/topics/${id}`); }

  /** `host`: the site's name on the web, such as `www.example.com`. */
  robots(host: string): Observable<SeoRobotsView> { return this.sdk.get<SeoRobotsView>(`${ADMIN}/sites/${encodeURIComponent(host)}/robots`); }

  saveRobots(host: string, body: string): Observable<SeoRobotsView> {
    return this.sdk.put<SeoRobotsView>(`${ADMIN}/sites/${encodeURIComponent(host)}/robots`, { body: { body } });
  }
}
