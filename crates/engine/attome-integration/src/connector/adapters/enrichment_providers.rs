//! D24-T6: the paid enrichment providers of the catalogue, each called with
//! the customer's own credential (an integration connection) and answered as
//! the attributes of the CRM pack (D24-T2). `attome_sales::enrichment::catalogue`
//! names them, says what each is sent and where it processes it, and turns a
//! [`Found`] into proposals.
//!
//! | Provider | Asked by | Answers |
//! |---|---|---|
//! | `dun_bradstreet` (D&B Direct+) | the account's name and country, then its D-U-N-S | the company profile (`companyinfo_L2_v1`) |
//! | `apollo` (Apollo.io) | the account's website domain | the organization |
//! | `apollo_people` (Apollo.io) | the contact's or lead's email | the person |
//! | `zoominfo` (ZoomInfo Enterprise API) | the account's website | the company |
//! | `email_verifier` (ZeroBounce) | the contact's or lead's email | whether it is deliverable |
//! | `phone_verifier` (Twilio Lookup v2) | the contact's or lead's mobile number | whether it is valid, in E.164 |
//!
//! Each mapping is a pure function over the provider's documented answer
//! (`*_values`), tested with an answer of that shape. None was run against a
//! live account when written: the first customer turning one on checks it.
//! A 404 (or an empty match) is "not known"; a refused key, a refused lookup
//! and a rate limit are errors the run reports.

use base64::Engine as _;
use serde_json::{Value, json};

use crate::connector::sdk::{Request, Secret, Transport};
use attome_types::AppError;

/// An industry code a provider gave, for the catalogue to place in ISIC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IndustryCode {
    /// A NAICS code (any length).
    Naics(String),
    /// A US SIC (1987) code.
    Sic(String),
}

/// What a provider knows about one record.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Found {
    /// `(attribute, value)` pairs, already in the attribute's form.
    pub values: Vec<(String, Value)>,
    /// The primary industry code, when the provider gave one.
    pub industry: Option<IndustryCode>,
    /// The country as the provider wrote it (a name or an ISO code).
    pub country: Option<String>,
}

impl Found {
    fn push(&mut self, field: &str, value: Option<Value>) {
        if let Some(value) = value {
            self.values.push((field.to_owned(), value));
        }
    }
}

/// Default API addresses; a connection's base URL replaces them.
pub const DNB_BASE_URL: &str = "https://plus.dnb.com";
pub const APOLLO_BASE_URL: &str = "https://api.apollo.io";
pub const ZOOMINFO_BASE_URL: &str = "https://api.zoominfo.com";
pub const ZEROBOUNCE_BASE_URL: &str = "https://api.zerobounce.net";
pub const TWILIO_LOOKUP_BASE_URL: &str = "https://lookups.twilio.com";

/// The lowest D&B match confidence (1 to 10) taken as the same company.
pub const DNB_MIN_CONFIDENCE: i64 = 7;

fn text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_owned()).filter(|s| !s.is_empty()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn text_at(v: &Value, pointer: &str) -> Option<String> {
    v.pointer(pointer).and_then(text)
}

fn number_at(v: &Value, pointer: &str) -> Option<f64> {
    let found = v.pointer(pointer)?;
    found
        .as_f64()
        .or_else(|| found.as_str().and_then(|s| s.trim().parse().ok()))
}

/// The CRM pack's `employee_band` choice for a head count. Pure.
pub fn employee_band(count: f64) -> Option<&'static str> {
    if !(count.is_finite() && count >= 1.0) {
        return None;
    }
    Some(match count as u64 {
        0..=10 => "1-10",
        11..=50 => "11-50",
        51..=200 => "51-200",
        201..=500 => "201-500",
        501..=1000 => "501-1000",
        1001..=5000 => "1001-5000",
        _ => "5000+",
    })
}

/// The CRM pack's `revenue_band` choice for a yearly revenue in US dollars.
/// Pure.
pub fn revenue_band(usd: f64) -> Option<&'static str> {
    if !(usd.is_finite() && usd > 0.0) {
        return None;
    }
    Some(if usd < 1e6 {
        "<1M"
    } else if usd < 1e7 {
        "1M-10M"
    } else if usd < 5e7 {
        "10M-50M"
    } else if usd < 2.5e8 {
        "50M-250M"
    } else {
        "250M+"
    })
}

