//! The searches people make every day, each made twice: by a person in the
//! search box, and by the assistant through its own tool.
//!
//! A search names one record and has to put it among the first three results.
//! The data is made up and goes in as a user's does: records through the record
//! API, then the indexer. So this covers what the tests of the parts cannot:
//! that a record saved in the ordinary way is found by what people type, by
//! both, whichever part of search finds it.
//!
//! What does not work yet is in [`NOT_YET`] with the reason, and has to keep
//! failing. This file says what search can do today, no more and no less.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::search::{BOTH, Who, indexed, search, titles};
use attome_testapp::{TestApp, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

/// How far down the page a record may be: on screen, without scrolling.
const FIRST_FEW: usize = 3;

const FALCON: &str = "Gulf Falcon Logistics";
const SADAF: &str = "Sadaf Marine Services";
const FITNESS: &str = "Average Joe Fitness";
const MANAMA: &str = "شركة المنامة للتجارة";
const NORTHWIND: &str = "Northwind Traders";
const DENTAL: &str = "Pearl Dental Clinic";
const BAKERY: &str = "Delmon Bakery";
const PERSON: &str = "Mohammed Hamza";
const TAX_FORM: &str = "Attachment 7";
const SECURITY_GUIDE: &str = "Attachment 8";
const LEASE: &str = "Attachment 9";
const TICKET: &str = "Cold room alarm";
const DEPOT: &str = "Depot BH-204 Hidd";

/// What people type, and the title of the record they mean.
const EVERYDAY: &[(&str, &[(&str, &str)])] = &[
    (
        "a whole name",
        &[
            ("Gulf Falcon Logistics", FALCON),
            ("Sadaf Marine Services", SADAF),
            ("Delmon Bakery", BAKERY),
            ("شركة المنامة للتجارة", MANAMA),
            ("Mohammed Hamza", PERSON),
            ("Average Joe Fitness", FITNESS),
            ("Pearl Dental Clinic", DENTAL),
        ],
    ),
    (
        "part of a name",
        &[
            ("falcon", FALCON),
            ("Delmon", BAKERY),
            ("المنامة", MANAMA),
            ("Sadaf", SADAF),
            ("Northwind", NORTHWIND),
        ],
    ),
    (
        "a name with a typo",
        &[
            ("Gulf Falcn", FALCON),
            ("Delmon Bakry", BAKERY),
            ("Nortwind Traders", NORTHWIND),
        ],
    ),
    (
        "a name in the other script or language",
        &[
            ("محمد", PERSON),
            ("محمد حمزة", PERSON),
            ("Manama Trading Company", MANAMA),
            ("مخبز دلمون", BAKERY),
        ],
    ),
    (
        "a phone number or an email address",
        &[
            ("+12025550142", FALCON),
            ("2025550142", FALCON),
            ("m.hamza@example.com", PERSON),
        ],
    ),
    (
        "a registration number",
        &[
            ("CR-90017-3", FALCON),
            ("CR-44120-1", SADAF),
            ("CR-70012-2", MANAMA),
        ],
    ),
    (
        "one or two words inside the record",
        &[
            ("Zebra", FALCON),
            ("Oracle NetSuite", SADAF),
            ("Muharraq", NORTHWIND),
        ],
    ),
    (
        "three or more words inside the record",
        &[("Mina Salman Port", SADAF), ("SAP Business One", FALCON)],
    ),
    (
        "a question",
        &[
            ("which customer uses Zebra scanners", FALCON),
            ("who is located in Muharraq", NORTHWIND),
            ("customers running Oracle NetSuite", SADAF),
        ],
    ),
    (
        "text inside a PDF",
        &[
            (
                "cybersecurity framework governance supply chain",
                SECURITY_GUIDE,
            ),
            ("Taxpayer Identification Number", TAX_FORM),
            ("backup withholding exempt payee", TAX_FORM),
        ],
    ),
    (
        "text inside a note",
        &[
            ("refrigerated warehouse roof leaked", FALCON),
            ("penalty clause for late shipments", FALCON),
            ("insurer inspection certificate", FALCON),
        ],
    ),
];

/// The searches of [`EVERYDAY`] that find nothing yet, and what is missing.
const NOT_YET: &[(&str, &str)] = &[
    (
        "محمد حمزة",
        "the ة a name ends with, which is not written in English",
    ),
    (
        "مخبز دلمون",
        "one word is a name and the other a translation",
    ),
    ("2025550142", "the number is stored with its country code"),
];

/// Names with the words that used to go wrong: plurals and "-ing", Arabic
/// companies, and names with a counting word in them, or inside one of theirs.
const COMPANIES: &[&str] = &[
    "Harbour Point Trading",
    "Coral Reef Holdings",
    "Silver Dune Foods",
    "Eastern Gate Motors",
    "Palm Grove Hotel",
    "Blue Lagoon Services",
    "Amber Tower Clinic",
    "Royal Crescent Properties",
    "Desert Rose Bakery",
    "Northern Star Textiles",
    "مؤسسة الخليج للمقاولات",
    "مجموعة البحرين العقارية",
    "مصنع اللؤلؤ للأغذية",
    "مكتب الرفاع للمحاماة",
    "عيادة النور الطبية",
    "مطاعم الديرة الشعبية",
    "مدرسة المحرق الخاصة",
    "Discount Office Supplies",
    "Account Officer Training",
    "شركة البحر المتوسط",
    "مجموعة الفارس",
    "Gulf Group",
];

/// The app and what the tests search in it.
struct Office {
    app: TestApp,
    /// The number the platform gave [`Office::visit`] under a numbering rule.
    visit_number: String,
    /// The title of a record of an entity nobody but its maker knows, in a
    /// field whose name says nothing about numbers.
    visit: String,
}

async fn created(app: &TestApp, path: &str, body: Value) -> Value {
    let (status, answer) = app.request(Method::POST, path, Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{path}: {answer}");
    answer
}

fn id_of(answer: &Value) -> String {
    answer["id"].as_str().expect("an id").to_owned()
}

/// A document on `account`, with `text` as what was read out of its file.
async fn attached(app: &TestApp, account: &str, name: &str, text: &str) {
    let document = created(
        app,
        "/api/v1/attome_document",
        json!({ "name": name, "entity_name": "account", "record_id": account, "folder": "/" }),
    )
    .await;
    let key = format!("test/{}.pdf", id_of(&document));
    sqlx::query(
        "INSERT INTO document_text (file_key, format, content_text) VALUES ($1, 'pdf', $2)",
    )
    .bind(&key)
    .bind(text)
    .execute(app.db())
    .await
    .expect("the file's text");
    sqlx::query("UPDATE attome_document SET file = $1 WHERE id = $2::uuid")
        .bind(&key)
        .bind(id_of(&document))
        .execute(app.db())
        .await
        .expect("the document's file");
}

/// A contract of 60 pages and about 21,000 words, with a list of parts that
/// goes on from page to page.
fn lease() -> String {
    let page = |number: usize| {
        let parts: Vec<String> = (0..10)
            .map(|part| format!("Part PL-{}", 1000 + number * 10 + part))
            .collect();
        let more = match number {
            30 => "A crane that leaves the harbour is no longer a crane of the harbour.",
            58 => "The harbour crane is repaired by the landlord in spring.",
            _ => "",
        };
        let rent = "The tenant pays the rent on the first day and the landlord sends a receipt.";
        format!("{}\n\n{more}\n\n{}", [rent; 22].join(" "), parts.join("\n"))
    };
    (1..=60).map(page).collect::<Vec<_>>().join("\u{c}")
}

/// An entity whose records the platform numbers, with one record: its title
/// and the number it was given.
async fn numbered_visit(app: &TestApp) -> (String, String) {
    let entity = format!("visit_{}", &Uuid::now_v7().simple().to_string()[20..]);
    let made = created(
        app,
        "/api/v1/admin/entities",
        json!({ "logicalname": entity, "name": entity, "primary_name_attribute": "title" }),
    )
    .await;
    for field in ["title", "tag"] {
        created(
            app,
            &format!("/api/v1/admin/entities/{}/fields", id_of(&made)),
            json!({ "logicalname": field, "name": field, "field_type": "text" }),
        )
        .await;
    }
    let registry = attome_core::build_registry(app.db()).await.unwrap();
    app.state.entities.swap(registry);
    created(
        app,
        "/api/v1/autovalue",
        json!({
            "name": "Visit number", "entity_logicalname": entity,
            "attribute_logicalname": "tag", "format": "VS-{YYYY}-{DDDDD}",
            "initial_value": 41, "next_value": 41, "reset_scope": "never",
        }),
    )
    .await;
    let title = "Quarterly walk round".to_owned();
    let path = format!("/api/v1/{entity}");
    let visit = created(app, &path, json!({ "title": title })).await;
    let number: String = sqlx::query_scalar(&format!(
        "SELECT tag::text FROM {} WHERE id = $1::uuid",
        attome_core::quote_ident(&entity)
    ))
    .bind(id_of(&visit))
    .fetch_one(app.db())
    .await
    .expect("the number the record was given");
    assert!(number.starts_with("VS-"), "{number}");
    (title, number)
}

async fn build() -> Option<Office> {
    let app = TestApp::start().await?;
    app.install_packs(&["crm"]).await;

    let falcon = created(
        &app,
        "/api/v1/account",
        json!({
            "name": FALCON, "cr_number": "CR-90017-3", "phone": "+12025550142",
            "hq_address": "Building 12, Road 1705, Manama",
            "technologies": "SAP Business One, Zebra scanners",
        }),
    )
    .await;
    for account in [
        json!({
            "name": SADAF, "cr_number": "CR-44120-1", "hq_address": "Mina Salman Port",
            "technologies": "Oracle NetSuite",
        }),
        json!({ "name": FITNESS, "cr_number": "CR-55501-9" }),
        json!({
            "name": MANAMA, "legal_name_en": "Manama Trading Company",
            "cr_number": "CR-70012-2",
        }),
        json!({ "name": NORTHWIND, "hq_address": "Muharraq Industrial Area" }),
        json!({ "name": DENTAL, "cr_number": "CR-31888-4" }),
        json!({ "name": BAKERY, "cr_number": "CR-22017-8" }),
        json!({ "name": DEPOT }),
    ] {
        created(&app, "/api/v1/account", account).await;
    }
    for name in COMPANIES {
        created(&app, "/api/v1/account", json!({ "name": name })).await;
    }
    created(
        &app,
        "/api/v1/contact",
        json!({ "full_name": PERSON, "email": "m.hamza@example.com" }),
    )
    .await;
    created(
        &app,
        "/api/v1/service_ticket",
        json!({
            "ticket_number": "CS-2026-00001", "title": TICKET,
            "description": "The compressor trips after ten minutes and the room warms up.",
            "requester_id": app.admin.id, "priority": "medium", "status": "new",
        }),
    )
    .await;
    created(
        &app,
        "/api/v1/note",
        json!({
            "title": "Call with the operations manager",
            "entity_name": "account", "record_id": id_of(&falcon),
            "note_text": "The refrigerated warehouse roof leaked in October, so their insurer \
                          asked for a new inspection certificate. They want to talk about the \
                          penalty clause for late shipments.",
        }),
    )
    .await;
    attached(
        &app,
        &id_of(&falcon),
        SECURITY_GUIDE,
        "A cybersecurity framework in two parts. The first is governance: who decides, who \
         reports, and who answers for it. The second is the supply chain, from choosing a \
         supplier to the last day of the contract.",
    )
    .await;
    attached(
        &app,
        &id_of(&falcon),
        TAX_FORM,
        "Write your Taxpayer Identification Number in the first box. A payment can be subject \
         to backup withholding unless the exempt payee box is ticked.",
    )
    .await;
    attached(&app, &id_of(&falcon), LEASE, &lease()).await;
    let (visit, visit_number) = numbered_visit(&app).await;
    indexed(&app).await;
    Some(Office {
        app,
        visit_number,
        visit,
    })
}

/// The office the tests of this file share. `None` without a test database.
async fn office() -> Option<&'static Office> {
    static OFFICE: tokio::sync::OnceCell<Option<Office>> = tokio::sync::OnceCell::const_new();
    OFFICE.get_or_init(build).await.as_ref()
}

/// Makes every search as both, and fails with a line for each that does not go
/// as expected: found among the first few, or, when it is in [`NOT_YET`], not.
async fn check(app: &TestApp, searches: &[(&str, &str, &str)]) {
    let mut wrong = Vec::new();
    for who in BOTH {
        for (kind, query, title) in searches {
            let answer = search(app, who, &app.admin, query).await;
            let shown = titles(&answer);
            let found = shown.iter().take(FIRST_FEW).any(|t| t == title);
            let not_yet = NOT_YET.iter().find(|(q, _)| q == query);
            match (found, not_yet) {
                (true, None) | (false, Some(_)) => {}
                (false, None) => wrong.push(format!(
                    "{who:?}, {kind}: {query:?} does not find {title:?} but {shown:?}"
                )),
                (true, Some((_, why))) => wrong.push(format!(
                    "{who:?}, {kind}: {query:?} works now, so take it off NOT_YET ({why})"
                )),
            }
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

// feature: A25
#[test]
fn everyday_searches_find_the_record_they_are_about() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let searches: Vec<_> = EVERYDAY
            .iter()
            .flat_map(|(kind, list)| list.iter().map(|(query, title)| (*kind, *query, *title)))
            .collect();
        for (query, _) in NOT_YET {
            assert!(searches.iter().any(|s| s.1 == *query), "{query}");
        }
        check(&office.app, &searches).await;
    });
}

/// A name finds its record whatever words it is made of, whole or by its last
/// two.
// feature: A25
#[test]
fn every_kind_of_company_name_is_found() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let ends: Vec<(String, &str)> = COMPANIES
            .iter()
            .filter_map(|name| {
                let words: Vec<&str> = name.split_whitespace().collect();
                (words.len() > 2).then(|| (words[words.len() - 2..].join(" "), *name))
            })
            .collect();
        let mut searches: Vec<(&str, &str, &str)> = COMPANIES
            .iter()
            .map(|name| ("a whole name", *name, *name))
            .collect();
        searches.extend(
            ends.iter()
                .map(|(end, name)| ("the end of a name", end.as_str(), *name)),
        );
        searches.extend([
            (
                "part of a name",
                "account officer",
                "Account Officer Training",
            ),
            (
                "part of a name",
                "discount offers",
                "Discount Office Supplies",
            ),
            ("part of a name", "مجموعة", "مجموعة الفارس"),
            ("part of a name", "مجموعة", "مجموعة البحرين العقارية"),
            ("another spelling", "Mohamed Hamza", PERSON),
        ]);
        check(&office.app, &searches).await;
    });
}

