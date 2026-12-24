// A22-T5: the environments page (`/xrm/admin/environments`). Its own entry
// point, so that routes that load the `@attome/xrm/core/admin` barrel do not
// download this page too (D-314).
export { EnvironmentsComponent } from './environments.component';
