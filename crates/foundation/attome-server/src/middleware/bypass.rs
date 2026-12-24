/// Compile-time exact bypass list — paths that skip AuthnLayer and AuthzLayer.
/// New public endpoints MUST be explicitly added here; never make this runtime config.
pub const EXACT_BYPASS_PATHS: &[&str] = &[
    // E14-T4: the website tracking script, loaded by a public web page.
    "/api/v1/track/script.js",
    // E14-T6: the script's batches; queued only, rate-limited per visitor.
    "/api/v1/track/collect",
    // B13-T5: the published brand, for the sign-in page; no user data.
    "/api/v1/branding/public",
    // AB11-T8: the public status (public components and incidents only),
    // a GET answering 404 unless the deployment publishes it.
    "/api/v1/public/status",
    // AB11-T6: following the public status. Subscribe stores a pending
    // subscription only (consent required, limited per address); confirm
    // and unsubscribe take a token; the feed is the public incidents. All
    // answer 404 unless the deployment publishes its status.
    "/api/v1/public/status/subscribe",
    "/api/v1/public/status/confirm",
    "/api/v1/public/status/unsubscribe",
    "/api/v1/public/status/feed.rss",
    // B13-T4: published logos, favicons and fonts, served inert; no user data.
    "/api/v1/branding/asset",
    // Q21-T2: browsers report CSP violations with no credential; counted
    // and logged, nothing stored.
    "/api/v1/security/csp-report",
    // Z6-T1: local-disk storage links, the stand-in for presigned bucket
    // URLs; the HMAC-signed link (method, key, expiry) is the credential.
    "/api/v1/storage/local",
    // Z4-T4: the public token-signing keys (a GET with no body, so no CSRF
    // entry); publishing a public key is the point.
    "/.well-known/jwks.json",
    // S11-T1: the OAuth token endpoint; the client authenticates in the
    // request itself (a signed assertion or a key secret), and no cookie
    // is read, so it has no CSRF entry.
    "/api/v1/oauth/token",
    // C7-T1 / T4-T1: the device grant's request and poll. A device has no
    // session yet; the device code is its proof, and no cookie is read, so
    // neither has a CSRF entry.
    "/api/v1/oauth/device_authorization",
    "/api/v1/oauth/device/token",
    // G12-T3: which web portal the request's host serves, asked by the web
    // app at `/` before any session; a GET answering one public keyword.
    "/api/v1/portal-host",
    // Q20-T3: a proof-of-work challenge, asked for before any session exists;
    // signed, so it stores nothing.
    "/api/v1/auth/challenge",
    "/api/v1/auth/register",
    "/api/v1/auth/register/config",
    "/api/v1/auth/login",
    "/api/v1/auth/google",
    "/api/v1/auth/google/config",
    "/api/v1/auth/logout",
    "/api/v1/auth/refresh",
    // P-account-lifecycle: all four are called by someone who, by
    // definition, has no valid session yet (forgot their password, or is
    // confirming an emailed link, or asking for a new one, before ever
    // logging in).
    "/api/v1/auth/reset-request",
    "/api/v1/auth/reset-confirm",
    "/api/v1/auth/verify-email/request",
    "/api/v1/auth/verify-email/confirm",
    // M9-T3: an emailed approval link, opened by an approver who need not
    // be signed in; the single-use token in the body is the credential, and
    // only a low-risk request can be decided with it.
    "/api/v1/approvals/email-link",
    "/api/v1/approvals/email-link/decide",
    // P2.8 step 7 (D-069): all four are reached by a caller who, by
    // definition, has no session cookie yet — password login only got as
    // far as a short-lived `pending_token` (distinct claims shape from
    // `SessionClaims`, `attome_auth::mfa`), never a real session. The token
    // itself, validated server-side inside each handler, IS the auth —
    // same reasoning as `/reset-confirm` and the OIDC subtree below. These
    // stay exact matches so no protected MFA self-service child can inherit
    // public status.
    "/api/v1/auth/mfa/verify-recovery",
    "/api/v1/auth/mfa/verify",
    "/api/v1/auth/mfa/pending-enroll",
    "/api/v1/auth/mfa/pending-confirm",
    // Q5-T3: same pending enrolment token as pending-enroll.
    "/api/v1/auth/mfa/postpone",
    // Q5-T5: the pending sign-in token, as for mfa/verify.
    "/api/v1/auth/mfa/code/send",
    "/api/v1/auth/mfa/code/verify",
    // Q6-T1: a passkey second factor with the same pending sign-in token,
    // and a passkey sign-in, whose assertion is the credential.
    "/api/v1/auth/mfa/passkey/start",
    "/api/v1/auth/mfa/passkey/verify",
    "/api/v1/auth/passkey/start",
    "/api/v1/auth/passkey/verify",
    // Q4-T1: a directory (LDAP) username and password, before any session.
    "/api/v1/auth/ldap/login",
    "/health",
    "/health/ready",
    // U9-T1: the startup probe, same unauthenticated convention.
    "/health/startup",
    // P-deployment-preflight follow-up (deployment manifest): read-only
    // version/schema info, same unauthenticated diagnostic convention as the
    // /health paths above — never customer data or secrets.
    "/version",
    // Content Management (D-367): the platform's first public,
    // anonymous-facing content route — a published page's custom URL is
    // resolved client-side (Angular host app) against this endpoint. Its
    // handler (`xrm_server::content_public`) does its own manual
    // license/publish check and returns an identical 404 whether the page
    // doesn't exist, isn't published, or the deployment isn't licensed for
    // this module, so bypassing authn here reveals nothing about any of
    // those states.
    "/api/v1/content/view",
    // M37 Phase 2 (D-452): the "was this useful" vote — public-safe for the
    // same reason `/content/view` above is: an anonymous visitor reading a
    // published page must be able to vote on it without a session, and the
    // handler (`xrm_server::content_public::vote_on_page`) does its own
    // manual license/publish check plus a per-(page, address) rate limit
    // (`attome_cache::rate_limit`), so bypassing authn here reveals nothing
    // and is not an open write with no cost to abuse.
    "/api/v1/content/vote",
    // K5-T3: the headless delivery API serves a published page to anyone,
    // with the same identical 404 as `/content/view`; space and path are
    // query parameters so this stays one exact entry.
    "/api/v1/content/delivery",
    // E12-T1: the same published page as server-rendered HTML, with the
    // same checks and the same identical 404 as `/content/delivery`.
    "/api/v1/content/html",
    // H8-T1: the public status page and its email subscription (a signed
    // link, then a button, confirms or stops it).
    "/api/v1/status",
    "/api/v1/status/subscribe",
    "/api/v1/status/confirm",
    "/api/v1/status/unsubscribe",
    // G14-T2: a survey link's page and its JSON twin; the signed link is
    // the credential, answers one response once, and every miss is the
    // same 404 (or the same "no longer valid" page).
    "/api/v1/surveys/form",
    "/api/v1/surveys/respond",
    // E12-T2: a site's page by host, its theme stylesheet and its blog's
    // RSS feed: published public content only, the same identical 404.
    "/api/v1/content/site",
    "/api/v1/content/theme.css",
    "/api/v1/content/rss",
    // E13-T8: a site's sitemap and robots.txt, served to crawlers at
    // /sitemap.xml and /robots.txt by the edge: published, public facts only.
    "/api/v1/content/sitemap",
    "/api/v1/content/robots",
    // K5-T2: a signed preview link opens one page's draft for anyone who
    // holds it; the handler checks the signature and expiry and answers the
    // same 404 for every miss.
    "/api/v1/content/preview",
    // P8-T1: an embedded dashboard's page data. The signed, short-lived
    // viewer token in the body is the credential; the handler checks it and
    // that the embed is live, and reads as the embed's creator.
    "/api/v1/embed/dashboard/data",
    // Work Intake self-service portal (M70, D-423): public offering
    // browsing and request-status-by-token lookup. Its handlers
    // (`xrm_server::service_public`) do their own manual license check and
    // return a uniform response (empty list / identical 404) whether the
    // deployment isn't licensed, the token is malformed, unknown, or wrong
    // — the same discipline `/api/v1/content/view` above already documents.
    "/api/v1/service-portal/offerings",
    "/api/v1/service-portal/status",
    // Consent Management (M24, D-428): public, anonymous consent-capture
    // entry point for a customer's own web forms. Its handler
    // (`xrm_compliance::consent_admin::capture_consent`) validates its own
    // input and writes an append-only `xrm_audit_consent` row — no customer data
    // is read back, so there is nothing here for an anonymous caller to
    // enumerate (unlike `/api/v1/content/view`'s "identical 404" concern).
    "/api/v1/consents/capture",
    // E26-T1: the preference page; its signed link is the authority.
    "/api/v1/consents/preferences",
    // E27-T3: the double opt-in confirmation; its emailed token is the authority.
    "/api/v1/consents/confirm",
    // Omnichannel web chat widget (M53 Phase 1, D-474): public, anonymous
    // message-send and reply-poll routes. Same "own manual license check,
    // uniform response regardless of the reason for a miss" discipline as
    // `/api/v1/content/view` above; its handler (`server::omnichannel`) is
    // additionally rate-limited per caller IP and per resumed session
    // (`attome_cache::rate_limit`), the same defense `/api/v1/content/vote`
    // already takes for its own anonymous write.
    "/api/v1/omnichannel/webchat/message",
    "/api/v1/omnichannel/webchat/poll",
    // J3-T1: the same session token, as a live stream.
    "/api/v1/omnichannel/webchat/stream",
    // J9-T2: the customer's side of co-browse; its code or token is the
    // authority. The agent's side (`/api/v1/cobrowse/sessions...`) is not
    // bypassed.
    "/api/v1/cobrowse/join",
    "/api/v1/cobrowse/visitor/messages",
    "/api/v1/cobrowse/visitor/end",
];

