//! What is written about a record finds it: its notes and the replies to them,
//! its emails and calls, its tasks and meetings, and the files on it.
//!
//! Who may find what is not decided anew by search. The record API answers it
//! for each of these already, so every search here is held against that: a user
//! finds a record by a note when they could open both the record and the note,
//! and is told nothing at all otherwise, not even that there was something. By
//! hand and through the assistant alike.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::sync::Arc;

use attome_ai::context::ActionContext;
use attome_ai::descriptor::RiskTier;
use attome_ai::execute::{ActionOutcome, Executors, dispatch};
use attome_ai::gate::GateInputs;
use attome_ai::registry::ActionRegistry;
use attome_config::{AiEnablement, AiSurface};
use attome_testapp::{TestApp, TestUser, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

/// The record most users here may open, and one that fewer may.
const OPEN: &str = "Harbour Point Trading";
const CLOSED: &str = "Silver Dune Foods";

/// How far into an entity a role reads: only what is shared, or everything.
const SHARED_ONLY: i16 = 0;
const EVERYTHING: i16 = 3;

/// Sharing one record, and keeping one from somebody.
const VIEW: i16 = 0;
const DENY: i16 = 2;

const NOTE: &str = "note";
const REPLY: &str = "note_reply";
const MESSAGE: &str = "communication";
const ACTIVITY: &str = "activity";
const FILE: &str = "attome_document";

/// Something that can be found by what is in it.
struct Item {
    name: &'static str,
    entity: &'static str,
    id: Uuid,
    /// The result it finds: the record it is about, or, for a file, the file.
    finds: (&'static str, Uuid),
    /// Two words of it that are nowhere else.
    words: &'static str,
    /// The channel of a message, the type of an activity.
    kind: Option<&'static str>,
    /// The page of a file they are on, when it has pages to tell apart.
    page: Option<u64>,
}

struct Office {
    app: TestApp,
    open: Uuid,
    note: Uuid,
    items: Vec<Item>,
}

impl Office {
    fn item(&self, name: &str) -> &Item {
        self.items
            .iter()
            .find(|item| item.name == name)
            .unwrap_or_else(|| panic!("no item {name:?}"))
    }
}

async fn created(app: &TestApp, entity: &str, body: Value) -> Uuid {
    let path = format!("/api/v1/{entity}");
    let (status, answer) = app.request(Method::POST, &path, Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{path}: {answer}");
    answer["id"].as_str().expect("an id").parse().unwrap()
}

/// A message the way one comes in from outside: written to the table, with
/// nobody told that it is there.
async fn received(app: &TestApp, about: Uuid, channel: &str, subject: &str, body: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO communication (entity_name, record_id, channel, direction, subject, body, \
                                    sent_at) \
         VALUES ('account', $1, $2, 'inbound', NULLIF($3, ''), $4, '2026-03-05T09:30:00Z') \
         RETURNING id",
    )
    .bind(about.to_string())
    .bind(channel)
    .bind(subject)
    .bind(body)
    .fetch_one(app.db())
    .await
    .expect("a message")
}

/// A file on `about`, with `text` as what was read out of it.
async fn attached(app: &TestApp, about: (&str, Uuid), name: &str, text: &str) -> Uuid {
    let document = created(
        app,
        FILE,
        json!({ "name": name, "entity_name": about.0, "record_id": about.1, "folder": "/" }),
    )
    .await;
    let key = format!("test/{document}.pdf");
    sqlx::query(
        "INSERT INTO document_text (file_key, format, content_text) VALUES ($1, 'pdf', $2)",
    )
    .bind(&key)
    .bind(text)
    .execute(app.db())
    .await
    .expect("the text of the file");
    sqlx::query("UPDATE attome_document SET file = $1 WHERE id = $2")
        .bind(&key)
        .bind(document)
        .execute(app.db())
        .await
        .expect("the file of the document");
    document
}

/// Every change made so far is in the index.
async fn indexed(app: &TestApp) {
    attome_testapp::feed_settled(app).await;
    for _ in 0..500 {
        match attome_search::drain_tick(&app.state).await.expect("index") {
            Some(pass) if pass.read == 0 => return,
            Some(_) => {}
            // Something else is indexing.
            None => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
        }
    }
    panic!("the index never caught up");
}

async fn build() -> Option<Office> {
    let app = TestApp::start().await?;
    app.install_packs(&["crm"]).await;
    let open = created(&app, "account", json!({ "name": OPEN })).await;
    let closed = created(&app, "account", json!({ "name": CLOSED })).await;
    let on = |record: Uuid, mut body: Value| {
        body["entity_name"] = json!("account");
        body["record_id"] = json!(record);
        body
    };

    let note = created(
        &app,
        NOTE,
        on(
            open,
            json!({
                "title": "Visit report",
                "note_text": "The **lighthouse** keeper wants a second set of keys.",
                "is_customer_visible": true,
            }),
        ),
    )
    .await;
    let reply = created(
        &app,
        REPLY,
        on(
            open,
            json!({ "note_id": note, "note_text": "Their porcelain teapot broke on the way." }),
        ),
    )
    .await;
    let email = received(
        &app,
        open,
        "email",
        "Re: travel plans",
        "<p>The <b>glacier</b> expedition moved to May.</p>",
    )
    .await;
    let call = received(
        &app,
        open,
        "call",
        "",
        "Asked about a saxophone quartet for the opening.",
    )
    .await;
    let task = created(
        &app,
        ACTIVITY,
        on(
            open,
            json!({
                "activity_type": "task", "subject": "Send the photos",
                "description": "Ask the supplier for a telescope mirror.",
            }),
        ),
    )
    .await;
    let meeting = created(
        &app,
        ACTIVITY,
        on(
            open,
            json!({ "activity_type": "meeting", "subject": "Mahogany wardrobe fitting" }),
        ),
    )
    .await;
    let cover = "This part is only about how to read the rest of the report. ".repeat(12);
    let file = attached(
        &app,
        ("account", open),
        "Attachment 3",
        &format!("{cover}\u{c}{cover} It ends with a volcano eruption in the last chapter."),
    )
    .await;
    let file_on_note = attached(
        &app,
        (NOTE, note),
        "Attachment 4",
        "One bag of sunflower seeds.",
    )
    .await;

    let other_note = created(
        &app,
        NOTE,
        on(
            closed,
            json!({ "title": "Price list", "note_text": "They sponsor a chess tournament." }),
        ),
    )
    .await;
    let other_email = received(
        &app,
        closed,
        "email",
        "Re: sponsorship",
        "The bagpipe festival is cancelled.",
    )
    .await;
    let file_on_other_note = attached(
        &app,
        (NOTE, other_note),
        "Attachment 5",
        "Rental terms for a kayak paddle.",
    )
    .await;
    indexed(&app).await;

    let about = |name, entity, id, record, words, kind| Item {
        name,
        entity,
        id,
        finds: ("account", record),
        words,
        kind,
        page: None,
    };
    let in_file = |name, id, words, page| Item {
        name,
        entity: FILE,
        id,
        finds: (FILE, id),
        words,
        kind: None,
        page,
    };
    let items = vec![
        about("note", NOTE, note, open, "lighthouse keeper", None),
        about("reply", REPLY, reply, open, "porcelain teapot", None),
        about(
            "email",
            MESSAGE,
            email,
            open,
            "glacier expedition",
            Some("email"),
        ),
        about(
            "call",
            MESSAGE,
            call,
            open,
            "saxophone quartet",
            Some("call"),
        ),
        about(
            "task",
            ACTIVITY,
            task,
            open,
            "telescope mirror",
            Some("task"),
        ),
        about(
            "meeting",
            ACTIVITY,
            meeting,
            open,
            "mahogany wardrobe",
            Some("meeting"),
        ),
        in_file("file", file, "volcano eruption", Some(2)),
        in_file("file on the note", file_on_note, "sunflower seeds", None),
        about(
            "other note",
            NOTE,
            other_note,
            closed,
            "chess tournament",
            None,
        ),
        about(
            "other email",
            MESSAGE,
            other_email,
            closed,
            "bagpipe festival",
            Some("email"),
        ),
        in_file(
            "file on the other note",
            file_on_other_note,
            "kayak paddle",
            None,
        ),
    ];
    Some(Office {
        app,
        open,
        note,
        items,
    })
}

/// The office the tests of this file share. `None` without a test database.
async fn office() -> Option<&'static Office> {
    static OFFICE: tokio::sync::OnceCell<Option<Office>> = tokio::sync::OnceCell::const_new();
    OFFICE.get_or_init(build).await.as_ref()
}

/// A user with one role, which reads each of `entities` that far.
async fn user_who_reads(app: &TestApp, label: &str, entities: &[(&str, i16)]) -> (TestUser, Uuid) {
    let db = app.db();
    let user = seed_user(db, label).await;
    let role = Uuid::now_v7();
    sqlx::query("INSERT INTO role (id, name, owner_layer) VALUES ($1, $2, 'project')")
        .bind(role)
        .bind(format!("timeline-search-{role}"))
        .execute(db)
        .await
        .expect("a role");
    sqlx::query("INSERT INTO user_account_mm_role (id, user_ref, role_ref) VALUES ($1, $2, $3)")
        .bind(Uuid::now_v7())
        .bind(user.id)
        .bind(role)
        .execute(db)
        .await
        .expect("the role of the user");
    for (entity, level) in entities {
        let key = format!("{entity}.read");
        sqlx::query(
            "INSERT INTO privilege (id, key, name, is_active, created_at, owner_layer) \
             VALUES ($1, $2, $2, true, NOW(), 'project') ON CONFLICT (key) DO NOTHING",
        )
        .bind(Uuid::now_v7())
        .bind(&key)
        .execute(db)
        .await
        .expect("the privilege");
        sqlx::query(
            "INSERT INTO role_mm_privilege (id, role_ref, privilege_ref, owner_layer) \
             SELECT $1, $2, id, 'project' FROM privilege WHERE key = $3",
        )
        .bind(Uuid::now_v7())
        .bind(role)
        .bind(&key)
        .execute(db)
        .await
        .expect("the privilege of the role");
        let scoped = sqlx::query(
            "INSERT INTO role_mm_entity_access (id, role_ref, entity_ref, read_access_level, \
                 write_access_level, delete_access_level, owner_layer) \
             SELECT $1, $2, id, $3, $3, $3, 'project' FROM entity_info WHERE logicalname = $4",
        )
        .bind(Uuid::now_v7())
        .bind(role)
        .bind(level)
        .bind(entity)
        .execute(db)
        .await
        .expect("how far the role reads");
        assert_eq!(scoped.rows_affected(), 1, "{entity}");
    }
    (user, role)
}

/// Shares one record with `user`, or keeps it from them.
async fn share(app: &TestApp, user: &TestUser, record: (&str, Uuid), capability: i16) {
    let shared = sqlx::query(
        "INSERT INTO record_share (record_id, entity_ref, principal_type, principal_id, capability) \
         SELECT $1, id, 0, $2, $3 FROM entity_info WHERE logicalname = $4",
    )
    .bind(record.1)
    .bind(user.id)
    .bind(capability)
    .bind(record.0)
    .execute(app.db())
    .await
    .expect("a share");
    assert_eq!(shared.rows_affected(), 1);
}

/// Whether the record API lets `user` open a record.
async fn may_open(app: &TestApp, user: &TestUser, (entity, id): (&str, Uuid)) -> bool {
    let path = format!("/api/v1/{entity}/{id}");
    let (status, answer) = app.request_as(&user.cookie, Method::GET, &path, None).await;
    match status {
        StatusCode::OK => true,
        StatusCode::NOT_FOUND | StatusCode::FORBIDDEN => false,
        other => panic!("{path}: {other} {answer}"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Who {
    /// Somebody at the search box.
    Person,
    /// The assistant, working for the same user.
    Assistant,
}

const BOTH: [Who; 2] = [Who::Person, Who::Assistant];

/// What `who` is told when they look for `query` with the rights of `user`.
async fn search(app: &TestApp, who: Who, user: &TestUser, query: &str) -> Value {
    if who == Who::Person {
        let escaped: String = query.bytes().map(|b| format!("%{b:02X}")).collect();
        let path = format!("/api/v1/search?q={escaped}&facets=true");
        let (status, answer) = app.request_as(&user.cookie, Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::OK, "{query}: {answer}");
        return answer;
    }
    let rights = attome_security::resolve_uncached(app.db(), user.id)
        .await
        .unwrap();
    let outcome = dispatch(
        &app.state,
        &ActionRegistry::new(),
        &Executors::new(),
        "search.records",
        &ActionContext::agent(Arc::new(rights), RiskTier::Read),
        &GateInputs {
            licensed: true,
            ai: &AiEnablement {
                enabled: true,
                chat: true,
                ..AiEnablement::default()
            },
            surface: Some(AiSurface::Chat),
            external_effects_enabled: false,
        },
        &json!({ "query": query, "facets": true }),
    )
    .await;
    match outcome {
        Ok(ActionOutcome::Completed { result, .. }) => result,
        other => panic!("{query}: {other:?}"),
    }
}

/// The passages of the result `id` in `answer`; none when it is not there.
fn passages_of(answer: &Value, id: Uuid) -> Vec<&Value> {
    answer["items"]
        .as_array()
        .expect("items")
        .iter()
        .filter(|hit| hit["record_id"] == json!(id))
        .flat_map(|hit| hit["passages"].as_array().into_iter().flatten())
        .collect()
}

/// The marked words of a passage. A mark counts as JavaScript does.
fn marked(passage: &Value) -> String {
    let text: Vec<u16> = passage["text"].as_str().unwrap().encode_utf16().collect();
    let words: Vec<String> = passage["marks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|mark| {
            let start = mark["start"].as_u64().unwrap() as usize;
            let end = start + mark["length"].as_u64().unwrap() as usize;
            String::from_utf16(&text[start..end]).unwrap()
        })
        .collect();
    words.join(" ").to_lowercase()
}

/// What is wrong with the answer of somebody who may open `item`: it has to
/// find the record, and show where.
fn missing(answer: &Value, who: Who, item: &Item) -> Option<String> {
    let first = &answer["items"][0];
    if first["record_id"] != json!(item.finds.1) || first["entity_logicalname"] != item.finds.0 {
        return Some("does not come first".into());
    }
    if answer.get("relaxed").is_some() {
        return Some("is called only close".into());
    }
    let passages = passages_of(answer, item.finds.1);
    let Some(passage) = passages.iter().find(|passage| {
        passage["text"]
            .as_str()
            .is_some_and(|text| text.to_lowercase().contains(item.words))
    }) else {
        return Some("is shown without the words".into());
    };
    let of_timeline = item.entity != FILE;
    let expected = [
        ("source_entity", json!(of_timeline.then_some(item.entity))),
        ("source_id", json!(of_timeline.then_some(item.id))),
        ("source_kind", json!(item.kind)),
        ("page", json!(item.page)),
    ];
    for (key, value) in expected {
        if passage[key] != value {
            return Some(format!("has the {key} {} and not {value}", passage[key]));
        }
    }
    if passage["written_at"].is_string() != of_timeline {
        return Some("does not say when it was written".into());
    }
    let marks = match who {
        Who::Person => item.words,
        Who::Assistant => "",
    };
    (marked(passage) != marks).then(|| format!("has {:?} marked", marked(passage)))
}

/// Whether `answer` gives away nothing at all.
fn says_nothing(answer: &Value) -> bool {
    answer["items"] == json!([])
        && answer["total"] == json!({ "kind": "exact", "value": 0 })
        && answer["facets"]["entity"] == json!([])
        && answer.get("relaxed").is_none()
        && answer.get("note").is_none()
}

/// A user of the test below.
struct Case {
    label: &'static str,
    user: TestUser,
    /// The items that find something for them.
    finds: Vec<&'static str>,
    /// Those that do not though they may open them: a search does not know
    /// whether a note meets a condition, so it leaves out all of them.
    left_out: Vec<&'static str>,
}

async fn cases(office: &Office) -> Vec<Case> {
    let app = &office.app;
    let (open, note) = (("account", office.open), (NOTE, office.note));
    let other = office.item("other note");
    let (closed, other_note) = (other.finds, (other.entity, other.id));
    let timeline = [
        (NOTE, EVERYTHING),
        (REPLY, EVERYTHING),
        (MESSAGE, EVERYTHING),
        (ACTIVITY, EVERYTHING),
        (FILE, EVERYTHING),
    ];
    let with = |more: &[(&'static str, i16)]| -> Vec<(&'static str, i16)> {
        timeline.iter().chain(more).copied().collect()
    };
    let case = |label, user, finds: &[&'static str]| Case {
        label,
        user,
        finds: finds.to_vec(),
        left_out: Vec::new(),
    };
    let about_open = [
        "note",
        "reply",
        "email",
        "call",
        "task",
        "meeting",
        "file",
        "file on the note",
    ];
    let about_closed = ["other note", "other email", "file on the other note"];
    let mut cases = Vec::new();

    let (user, _) = user_who_reads(app, "all", &with(&[("account", EVERYTHING)])).await;
    cases.push(case(
        "reads everything",
        user,
        &[&about_open[..], &about_closed[..]].concat(),
    ));

    let no_notes: Vec<(&str, i16)> = with(&[("account", EVERYTHING)])
        .into_iter()
        .filter(|(entity, _)| *entity != NOTE)
        .collect();
    let (user, _) = user_who_reads(app, "no-notes", &no_notes).await;
    cases.push(case(
        "reads no notes",
        user,
        &[
            "reply",
            "email",
            "call",
            "task",
            "meeting",
            "file",
            "other email",
        ],
    ));

    let (user, _) = user_who_reads(app, "no-accounts", &timeline).await;
    cases.push(case("reads no accounts", user, &[]));

    let (user, _) = user_who_reads(app, "one-account", &with(&[("account", SHARED_ONLY)])).await;
    share(app, &user, open, VIEW).await;
    cases.push(case("was given one account", user, &about_open));

    let few = |notes| [("account", EVERYTHING), (NOTE, notes), (FILE, EVERYTHING)];
    let (user, _) = user_who_reads(app, "one-note", &few(SHARED_ONLY)).await;
    share(app, &user, note, VIEW).await;
    cases.push(case(
        "was given one note",
        user,
        &["note", "file", "file on the note"],
    ));

    // Keeping somebody from a record takes back what they were given. It takes
    // nothing from a role that reads everything.
    let (user, _) = user_who_reads(app, "not-that-note", &few(SHARED_ONLY)).await;
    for (record, capability) in [(note, VIEW), (other_note, VIEW), (note, DENY)] {
        share(app, &user, record, capability).await;
    }
    cases.push(case(
        "is kept from one note",
        user,
        &["file", "other note", "file on the other note"],
    ));

    let accounts = with(&[("account", SHARED_ONLY)]);
    let (user, _) = user_who_reads(app, "not-that-account", &accounts).await;
    for (record, capability) in [(open, VIEW), (closed, VIEW), (open, DENY)] {
        share(app, &user, record, capability).await;
    }
    cases.push(case("is kept from one account", user, &about_closed));

    let (user, role) = user_who_reads(app, "some-notes", &few(EVERYTHING)).await;
    let conditions = sqlx::query(
        "INSERT INTO role_privilege_condition \
             (role_privilege_ref, field_logicalname, operator, value, owner_layer) \
         SELECT rp.id, 'is_customer_visible', 0, 'true'::jsonb, 'project' \
           FROM role_mm_privilege rp JOIN privilege p ON p.id = rp.privilege_ref \
          WHERE rp.role_ref = $1 AND p.key = 'note.read'",
    )
    .bind(role)
    .execute(app.db())
    .await
    .expect("a condition");
    assert_eq!(conditions.rows_affected(), 1);
    cases.push(Case {
        left_out: vec!["note"],
        ..case(
            "reads the notes a customer sees",
            user,
            &["file", "file on the note"],
        )
    });
    cases
}

/// The whole table: every user, every item, by hand and through the assistant.
// feature: A25
// negative: search
#[test]
fn a_record_is_found_by_what_is_about_it_only_by_who_may_open_both() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let mut wrong = Vec::new();
        for case in cases(office).await {
            for item in &office.items {
                let finds = case.finds.contains(&item.name);
                let opens = may_open(app, &case.user, (item.entity, item.id)).await
                    && may_open(app, &case.user, item.finds).await;
                assert_eq!(
                    opens,
                    finds || case.left_out.contains(&item.name),
                    "the record API, for one who {}: {}",
                    case.label,
                    item.name
                );
                for who in BOTH {
                    let answer = search(app, who, &case.user, item.words).await;
                    let problem = if finds {
                        missing(&answer, who, item)
                    } else {
                        (!says_nothing(&answer)).then(|| "is no secret".into())
                    };
                    if let Some(problem) = problem {
                        wrong.push(format!(
                            "{who:?} who {}: the {} {problem}: {answer}",
                            case.label, item.name
                        ));
                    }
                }
            }
        }
        assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    });
}

/// What an email is about is asked together with whose it is, and one word is
/// in the name and the others in the email.
// feature: A25
#[test]
fn a_name_and_what_was_written_are_one_search() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        for who in BOTH {
            for query in [
                "harbour glacier expedition",
                "which customer wrote about the glacier expedition",
                "\"glacier expedition\"",
                "harbour \"glacier expedition\"",
                "glacier expedition -bagpipe",
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                assert_eq!(
                    answer["items"][0]["title"], OPEN,
                    "{who:?}: {query}: {answer}"
                );
                let shown = passages_of(&answer, office.open);
                assert!(
                    shown
                        .iter()
                        .any(|p| p["source_id"] == json!(office.item("email").id)),
                    "{who:?}: {query}: {answer}"
                );
            }
            // Every word is there, the name's in the record and the others in
            // the email, so this is no guess. One that is nowhere makes it one.
            for (query, close) in [
                ("harbour glacier expedition", false),
                ("harbour glacier expedition submarine", true),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                assert_eq!(
                    answer["relaxed"] == json!(true),
                    close,
                    "{who:?}: {query}: {answer}"
                );
            }
            // An email with an excluded word does not count. The other things
            // about the record still do.
            for (query, found) in [
                ("glacier -expedition", false),
                ("\"expedition glacier\"", false),
                ("lighthouse -expedition", true),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                assert_eq!(
                    answer["items"][0]["title"] == OPEN,
                    found,
                    "{who:?}: {query}: {answer}"
                );
            }
        }
    });
}

