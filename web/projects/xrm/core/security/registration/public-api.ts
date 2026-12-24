// The forms of a user account, an organization, a team and a privilege. They
// are an entry point of their own because the app registers them early: one
// import from `@attome/xrm/core/security` would pull all its administration
// pages into that early chunk.
export { UserFormComponent }            from './system-user/form/user-form/user-form.component';
export { userAccountStateActions }      from './services/user-account-state.actions';
export { OrganizationFormComponent }    from './organization/form/organization-form/organization-form.component';
export { TeamFormComponent }            from './team/form/team-form/team-form.component';
export { PrivilegeFormComponent }       from './privilege/form/privilege-form/privilege-form.component';
export { registerSecurityEntityForms }  from './provide-security-entity-forms';