/// A record is found by the number it is known by, however it is written, and
/// that record comes first.
// feature: A25
#[test]
fn a_number_finds_the_record_it_belongs_to() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let bare = office.visit_number.replace('-', "");
        let spaced = office.visit_number.replace('-', " ").to_lowercase();
        for who in BOTH {
            for (query, title) in [
                ("CS-2026-00001", TICKET),
                ("cs202600001", TICKET),
                ("cs 2026 00001", TICKET),
                ("CS-٢٠٢٦-٠٠٠٠١", TICKET),
                (office.visit_number.as_str(), office.visit.as_str()),
                (bare.as_str(), office.visit.as_str()),
                (spaced.as_str(), office.visit.as_str()),
                ("BH-204", DEPOT),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                assert_eq!(titles(&answer).first(), Some(&title), "{who:?}: {query}");
                assert!(
                    answer.get("relaxed").is_none(),
                    "{who:?}: {query}: {answer}"
                );
            }
            // One that is nowhere is not a typo for another.
            for query in ["CS-2026-00002", "BH-205"] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                assert_eq!(titles(&answer), Vec::<&str>::new(), "{who:?}: {query}");
            }
        }
    });
}

/// Quotes mean these words in this order, and a minus means none of this word,
/// in the text of a record as much as in its title.
// feature: A25
#[test]
fn quotes_and_exclusions_read_the_whole_record() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        for who in BOTH {
            for (query, found) in [
                ("\"compressor trips\"", true),
                ("\"trips compressor\"", false),
                ("compressor \"warms up\"", true),
                ("compressor", true),
                ("compressor -trips", false),
                ("compressor -trip", false),
                // By word: these letters are inside `compressor`.
                ("compressor -press", true),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                let shown = titles(&answer);
                assert_eq!(
                    shown.contains(&TICKET),
                    found,
                    "{who:?}: {query}: {shown:?}"
                );
            }
        }
    });
}