/// An agent from outside may be let in to some entities only (D-769). Notes are
/// one, and so is the record: it is told of a record by a note when it has both.
// feature: A25
// negative: search
#[test]
fn an_agent_from_outside_finds_nothing_by_what_it_was_not_let_in_to() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let rights = attome_security::resolve_uncached(app.db(), app.admin.id)
            .await
            .unwrap();
        let cases: [(&[&str], &[&str]); 4] = [
            (&["account", NOTE], &["note", "other note"]),
            (
                &["account", FILE, MESSAGE],
                &["email", "call", "file", "other email"],
            ),
            (&["account"], &[]),
            (&[NOTE, MESSAGE, ACTIVITY], &[]),
        ];
        for (entities, finds) in cases {
            for item in &office.items {
                let answer = attome_search::routes::execute_search_with(
                    &app.state,
                    &rights,
                    item.words,
                    1,
                    10,
                    attome_search::router::Audience::Agent,
                    attome_search::routes::SearchOptions {
                        facets: true,
                        entities: Some(entities.iter().map(|e| (*e).to_owned()).collect()),
                        ..Default::default()
                    },
                )
                .await
                .expect("a search");
                let answer = serde_json::to_value(&answer).unwrap();
                // A file on a note is found as a file. That it is on a note is
                // not told.
                if item.name.starts_with("file on") && entities.contains(&FILE) {
                    assert_eq!(answer["items"][0]["record_id"], json!(item.id));
                } else if finds.contains(&item.name) {
                    assert_eq!(missing(&answer, Who::Assistant, item), None, "{answer}");
                } else {
                    assert!(
                        says_nothing(&answer),
                        "{entities:?}: {}: {answer}",
                        item.name
                    );
                }
            }
        }
    });
}