/// A four-digit year from a year, a date or a date-time. Pure.
pub fn year_of(v: &str) -> Option<i64> {
    let digits: String = v.trim().chars().take(4).collect();
    let year: i64 = digits.parse().ok()?;
    (1600..=2100).contains(&year).then_some(year)
}

/// Lines of the non-empty values, as the pack's multi-line text fields hold
/// them. Pure.
fn lines(values: impl IntoIterator<Item = String>) -> Option<Value> {
    let mut seen: Vec<String> = Vec::new();
    for v in values {
        if !v.is_empty() && !seen.contains(&v) {
            seen.push(v);
        }
    }
    (!seen.is_empty()).then(|| json!(seen.join("\n")))
}

/// A provider answer as JSON (`None`: not known), or why it was refused.
pub fn parse_answer(provider: &str, status: u16, body: &str) -> Result<Option<Value>, AppError> {
    let value: Option<Value> = serde_json::from_str(body).ok();
    let reason = || {
        value
            .as_ref()
            .and_then(|v| {
                v.get("message")
                    .or_else(|| v.get("error"))
                    .or_else(|| v.pointer("/error/errorMessage"))
            })
            .and_then(Value::as_str)
            .unwrap_or("no reason given")
            .chars()
            .take(300)
            .collect::<String>()
    };
    match status {
        404 => Ok(None),
        401 | 403 => Err(AppError::Validation(format!(
            "{provider} refused the credential: {}",
            reason()
        ))),
        400 | 422 => Err(AppError::Validation(format!(
            "{provider} refused the lookup: {}",
            reason()
        ))),
        429 => Err(AppError::TooManyRequests {
            retry_after_secs: None,
        }),
        s if s >= 400 => Err(AppError::internal(format!("{provider} answered {s}"))),
        _ => value
            .map(Some)
            .ok_or_else(|| AppError::internal(format!("{provider} answered no JSON"))),
    }
}

fn encode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// `user:secret` split for providers whose credential is two parts.
fn pair(secret: &Secret, provider: &str, what: &str) -> Result<(String, String), AppError> {
    secret
        .wire_value()
        .split_once(':')
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
        .filter(|(a, b)| !a.is_empty() && !b.is_empty())
        .ok_or_else(|| {
            AppError::Validation(format!(
                "the {provider} connection's key is `{what}`, the two parts joined by `:`"
            ))
        })
}

fn basic(user: &str, secret: &str) -> String {
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{user}:{secret}"))
    )
}

/// One provider's client: its base URL, the customer's credential and the
/// deployment's transport.
pub struct ProviderClient<'a> {
    base_url: String,
    key: Secret,
    transport: &'a dyn Transport,
}

impl std::fmt::Debug for ProviderClient<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProviderClient")
            .field("base_url", &self.base_url)
            .finish_non_exhaustive()
    }
}

impl<'a> ProviderClient<'a> {
    pub fn new(base_url: &str, key: Secret, transport: &'a dyn Transport) -> Self {
        ProviderClient {
            base_url: base_url.trim_end_matches('/').to_owned(),
            key,
            transport,
        }
    }

    async fn call(
        &self,
        provider: &str,
        method: &str,
        path: &str,
        headers: Vec<(String, String)>,
        body: Option<Value>,
    ) -> Result<Option<Value>, AppError> {
        let mut headers = headers;
        headers.push(("Accept".into(), "application/json".into()));
        if body.is_some() {
            headers.push(("Content-Type".into(), "application/json".into()));
        }
        let answer = self
            .transport
            .send(Request {
                method: method.into(),
                url: format!("{}{path}", self.base_url),
                headers,
                body: body.map(|b| b.to_string()),
            })
            .await?;
        parse_answer(provider, answer.status, &answer.body)
    }

    /// Apollo's organization for a website domain.
    pub async fn apollo_company(&self, domain: &str) -> Result<Option<Found>, AppError> {
        let answer = self
            .call(
                "apollo",
                "GET",
                &format!("/api/v1/organizations/enrich?domain={}", encode(domain)),
                vec![("X-Api-Key".into(), self.key.wire_value().to_owned())],
                None,
            )
            .await?;
        Ok(answer.as_ref().and_then(apollo_company_values))
    }

