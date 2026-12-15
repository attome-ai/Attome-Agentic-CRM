//! D24-T12: enrichment end to end with stand-in providers.
//!
//! 1. A lead whose work email is at a known account's domain gets that
//!    account suggested, and a provider run then skips it without a call.
//! 2. A new account is filled by stand-in `registry` and `website` sources
//!    through the L9 runner: fill proposals carrying each source and the
//!    time it was fetched (the provenance), with each provider's calls
//!    counted against its budget.
//! 3. An account with a Latin legal name gets an Arabic suggestion from the
//!    model (a stand-in chat completion server), as a `review` proposal.
//! 4. Contact data is off by default, and switching it on without a record
//!    of processing is refused.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use attome_integration::enrich::{EnrichmentSource, SourcedValue};
use attome_sales::enrichment::privacy::{CONTACT_DATA_SETTING, contact_data_on, provider_allowed};
use attome_testapp::TestApp;
use attome_types::AppError;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

const MODEL: &str = "stand-in-arabic";
const ARABIC: &str = "النخيل للأغذية";

/// A source answering fixed values, counting its calls.
struct StandInSource {
    name: &'static str,
    values: Vec<(&'static str, Value)>,
    calls: Arc<AtomicUsize>,
}

impl EnrichmentSource for StandInSource {
    fn name(&self) -> &str {
        self.name
    }

    fn lookup<'a>(
        &'a self,
        _entity: &'a str,
        _record: &'a Value,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<SourcedValue>, AppError>> + Send + 'a>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let found = self
            .values
            .iter()
            .map(|(field, value)| SourcedValue {
                field: (*field).to_owned(),
                value: value.clone(),
            })
            .collect();
        Box::pin(async move { Ok(found) })
    }
}

