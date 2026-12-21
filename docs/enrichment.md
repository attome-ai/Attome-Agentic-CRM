# Data enrichment

Enrichment asks outside sources about an account and turns each answer into a proposal, never a
write: an empty field gets a `fill` proposal, a field holding another value a `review` proposal a
person decides, and each proposal names its source and when it was fetched. Each provider has a
daily call budget, and an account already matched to another by its work-email domain is skipped
before any call is spent.

## No bundled dataset

Attome ships no company or contact dataset (V2-D367). Enrichment asks the sources below when a
record needs it, with the customer's own credentials, and keeps what it learns as proposals on
that deployment's records only.

What is on by default is the free sources, and only through a connection the administrator adds:
with no `wathq` or `national_address` integration connection the registry and the National Address
are never called, and the website source reads only a company's own public home page. Contact data
(people's emails and phones, and what a provider knows about a person) is fetched only by the
contact providers below, and only while `enrichment.contact_data` is on. A paid company, contact or
verification provider runs under the customer's own contract with that provider, through an
integration connection holding the customer's key: no paid provider is ever called until that
connection exists.

## Privacy gates

Two deployment settings decide what may run (D24-T10):

- `enrichment.free_sources` (on by default): the registry, the National Address and the website.
  Off, a run naming one of them is refused, and a run already queued stops before it calls out.
- `enrichment.contact_data` (off by default): whether any provider of people's data may run.
  Switching it on names the record of processing that covers it, as
  `{"enabled": true, "processing_activity": "<id>"}`; the setting is refused unless that record
  (the privacy pack's `processing_activity`) is live and states its lawful basis. While it is on,
  only people holding the privilege `enrichment.contact.run` (sales pack) run a contact provider.
  The contact providers are `apollo_people`, `email_verifier` and `phone_verifier`; a run of one
  already queued does not start once the setting is switched off.

## What each source is sent

| Source | Sent | To | Processed in |
|---|---|---|---|
| `registry` | the account's commercial registration number | Wathq, the Saudi commercial register API, at the connection's base URL | Saudi Arabia |
| `national_address` | the account's short address, or its address text | SPL's National Address API, at the connection's base URL | Saudi Arabia |
| `website` | an anonymous `GET` of `/robots.txt` and the home page, as `AttomeEnrichment/1.0` | the company's own web server | wherever the company hosts its site |
| `dun_bradstreet` | the account's legal name (else its name), its country (else Saudi Arabia) and its website | D&B Direct+ | United States |
| `apollo` | the account's website domain | Apollo.io | United States |
| `zoominfo` | the account's website | ZoomInfo | United States |
| `apollo_people` | the contact's or lead's email | Apollo.io | United States |
| `email_verifier` | the contact's or lead's email | ZeroBounce | United States |
| `phone_verifier` | the contact's or lead's mobile number (else its phone) | Twilio Lookup | United States |
| `model` (Arabic names) | the Latin legal names of up to 20 accounts a call | the deployment's approved AI model | the model provider's region, as configured under AI settings |

Nothing else about the account, its contacts or the deployment is sent, and each provider's calls
stay within its daily budget.

## Free sources

Three sources cost nothing per call (`attome_sales::enrichment::free_sources`); each call is
bounded to ten seconds:

| Source | Asked by | Proposes |
|---|---|---|
| `registry` | the account's `cr_number`, at the Saudi commercial register (Wathq) | `legal_name_ar`, `legal_name_en`, `cr_number`, `phone`, `website`, `hq_address`, `founded_year`, and `isic_code_ref`: the first activity's ISIC Rev.4 class (the first four digits of the register's code) when the crm pack's ISIC list holds it |
| `national_address` | the account's `hq_address` (its short address when it holds one, else the text), at SPL's National Address | `hq_address`, standardised |
| `website` | the account's `website`: its home page only, and only when its `robots.txt` allows `/` | `logo_url` (`og:image`, else the organisation's logo), and from a schema.org organisation in JSON-LD `phone`, `hq_address` and `social_links` (`sameAs`, one per line) |

The website is fetched through the crawler's SSRF-safe client, so a private or internal address
is never read, and no AI model is called. The register's status is not proposed: the account
has no field for it.

## Paid providers (the catalogue)

`attome_sales::enrichment::catalogue` lists every provider with what it is sent, where it
processes it and its licence terms. A paid provider is turned on by adding an integration
connection named as the provider whose key is the customer's own credential; its base URL may be
left empty for the provider's public API. Each call is bounded to thirty seconds.

| Provider | Key of the connection | Licence terms | Proposes |
|---|---|---|---|
| `dun_bradstreet` | `<consumer key>:<consumer secret>` | <https://www.dnb.com/utility-pages/terms-of-use.html> | from the company profile (`companyinfo_L2_v1`) of the best match, taken only at confidence 7 of 10 or above: `legal_name_en`, `website`, `phone`, `hq_address`, `employee_band`, `founded_year`, `revenue_band` (a US-dollar revenue only) and `isic_code_ref` |
| `apollo` | the API key | <https://www.apollo.io/terms> | `website`, `phone`, `founded_year`, `employee_band`, `revenue_band`, `logo_url`, `social_links`, `technologies`, `hq_address` and `isic_code_ref` |
| `zoominfo` | `<username>:<password>` | <https://www.zoominfo.com/legal> | `website`, `phone`, `founded_year`, `employee_band`, `logo_url`, `social_links`, `hq_address` and `isic_code_ref` |
| `apollo_people` | the API key | <https://www.apollo.io/terms> | `department`, `seniority`, `linkedin_url`, `city` and `country_code`; never an email or phone it would reveal |
| `email_verifier` (ZeroBounce) | the API key | <https://www.zerobounce.net/terms-of-use> | `email_verification_status`: `valid`, `risky` (catch-all), `invalid` (invalid, spam trap, abuse, do not mail) or `unknown` |
| `phone_verifier` (Twilio Lookup) | `<account SID>:<auth token>` | <https://www.twilio.com/en-us/legal/tos> | a valid number as `mobile_phone` in E.164 and `country_code`; an invalid number proposes nothing |

Company sizes and revenues become the crm pack's bands, and a country name its ISO 3166 code.
An industry code (NAICS, else US SIC) is placed in its ISIC Rev.4 **section** (`isic_code_ref` to
the section's row of the ISIC list), by the standard sector correspondence: a finer class needs the
official concordance tables, which are not shipped, so a provider never proposes a class it cannot
state. The registry still gives the exact class for Saudi companies. Each mapping is tested against
the provider's documented answer; none was run against a live account when written, so the first
deployment to turn one on checks its proposals before accepting them in bulk.

Agents run only the free sources: `sales.enrich.record` and `sales.enrich.list` name `registry`,
`national_address` or `website`, so a model never spends a paid provider's quota or sends a
person's data. A paid provider runs through the rules below, or a run queued in code
(`attome_sales::enrichment::queue::enqueue`).

## Automatic runs (rules)

The deployment setting `enrichment.rules` decides when enrichment runs on its own (D24-T7). A
fresh deployment has four rules:

| Rule | Default | Does |
|---|---|---|
| `account_on_create` | on: `registry`, `national_address`, `website` | a new account is queued with each provider |
| `lead_on_create` | on: `apollo_people`, `email_verifier` | a new lead is queued with each; these are contact providers, so nothing runs while `enrichment.contact_data` is off |
| `refresh_company` | on, every 365 days, the account providers | an account is asked again once its last lookup by that provider is older than that |
| `refresh_contact` | on, every 182 days, the lead providers | the same for contacts and leads |

A refresh covers only active records: an account with an open opportunity, a contact on an open
opportunity's contact roles, or any of them with an activity in the last `active_within_days`
(90) days. A provider runs only once it is ready: its integration connection exists (the website
needs none), the free sources are on for a free one, and contact data is on for a contact one.
The refresh is a daily job (`enrich_refresh`) that queues at most what is left of each provider's
budget that day, oldest lookup first; each lookup is recorded in `enrichment_lookup`, whatever the
answer.

No rule does a backfill: a record never looked up is queued by a person, who sees the cost
estimate first (`sales.enrich.list`). Automatic runs name no person, so no Arabic name
suggestion, and no AI budget, follows them. A bulk create or an import queues one run per
provider for its new records.

## Queueing a run, budgets and agent tools

A run enriches up to 500 records of one entity with one provider in the background (the
`enrich_records` job). Queueing it checks that the caller reads the entity and answers the cost
estimate: the calls it would make, the calls left in the provider's budget today, and how many
records the budget would not reach. Each provider's daily budget is the deployment setting
`enrichment.daily_limits` (`{"registry": 100, "website": 500}`; a provider not named gets 100).
Records already matched to an account by their work-email domain are skipped before any call.
The registry uses the API key of the integration connection named `wathq`, the National Address
that of `national_address`; the website needs none; a paid provider the connection named as it.

Agents have three tools: `sales.enrich.record` (one record), `sales.enrich.list` (up to 500
records; an agent always asks a person first, and the answer carries the estimate) and
`sales.account.brief`, a short brief of an account in which every line cites its source: the
account record (`record:account/<id>`), the registry (`registry:CR <number>`) or the website's
address, with when an enrichment value was fetched. The brief changes nothing and calls no model.

## Arabic names

`sales.suggest_arabic_names` (up to 100 accounts) asks the model for the Arabic form of each
account's Latin legal name, 20 names a call, and files each as a `review` proposal from the source
`model`: a suggestion a person accepts, never a fill. Sources rank as the registry, then any other
provider, then the model: an account whose Arabic legal name is filled, or has a pending value
from the registry or another provider, gets no suggestion.

An enrichment run over accounts does this on its own when it finishes: it asks for the Arabic
names of the run's accounts as an agent of the person who queued the run, so their record access,
the approved model and their AI budget apply, and the audit names them. Without AI, or with the
budget spent, the run ends as it did and no suggestion is made.
