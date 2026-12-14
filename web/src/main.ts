import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { appConfig }    from './app/app.config';
import { startsSignedInApp, loadXrmShellRoutes } from './app/xrm-shell.load';

// AA14-T6: the first navigation waits on the app initializers (the session
// and the public branding calls), about 0.3 s on Fast 3G. A signed-in screen's
// downloads start now instead; the route's loadChildren then finds them
// already fetched.
if (startsSignedInApp()) loadXrmShellRoutes().catch(() => undefined);

bootstrapApplication(AppComponent, appConfig).catch(err => console.error(err));