/// Words that stand together are found on every page of a long file, and so is
/// a part number, though PostgreSQL keeps only the first places of a word. The
/// page shown is the one that has them together, not one that has them more
/// often.
// feature: A25
#[test]
fn quotes_and_numbers_are_found_on_the_last_pages_of_a_long_file() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        for who in BOTH {
            for (query, found) in [
                (
                    "\"harbour crane\"",
                    Some((58, "The harbour crane is repaired")),
                ),
                (
                    "landlord \"harbour crane\"",
                    Some((58, "The harbour crane is repaired")),
                ),
                ("PL-1403", Some((40, "Part PL-1403"))),
                ("\"crane harbour\"", None),
                ("PL-1403-1404", None),
                ("landlord -\"harbour crane\"", None),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                let Some((page, text)) = found else {
                    assert!(
                        !titles(&answer).contains(&LEASE),
                        "{who:?}: {query}: {answer}"
                    );
                    continue;
                };
                assert_eq!(titles(&answer), [LEASE], "{who:?}: {query}");
                let passage = &answer["items"][0]["passages"][0];
                assert_eq!(passage["page"], page, "{who:?}: {query}: {passage}");
                let shown = passage["text"].as_str().unwrap_or_default();
                assert!(shown.contains(text), "{who:?}: {query}: {shown}");
            }
        }
    });
}