    /// Apollo's person for an email address.
    pub async fn apollo_person(&self, email: &str) -> Result<Option<Found>, AppError> {
        let answer = self
            .call(
                "apollo_people",
                "POST",
                "/api/v1/people/match",
                vec![("X-Api-Key".into(), self.key.wire_value().to_owned())],
                Some(json!({ "email": email, "reveal_personal_emails": false })),
            )
            .await?;
        Ok(answer.as_ref().and_then(apollo_person_values))
    }

    /// ZoomInfo's company for a website. The credential is
    /// `username:password`, exchanged for a token per call.
    pub async fn zoominfo_company(&self, website: &str) -> Result<Option<Found>, AppError> {
        let (username, password) = pair(&self.key, "zoominfo", "username:password")?;
        let token = self
            .call(
                "zoominfo",
                "POST",
                "/authenticate",
                Vec::new(),
                Some(json!({ "username": username, "password": password })),
            )
            .await?
            .and_then(|v| text_at(&v, "/jwt"))
            .ok_or_else(|| AppError::Validation("zoominfo gave no token".into()))?;
        let answer = self
            .call(
                "zoominfo",
                "POST",
                "/enrich/company",
                vec![("Authorization".into(), format!("Bearer {token}"))],
                Some(json!({
                    "matchCompanyInput": [{ "companyWebsite": website }],
                    "outputFields": [
                        "name", "website", "phone", "employeeCount", "foundedYear",
                        "street", "city", "state", "zipCode", "country",
                        "sicCodes", "naicsCodes", "logo", "socialMediaUrls"
                    ]
                })),
            )
            .await?;
        Ok(answer.as_ref().and_then(zoominfo_company_values))
    }

    /// D&B's company profile for a name in a country (ISO 3166 alpha-2),
    /// matched first; a match below [`DNB_MIN_CONFIDENCE`] is "not known".
    /// The credential is `key:secret`, exchanged for a token per call.
    pub async fn dnb_company(
        &self,
        name: &str,
        country: &str,
        website: Option<&str>,
    ) -> Result<Option<Found>, AppError> {
        let (key, secret) = pair(&self.key, "dun_bradstreet", "key:secret")?;
        let token = self
            .call(
                "dun_bradstreet",
                "POST",
                "/v2/token",
                vec![("Authorization".into(), basic(&key, &secret))],
                Some(json!({ "grant_type": "client_credentials" })),
            )
            .await?
            .and_then(|v| text_at(&v, "/access_token"))
            .ok_or_else(|| AppError::Validation("dun_bradstreet gave no token".into()))?;
        let auth: Vec<(String, String)> = vec![("Authorization".into(), format!("Bearer {token}"))];
        let mut path = format!(
            "/v1/match/cleanseMatch?name={}&countryISOAlpha2Code={}",
            encode(name),
            encode(country)
        );
        if let Some(url) = website {
            path.push_str(&format!("&url={}", encode(url)));
        }
        let matched = self
            .call("dun_bradstreet", "GET", &path, auth.clone(), None)
            .await?;
        let Some(duns) = matched.as_ref().and_then(dnb_matched_duns) else {
            return Ok(None);
        };
        let answer = self
            .call(
                "dun_bradstreet",
                "GET",
                &format!("/v1/data/duns/{}?blockIDs=companyinfo_L2_v1", encode(&duns)),
                auth,
                None,
            )
            .await?;
        Ok(answer.as_ref().and_then(dnb_company_values))
    }

    /// ZeroBounce's verdict on an email address.
    pub async fn email_verdict(&self, email: &str) -> Result<Option<Found>, AppError> {
        let answer = self
            .call(
                "email_verifier",
                "GET",
                &format!(
                    "/v2/validate?api_key={}&email={}&ip_address=",
                    encode(self.key.wire_value()),
                    encode(email)
                ),
                Vec::new(),
                None,
            )
            .await?;
        Ok(answer.as_ref().and_then(zerobounce_values))
    }

    /// Twilio Lookup's verdict on a phone number. The credential is
    /// `account_sid:auth_token`.
    pub async fn phone_verdict(&self, phone: &str) -> Result<Option<Found>, AppError> {
        let (sid, token) = pair(&self.key, "phone_verifier", "account_sid:auth_token")?;
        let answer = self
            .call(
                "phone_verifier",
                "GET",
                &format!("/v2/PhoneNumbers/{}", encode(phone)),
                vec![("Authorization".into(), basic(&sid, &token))],
                None,
            )
            .await?;
        Ok(answer.as_ref().and_then(twilio_lookup_values))
    }
}

