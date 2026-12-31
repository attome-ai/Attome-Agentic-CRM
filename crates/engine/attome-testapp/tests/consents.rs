//! E27: what a person allows. One rule answers for one person and for many at
//! once; what staff write down, or an import brings, counts for every sender;
//! and nothing is allowed for an erased person, or for one whose data may not
//! be used.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_compliance::consent::{self, ConsentChange};
use attome_core::consent_rules::{self, CHANNELS, allowed_among};
use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use chrono::{DateTime, Duration, Utc};
use serde_json::{Map, Value, json};
use uuid::Uuid;

async fn create(app: &TestApp, entity: &str, body: Value) -> Uuid {
    let (status, created) = app
        .request(Method::POST, &format!("/api/v1/{entity}"), Some(body))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{entity}: {created}");
    created["id"].as_str().unwrap().parse().unwrap()
}

/// A purpose of its own for one test: its id and key.
async fn purpose(app: &TestApp) -> (Uuid, String) {
    let key = format!("news-{}", Uuid::now_v7().simple());
    let id = create(
        app,
        "audit_consent_purpose",
        json!({ "key": key, "lawful_basis": "consent", "description": "The monthly letter" }),
    )
    .await;
    (id, key)
}

async fn contact(app: &TestApp, account: Option<Uuid>) -> (Uuid, String) {
    let email = format!("{}@example.com", Uuid::now_v7().simple());
    let mut body = json!({ "full_name": "Sara Haddad", "email": email });
    if let Some(account) = account {
        body["account_ref"] = json!(account);
    }
    (create(app, "contact", body).await, email)
}

/// What somebody said: the channel, yes or no, and how many days ago.
type Said = (&'static str, bool, i64);

async fn say(app: &TestApp, subject: (&str, Uuid), purpose: &str, words: &[Said]) {
    let mut conn = app.db().acquire().await.unwrap();
    for (channel, grant, days_ago) in words {
        let change = ConsentChange {
            subject_entity: subject.0.into(),
            subject_id: subject.1,
            purpose_key: purpose.into(),
            channel: (*channel).into(),
            grant: *grant,
            source: "test".into(),
            proof: json!({}),
            occurred_at: Utc::now() - Duration::days(*days_ago),
            recorded_by: None,
        };
        consent::record(&mut conn, &change).await.unwrap();
    }
}

async fn allowed(app: &TestApp, contact: Uuid, purpose: &str, channel: &str) -> bool {
    consent_rules::allowed(&app.state, ("contact", contact), purpose, channel)
        .await
        .unwrap()
}

async fn events(app: &TestApp, contact: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM consent_event WHERE subject_id = $1")
        .bind(contact)
        .fetch_one(app.db())
        .await
        .unwrap()
}

struct Case {
    what: &'static str,
    /// What the company said; `None` for somebody of no company.
    company: Option<&'static [Said]>,
    person: &'static [Said],
    allowed: &'static [&'static str],
}

const CASES: &[Case] = &[
    Case {
        what: "nobody asked",
        company: Some(&[]),
        person: &[],
        allowed: &[],
    },
    Case {
        what: "yes to everything",
        company: None,
        person: &[("any", true, 9)],
        allowed: &CHANNELS,
    },
    Case {
        what: "a reply of STOP after a yes to everything",
        company: Some(&[]),
        person: &[("any", true, 9), ("sms", false, 2)],
        allowed: &["email", "whatsapp", "phone", "ads"],
    },
    Case {
        what: "a yes to everything after a reply of STOP",
        company: None,
        person: &[("sms", false, 9), ("any", true, 2)],
        allowed: &CHANNELS,
    },
    Case {
        what: "a no to everything after a yes to email",
        company: None,
        person: &[("email", true, 9), ("any", false, 2)],
        allowed: &[],
    },
    Case {
        what: "yes to email only",
        company: Some(&[]),
        person: &[("email", true, 9)],
        allowed: &["email"],
    },
    Case {
        what: "the company opted out",
        company: Some(&[("any", false, 9)]),
        person: &[("any", true, 2)],
        allowed: &[],
    },
    Case {
        what: "the company wants no calls",
        company: Some(&[("phone", false, 9)]),
        person: &[("any", true, 2)],
        allowed: &["email", "sms", "whatsapp", "ads"],
    },
    Case {
        what: "the company agreed, which does not speak for its people",
        company: Some(&[("any", true, 9)]),
        person: &[],
        allowed: &[],
    },
];