/// The index can be behind. What it is behind with is never shown: the text in
/// an answer is as the note is now, under the record it is about now, and by
/// today's rules.
// feature: A25
// negative: search
#[test]
fn what_was_changed_or_taken_away_is_not_shown() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let first = created(app, "account", json!({ "name": "Palm Grove Hotel" })).await;
        let second = created(app, "account", json!({ "name": "Amber Tower Clinic" })).await;
        let note = created(
            app,
            NOTE,
            json!({
                "title": "Repairs", "entity_name": "account", "record_id": first,
                "note_text": "The marble staircase has a crack.",
            }),
        )
        .await;
        indexed(app).await;
        let shows = |query: &'static str, record: Uuid, text: &'static str| async move {
            let mut answers = Vec::new();
            for who in BOTH {
                let answer = search(app, who, &app.admin, query).await;
                answers.push(
                    passages_of(&answer, record)
                        .iter()
                        .any(|p| p["text"].as_str().is_some_and(|t| t.contains(text))),
                );
            }
            assert_eq!(answers[0], answers[1], "{query}");
            answers[0]
        };
        assert!(shows("marble staircase", first, "marble staircase").await);

        let path = format!("/api/v1/{NOTE}/{note}");
        let change = |body: Value| {
            let path = path.clone();
            async move {
                let (_, now) = app.request(Method::GET, &path, None).await;
                let version = format!("\"{}\"", now["row_version"]);
                let (status, answer) = app
                    .request_with(
                        Method::PATCH,
                        &path,
                        &[("if-match", version.as_str())],
                        Some(body),
                    )
                    .await;
                assert_eq!(status, StatusCode::OK, "{answer}");
            }
        };
        change(json!({ "note_text": "The oak staircase has a crack." })).await;
        assert!(!shows("marble staircase", first, "marble").await);
        indexed(app).await;
        assert!(!shows("marble staircase", first, "marble").await);
        assert!(shows("oak staircase", first, "oak staircase").await);

        change(json!({ "record_id": second })).await;
        assert!(!shows("oak staircase", first, "oak").await);
        indexed(app).await;
        assert!(!shows("oak staircase", first, "oak").await);
        assert!(shows("oak staircase", second, "oak staircase").await);

        let (status, answer) = app.request(Method::DELETE, &path, None).await;
        assert!(status.is_success(), "{status}: {answer}");
        assert!(!shows("oak staircase", second, "oak").await);
        indexed(app).await;
        for who in BOTH {
            let answer = search(app, who, &app.admin, "oak staircase").await;
            assert!(says_nothing(&answer), "{who:?}: {answer}");
        }
    });
}