/// M59 Phase 1 (`xrm-integration`, D-425) — the inbound connector webhook,
/// `/api/v1/integrations/{system}/webhook`, needs a dynamic `{system}`
/// segment (a UUID path param), same reason the OIDC prefix below is a
/// subtree bypass rather than an exact entry. Its handler
/// (`xrm_integration::webhook::handle_webhook`) performs its own per-system
/// HMAC signature verification against the target system's credential —
/// nothing else is mounted under this prefix today (verified by
/// `IntegrationModel::routes()`, `xrm-integration/src/model.rs`).
///
/// C-25: this used to be a blanket `starts_with` subtree prefix in
/// `BYPASS_SUBTREE_PREFIXES`, same shape as the OIDC entry — but
/// unlike it, this prefix has no fixed suffix (`/login`, `/callback`): ANY path under `/api/v1/integrations/{system}/` bypassed authn,
/// not just `/webhook`. That made the "never let a bypass entry prefix a
/// protected route" invariant (guidelines §3) hold only by the *current*
/// absence of a sibling route, not by construction — a future admin/config
/// surface mounted at `/api/v1/integrations/{system}/config` would have been
/// silently swept into the public bypass the moment someone added it, with
/// no test able to catch the regression because the blanket prefix would
/// already match it. This function is the "segment-shape match"
/// replacement: exactly one dynamic segment, then the literal `webhook`, and
/// nothing after — so it holds by construction instead, and
/// `integrations_sibling_route_is_not_swept_into_bypass` pins the regression
/// this shape exists to prevent.
fn is_integrations_webhook_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/integrations/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let system = segments.next().unwrap_or("");
    let is_webhook = segments.next() == Some("webhook");
    let no_trailing_segment = segments.next().is_none();
    !system.is_empty() && is_webhook && no_trailing_segment
}