// feature: E27
#[test]
fn many_people_at_once_get_the_answer_each_gets_alone() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let mut people = Vec::new();
        for case in CASES {
            let company = match case.company {
                Some(words) => {
                    let account = create(&app, "account", json!({ "name": case.what })).await;
                    say(&app, ("account", account), &purpose, words).await;
                    Some(account)
                }
                None => None,
            };
            let (person, _) = contact(&app, company).await;
            say(&app, ("contact", person), &purpose, case.person).await;
            for channel in CHANNELS {
                assert_eq!(
                    allowed(&app, person, &purpose, channel).await,
                    case.allowed.contains(&channel),
                    "{}: {channel}",
                    case.what
                );
            }
            people.push(("contact", person));
        }

        let mut conn = app.db().acquire().await.unwrap();
        for channel in CHANNELS {
            let among = allowed_among(&mut conn, &app.state, &people, &purpose, &[channel])
                .await
                .unwrap();
            for (person, case) in people.iter().zip(CASES) {
                assert_eq!(
                    among.contains(person),
                    case.allowed.contains(&channel),
                    "{}, among others: {channel}",
                    case.what
                );
            }
        }
        // For a sender that has not settled on a channel, one is enough.
        let anywhere = allowed_among(&mut conn, &app.state, &people, &purpose, &CHANNELS)
            .await
            .unwrap();
        for (person, case) in people.iter().zip(CASES) {
            assert_eq!(
                anywhere.contains(person),
                !case.allowed.is_empty(),
                "{}, on any channel",
                case.what
            );
        }
        let nobody = allowed_among(&mut conn, &app.state, &[], &purpose, &CHANNELS).await;
        assert!(nobody.unwrap().is_empty());
    });
}

/// What the page of a person shows for one purpose, and its history.
async fn status(app: &TestApp, contact: Uuid, purpose: &str) -> (Map<String, Value>, Value) {
    let path = format!("/api/v1/consents/status?entity=contact&id={contact}");
    let (code, answer) = app.request(Method::GET, &path, None).await;
    assert_eq!(code, StatusCode::OK, "{answer}");
    let channels = answer["purposes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|shown| shown["key"] == purpose)
        .expect("every purpose is shown")["channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|channel| {
            let name = channel["channel"].as_str().unwrap().to_owned();
            (name, channel.clone())
        })
        .collect();
    (channels, answer)
}

fn day(value: &Value) -> i64 {
    let at: DateTime<Utc> = value.as_str().unwrap().parse().unwrap();
    (Utc::now() - at).num_days()
}

