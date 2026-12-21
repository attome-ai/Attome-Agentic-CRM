//! D24-T6: the enrichment provider catalogue. Every provider a deployment
//! may run, with what it is sent, where it processes it and its licence
//! terms, and for the paid ones the mapping from their answer to the CRM
//! pack's attributes, so turning one on is adding an integration connection
//! named as the provider with the customer's own credential: no mapping work.
//!
//! The code maps place a provider's industry code in ISIC Rev.4 at the
//! section level (NAICS sector or US SIC major group to the ISIC section,
//! the standard correspondence) and a country name in ISO 3166-1 alpha-2.
//! A finer industry class needs the official concordance tables, which are
//! not shipped; the registry gives the exact class for Saudi companies.
//!
//! No credential is in the catalogue: each customer adds theirs as the
//! connection's key, under its own contract with the provider.

use std::future::Future;
use std::pin::Pin;

use attome_integration::connector::adapters::enrichment_providers::{
    self as providers, Found, IndustryCode, ProviderClient,
};
use attome_integration::enrich::{EnrichmentSource, SourcedValue};
use attome_types::AppError;
use serde::Serialize;
use serde_json::{Value, json};

use super::free_sources::FETCH_TIMEOUT;

/// What a provider looks up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Facts about a company.
    Company,
    /// Facts about a person: runs only under `enrichment.contact_data`.
    Contact,
    /// Whether a person's email or phone works: personal data too.
    Verification,
}

/// One catalogue entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Provider {
    /// The provider's name: the `provider` of a run, the proposals'
    /// `source`, and the integration connection holding its credential.
    pub name: &'static str,
    pub label: &'static str,
    pub kind: Kind,
    /// The entities it enriches.
    pub entities: &'static [&'static str],
    /// Free (no per-call cost, `enrichment.free_sources`) or paid.
    pub free: bool,
    /// Where the provider processes what it is sent.
    pub processing_country: &'static str,
    /// The record's attributes sent to it.
    pub data_sent: &'static [&'static str],
    pub licence_terms_url: &'static str,
    /// The form of the connection's key, for a paid provider.
    pub credential: &'static str,
}

const COMPANY: &[&str] = &["account"];
const PEOPLE: &[&str] = &["contact", "lead"];

/// Every provider, free ones first.
pub const CATALOGUE: &[Provider] = &[
    Provider {
        name: "registry",
        label: "Saudi commercial register (Wathq)",
        kind: Kind::Company,
        entities: COMPANY,
        free: true,
        processing_country: "SA",
        data_sent: &["cr_number"],
        licence_terms_url: "https://developer.wathq.sa",
        credential: "the Wathq API key (connection `wathq`)",
    },
    Provider {
        name: "national_address",
        label: "National Address (SPL)",
        kind: Kind::Company,
        entities: COMPANY,
        free: true,
        processing_country: "SA",
        data_sent: &["hq_address"],
        licence_terms_url: "https://api.address.gov.sa",
        credential: "the National Address API key (connection `national_address`)",
    },
    Provider {
        name: "website",
        label: "The company's own website",
        kind: Kind::Company,
        entities: COMPANY,
        free: true,
        processing_country: "the company's host",
        data_sent: &["website"],
        licence_terms_url: "",
        credential: "none",
    },
    Provider {
        name: "dun_bradstreet",
        label: "Dun & Bradstreet (D&B Direct+)",
        kind: Kind::Company,
        entities: COMPANY,
        free: false,
        processing_country: "US",
        data_sent: &["name", "country", "website"],
        licence_terms_url: "https://www.dnb.com/utility-pages/terms-of-use.html",
        credential: "`<consumer key>:<consumer secret>`",
    },
    Provider {
        name: "apollo",
        label: "Apollo.io (organizations)",
        kind: Kind::Company,
        entities: COMPANY,
        free: false,
        processing_country: "US",
        data_sent: &["website"],
        licence_terms_url: "https://www.apollo.io/terms",
        credential: "the API key",
    },
    Provider {
        name: "zoominfo",
        label: "ZoomInfo (Enterprise API)",
        kind: Kind::Company,
        entities: COMPANY,
        free: false,
        processing_country: "US",
        data_sent: &["website"],
        licence_terms_url: "https://www.zoominfo.com/legal",
        credential: "`<username>:<password>`",
    },
    Provider {
        name: "apollo_people",
        label: "Apollo.io (people)",
        kind: Kind::Contact,
        entities: PEOPLE,
        free: false,
        processing_country: "US",
        data_sent: &["email"],
        licence_terms_url: "https://www.apollo.io/terms",
        credential: "the API key",
    },
    Provider {
        name: "email_verifier",
        label: "Email verification (ZeroBounce)",
        kind: Kind::Verification,
        entities: PEOPLE,
        free: false,
        processing_country: "US",
        data_sent: &["email"],
        licence_terms_url: "https://www.zerobounce.net/terms-of-use",
        credential: "the API key",
    },
    Provider {
        name: "phone_verifier",
        label: "Phone verification (Twilio Lookup)",
        kind: Kind::Verification,
        entities: PEOPLE,
        free: false,
        processing_country: "US",
        data_sent: &["mobile_phone"],
        licence_terms_url: "https://www.twilio.com/en-us/legal/tos",
        credential: "`<account SID>:<auth token>`",
    },
];