/// M14-T1: a builder-defined inbound hook, `/api/v1/hooks/{name}`: exactly
/// one non-empty segment after the prefix, nothing after it, so no route
/// mounted under a hook's name later is swept into the bypass. The handler
/// (`attome_api::inbound_hooks::call_hook`) checks the hook's own
/// credential, address and replay rules before anything runs.
fn is_inbound_hook_path(path: &str) -> bool {
    path.strip_prefix("/api/v1/hooks/")
        .is_some_and(|name| !name.is_empty() && !name.contains('/'))
}

/// Z8-T5: a sending provider's event webhook, exactly
/// `/api/v1/email/webhooks/ses` or `/api/v1/email/webhooks/sendgrid`. The
/// handler (`attome_api::email_webhooks::receive`) verifies the provider's
/// signature (SNS certificate, SendGrid ECDSA key) before anything is read.
fn is_email_feedback_path(path: &str) -> bool {
    // The `{provider}` template is how the OpenAPI document names the
    // route; it is marked public through this same check.
    matches!(
        path,
        "/api/v1/email/webhooks/ses"
            | "/api/v1/email/webhooks/sendgrid"
            | "/api/v1/email/webhooks/{provider}"
    )
}

/// F5-T7: a payment gateway's webhook,
/// `/api/v1/billing/gateways/{system}/webhook`: the same segment-shape match
/// as [`is_integrations_webhook_path`] (one `{system}` segment, the literal
/// `webhook`, nothing after), so no other billing route under a gateway's
/// segment can ever be swept into the bypass. The handler
/// (`attome_billing::gateway::webhook::post_webhook`) verifies the call with
/// the gateway's own webhook secret.
fn is_billing_gateway_webhook_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/billing/gateways/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let system = segments.next().unwrap_or("");
    let is_webhook = segments.next() == Some("webhook");
    let no_trailing_segment = segments.next().is_none();
    !system.is_empty() && is_webhook && no_trailing_segment
}

/// F5-T8: the payment page's two calls, `/api/v1/pay/{token}` and
/// `/api/v1/pay/{token}/checkout`: one token segment, then nothing or the
/// literal `checkout`, nothing after. The handlers
/// (`attome_billing::payment::link`) verify the link's secret and answer the
/// same 404 for every miss.
fn is_payment_link_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/pay/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let token = segments.next().unwrap_or("");
    let tail = segments.next();
    let no_trailing_segment = segments.next().is_none();
    !token.is_empty() && matches!(tail, None | Some("checkout")) && no_trailing_segment
}

/// G2-T1: an anonymous request on a public service offering,
/// `/api/v1/service-portal/offerings/{id}/requests`: one id segment, the
/// literal `requests`, nothing after. The handler
/// (`attome_api::service_public::submit_request`) checks the offering takes
/// anonymous requests, rate-limits and asks for the challenge.
/// D16-T1: `/api/v1/track/open/{token}` and `/api/v1/track/click/{token}`,
/// one segment each, nothing deeper.
fn is_email_tracking_path(path: &str) -> bool {
    ["/api/v1/track/open/", "/api/v1/track/click/"]
        .iter()
        .any(|prefix| {
            path.strip_prefix(prefix)
                .is_some_and(|token| !token.is_empty() && !token.contains('/'))
        })
}

/// J4-T1: `/api/v1/sms/receipts/{token}`, one segment, nothing deeper.
fn is_sms_receipt_path(path: &str) -> bool {
    [
        "/api/v1/sms/receipts/",
        "/api/v1/sms/inbound/",
        // J8-T1: Meta's subscription check and signed events.
        "/api/v1/social/meta/",
        // J5-T2: WhatsApp's subscription check and signed events.
        "/api/v1/whatsapp/",
        // D9-T3: a quote's guest link; the signed token is the authority.
        "/api/v1/quote-acceptance/",
        // K4-T1: a signer's link; the signed token (and the emailed code,
        // to sign) is the authority.
        "/api/v1/esign/sign/",
        // W1-T8: a counterparty's contract review link; the signed token
        // names one open round of one contract. One segment only, so
        // nothing under /api/v1/contract/contracts matches.
        "/api/v1/contract/review/",
    ]
    .iter()
    .any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|token| !token.is_empty() && !token.contains('/'))
    })
}

/// J6-T1: the voice providers' callbacks: `/api/v1/voice/twiml/{token}`,
/// `/api/v1/voice/events/{token}`, `/api/v1/voice/twilio/{key}/inbound` and
/// `/api/v1/voice/pbx/{key}/events`, nothing else (not `/api/v1/voice/calls`).
fn is_voice_callback_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/voice/") else {
        return false;
    };
    match rest.split('/').collect::<Vec<_>>().as_slice() {
        ["twiml" | "events", token] => !token.is_empty(),
        ["twilio", key, "inbound" | "client"] | ["pbx", key, "events"] => !key.is_empty(),
        _ => false,
    }
}

/// D20-T2: `/api/v1/booking/{slug}` and the manage link's
/// `/api/v1/booking/manage/{token}[/times|/cancel|/reschedule]`, nothing else.
fn is_booking_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/booking/") else {
        return false;
    };
    match rest.split('/').collect::<Vec<_>>().as_slice() {
        [slug] => !slug.is_empty(),
        ["manage", token] | ["manage", token, "times" | "cancel" | "reschedule"] => {
            !token.is_empty()
        }
        _ => false,
    }
}

fn is_service_intake_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/service-portal/offerings/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let id = segments.next().unwrap_or("");
    let is_requests = segments.next() == Some("requests");
    let no_trailing_segment = segments.next().is_none();
    !id.is_empty() && is_requests && no_trailing_segment
}

/// E3-T1: a campaign email's unsubscribe page and its one-click POST,
/// `/api/v1/marketing/unsubscribe/{token}`: one non-empty segment, nothing
/// after. The handler (`attome_marketing::email_campaign`) looks the
/// random token up and answers the same page for an unknown one.
fn is_marketing_unsubscribe_path(path: &str) -> bool {
    path.strip_prefix("/api/v1/marketing/unsubscribe/")
        .is_some_and(|token| !token.is_empty() && !token.contains('/'))
}