// feature: E27
#[test]
fn what_staff_write_down_counts_at_once_from_the_day_it_was_said() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let (person, email) = contact(&app, None).await;
        let (shown, before) = status(&app, person, &purpose).await;
        assert_eq!(shown.len(), CHANNELS.len());
        assert!(shown.values().all(|channel| channel["allowed"].is_null()));
        assert_eq!(before["history"], json!([]));

        let write_down = async |word: &str, more: Value| -> Value {
            let mut body = json!({
                "purpose_key": purpose, "regarding_entity": "contact", "regarding_id": person,
            });
            body.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            let path = format!("/api/v1/consents/{word}");
            let (code, answer) = app.request(Method::POST, &path, Some(body)).await;
            assert_eq!(code, StatusCode::CREATED, "{answer}");
            answer
        };
        let ago = |days: i64| json!(Utc::now() - Duration::days(days));

        let given = write_down("grant", json!({ "occurred_at": ago(10) })).await;
        let kept: (String, String, String, Option<Uuid>) = sqlx::query_as(
            "SELECT subject_reference, source, regarding_id, created_by FROM audit_consent \
              WHERE id = $1",
        )
        .bind(given["id"].as_str().unwrap().parse::<Uuid>().unwrap())
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(
            kept,
            (
                email,
                "staff".to_owned(),
                person.to_string(),
                Some(app.admin.id)
            ),
            "the person is known by their own address, and who wrote it down is kept"
        );
        let (shown, _) = status(&app, person, &purpose).await;
        for (name, channel) in &shown {
            assert_eq!(channel["allowed"], true, "{name}");
            assert_eq!(channel["source"], "staff", "{name}");
            assert_eq!(day(&channel["since"]), 10, "{name}");
        }

        let stopped = write_down(
            "withdraw",
            json!({ "channel": "sms", "evidence": "Asked for it on the phone", "occurred_at": ago(3) }),
        )
        .await;
        // Found in the post weeks later: said before all of it.
        write_down("withdraw", json!({ "occurred_at": ago(20) })).await;

        let (shown, answer) = status(&app, person, &purpose).await;
        assert_eq!(shown["sms"]["allowed"], false);
        assert_eq!(day(&shown["sms"]["since"]), 3);
        assert_eq!(
            shown["email"]["allowed"], true,
            "what was said since counts"
        );
        assert!(allowed(&app, person, &purpose, "email").await);
        assert!(!allowed(&app, person, &purpose, "sms").await);

        assert_eq!(answer["history_total"], 3);
        let newest = &answer["history"][0];
        assert_eq!(newest["channel"], "sms");
        assert_eq!(newest["granted"], false);
        assert_eq!(newest["consent_id"], stopped["id"]);
        assert_eq!(newest["recorded_by"], json!(app.admin.id));
        let days: Vec<i64> = answer["history"]
            .as_array()
            .unwrap()
            .iter()
            .map(|change| day(&change["occurred_at"]))
            .collect();
        assert_eq!(days, [3, 10, 20], "the newest first");
    });
}

// feature: E27
#[test]
fn a_person_is_known_by_an_address_else_a_number_else_the_record() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        // The address and the two numbers a contact holds, and what is taken.
        let cases = [
            (
                Some(" s@example.com "),
                Some("0501"),
                Some("0112"),
                Some("s@example.com"),
            ),
            (Some("  "), Some("0501"), Some("0112"), Some("0501")),
            (None, Some(""), Some("0112"), Some("0112")),
            (None, None, Some(" "), None),
        ];
        for (email, mobile_phone, phone, taken) in cases {
            let (person, _) = contact(&app, None).await;
            sqlx::query(
                "UPDATE contact SET email = $2, mobile_phone = $3, phone = $4 WHERE id = $1",
            )
            .bind(person)
            .bind(email)
            .bind(mobile_phone)
            .bind(phone)
            .execute(app.db())
            .await
            .unwrap();
            let body = json!({
                "purpose_key": purpose, "regarding_entity": "contact", "regarding_id": person,
            });
            let (code, answer) = app
                .request(Method::POST, "/api/v1/consents/grant", Some(body))
                .await;
            assert_eq!(code, StatusCode::CREATED, "{answer}");
            let kept: String =
                sqlx::query_scalar("SELECT subject_reference FROM audit_consent WHERE id = $1")
                    .bind(answer["id"].as_str().unwrap().parse::<Uuid>().unwrap())
                    .fetch_one(app.db())
                    .await
                    .unwrap();
            assert_eq!(
                kept,
                taken.map_or_else(|| person.to_string(), str::to_owned)
            );
        }
    });
}

// feature: E27
#[test]
fn an_opt_out_of_the_company_is_shown_on_its_people() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let account = create(&app, "account", json!({ "name": "Quiet Co" })).await;
        let (person, _) = contact(&app, Some(account)).await;
        app.consent(("contact", person), &purpose, true).await;
        assert!(allowed(&app, person, &purpose, "email").await);

        app.consent(("account", account), &purpose, false).await;
        let (shown, answer) = status(&app, person, &purpose).await;
        assert_eq!(shown["email"]["allowed"], false);
        assert_eq!(shown["email"]["by_company"], true);
        assert_eq!(answer["history_total"], 1, "the person's own words");
        assert!(!allowed(&app, person, &purpose, "email").await);
    });
}