/// The catalogue entry named `name`.
pub fn provider(name: &str) -> Option<&'static Provider> {
    CATALOGUE.iter().find(|p| p.name == name)
}

/// Whether `name` sends people's data (a contact or verification provider).
pub fn is_personal(name: &str) -> bool {
    provider(name).is_some_and(|p| p.kind != Kind::Company)
}

/// The default API address of a paid provider.
pub fn default_base_url(name: &str) -> Option<&'static str> {
    Some(match name {
        "dun_bradstreet" => providers::DNB_BASE_URL,
        "apollo" | "apollo_people" => providers::APOLLO_BASE_URL,
        "zoominfo" => providers::ZOOMINFO_BASE_URL,
        "email_verifier" => providers::ZEROBOUNCE_BASE_URL,
        "phone_verifier" => providers::TWILIO_LOOKUP_BASE_URL,
        _ => return None,
    })
}

// ── code maps ────────────────────────────────────────────────────────────

/// The ISIC Rev.4 section of a NAICS code, by its sector (first two
/// digits). Pure.
pub fn isic_section_of_naics(code: &str) -> Option<&'static str> {
    let sector: u32 = code.trim().get(..2)?.parse().ok()?;
    Some(match sector {
        11 => "A",
        21 => "B",
        22 => "D",
        23 => "F",
        31..=33 => "C",
        42 | 44 | 45 => "G",
        48 | 49 => "H",
        51 => "J",
        52 => "K",
        53 => "L",
        54 | 55 => "M",
        56 => "N",
        61 => "P",
        62 => "Q",
        71 => "R",
        72 => "I",
        81 => "S",
        92 => "O",
        _ => return None,
    })
}

/// The ISIC Rev.4 section of a US SIC (1987) code, by its major group
/// (first two digits; computer services, 737, are information). Pure.
pub fn isic_section_of_sic(code: &str) -> Option<&'static str> {
    let code = code.trim();
    if code.starts_with("737") {
        return Some("J");
    }
    let group: u32 = code.get(..2)?.parse().ok()?;
    Some(match group {
        1..=9 => "A",
        10..=14 => "B",
        15..=17 => "F",
        20..=39 => "C",
        40..=47 => "H",
        48 => "J",
        49 => "D",
        50..=57 | 59 => "G",
        58 | 70 => "I",
        60..=64 | 67 => "K",
        65 => "L",
        72 | 76 | 86 | 89 => "S",
        73 => "N",
        75 => "G",
        78 => "J",
        79 | 84 => "R",
        80 | 83 => "Q",
        81 | 87 => "M",
        82 => "P",
        88 => "T",
        91..=97 => "O",
        _ => return None,
    })
}

