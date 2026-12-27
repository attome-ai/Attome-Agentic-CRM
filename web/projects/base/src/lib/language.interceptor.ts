import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { isAppRequest } from './auth.interceptor';
import { ATTOME_CONFIG } from './config';
import { LangService } from './lang.service';

/**
 * Says in every request of the app which language its reader chose. The server
 * words a refusal itself; without this it comes in the browser's language, not
 * in the one the page is in.
 */
export const languageInterceptor: HttpInterceptorFn = (req, next) => {
  if (req.headers.has('Accept-Language') || !isAppRequest(req.url, inject(ATTOME_CONFIG).apiUrl)) return next(req);
  return next(req.clone({ setHeaders: { 'Accept-Language': inject(LangService).current() } }));
};