// feature: E27
#[test]
fn a_consent_saved_like_any_other_record_counts_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (purpose_id, purpose) = purpose(&app).await;
        let (person, email) = contact(&app, None).await;
        let saved = create(
            &app,
            "audit_consent",
            json!({
                "purpose_ref": purpose_id, "regarding_entity": "contact",
                "regarding_id": person.to_string(), "subject_reference": email,
                "status": "granted", "source": "import",
                "granted_at": Utc::now() - Duration::days(30),
            }),
        )
        .await;
        let queued: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM apalis.jobs \
              WHERE job::text LIKE '%record_hook_after_commit%' AND job::text LIKE '%' || $1 || '%'",
        )
        .bind(saved.to_string())
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(queued, 1, "the step after the save waits as a job");

        // A job may run twice.
        for _ in 0..2 {
            let payload = attome_core::record_hooks::AfterCommitPayload {
                entity: "audit_consent".into(),
                record_id: saved,
                is_create: true,
                values: Map::new(),
                previous: None,
                actor: Some(app.admin.id),
                removal: false,
            };
            attome_core::record_hooks::run_after_commit(&app.state, &payload)
                .await
                .unwrap();
        }
        assert!(allowed(&app, person, &purpose, "whatsapp").await);
        let (shown, _) = status(&app, person, &purpose).await;
        assert_eq!(shown["email"]["source"], "import");
        assert_eq!(day(&shown["email"]["since"]), 30);
        assert_eq!(events(&app, person).await, 1);
    });
}

// feature: E27
#[test]
fn a_consent_whose_step_was_lost_is_found_within_a_day() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (purpose_id, purpose) = purpose(&app).await;
        let (by_staff, _) = contact(&app, None).await;
        let (by_form, _) = contact(&app, None).await;
        for (person, writer) in [(by_staff, Some(app.admin.id)), (by_form, None)] {
            sqlx::query(
                "INSERT INTO audit_consent (purpose_ref, regarding_entity, regarding_id, \
                     subject_reference, status, granted_at, source, created_by) \
                 VALUES ($1, 'contact', $2, $2, 'granted', now(), 'form', $3)",
            )
            .bind(purpose_id)
            .bind(person.to_string())
            .bind(writer)
            .execute(app.db())
            .await
            .unwrap();
        }
        assert!(!allowed(&app, by_staff, &purpose, "email").await);
        consent::follow_missed(&app.state).await.unwrap();
        consent::follow_missed(&app.state).await.unwrap();
        assert!(allowed(&app, by_staff, &purpose, "email").await);
        assert_eq!(events(&app, by_staff).await, 1);
        assert_eq!(
            events(&app, by_form).await,
            0,
            "a public form's consent may still wait to be confirmed"
        );
    });
}

// feature: E27
// negative: POST /api/v1/consents/grant
// negative: GET /api/v1/consents/status
#[test]
fn a_consent_needs_somebody_and_a_day_that_has_been() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let (person, _) = contact(&app, None).await;
        let named = |more: Value| {
            let mut body = json!({
                "purpose_key": purpose, "regarding_entity": "contact", "regarding_id": person,
            });
            let fields = body.as_object_mut().unwrap();
            for (key, value) in more.as_object().unwrap() {
                fields.insert(key.clone(), value.clone());
            }
            body
        };
        let refused = [
            (named(json!({ "channel": "fax" })), "channel"),
            (
                named(json!({ "occurred_at": Utc::now() + Duration::days(2) })),
                "occurred_at",
            ),
            (named(json!({ "regarding_id": null })), "regarding_id"),
            (
                named(json!({ "regarding_entity": null })),
                "regarding_entity",
            ),
            (json!({ "purpose_key": purpose }), "subject_reference"),
        ];
        for (body, field) in refused {
            let (code, answer) = app
                .request(Method::POST, "/api/v1/consents/grant", Some(body))
                .await;
            assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{field}: {answer}");
            assert!(answer.to_string().contains(field), "{field}: {answer}");
        }

        let nobody = Uuid::now_v7();
        let (code, answer) = app
            .request(
                Method::POST,
                "/api/v1/consents/grant",
                Some(named(json!({ "regarding_id": nobody }))),
            )
            .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{answer}");
        let path = format!("/api/v1/consents/status?entity=contact&id={nobody}");
        let (code, _) = app.request(Method::GET, &path, None).await;
        assert_eq!(code, StatusCode::NOT_FOUND);
        assert_eq!(events(&app, person).await, 0, "nothing was written down");
    });
}