/// E4-T1: an A/B-tested campaign email's open pixel and tracked links,
/// `/api/v1/marketing/o/{token}` (one segment) and
/// `/api/v1/marketing/c/{token}/{n}` (two), nothing after. The handlers
/// (`attome_marketing::email_ab`) take the random recipient token as the
/// key and redirect only to the email's own link at that position.
fn is_marketing_ab_tracking_path(path: &str) -> bool {
    if let Some(token) = path.strip_prefix("/api/v1/marketing/o/") {
        return !token.is_empty() && !token.contains('/');
    }
    let Some(rest) = path.strip_prefix("/api/v1/marketing/c/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let token = segments.next().unwrap_or("");
    let n = segments.next().unwrap_or("");
    !token.is_empty() && !n.is_empty() && segments.next().is_none()
}

/// E10-T1: a marketing form submission,
/// `/api/v1/marketing/forms/{id}/submit`: one id segment, the literal
/// `submit`, nothing after. The handler
/// (`attome_marketing::forms::post_submit`) checks the form is published,
/// rate-limits and asks for the challenge.
fn is_marketing_form_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/v1/marketing/forms/") else {
        return false;
    };
    let mut segments = rest.split('/');
    let id = segments.next().unwrap_or("");
    let is_submit = segments.next() == Some("submit");
    let no_trailing_segment = segments.next().is_none();
    !id.is_empty() && is_submit && no_trailing_segment
}

/// The only public route families with intentionally dynamic child segments.
/// Every entry ends in `/`, so `starts_with` cannot match a sibling such as
/// `/api/v1/auth/oidc-admin`. (The integrations webhook USED to be a third
/// entry here too — see [`is_integrations_webhook_path`]'s doc comment for
/// why it is a segment-shape match instead, not a member of this list.)
///
/// `/api/v1/auth/identity-link-callback/` (P-federation-linking-policy
/// §4.3(a)) is deliberately a SEPARATE literal prefix from
/// `/api/v1/auth/identity-link/` — the latter holds the *start* routes for
/// self-service federated-identity linking, which MUST stay protected
/// (require a live session); only the *callback* half is public, because a
/// `SameSite=Strict` session cookie (`attome_auth::cookie::build`) never
/// survives the cross-site redirect back from the IdP, so the callback
/// can't ride `Extension<SessionClaims>` at all. Sharing one prefix between
/// start and callback would silently bypass the start route too — the exact
/// mistake this comment (and `identity_link_prefix_never_bypasses_the_
/// protected_start_route` below) exists to prevent.
///
/// `/api/v1/auth/step-up-callback/` (attome-auth hardening 2.1c, D-510 rule 5)
/// follows the same split for federated step-up: the start routes under
/// `/api/v1/auth/step-up/` stay protected, and only the IdP callback is
/// public. The callback binds to the starting browser and to server-side
/// single-use state, never to the absent session cookie.
pub const BYPASS_SUBTREE_PREFIXES: &[&str] = &[
    "/api/v1/auth/oidc/",
    "/api/v1/auth/identity-link-callback/",
    "/api/v1/auth/step-up-callback/",
    // K1-T1: a file share link is opened by someone outside the deployment;
    // the secret token in the path is the credential.
    "/api/v1/shared-files/",
    // Q3-T1: an identity provider's SCIM calls carry no session; the SCIM
    // bearer token (`attome_security::scim`) is the credential, checked with
    // its address allow-list before anything is read. Only SCIM routes live
    // under this prefix.
    "/scim/v2/",
];

pub fn is_bypass(path: &str) -> bool {
    EXACT_BYPASS_PATHS.contains(&path)
        || BYPASS_SUBTREE_PREFIXES
            .iter()
            .any(|prefix| path.starts_with(prefix))
        || is_integrations_webhook_path(path)
        || is_inbound_hook_path(path)
        || is_email_feedback_path(path)
        || is_billing_gateway_webhook_path(path)
        || is_payment_link_path(path)
        || is_service_intake_path(path)
        || is_marketing_form_path(path)
        || is_marketing_unsubscribe_path(path)
        || is_marketing_ab_tracking_path(path)
        || is_email_tracking_path(path)
        || is_sms_receipt_path(path)
        || is_booking_path(path)
        || is_voice_callback_path(path)
}

/// Paths that skip authn/authz (they are in `EXACT_BYPASS_PATHS` above) but
/// must STILL pass the CSRF check (`middleware::csrf::csrf_protect`).
///
/// `csrf_protect`'s early-out used to be a bare `is_bypass(path)`, justified
/// as "pre-auth by definition — no session exists yet for a cross-site
/// request to ride along with". That reasoning holds for `/login`,
/// `/register`, `/reset-confirm`, the MFA login-time family, `/health*`, and
/// the OIDC subtree — none of them act on a live session cookie. It is
/// simply false for `/logout`, which by definition requires one: the whole
/// point of the route is to destroy the session the browser is carrying. A
/// bare `is_bypass` therefore let any attacker-controlled page force-log-out
/// an authenticated user with a cross-site `POST /api/v1/auth/logout`
/// (`crates/server/src/auth/mod.rs` mounts it as `post(session::logout)`).
///
/// Logout stays in `EXACT_BYPASS_PATHS` deliberately — it must remain
/// callable with an already-expired/absent cookie without a 401, which is
/// what the authn bypass buys. Only the CSRF exemption is withdrawn. A
/// legitimate logout from the SPA sends `Sec-Fetch-Site: same-origin` (and
/// an allow-listed `Origin`), so it passes `should_reject` unchanged; a
/// cross-site one no longer does. A logout request carrying no session
/// cookie at all still short-circuits in `csrf_protect` before any header
/// parsing, so the "cookie already gone" case is unaffected.
///
/// `/api/v1/auth/refresh` (D-305) is here for the same reason and one more.
/// Like logout it acts on a live browser credential — `session::refresh_session`
/// redeems the refresh cookie — so the "pre-auth by definition" argument is
/// false for it too. What makes it worse than logout is rotation: D-129's
/// `refresh::redeem` rotates on every use and revokes the whole family on
/// reuse detection, so a cross-site forced refresh does not merely log the
/// victim out, it burns the token their real tab is still holding and can trip
/// reuse detection when that tab later redeems the token it already has.
///
/// Withdrawing this exemption only matters because `csrf_protect` also counts
/// the refresh cookie as a credential — the session cookie's `Max-Age` is the
/// access token's own lifetime, so by the time the SPA calls `/refresh` it has
/// usually expired out of the jar and a session-cookie-only check would find
/// nothing to protect. See `middleware::csrf`'s `carries_cookie_credential`.
pub const CSRF_ENFORCED_BYPASS_PATHS: &[&str] = &["/api/v1/auth/logout", "/api/v1/auth/refresh"];