/// Apollo's `organization` as account attributes. Pure.
pub fn apollo_company_values(answer: &Value) -> Option<Found> {
    let org = answer.get("organization").filter(|o| o.is_object())?;
    let mut found = Found::default();
    found.push("website", text_at(org, "/website_url").map(Value::from));
    found.push(
        "phone",
        text_at(org, "/primary_phone/number")
            .or_else(|| text_at(org, "/phone"))
            .map(Value::from),
    );
    found.push(
        "founded_year",
        number_at(org, "/founded_year").map(|y| json!(y as i64)),
    );
    found.push(
        "employee_band",
        number_at(org, "/estimated_num_employees")
            .and_then(employee_band)
            .map(Value::from),
    );
    found.push(
        "revenue_band",
        number_at(org, "/annual_revenue")
            .and_then(revenue_band)
            .map(Value::from),
    );
    found.push("logo_url", text_at(org, "/logo_url").map(Value::from));
    found.push(
        "social_links",
        lines(
            ["/linkedin_url", "/twitter_url", "/facebook_url"]
                .iter()
                .filter_map(|p| text_at(org, p)),
        ),
    );
    found.push(
        "technologies",
        org.get("technology_names")
            .and_then(Value::as_array)
            .and_then(|a| lines(a.iter().filter_map(text))),
    );
    found.push("hq_address", text_at(org, "/raw_address").map(Value::from));
    found.industry = org
        .get("naics_codes")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find_map(text))
        .map(IndustryCode::Naics)
        .or_else(|| {
            org.get("sic_codes")
                .and_then(Value::as_array)
                .and_then(|a| a.iter().find_map(text))
                .map(IndustryCode::Sic)
        });
    found.country = text_at(org, "/country");
    Some(found)
}

/// Apollo's seniority as the pack's `seniority` choice. Pure.
pub fn apollo_seniority(s: &str) -> Option<&'static str> {
    Some(match s.trim() {
        "owner" | "founder" | "partner" => "owner",
        "c_suite" => "c_level",
        "vp" => "vp",
        "head" | "director" => "director",
        "manager" => "manager",
        "senior" => "senior",
        "entry" | "intern" => "entry",
        _ => return None,
    })
}

/// Apollo's `person` as contact or lead attributes. Pure.
pub fn apollo_person_values(answer: &Value) -> Option<Found> {
    let person = answer.get("person").filter(|p| p.is_object())?;
    let mut found = Found::default();
    found.push(
        "department",
        person
            .get("departments")
            .and_then(Value::as_array)
            .and_then(|a| a.iter().find_map(text))
            .map(|d| json!(d.replace('_', " "))),
    );
    found.push(
        "seniority",
        text_at(person, "/seniority")
            .as_deref()
            .and_then(apollo_seniority)
            .map(Value::from),
    );
    found.push(
        "linkedin_url",
        text_at(person, "/linkedin_url").map(Value::from),
    );
    found.push("city", text_at(person, "/city").map(Value::from));
    found.country = text_at(person, "/country");
    Some(found)
}

/// ZoomInfo's first matched company as account attributes. Pure.
pub fn zoominfo_company_values(answer: &Value) -> Option<Found> {
    let company = answer
        .pointer("/data/result/0/data/0")
        .filter(|c| c.is_object())?;
    let mut found = Found::default();
    found.push("website", text_at(company, "/website").map(Value::from));
    found.push("phone", text_at(company, "/phone").map(Value::from));
    found.push(
        "founded_year",
        text_at(company, "/foundedYear")
            .as_deref()
            .and_then(year_of)
            .map(Value::from),
    );
    found.push(
        "employee_band",
        number_at(company, "/employeeCount")
            .and_then(employee_band)
            .map(Value::from),
    );
    found.push("logo_url", text_at(company, "/logo").map(Value::from));
    found.push(
        "social_links",
        company
            .get("socialMediaUrls")
            .and_then(Value::as_array)
            .and_then(|a| lines(a.iter().filter_map(|s| text_at(s, "/url")))),
    );
    let address: Vec<String> = ["/street", "/city", "/state", "/zipCode", "/country"]
        .iter()
        .filter_map(|p| text_at(company, p))
        .collect();
    found.push(
        "hq_address",
        (!address.is_empty()).then(|| json!(address.join(", "))),
    );
    found.industry = company
        .pointer("/naicsCodes/0/id")
        .and_then(text)
        .map(IndustryCode::Naics)
        .or_else(|| {
            company
                .pointer("/sicCodes/0/id")
                .and_then(text)
                .map(IndustryCode::Sic)
        });
    found.country = text_at(company, "/country");
    Some(found)
}