/// A result shows the text it was found by. A person is not shown what the title
/// says already; the assistant is told something about every record, so that it
/// need not open each to see what it is.
// feature: A25
#[test]
fn a_result_shows_what_it_was_found_by() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        for who in BOTH {
            for (query, title, shown, marked) in [
                ("Zebra", FALCON, "SAP Business One, Zebra scanners", "Zebra"),
                (
                    "who is located in Muharraq",
                    NORTHWIND,
                    "Muharraq Industrial Area",
                    "Muharraq",
                ),
                ("+12025550142", FALCON, "+12025550142", "+12025550142"),
                ("cr 90017 3", FALCON, "CR-90017-3", "CR-90017-3"),
                (
                    "Manama Trading Company",
                    MANAMA,
                    "Manama Trading Company",
                    "Manama",
                ),
                (
                    "penalty clause for late shipments",
                    FALCON,
                    "They want to talk about the penalty clause for late shipments.",
                    "penalty",
                ),
                (
                    "exempt payee",
                    TAX_FORM,
                    "unless the exempt payee box is ticked.",
                    "exempt",
                ),
            ] {
                let answer = search(app, who, &app.admin, query).await;
                let hit = answer["items"]
                    .as_array()
                    .expect("items")
                    .iter()
                    .find(|hit| hit["title"] == title)
                    .unwrap_or_else(|| panic!("{who:?}: {query}: {answer}"));
                let passage = &hit["passages"][0];
                let text = passage["text"].as_str().unwrap_or_default();
                assert!(text.contains(shown), "{who:?}: {query}: {hit}");
                // A mark counts as JavaScript does.
                let first = passage["marks"][0]["start"].as_u64().map(|start| {
                    let units: Vec<u16> = text.encode_utf16().skip(start as usize).collect();
                    String::from_utf16(&units).expect("a mark begins a character")
                });
                match who {
                    Who::Person => assert!(
                        first.as_ref().is_some_and(|rest| rest.starts_with(marked)),
                        "{query}: {first:?}: {hit}"
                    ),
                    Who::Assistant => assert_eq!(first, None, "{query}: {hit}"),
                }
            }
            for query in ["Gulf Falcon Logistics", "Gulf Fal", "falcon"] {
                let answer = search(app, who, &app.admin, query).await;
                assert_eq!(titles(&answer).first(), Some(&FALCON), "{who:?}: {query}");
                assert_eq!(
                    answer["items"][0]["passages"].is_array(),
                    who == Who::Assistant,
                    "{who:?}: {query}: {answer}"
                );
            }
        }
    });
}