/// A field that is marked sensitive is no longer shown from that moment, though
/// the index was made before.
// feature: A25
// negative: search
#[test]
fn a_field_marked_sensitive_is_not_shown_any_more() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let entity = format!("dossier_{}", &Uuid::now_v7().simple().to_string()[20..]);
        let made = created(
            app,
            "admin/entities",
            json!({ "logicalname": entity, "name": entity, "primary_name_attribute": "title" }),
        )
        .await;
        let mut remarks = Uuid::nil();
        for field in ["title", "remarks"] {
            remarks = created(
                app,
                &format!("admin/entities/{made}/fields"),
                json!({ "logicalname": field, "name": field, "field_type": "text" }),
            )
            .await;
        }
        let record = created(
            app,
            &entity,
            json!({ "title": "Workshop file", "remarks": "The cobalt pigment stains gloves." }),
        )
        .await;
        indexed(app).await;
        for who in BOTH {
            let answer = search(app, who, &app.admin, "cobalt pigment").await;
            let shown = passages_of(&answer, record);
            assert_eq!(shown[0]["text"], "The cobalt pigment stains gloves.");
            assert_eq!(shown[0]["field"], "remarks", "{who:?}: {answer}");
        }

        let (status, answer) = app
            .request(
                Method::PATCH,
                &format!("/api/v1/admin/entities/{made}/fields/{remarks}"),
                Some(json!({ "is_sensitive": true })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        for who in BOTH {
            let answer = search(app, who, &app.admin, "cobalt pigment").await;
            assert!(!answer.to_string().contains("cobalt"), "{who:?}: {answer}");
        }
    });
}