/// The ISIC section of a provider's industry code. Pure.
pub fn isic_section(code: &IndustryCode) -> Option<&'static str> {
    match code {
        IndustryCode::Naics(c) => isic_section_of_naics(c),
        IndustryCode::Sic(c) => isic_section_of_sic(c),
    }
}

/// Country names (lower case) as providers write them, to ISO 3166-1
/// alpha-2: the Arab League, the GCC's main trading partners, and the
/// countries providers most often name.
const COUNTRIES: &[(&str, &str)] = &[
    ("saudi arabia", "SA"),
    ("kingdom of saudi arabia", "SA"),
    ("ksa", "SA"),
    ("united arab emirates", "AE"),
    ("uae", "AE"),
    ("qatar", "QA"),
    ("kuwait", "KW"),
    ("bahrain", "BH"),
    ("oman", "OM"),
    ("yemen", "YE"),
    ("iraq", "IQ"),
    ("jordan", "JO"),
    ("lebanon", "LB"),
    ("syria", "SY"),
    ("syrian arab republic", "SY"),
    ("palestine", "PS"),
    ("palestine, state of", "PS"),
    ("egypt", "EG"),
    ("sudan", "SD"),
    ("libya", "LY"),
    ("tunisia", "TN"),
    ("algeria", "DZ"),
    ("morocco", "MA"),
    ("mauritania", "MR"),
    ("somalia", "SO"),
    ("djibouti", "DJ"),
    ("comoros", "KM"),
    ("turkey", "TR"),
    ("turkiye", "TR"),
    ("türkiye", "TR"),
    ("iran", "IR"),
    ("pakistan", "PK"),
    ("india", "IN"),
    ("bangladesh", "BD"),
    ("sri lanka", "LK"),
    ("nepal", "NP"),
    ("philippines", "PH"),
    ("indonesia", "ID"),
    ("malaysia", "MY"),
    ("singapore", "SG"),
    ("thailand", "TH"),
    ("vietnam", "VN"),
    ("viet nam", "VN"),
    ("china", "CN"),
    ("hong kong", "HK"),
    ("taiwan", "TW"),
    ("japan", "JP"),
    ("south korea", "KR"),
    ("korea, republic of", "KR"),
    ("republic of korea", "KR"),
    ("australia", "AU"),
    ("new zealand", "NZ"),
    ("united states", "US"),
    ("united states of america", "US"),
    ("usa", "US"),
    ("canada", "CA"),
    ("mexico", "MX"),
    ("brazil", "BR"),
    ("argentina", "AR"),
    ("chile", "CL"),
    ("colombia", "CO"),
    ("united kingdom", "GB"),
    ("uk", "GB"),
    ("great britain", "GB"),
    ("ireland", "IE"),
    ("france", "FR"),
    ("germany", "DE"),
    ("netherlands", "NL"),
    ("the netherlands", "NL"),
    ("belgium", "BE"),
    ("luxembourg", "LU"),
    ("switzerland", "CH"),
    ("austria", "AT"),
    ("italy", "IT"),
    ("spain", "ES"),
    ("portugal", "PT"),
    ("greece", "GR"),
    ("cyprus", "CY"),
    ("malta", "MT"),
    ("sweden", "SE"),
    ("norway", "NO"),
    ("denmark", "DK"),
    ("finland", "FI"),
    ("iceland", "IS"),
    ("poland", "PL"),
    ("czechia", "CZ"),
    ("czech republic", "CZ"),
    ("hungary", "HU"),
    ("romania", "RO"),
    ("bulgaria", "BG"),
    ("ukraine", "UA"),
    ("russia", "RU"),
    ("russian federation", "RU"),
    ("south africa", "ZA"),
    ("nigeria", "NG"),
    ("kenya", "KE"),
    ("ethiopia", "ET"),
    ("ghana", "GH"),
];