/// The D-U-N-S of D&B's best match, when it is confident enough. Pure.
pub fn dnb_matched_duns(answer: &Value) -> Option<String> {
    let best = answer.pointer("/matchCandidates/0")?;
    let confidence = best
        .pointer("/matchQualityInformation/confidenceCode")
        .and_then(Value::as_i64)?;
    (confidence >= DNB_MIN_CONFIDENCE)
        .then(|| text_at(best, "/organization/duns"))
        .flatten()
}

/// D&B's `companyinfo_L2_v1` organization as account attributes. Pure.
pub fn dnb_company_values(answer: &Value) -> Option<Found> {
    let org = answer.get("organization").filter(|o| o.is_object())?;
    let mut found = Found::default();
    found.push(
        "legal_name_en",
        text_at(org, "/primaryName").map(Value::from),
    );
    found.push(
        "website",
        text_at(org, "/websiteAddress/0/url").map(Value::from),
    );
    found.push(
        "phone",
        text_at(org, "/telephone/0/telephoneNumber").map(|n| {
            match text_at(org, "/telephone/0/isdCode") {
                Some(isd) => json!(format!("+{isd} {n}")),
                None => json!(n),
            }
        }),
    );
    let address: Vec<String> = [
        "/primaryAddress/streetAddress/line1",
        "/primaryAddress/streetAddress/line2",
        "/primaryAddress/addressLocality/name",
        "/primaryAddress/postalCode",
        "/primaryAddress/addressCountry/name",
    ]
    .iter()
    .filter_map(|p| text_at(org, p))
    .collect();
    found.push(
        "hq_address",
        (!address.is_empty()).then(|| json!(address.join(", "))),
    );
    found.push(
        "employee_band",
        number_at(org, "/numberOfEmployees/0/value")
            .and_then(employee_band)
            .map(Value::from),
    );
    found.push(
        "founded_year",
        text_at(org, "/startDate")
            .as_deref()
            .and_then(year_of)
            .map(Value::from),
    );
    let revenue = org.pointer("/financials/0/yearlyRevenue/0");
    if let Some(revenue) = revenue
        && text_at(revenue, "/currency").as_deref() == Some("USD")
    {
        found.push(
            "revenue_band",
            number_at(revenue, "/value")
                .and_then(revenue_band)
                .map(Value::from),
        );
    }
    if let Some(codes) = org.get("industryCodes").and_then(Value::as_array) {
        // D&B names the scheme in full ("North American Industry
        // Classification System 2022", "US Standard Industry Code 1987 -
        // 4 digit"); an abbreviation is accepted too.
        let of_type = |needles: &[&str]| {
            codes.iter().find_map(|c| {
                let kind = text_at(c, "/typeDescription")
                    .unwrap_or_default()
                    .to_lowercase();
                needles
                    .iter()
                    .any(|n| kind.contains(n))
                    .then(|| text_at(c, "/code"))
                    .flatten()
            })
        };
        found.industry = of_type(&["north american industry", "naics"])
            .map(IndustryCode::Naics)
            .or_else(|| of_type(&["standard industr", "sic "]).map(IndustryCode::Sic));
    }
    found.country = text_at(org, "/primaryAddress/addressCountry/isoAlpha2Code");
    Some(found)
}

/// ZeroBounce's `status` as the pack's `email_verification_status`. Pure.
pub fn zerobounce_status(status: &str) -> Option<&'static str> {
    Some(match status.trim() {
        "valid" => "valid",
        "invalid" | "spamtrap" | "abuse" | "do_not_mail" => "invalid",
        "catch-all" => "risky",
        "unknown" => "unknown",
        _ => return None,
    })
}