/// A loopback chat completion server answering every request with `reply`;
/// its base URL.
async fn stand_in_model(reply: String) -> String {
    let app = axum::Router::new().route(
        // attome-inference's `CHAT_COMPLETIONS_PATH`, under the `/v1` base.
        "/v1/chat/completions",
        axum::routing::post(move |axum::Json(_body): axum::Json<Value>| {
            let reply = reply.clone();
            async move {
                axum::Json(json!({
                    "choices": [{ "message": { "content": reply }, "finish_reason": "stop" }],
                    "usage": { "prompt_tokens": 40, "completion_tokens": 12 }
                }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("stand-in model");
    });
    format!("http://127.0.0.1:{port}/v1")
}

/// A lead as the domain sweep reads it: email, converted account, suggested
/// account, owner, row version.
type LeadRow = (
    Option<String>,
    Option<Uuid>,
    Option<Uuid>,
    Option<Uuid>,
    i64,
);

async fn create(app: &TestApp, entity: &str, body: Value) -> Value {
    let (status, created) = app
        .request(Method::POST, &format!("/api/v1/{entity}"), Some(body))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{entity}: {created}");
    created
}

fn id_of(record: &Value) -> Uuid {
    record["id"].as_str().unwrap().parse().unwrap()
}

/// The pending proposals of one record: (field, source, kind, value,
/// whether its fetch time is set).
async fn proposals(app: &TestApp, record: Uuid) -> Vec<(String, String, String, Value, bool)> {
    sqlx::query_as(
        "SELECT field, source, kind, proposed_value, fetched_at IS NOT NULL \
           FROM enrichment_proposal WHERE record_id = $1 AND status = 'pending' \
          ORDER BY field, source",
    )
    .bind(record)
    .fetch_all(app.db())
    .await
    .unwrap()
}

async fn calls_today(app: &TestApp, provider: &str) -> i32 {
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT calls FROM enrichment_usage \
                           WHERE provider = $1 AND day = CURRENT_DATE), 0)",
    )
    .bind(provider)
    .fetch_one(app.db())
    .await
    .unwrap()
}

// feature: D24
#[test]
fn enrichment_full_flow() {
    attome_testkit::run_shared(async {
        let model_url = stand_in_model(json!([ARABIC]).to_string()).await;
        let Some(app) = TestApp::start_with(|config| {
            config.inference.ai.enabled = true;
            config.inference.ai.fields = true;
            config.inference.ai.chat = true;
            config.inference.generation.base_url = model_url;
            config.inference.generation.model = MODEL.to_owned();
            config.inference.generation.request_timeout_secs = 10;
        })
        .await
        else {
            return;
        };
        app.install_packs(&["crm", "sales", "privacy"]).await;
        let tag = Uuid::now_v7().simple().to_string();
        let domain = format!("nakheel-{}.sa", &tag[20..]);

        // 1. The domain match comes first and spends nothing.
        let known_account = create(
            &app,
            "account",
            json!({ "name": "Nakheel", "email_domain": domain }),
        )
        .await;
        let lead = create(
            &app,
            "lead",
            json!({ "name": "Sara", "email": format!("sara@{domain}") }),
        )
        .await;
        let lead_id = id_of(&lead);
        // The change feed holds the lead's event back while any older
        // transaction on the server is open, which another test process's
        // pack install keeps so for over a minute in CI (49392440159: the
        // suggestion landed just after a 60 s wait). Sweep for a while, not a
        // number of times.
        let mut lead_row = lead.clone();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
        while std::time::Instant::now() < deadline {
            attome_sales::enrichment::domain::sweep_new_leads(&app.state)
                .await
                .expect("sweep");
            let (_, read) = app
                .request(Method::GET, &format!("/api/v1/lead/{lead_id}"), None)
                .await;
            // A record read carries its fields under `data`.
            if !read["data"]["suggested_account_ref"].is_null() {
                lead_row = read;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if lead_row["data"]["suggested_account_ref"] != known_account["id"] {
            // Which of the sweep's quiet refusals it was: the lead row it
            // reads, where the consumer stands against the lead's event, and
            // the match as the lead's owner.
            let row: Option<LeadRow> = sqlx::query_as(
                "SELECT email, converted_account_ref, suggested_account_ref, owner_ref, \
                            row_version FROM lead WHERE id = $1",
            )
            .bind(lead_id)
            .fetch_optional(app.db())
            .await
            .unwrap();
            let feed: (Option<String>, Option<String>, Option<String>) = sqlx::query_as(
                "SELECT (SELECT last_commit_xid::text FROM change_consumer_cursor \
                          WHERE consumer = $1), \
                        (SELECT string_agg(operation || '@' || commit_xid::text, ',') \
                           FROM entity_change_event WHERE record_id = $2), \
                        pg_snapshot_xmin(pg_current_snapshot())::text",
            )
            .bind(attome_sales::enrichment::domain::LEAD_DOMAIN_CONSUMER)
            .bind(lead_id)
            .fetch_one(app.db())
            .await
            .unwrap();
            let matched = match row.as_ref().and_then(|r| r.3) {
                Some(owner) => {
                    let ctx = app.state.base.security.resolve(owner).await.expect("ctx");
                    format!(
                        "{:?}",
                        attome_sales::enrichment::domain::match_account(&app.state, &ctx, &domain)
                            .await
                    )
                }
                None => "no owner".to_owned(),
            };
            panic!(
                "the lead's domain names the account {}: lead {row:?}; cursor, lead events, \
                 xmin {feed:?}; match as owner {matched}; read {lead_row}",
                known_account["id"]
            );
        }
        assert!(
            attome_sales::enrichment::domain::known_before_provider(&app.state, &lead_row["data"])
                .await
        );
        let lead_calls = Arc::new(AtomicUsize::new(0));
        let registry_for_lead = StandInSource {
            name: "registry",
            values: vec![("company", json!("Nakheel"))],
            calls: Arc::clone(&lead_calls),
        };
        let summary = attome_integration::enrich::run(
            app.db(),
            &registry_for_lead,
            "lead",
            &[(lead_id, lead_row["data"].clone())],
            &HashSet::from([lead_id]),
            100,
        )
        .await
        .expect("run on the lead");
        assert_eq!(summary.known, vec![lead_id]);
        assert_eq!(summary.asked, 0);
        assert_eq!(lead_calls.load(Ordering::SeqCst), 0, "no provider call");

        // 2. The free sources fill a new account, with their provenance.
        let ctx = app
            .state
            .base
            .security
            .resolve(app.admin.id)
            .await
            .expect("ctx");
        for provider in ["registry", "website"] {
            provider_allowed(&app.state, &ctx, provider).expect("the free sources are on");
        }
        let fresh = create(
            &app,
            "account",
            json!({ "name": format!("Fresh {tag}"), "website": format!("https://{domain}") }),
        )
        .await;
        let fresh_id = id_of(&fresh);
        let registry_before = calls_today(&app, "registry").await;
        let registry_calls = Arc::new(AtomicUsize::new(0));
        let website_calls = Arc::new(AtomicUsize::new(0));
        let registry = StandInSource {
            name: "registry",
            values: vec![("cr_number", json!(format!("10{}", &tag[24..])))],
            calls: Arc::clone(&registry_calls),
        };
        let website = StandInSource {
            name: "website",
            values: vec![("logo_url", json!(format!("https://{domain}/logo.png")))],
            calls: Arc::clone(&website_calls),
        };
        for source in [&registry, &website] {
            let summary = attome_integration::enrich::run(
                app.db(),
                source,
                "account",
                // A run reads a record's field map, not the API envelope.
                &[(fresh_id, fresh["data"].clone())],
                &HashSet::new(),
                10_000,
            )
            .await
            .expect("run a free source");
            assert_eq!(summary.asked, 1, "{}", source.name);
            assert_eq!(summary.proposals, 1, "{}", source.name);
        }
        assert_eq!(registry_calls.load(Ordering::SeqCst), 1);
        assert_eq!(website_calls.load(Ordering::SeqCst), 1);
        assert!(
            calls_today(&app, "registry").await > registry_before,
            "the call is counted against the budget"
        );
        let found = proposals(&app, fresh_id).await;
        let has = |field: &str, source: &str| {
            found
                .iter()
                .any(|(f, s, k, _, at)| f == field && s == source && k == "fill" && *at)
        };
        assert!(has("cr_number", "registry"), "{found:?}");
        assert!(has("logo_url", "website"), "{found:?}");
        assert_eq!(
            fresh["data"]["cr_number"],
            Value::Null,
            "a proposal, never a write"
        );

        // 3. A Latin legal name gets its Arabic suggestion from the model.
        // The model catalogue is the server boot's to apply, not the test
        // app's; its provider comes first, as there.
        for definition in ["attome-ai-provider", "attome-ai-model-catalog"] {
            attome_api::changeset::boot::apply_platform_definition(&app.state, definition)
                .await
                .unwrap_or_else(|e| panic!("{definition}: {e}"));
        }
        let registry = attome_core::build_registry(app.db())
            .await
            .expect("build the metadata registry");
        app.state.entities.swap(registry);
        sqlx::query(
            "INSERT INTO ai_model (id, name, provider_model_id, approval_status, created_at) \
             VALUES ($1, $2, $2, 'approved', NOW()) ON CONFLICT DO NOTHING",
        )
        .bind(Uuid::now_v7())
        .bind(MODEL)
        .execute(app.db())
        .await
        .expect("approve the stand-in model");
        let latin = create(
            &app,
            "account",
            json!({ "name": format!("Al Nakheel {tag}"), "legal_name_en": "Al Nakheel Foods" }),
        )
        .await;
        let latin_id = id_of(&latin);
        let suggested = attome_ai::actions::sales_enrich::suggest_after_enrichment(
            &app.state,
            app.admin.id,
            &[latin_id],
        )
        .await
        .expect("the suggestion step");
        assert_eq!(
            suggested, 1,
            "one suggestion (0 means the gate refused: licence, AI switch, budget or model)"
        );
        let arabic = proposals(&app, latin_id).await;
        assert!(
            arabic.iter().any(|(f, s, k, v, _)| f == "legal_name_ar"
                && s == "model"
                && k == "review"
                && *v == json!(ARABIC)),
            "{arabic:?}"
        );

        // 4. Contact data stays off until a lawful basis is named.
        assert!(!contact_data_on(&app.state), "off by default");
        let (status, body) = app
            .request(
                Method::PUT,
                &format!("/api/v1/admin/settings/{CONTACT_DATA_SETTING}"),
                Some(json!({ "scope": "deployment", "value": { "enabled": true } })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(!contact_data_on(&app.state));
    });
}