/// A provider's country as ISO 3166-1 alpha-2: a two-letter code as it is,
/// a known name by the table. Pure.
pub fn country_code(country: &str) -> Option<String> {
    let trimmed = country.trim();
    if trimmed.len() == 2 && trimmed.chars().all(|c| c.is_ascii_alphabetic()) {
        return Some(trimmed.to_ascii_uppercase());
    }
    let lower = trimmed.to_lowercase();
    COUNTRIES
        .iter()
        .find(|(name, _)| *name == lower)
        .map(|(_, code)| (*code).to_owned())
}

/// A website's bare host: no scheme, `www.`, port or path. Pure.
pub fn domain_of(website: &str) -> Option<String> {
    let rest = website.trim();
    let rest = rest
        .split_once("://")
        .map_or(rest, |(_, after)| after)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let host = rest.rsplit('@').next().unwrap_or_default();
    let host = host.split(':').next().unwrap_or_default().to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    (host.contains('.') && !host.starts_with('.')).then_some(host)
}

// ── the source ───────────────────────────────────────────────────────────

fn text<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    record
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// A paid catalogue provider as an L9 source.
pub struct CatalogueSource<'c> {
    pub provider: &'static Provider,
    pub client: ProviderClient<'c>,
    /// Where the ISIC list is read; `None` proposes no industry code.
    pub db: Option<&'c attome_db::DbPool>,
    /// The country a D&B match assumes when the account names none.
    pub default_country: String,
}

impl std::fmt::Debug for CatalogueSource<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CatalogueSource")
            .field("provider", &self.provider.name)
            .finish_non_exhaustive()
    }
}

/// The proposals a provider's answer gives a record of `entity`: its
/// values, and the country as `country_code` where the entity has one.
/// Pure (the industry code is placed by the caller).
pub fn proposed(entity: &str, found: &Found) -> Vec<SourcedValue> {
    let mut values: Vec<SourcedValue> = found
        .values
        .iter()
        .map(|(field, value)| SourcedValue {
            field: field.clone(),
            value: value.clone(),
        })
        .collect();
    if PEOPLE.contains(&entity)
        && let Some(code) = found.country.as_deref().and_then(country_code)
    {
        values.push(SourcedValue {
            field: "country_code".into(),
            value: json!(code),
        });
    }
    values
}

type Lookup<'a> = Pin<Box<dyn Future<Output = Result<Vec<SourcedValue>, AppError>> + Send + 'a>>;

async fn bounded<T>(
    what: &str,
    call: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    // Two or three calls for a provider that signs in and matches first.
    tokio::time::timeout(FETCH_TIMEOUT * 3, call)
        .await
        .map_err(|_| AppError::Validation(format!("{what} did not answer within 30 seconds")))?
}

impl CatalogueSource<'_> {
    async fn ask(&self, record: &Value) -> Result<Option<Found>, AppError> {
        let c = &self.client;
        match self.provider.name {
            "apollo" => match text(record, "website").and_then(domain_of) {
                Some(domain) => c.apollo_company(&domain).await,
                None => Ok(None),
            },
            "zoominfo" => match text(record, "website") {
                Some(site) => c.zoominfo_company(site).await,
                None => Ok(None),
            },
            "dun_bradstreet" => {
                let Some(name) = text(record, "legal_name_en").or_else(|| text(record, "name"))
                else {
                    return Ok(None);
                };
                let country = text(record, "country")
                    .and_then(country_code)
                    .unwrap_or_else(|| self.default_country.clone());
                c.dnb_company(name, &country, text(record, "website")).await
            }
            "apollo_people" => match text(record, "email") {
                Some(email) => c.apollo_person(email).await,
                None => Ok(None),
            },
            "email_verifier" => match text(record, "email") {
                Some(email) => c.email_verdict(email).await,
                None => Ok(None),
            },
            "phone_verifier" => {
                match text(record, "mobile_phone").or_else(|| text(record, "phone")) {
                    Some(phone) => c.phone_verdict(phone).await,
                    None => Ok(None),
                }
            }
            other => Err(AppError::Validation(format!(
                "{other} is not a paid catalogue provider"
            ))),
        }
    }
}