// feature: E27
#[test]
fn nothing_is_allowed_for_an_erased_person() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let (person, _) = contact(&app, None).await;
        say(
            &app,
            ("contact", person),
            &purpose,
            &[("any", true, 9), ("email", true, 5), ("sms", false, 2)],
        )
        .await;
        // They were asked to confirm one more by email, and have not yet.
        let (neighbour, _) = contact(&app, None).await;
        for waiting in [person, neighbour] {
            sqlx::query(
                "INSERT INTO consent_confirmation \
                     (token_hash, subject_entity, subject_id, purpose_key, channel, email, \
                      expires_at) \
                 VALUES ($1::uuid::text, 'contact', $1, $2, 'email', 'sara@example.com', \
                         NOW() + INTERVAL '7 days')",
            )
            .bind(waiting)
            .bind(&purpose)
            .execute(app.db())
            .await
            .unwrap();
        }
        let mut conn = app.db().acquire().await.unwrap();
        attome_core::erasure_hook::run(&app.state, &mut conn, "contact", person)
            .await
            .unwrap();
        drop(conn);
        for channel in CHANNELS {
            assert!(!allowed(&app, person, &purpose, channel).await, "{channel}");
        }
        let waiting: Vec<Uuid> = sqlx::query_scalar(
            "SELECT subject_id FROM consent_confirmation WHERE purpose_key = $1",
        )
        .bind(&purpose)
        .fetch_all(app.db())
        .await
        .unwrap();
        assert_eq!(
            waiting,
            [neighbour],
            "nothing can be confirmed for them any more"
        );
        let sources: Vec<String> = sqlx::query_scalar(
            "SELECT source FROM consent_event WHERE subject_id = $1 ORDER BY occurred_at, id",
        )
        .bind(person)
        .fetch_all(app.db())
        .await
        .unwrap();
        assert_eq!(
            sources,
            ["test", "test", "test", "erasure", "erasure"],
            "both grants end; the words that were said stay as proof"
        );
    });
}

/// Regression: a restriction kept a person's data out of exports and AI, and
/// campaigns went on writing to them.
// feature: E27
// feature: R1
#[test]
fn nothing_is_sent_while_the_data_of_a_person_may_not_be_used() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let (_, purpose) = purpose(&app).await;
        let (person, email) = contact(&app, None).await;
        let (neighbour, _) = contact(&app, None).await;
        for one in [person, neighbour] {
            say(&app, ("contact", one), &purpose, &[("any", true, 9)]).await;
        }
        // Who of the two may be written to, asked alone, among others and on
        // the person's page.
        let reached = async || {
            let mut conn = app.db().acquire().await.unwrap();
            let both = [("contact", person), ("contact", neighbour)];
            let among = allowed_among(&mut conn, &app.state, &both, &purpose, &CHANNELS)
                .await
                .unwrap();
            drop(conn);
            assert!(among.contains(&("contact", neighbour)));
            for channel in CHANNELS {
                assert_eq!(
                    allowed(&app, person, &purpose, channel).await,
                    among.contains(&("contact", person)),
                    "{channel}"
                );
            }
            let (_, shown) = status(&app, person, &purpose).await;
            assert_eq!(
                shown["restricted"],
                !among.contains(&("contact", person)),
                "{shown}"
            );
            among.contains(&("contact", person))
        };
        assert!(reached().await);

        let ask = async |path: &str, body: Value| -> Value {
            let path = format!("/api/v1/admin/dsr/requests{path}");
            let (code, answer) = app.request(Method::POST, &path, Some(body)).await;
            assert!(code.is_success(), "{path}: {answer}");
            answer
        };
        let asked = ask(
            "",
            json!({ "subject_reference": email, "request_type": "restriction" }),
        )
        .await;
        let id = asked["id"].as_str().unwrap();
        let scopes = json!([{ "entity_logicalname": "contact", "match_attribute": "email" }]);
        ask(&format!("/{id}/restrict"), json!({ "scopes": scopes })).await;
        assert!(!reached().await, "their data may not be used");

        ask(&format!("/{id}/lift"), json!({})).await;
        assert!(reached().await, "what they allowed before counts again");
    });
}