/// ZeroBounce's answer as the email's verification status. Pure.
pub fn zerobounce_values(answer: &Value) -> Option<Found> {
    let status = text_at(answer, "/status")
        .as_deref()
        .and_then(zerobounce_status)?;
    let mut found = Found::default();
    found.push("email_verification_status", Some(json!(status)));
    Some(found)
}

/// Twilio Lookup's answer: a valid number in E.164 and its country. An
/// invalid number proposes nothing. Pure.
pub fn twilio_lookup_values(answer: &Value) -> Option<Found> {
    if answer.get("valid").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let mut found = Found::default();
    found.push(
        "mobile_phone",
        text_at(answer, "/phone_number").map(Value::from),
    );
    found.country = text_at(answer, "/country_code");
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field<'a>(found: &'a Found, name: &str) -> Option<&'a Value> {
        found.values.iter().find(|(f, _)| f == name).map(|(_, v)| v)
    }

    #[test]
    fn bands_follow_the_packs_choices() {
        assert_eq!(employee_band(1.0), Some("1-10"));
        assert_eq!(employee_band(51.0), Some("51-200"));
        assert_eq!(employee_band(5001.0), Some("5000+"));
        assert_eq!(employee_band(0.0), None);
        assert_eq!(revenue_band(999_999.0), Some("<1M"));
        assert_eq!(revenue_band(10_000_000.0), Some("10M-50M"));
        assert_eq!(revenue_band(3e8), Some("250M+"));
        assert_eq!(year_of("1998-04-01"), Some(1998));
        assert_eq!(year_of("n/a"), None);
    }

    #[test]
    fn an_apollo_organization_maps_to_the_account_attributes() {
        let answer = json!({"organization": {
            "name": "Acme", "website_url": "https://acme.example",
            "primary_phone": {"number": "+966 11 000 0000"},
            "founded_year": 2004, "estimated_num_employees": 320,
            "annual_revenue": 42000000.0, "logo_url": "https://logo.example/a.png",
            "linkedin_url": "https://linkedin.com/company/acme", "twitter_url": "",
            "technology_names": ["Salesforce", "AWS", "AWS"],
            "raw_address": "King Fahd Rd, Riyadh, Saudi Arabia",
            "naics_codes": ["541511"], "sic_codes": ["7371"], "country": "Saudi Arabia"
        }});
        let found = apollo_company_values(&answer).unwrap();
        assert_eq!(field(&found, "employee_band"), Some(&json!("201-500")));
        assert_eq!(field(&found, "revenue_band"), Some(&json!("10M-50M")));
        assert_eq!(field(&found, "founded_year"), Some(&json!(2004)));
        assert_eq!(
            field(&found, "technologies"),
            Some(&json!("Salesforce\nAWS"))
        );
        assert_eq!(
            field(&found, "social_links"),
            Some(&json!("https://linkedin.com/company/acme"))
        );
        assert_eq!(found.industry, Some(IndustryCode::Naics("541511".into())));
        assert_eq!(found.country.as_deref(), Some("Saudi Arabia"));
        assert!(
            field(&found, "name").is_none(),
            "a trading name is not proposed"
        );
        assert!(apollo_company_values(&json!({"organization": null})).is_none());
    }

    #[test]
    fn an_apollo_person_maps_seniority_and_department() {
        let answer = json!({"person": {
            "seniority": "c_suite", "departments": ["master_information_technology"],
            "linkedin_url": "https://linkedin.com/in/x", "city": "Jeddah", "country": "Saudi Arabia"
        }});
        let found = apollo_person_values(&answer).unwrap();
        assert_eq!(field(&found, "seniority"), Some(&json!("c_level")));
        assert_eq!(
            field(&found, "department"),
            Some(&json!("master information technology"))
        );
        assert_eq!(apollo_seniority("intern"), Some("entry"));
        assert_eq!(apollo_seniority("unknown"), None);
    }

    #[test]
    fn a_zoominfo_company_maps_its_first_match() {
        let answer = json!({"data": {"result": [{"data": [{
            "website": "acme.example", "phone": "+966110000000", "employeeCount": 12,
            "foundedYear": "2011", "street": "Olaya St", "city": "Riyadh", "country": "Saudi Arabia",
            "naicsCodes": [{"id": "5415"}], "socialMediaUrls": [{"type": "LINKED_IN", "url": "https://l.example"}]
        }]}]}});
        let found = zoominfo_company_values(&answer).unwrap();
        assert_eq!(field(&found, "employee_band"), Some(&json!("11-50")));
        assert_eq!(field(&found, "founded_year"), Some(&json!(2011)));
        assert_eq!(
            field(&found, "hq_address"),
            Some(&json!("Olaya St, Riyadh, Saudi Arabia"))
        );
        assert_eq!(found.industry, Some(IndustryCode::Naics("5415".into())));
        assert!(zoominfo_company_values(&json!({"data": {"result": [{"data": []}]}})).is_none());
    }

    #[test]
    fn a_dnb_match_needs_confidence_and_the_profile_maps() {
        let weak = json!({"matchCandidates": [{"organization": {"duns": "123"},
            "matchQualityInformation": {"confidenceCode": 5}}]});
        assert_eq!(dnb_matched_duns(&weak), None);
        let strong = json!({"matchCandidates": [{"organization": {"duns": "804735132"},
            "matchQualityInformation": {"confidenceCode": 9}}]});
        assert_eq!(dnb_matched_duns(&strong).as_deref(), Some("804735132"));

        let profile = json!({"organization": {
            "primaryName": "ACME TRADING CO.", "websiteAddress": [{"url": "www.acme.example"}],
            "telephone": [{"telephoneNumber": "112345678", "isdCode": "966"}],
            "primaryAddress": {"streetAddress": {"line1": "Olaya St"}, "addressLocality": {"name": "Riyadh"},
                "addressCountry": {"isoAlpha2Code": "SA", "name": "Saudi Arabia"}},
            "numberOfEmployees": [{"value": 1500}], "startDate": "1987",
            "financials": [{"yearlyRevenue": [{"value": 300000000, "currency": "USD"}]}],
            "industryCodes": [{"code": "423430", "typeDescription": "North American Industry Classification System 2022"},
                              {"code": "5045", "typeDescription": "US Standard Industry Code 1987 - 4 digit"}]
        }});
        let found = dnb_company_values(&profile).unwrap();
        assert_eq!(
            field(&found, "legal_name_en"),
            Some(&json!("ACME TRADING CO."))
        );
        assert_eq!(field(&found, "phone"), Some(&json!("+966 112345678")));
        assert_eq!(field(&found, "employee_band"), Some(&json!("1001-5000")));
        assert_eq!(field(&found, "revenue_band"), Some(&json!("250M+")));
        assert_eq!(field(&found, "founded_year"), Some(&json!(1987)));
        assert_eq!(found.industry, Some(IndustryCode::Naics("423430".into())));
        assert_eq!(found.country.as_deref(), Some("SA"));
    }

    #[test]
    fn a_dnb_revenue_in_another_currency_is_not_banded() {
        let profile = json!({"organization": {"primaryName": "X",
            "financials": [{"yearlyRevenue": [{"value": 300000000, "currency": "SAR"}]}]}});
        let found = dnb_company_values(&profile).unwrap();
        assert!(field(&found, "revenue_band").is_none());
    }

    #[test]
    fn verifiers_map_their_verdicts() {
        let valid = zerobounce_values(&json!({"status": "valid"})).unwrap();
        assert_eq!(
            field(&valid, "email_verification_status"),
            Some(&json!("valid"))
        );
        assert_eq!(zerobounce_status("catch-all"), Some("risky"));
        assert_eq!(zerobounce_status("spamtrap"), Some("invalid"));
        assert!(zerobounce_values(&json!({"status": "new-value"})).is_none());

        let phone = twilio_lookup_values(
            &json!({"valid": true, "phone_number": "+966500000000", "country_code": "SA"}),
        )
        .unwrap();
        assert_eq!(field(&phone, "mobile_phone"), Some(&json!("+966500000000")));
        assert_eq!(phone.country.as_deref(), Some("SA"));
        assert!(twilio_lookup_values(&json!({"valid": false})).is_none());
    }

    #[test]
    fn a_refusal_is_reported_and_404_is_not_known() {
        assert_eq!(parse_answer("apollo", 404, "").unwrap(), None);
        assert!(matches!(
            parse_answer("apollo", 401, r#"{"error":"bad key"}"#),
            Err(AppError::Validation(m)) if m.contains("bad key")
        ));
        assert!(matches!(
            parse_answer("apollo", 429, ""),
            Err(AppError::TooManyRequests { .. })
        ));
    }
}