impl EnrichmentSource for CatalogueSource<'_> {
    fn name(&self) -> &str {
        self.provider.name
    }

    fn lookup<'a>(&'a self, entity: &'a str, record: &'a Value) -> Lookup<'a> {
        Box::pin(async move {
            if !self.provider.entities.contains(&entity) {
                return Ok(Vec::new());
            }
            let Some(found) = bounded(self.provider.label, self.ask(record)).await? else {
                return Ok(Vec::new());
            };
            let mut values = proposed(entity, &found);
            if entity == "account"
                && let (Some(db), Some(section)) =
                    (self.db, found.industry.as_ref().and_then(isic_section))
                && let Some(id) = super::free_sources::isic_record(db, section).await?
            {
                values.push(SourcedValue {
                    field: "isic_code_ref".into(),
                    value: json!(id),
                });
            }
            Ok(values)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_provider_says_what_it_is_sent_and_where() {
        for p in CATALOGUE {
            assert!(!p.data_sent.is_empty(), "{}", p.name);
            assert!(!p.processing_country.is_empty(), "{}", p.name);
            assert!(!p.entities.is_empty(), "{}", p.name);
            if !p.free {
                assert!(p.licence_terms_url.starts_with("https://"), "{}", p.name);
                assert!(default_base_url(p.name).is_some(), "{}", p.name);
            }
        }
        let names: std::collections::HashSet<&str> = CATALOGUE.iter().map(|p| p.name).collect();
        assert_eq!(
            names.len(),
            CATALOGUE.len(),
            "a provider name is used twice"
        );
    }

    #[test]
    fn people_providers_are_personal_and_company_ones_are_not() {
        for name in ["apollo_people", "email_verifier", "phone_verifier"] {
            assert!(is_personal(name), "{name}");
        }
        for name in [
            "apollo",
            "zoominfo",
            "dun_bradstreet",
            "registry",
            "website",
        ] {
            assert!(!is_personal(name), "{name}");
        }
    }

    #[test]
    fn industry_codes_land_in_their_isic_section() {
        assert_eq!(isic_section_of_naics("541511"), Some("M"));
        assert_eq!(isic_section_of_naics("31"), Some("C"));
        assert_eq!(isic_section_of_naics("72"), Some("I"));
        assert_eq!(isic_section_of_naics("99"), None);
        assert_eq!(isic_section_of_sic("7372"), Some("J"));
        assert_eq!(isic_section_of_sic("7311"), Some("N"));
        assert_eq!(isic_section_of_sic("5812"), Some("I"));
        assert_eq!(isic_section_of_sic("2834"), Some("C"));
        assert_eq!(isic_section_of_sic("9999"), None);
    }

    #[test]
    fn countries_and_domains_normalise() {
        assert_eq!(country_code("Saudi Arabia").as_deref(), Some("SA"));
        assert_eq!(country_code(" sa ").as_deref(), Some("SA"));
        assert_eq!(country_code("United States").as_deref(), Some("US"));
        assert_eq!(country_code("Atlantis"), None);
        assert_eq!(
            domain_of("https://www.Acme.example/about?x=1").as_deref(),
            Some("acme.example")
        );
        assert_eq!(
            domain_of("acme.example:8443").as_deref(),
            Some("acme.example")
        );
        assert_eq!(domain_of("not a site"), None);
    }

    #[test]
    fn a_person_gets_a_country_code_and_an_account_does_not() {
        let found = Found {
            values: vec![("city".into(), json!("Riyadh"))],
            industry: None,
            country: Some("Saudi Arabia".into()),
        };
        let lead = proposed("lead", &found);
        assert!(
            lead.iter()
                .any(|v| v.field == "country_code" && v.value == json!("SA"))
        );
        let account = proposed("account", &found);
        assert!(account.iter().all(|v| v.field != "country_code"));
    }
}