/// What is only close says so, and so does a page of results that was asked for
/// a number. The assistant is told in words as well.
// feature: A25
#[test]
fn an_answer_that_is_not_quite_one_says_so() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        for who in BOTH {
            for (query, title, close, counting) in [
                ("Gulf Falcon Logistics", FALCON, false, false),
                ("Average Joe Fitness", FITNESS, false, true),
                ("Nortwind Traders", NORTHWIND, true, false),
                ("which customer uses Zebra scanners", FALCON, true, false),
                ("how many customers run Oracle NetSuite", SADAF, true, true),
            ] {
                let answer = search(&office.app, who, &office.app.admin, query).await;
                let shown = titles(&answer);
                assert!(
                    shown.iter().take(FIRST_FEW).any(|t| *t == title),
                    "{who:?}: {query}: {shown:?}"
                );
                assert_eq!(
                    answer["relaxed"] == json!(true),
                    close,
                    "{who:?}: {query}: {answer}"
                );
                assert_eq!(
                    answer["route_hint"]["tool"] == json!("query.execute"),
                    counting,
                    "{who:?}: {query}: {answer}"
                );
                assert_eq!(
                    answer["note"].is_string(),
                    who == Who::Assistant && (close || counting),
                    "{who:?}: {query}: {answer}"
                );
            }
        }
    });
}

/// Nothing above is a way round permissions: someone who may read none of these
/// records is told, for every search, that there is nothing.
// feature: A25
// negative: search
#[test]
fn someone_without_access_finds_nothing() {
    attome_testkit::run_shared(async {
        let Some(office) = office().await else {
            return;
        };
        let app = &office.app;
        let outsider = seed_user(app.db(), "everyday-outsider").await;
        let queries = EVERYDAY
            .iter()
            .flat_map(|(_, list)| list.iter().map(|(query, _)| *query))
            .chain(COMPANIES.iter().copied())
            .chain([
                "CS-2026-00001",
                "BH-204",
                "\"compressor trips\"",
                office.visit_number.as_str(),
            ]);
        for query in queries {
            let answer = search(app, Who::Person, &outsider, query).await;
            assert_eq!(titles(&answer), Vec::<&str>::new(), "{query}: {answer}");
            assert_eq!(
                answer["total"],
                json!({ "kind": "exact", "value": 0 }),
                "{query}: {answer}"
            );
            assert_eq!(answer["facets"]["entity"], json!([]), "{query}: {answer}");
            assert!(answer.get("relaxed").is_none(), "{query}: {answer}");
        }
    });
}