/// True when `path` skips authn/authz AND is exempt from the CSRF check.
/// This — not `is_bypass` — is what `csrf_protect` must branch on.
pub(crate) fn is_csrf_exempt(path: &str) -> bool {
    is_bypass(path) && !CSRF_ENFORCED_BYPASS_PATHS.contains(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn campaign_tracking_paths_are_public_in_their_exact_shape() {
        assert!(is_bypass("/api/v1/marketing/o/0123abcd"));
        assert!(is_bypass("/api/v1/marketing/o/{token}"));
        assert!(is_bypass("/api/v1/marketing/c/0123abcd/3"));
        assert!(is_bypass("/api/v1/marketing/c/{token}/{n}"));
        assert!(!is_bypass("/api/v1/marketing/o/"));
        assert!(!is_bypass("/api/v1/marketing/o/a/b"));
        assert!(!is_bypass("/api/v1/marketing/c/0123abcd"));
        assert!(!is_bypass("/api/v1/marketing/c/a/1/x"));
    }

    #[test]
    fn only_one_segment_marketing_unsubscribe_paths_are_public() {
        assert!(is_bypass("/api/v1/marketing/unsubscribe/0123abcd"));
        assert!(is_bypass("/api/v1/marketing/unsubscribe/{token}"));
        assert!(!is_bypass("/api/v1/marketing/unsubscribe/"));
        assert!(!is_bypass("/api/v1/marketing/unsubscribe/a/b"));
        assert!(!is_bypass("/api/v1/marketing/lists/x/email/send"));
    }

    #[test]
    fn exact_bypass_paths_match() {
        assert!(is_bypass("/api/v1/auth/login"));
        assert!(is_bypass("/health"));
        assert!(is_bypass("/health/ready"));
        assert!(is_bypass("/health/startup"));
        assert!(is_bypass("/version"));
        // U9-T2: the dependency report is for administrators.
        assert!(!is_bypass("/health/dependencies"));
    }

    #[test]
    fn only_the_form_submit_shape_is_public() {
        assert!(is_bypass(
            "/api/v1/marketing/forms/0192a3b4-0000-7000-8000-000000000001/submit"
        ));
        assert!(!is_bypass("/api/v1/marketing/forms/x/submit/more"));
        assert!(!is_bypass("/api/v1/marketing/forms/x"));
        assert!(!is_bypass("/api/v1/marketing/forms//submit"));
        assert!(!is_bypass("/api/v1/marketing/lists/x/members"));
    }

    #[test]
    fn a_protected_path_does_not_match() {
        assert!(!is_bypass("/api/v1/admin/security/grants"));
        assert!(!is_bypass("/api/v1/api_key"));
    }

    #[test]
    fn content_view_is_bypassed_but_its_admin_surface_is_not() {
        assert!(is_bypass("/api/v1/content/view"));
        assert!(is_bypass("/api/v1/content/delivery"));
        assert!(is_bypass("/api/v1/content/preview"));
        assert!(!is_bypass("/api/v1/content/internal"));
        assert!(!is_bypass("/api/v1/content/delivery/x"));
        assert!(is_csrf_exempt("/api/v1/content/view"));
        // Regression guard: the public view route must never accidentally
        // sweep the admin CRUD surface (a distinct, non-prefix path) into
        // bypass with it.
        assert!(!is_bypass("/api/v1/admin/content/pages"));
    }

    #[test]
    fn the_public_status_is_bypassed_but_the_signed_in_status_is_not() {
        assert!(is_bypass("/api/v1/public/status"));
        assert!(!is_bypass("/api/v1/public/status/x"));
        assert!(is_bypass("/api/v1/public/status/subscribe"));
        assert!(is_csrf_exempt("/api/v1/public/status/subscribe"));
        assert!(is_bypass("/api/v1/public/status/feed.rss"));
        assert!(!is_bypass("/api/v1/ops/status-subscribers"));
        assert!(!is_bypass("/api/v1/ops/status"));
        assert!(!is_bypass("/api/v1/ops/status/banner"));
    }

    #[test]
    fn service_portal_routes_are_bypassed_but_the_catalog_admin_surface_is_not() {
        assert!(is_bypass("/api/v1/service-portal/offerings"));
        assert!(is_bypass("/api/v1/service-portal/status"));
        // G2-T1: one offering's anonymous requests, and nothing beside it.
        let intake =
            "/api/v1/service-portal/offerings/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/requests";
        assert!(is_bypass(intake));
        assert!(is_csrf_exempt(intake));
        assert!(!is_bypass(&format!("{intake}/x")));
        assert!(!is_bypass(
            "/api/v1/service-portal/offerings/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b"
        ));
        assert!(!is_bypass("/api/v1/service-portal/offerings//requests"));
        assert!(is_csrf_exempt("/api/v1/service-portal/offerings"));
        assert!(is_csrf_exempt("/api/v1/service-portal/status"));
        // Regression guard: the public portal routes must never accidentally
        // sweep the authenticated catalog/create-work-request surface into
        // bypass with them.
        assert!(!is_bypass("/api/v1/service-offering/active"));
        assert!(!is_bypass(
            "/api/v1/service-offering/00000000-0000-0000-0000-000000000000/create-work-request"
        ));
    }

    #[test]
    fn webchat_routes_are_bypassed_and_csrf_exempt() {
        assert!(is_bypass("/api/v1/omnichannel/webchat/message"));
        assert!(is_bypass("/api/v1/omnichannel/webchat/poll"));
        assert!(is_csrf_exempt("/api/v1/omnichannel/webchat/message"));
        assert!(is_csrf_exempt("/api/v1/omnichannel/webchat/poll"));
        assert!(is_bypass("/api/v1/omnichannel/webchat/stream"));
        assert!(is_bypass("/api/v1/cobrowse/join"));
        assert!(is_bypass("/api/v1/cobrowse/visitor/messages"));
        assert!(!is_bypass("/api/v1/cobrowse/sessions"));
        // Regression guard: no other omnichannel surface (a future admin/
        // metrics route) may ever be swept into bypass by a prefix match with
        // these two exact entries.
        assert!(!is_bypass("/api/v1/admin/omnichannel/metrics"));
        assert!(!is_bypass("/api/v1/omnichannel/webchat/message/anything"));
    }

    #[test]
    fn consent_capture_is_bypassed_but_the_withdraw_and_generic_entity_surface_are_not() {
        assert!(is_bypass("/api/v1/consents/capture"));
        assert!(is_csrf_exempt("/api/v1/consents/capture"));
        assert!(is_bypass("/api/v1/consents/preferences"));
        assert!(is_bypass("/api/v1/consents/confirm"));
        assert!(is_bypass("/api/v1/track/open/abc.gif"));
        assert!(is_bypass("/api/v1/track/click/abc"));
        assert!(!is_bypass("/api/v1/track/click/abc/more"));
        assert!(!is_bypass("/api/v1/track/click/"));
        assert!(is_bypass("/api/v1/sms/receipts/abc.def"));
        assert!(!is_bypass("/api/v1/sms/receipts/abc/more"));
        assert!(!is_bypass("/api/v1/sms/receipts/"));
        assert!(is_bypass("/api/v1/sms/inbound/key-1234567890abcdef"));
        assert!(!is_bypass("/api/v1/sms/inbound/a/b"));
        assert!(is_bypass("/api/v1/social/meta/key-1234567890abcdef"));
        assert!(!is_bypass("/api/v1/social/meta/a/b"));
        assert!(is_bypass("/api/v1/whatsapp/key-1234567890abcdef"));
        assert!(!is_bypass("/api/v1/whatsapp/a/b"));
        assert!(!is_bypass("/api/v1/social/replies"));
        assert!(is_bypass("/api/v1/quote-acceptance/abc.def"));
        assert!(!is_bypass("/api/v1/quote-acceptance/abc/def"));
        assert!(is_bypass("/api/v1/esign/sign/abc.def"));
        assert!(!is_bypass("/api/v1/esign/sign/abc/def"));
        assert!(!is_bypass("/api/v1/esign/envelopes"));
        assert!(is_bypass("/api/v1/contract/review/abc.def"));
        assert!(!is_bypass("/api/v1/contract/review/abc/def"));
        assert!(!is_bypass("/api/v1/contract/review/"));
        assert!(!is_bypass(
            "/api/v1/contract/contracts/0198f3a2-1111-7222-8333-444455556666/share-for-review"
        ));
        assert!(!is_bypass(
            "/api/v1/sales/quotes/0198f3a2-1111-7222-8333-444455556666/guest-link"
        ));
        assert!(is_bypass("/api/v1/voice/twiml/abc.def"));
        assert!(is_bypass("/api/v1/voice/events/abc.def"));
        assert!(is_bypass(
            "/api/v1/voice/twilio/key-1234567890abcdef/inbound"
        ));
        assert!(is_bypass("/api/v1/voice/pbx/key-1234567890abcdef/events"));
        assert!(!is_bypass("/api/v1/voice/calls"));
        assert!(is_bypass(
            "/api/v1/voice/twilio/key-1234567890abcdef/client"
        ));
        assert!(!is_bypass("/api/v1/voice/softphone"));
        assert!(!is_bypass("/api/v1/voice/lookup"));
        assert!(!is_bypass("/api/v1/voice/events/a/b"));
        assert!(is_bypass("/api/v1/booking/intro-call"));
        assert!(is_bypass("/api/v1/booking/manage/abc.def"));
        assert!(is_bypass("/api/v1/booking/manage/abc.def/times"));
        assert!(is_bypass("/api/v1/booking/manage/abc.def/cancel"));
        assert!(is_bypass("/api/v1/booking/manage/abc.def/reschedule"));
        assert!(!is_bypass("/api/v1/booking/manage/abc.def/delete"));
        assert!(!is_bypass("/api/v1/booking/"));
        assert!(!is_bypass("/api/v1/booking/intro/extra"));
        assert!(!is_bypass("/api/v1/consents/preference-links"));
        // Regression guard: the public capture route must never accidentally
        // sweep the authenticated withdraw endpoint or the generic
        // /api/v1/xrm_audit_consent entity CRUD route into bypass with it.
        assert!(!is_bypass("/api/v1/consents/withdraw"));
        assert!(!is_bypass("/api/v1/xrm_audit_consent"));
    }

    #[test]
    fn public_config_routes_are_explicit() {
        assert!(is_bypass("/api/v1/auth/register/config"));
        assert!(is_bypass("/api/v1/auth/google/config"));
    }

    #[test]
    fn oidc_login_and_callback_subpaths_match_the_provider_agnostic_prefix() {
        assert!(is_bypass("/api/v1/auth/oidc/entra/login"));
        assert!(is_bypass("/api/v1/auth/oidc/entra/callback"));
        // Q1-T10: the provider's server-to-server POST needs no new entry.
        assert!(is_bypass("/api/v1/auth/oidc/entra/backchannel-logout"));
        assert!(is_csrf_exempt("/api/v1/auth/oidc/entra/backchannel-logout"));
    }

    #[test]
    fn exact_paths_never_bypass_lookalike_or_child_routes() {
        assert!(!is_bypass("/api/v1/auth/login-admin"));
        assert!(!is_bypass("/api/v1/auth/login/anything"));
        assert!(!is_bypass("/api/v1/auth/register-admin"));
        assert!(!is_bypass("/api/v1/auth/mfa/verify-admin"));
        assert!(!is_bypass("/health/anything"));
        assert!(!is_bypass("/health/dependencies/anything"));
        assert!(!is_bypass("/version/anything"));
    }

    #[test]
    fn subtree_prefixes_require_the_slash_boundary() {
        assert!(!is_bypass("/api/v1/auth/oidc-admin"));
    }

    #[test]
    fn mfa_login_time_paths_are_bypassed() {
        assert!(is_bypass("/api/v1/auth/mfa/verify"));
        assert!(is_bypass("/api/v1/auth/mfa/postpone"));
        assert!(is_bypass("/api/v1/auth/mfa/code/send"));
        assert!(is_bypass("/api/v1/auth/mfa/code/verify"));
        assert!(is_bypass("/api/v1/auth/mfa/verify-recovery"));
        assert!(is_bypass("/api/v1/auth/mfa/pending-enroll"));
        assert!(is_bypass("/api/v1/auth/mfa/pending-confirm"));
    }

    #[test]
    fn passkey_sign_in_paths_are_bypassed_and_management_is_not() {
        // Q6-T1: the sign-in ceremonies are public; the caller's own
        // passkeys and the passkey step-up need a session.
        assert!(is_bypass("/api/v1/auth/passkey/start"));
        assert!(is_bypass("/api/v1/auth/passkey/verify"));
        assert!(is_bypass("/api/v1/auth/mfa/passkey/start"));
        assert!(is_bypass("/api/v1/auth/mfa/passkey/verify"));
        assert!(!is_bypass("/api/v1/auth/passkeys"));
        assert!(!is_bypass("/api/v1/auth/passkeys/register/start"));
        assert!(!is_bypass("/api/v1/auth/passkey/verify/extra"));
        assert!(!is_bypass("/api/v1/auth/step-up/passkey_manage/passkey"));
    }

    #[test]
    fn the_directory_sign_in_is_bypassed_exactly() {
        // Q4-T1.
        assert!(is_bypass("/api/v1/auth/ldap/login"));
        assert!(!is_bypass("/api/v1/auth/ldap"));
        assert!(!is_bypass("/api/v1/auth/ldap/login/extra"));
    }

    #[test]
    fn mfa_self_service_paths_are_not_bypassed() {
        // Regression guard for D-069's protected MFA self-service family.
        assert!(!is_bypass("/api/v1/auth/mfa/enroll"));
        assert!(!is_bypass("/api/v1/auth/mfa/confirm"));
        assert!(!is_bypass("/api/v1/auth/mfa/disable"));
        assert!(!is_bypass("/api/v1/auth/mfa/recovery-codes/regenerate"));
    }

    #[test]
    fn removed_saml_routes_are_not_bypassed() {
        // SAML was removed (OIDC is the sole federation protocol); its old
        // public paths must not linger in the bypass list.
        assert!(!is_bypass("/api/v1/auth/saml/okta/login"));
        assert!(!is_bypass("/api/v1/auth/saml/okta/acs"));
    }

    #[test]
    fn integration_webhook_subpaths_are_bypassed() {
        assert!(is_bypass(
            "/api/v1/integrations/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/webhook"
        ));
        assert!(is_csrf_exempt(
            "/api/v1/integrations/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/webhook"
        ));
    }

    #[test]
    fn integration_webhook_prefix_requires_the_slash_boundary() {
        assert!(!is_bypass("/api/v1/integrations-admin"));
    }

    #[test]
    fn only_the_two_email_feedback_webhooks_are_public() {
        assert!(is_bypass("/api/v1/email/webhooks/ses"));
        assert!(is_bypass("/api/v1/email/webhooks/sendgrid"));
        assert!(!is_bypass("/api/v1/email/webhooks/other"));
        assert!(!is_bypass("/api/v1/email/webhooks/ses/admin"));
    }

    #[test]
    fn only_the_inbound_hook_shape_is_public() {
        assert!(is_bypass("/api/v1/hooks/shop-orders"));
        assert!(!is_bypass("/api/v1/hooks/"));
        assert!(!is_bypass("/api/v1/hooks/shop-orders/admin"));
        assert!(!is_bypass("/api/v1/admin/inbound-hooks"));
    }

    #[test]
    fn integrations_sibling_route_is_not_swept_into_bypass() {
        // Regression guard for the "segment-shape match" fix (C-25): the old
        // implementation was a blanket `starts_with("/api/v1/integrations/")`
        // subtree prefix, so ANY path under one system's segment — not just
        // `/webhook` — bypassed authn. A hypothetical sibling admin/config
        // surface at the same `{system}` segment must stay protected.
        assert!(!is_bypass(
            "/api/v1/integrations/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/config"
        ));
        assert!(!is_bypass(
            "/api/v1/integrations/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b"
        ));
        // No trailing segment after `webhook` either.
        assert!(!is_bypass(
            "/api/v1/integrations/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/webhook/extra"
        ));
        // The bare prefix, and an empty `{system}` segment, must not match.
        assert!(!is_bypass("/api/v1/integrations/"));
        assert!(!is_bypass("/api/v1/integrations//webhook"));
    }

    #[test]
    fn billing_webhook_path_exact() {
        let path = "/api/v1/billing/gateways/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/webhook";
        assert!(is_bypass(path));
        assert!(is_csrf_exempt(path));
    }

    #[test]
    fn billing_webhook_path_rejects_deeper() {
        // Only the webhook: never a sibling, a deeper path, the bare prefix
        // or an empty system segment.
        assert!(!is_bypass(
            "/api/v1/billing/gateways/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/webhook/extra"
        ));
        assert!(!is_bypass(
            "/api/v1/billing/gateways/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b/config"
        ));
        assert!(!is_bypass(
            "/api/v1/billing/gateways/8f14e45f-ceea-4d5b-8f5e-4c4b4c4b4c4b"
        ));
        assert!(!is_bypass("/api/v1/billing/gateways/"));
        assert!(!is_bypass("/api/v1/billing/gateways//webhook"));
        assert!(!is_bypass("/api/v1/billing/payments"));
    }

    #[test]
    fn payment_link_paths_exact() {
        let token = "0192f0a1-7c4b-7a39-9a51-6f2b8c3d4e5f.secret";
        assert!(is_bypass(&format!("/api/v1/pay/{token}")));
        assert!(is_bypass(&format!("/api/v1/pay/{token}/checkout")));
        assert!(is_csrf_exempt(&format!("/api/v1/pay/{token}/checkout")));
        // Nothing else under a token, nor the bare prefix, nor an empty token,
        // nor the staff route that creates links.
        assert!(!is_bypass(&format!("/api/v1/pay/{token}/refund")));
        assert!(!is_bypass(&format!("/api/v1/pay/{token}/checkout/extra")));
        assert!(!is_bypass("/api/v1/pay/"));
        assert!(!is_bypass("/api/v1/pay//checkout"));
        assert!(!is_bypass("/api/v1/pay"));
        assert!(!is_bypass("/api/v1/billing/payment-links"));
    }

    #[test]
    fn identity_link_callback_subpaths_are_bypassed() {
        assert!(is_bypass("/api/v1/auth/identity-link-callback/oidc/entra"));
    }

    #[test]
    fn identity_link_prefix_never_bypasses_the_protected_start_route() {
        // Regression guard for P-federation-linking-policy §4.3(a): the
        // start route (session-gated) must never be swept into bypass by
        // sharing a prefix with its own public callback.
        assert!(!is_bypass("/api/v1/auth/identity-link/oidc/entra"));
    }

    #[test]
    fn google_identity_link_is_not_bypassed() {
        // Regression guard: Google's single-POST link route has no separate
        // public callback (unlike OIDC), so it must never be swept into
        // bypass by a prefix match against `/api/v1/auth/google`'s own bypass
        // entries above.
        assert!(!is_bypass("/api/v1/auth/identity-link/google"));
    }

    #[test]
    fn step_up_callbacks_are_bypassed_but_no_step_up_start_route_is() {
        // Base-auth hardening 2.1c: only the IdP callbacks are public. Every
        // step-up start and verify route must keep requiring a live session.
        assert!(is_bypass("/api/v1/auth/step-up-callback/oidc/entra"));
        assert!(!is_bypass("/api/v1/auth/step-up/identity_link"));
        assert!(!is_bypass("/api/v1/auth/step-up/identity_link/verify"));
        assert!(!is_bypass("/api/v1/auth/step-up/identity_link/oidc/entra"));
        assert!(!is_bypass("/api/v1/auth/step-up/api_key_create/oidc/entra"));
        assert!(!is_bypass("/api/v1/auth/step-up-callback"));
    }

    // ── CSRF exemption (narrower than the authn bypass) ──────────────────

    #[test]
    fn logout_bypasses_authn_but_is_not_csrf_exempt() {
        // The whole point of this split: logout must stay callable without a
        // valid session (authn bypass) while still being protected against a
        // cross-site forced logout (CSRF enforced).
        assert!(is_bypass("/api/v1/auth/logout"));
        assert!(!is_csrf_exempt("/api/v1/auth/logout"));
    }

    #[test]
    fn refresh_bypasses_authn_but_is_not_csrf_exempt() {
        // D-305. Same split as logout: refresh must stay callable with an
        // expired/absent access token (authn bypass) while a cross-site page
        // must not be able to force a refresh-family rotation. Note this
        // assertion alone does not prove the route is protected — see
        // `csrf::tests::a_refresh_cookie_alone_is_a_credential_...`, without
        // which this entry would be inert for a jar holding only the refresh
        // cookie.
        assert!(is_bypass("/api/v1/auth/refresh"));
        assert!(!is_csrf_exempt("/api/v1/auth/refresh"));
    }

    #[test]
    fn genuinely_pre_auth_paths_remain_csrf_exempt() {
        // These carry no live session cookie for a cross-site request to ride
        // on, so withdrawing their exemption would only break them.
        assert!(is_csrf_exempt("/api/v1/auth/login"));
        assert!(is_csrf_exempt("/api/v1/auth/register"));
        assert!(is_csrf_exempt("/api/v1/auth/reset-confirm"));
        assert!(is_csrf_exempt("/api/v1/auth/mfa/verify"));
        assert!(is_csrf_exempt("/api/v1/auth/oidc/entra/callback"));
        assert!(is_csrf_exempt("/health"));
    }

    #[test]
    fn a_protected_path_is_never_csrf_exempt() {
        // Non-bypassed routes were already CSRF-checked; this guards against a
        // future edit inverting the `is_bypass && !enforced` composition.
        assert!(!is_csrf_exempt("/api/v1/admin/security/grants"));
        assert!(!is_csrf_exempt("/api/v1/api_key"));
    }

    #[test]
    fn every_csrf_enforced_path_is_actually_a_bypass_path() {
        // A typo'd entry here would be silently inert — it would exempt
        // nothing and protect nothing, because `is_csrf_exempt` only ever
        // consults this list for paths that already passed `is_bypass`.
        for path in CSRF_ENFORCED_BYPASS_PATHS {
            assert!(
                is_bypass(path),
                "{path} is listed as CSRF-enforced but is not a bypass path at all — \
                 either it is misspelled or it belongs nowhere in this file"
            );
        }
    }
}