/// D-589: a role can say which fields leave the system in bulk, and a model is
/// given its results that way. The person, who can open the note, sees the
/// text; the assistant working for them does not until the role lists it.
// feature: A25
// negative: search
#[test]
fn the_assistant_is_shown_only_fields_its_users_role_lists() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let (user, role) = user_who_reads(
            app,
            "listed",
            &[
                ("account", EVERYTHING),
                (NOTE, EVERYTHING),
                (FILE, EVERYTHING),
            ],
        )
        .await;
        sqlx::query("UPDATE role SET bulk_field_mode = 1 WHERE id = $1")
            .bind(role)
            .execute(app.db())
            .await
            .expect("a role that lists its fields");
        for (item, field) in [("note", "note_text"), ("file", "file")] {
            let item = office.item(item);
            let answer = search(app, Who::Person, &user, item.words).await;
            assert_eq!(missing(&answer, Who::Person, item), None, "{answer}");

            let word = item.words.split(' ').next().unwrap();
            let answer = search(app, Who::Assistant, &user, item.words).await;
            assert_eq!(
                answer["items"][0]["record_id"],
                json!(item.finds.1),
                "{answer}"
            );
            assert!(!answer.to_string().contains(word), "{answer}");

            sqlx::query(
                "INSERT INTO role_bulk_field \
                     (role_ref, entity_logicalname, attribute_logicalname, owner_layer) \
                 VALUES ($1, $2, $3, 'project')",
            )
            .bind(role)
            .bind(item.entity)
            .bind(field)
            .execute(app.db())
            .await
            .expect("a listed field");
            let answer = search(app, Who::Assistant, &user, item.words).await;
            assert_eq!(missing(&answer, Who::Assistant, item), None, "{answer}");
        }
    });
}
