# Web crawling into knowledge

**Administration > Knowledge base > Crawled sites** (`/xrm/admin/webcrawl/sites`) reads websites into the
knowledge base. The crawler (`crates/engine/attome-webcrawl`) walks a site and keeps each page's text; the
pages somebody takes in become knowledge items (`knowledge_data_item`) under a knowledge data source, where
search and the assistant answer from them. Crawling is off until `webcrawl.enabled` is set in the
configuration (`GET /api/v1/webcrawl/status` says whether it is on, and how far a crawl goes); what was read
before stays readable either way.

## Who may do what

Administrators of the Integrations area, and knowledge managers: install the **Knowledge manager**
role template (`POST /api/v1/admin/security/role-templates/knowledge_manager/install`), which may
read and change knowledge data sources and items. Two settings stay with administrators: the host inside
the own network a site may reach, and the credential it signs in with.

A crawl adds to the knowledge base with the rights of whoever saved the site's settings last (`acts_as`).
When that person leaves or loses the right, pages are still read but none is taken in, and the site says so
(`no_right`); anybody who may saves the settings again and takes that over.

## A site and its settings

`POST /api/v1/webcrawl/targets` adds a site and starts its first crawl. For an address that is here already it
changes the settings the body names and answers `200` with that site. `PATCH /api/v1/webcrawl/targets/{id}`
changes settings with the site's `row_version` as `If-Match` (a stale one is `409 version_conflict`); a crawl
does not change `row_version`, so settings can be saved while the site is being read. The settings:

| Setting | Values | What it does |
|---|---|---|
| `import_mode` | `review`, `automatic` | Somebody chooses the pages, or every new page is taken in and published after each crawl. |
| `watch_only` | true or false | Changes are told, nothing is taken in. |
| `schedule` | `manual`, `daily`, `weekly` | How often it is read. |
| `include_patterns`, `exclude_patterns` | one path per line, `*` any text, `?` one character | Which paths are read; empty reads everything. |
| `max_depth` | 1 to 20 | How many links deep it goes, counted from the page the address names. |
| `sitemap_url` | an address on the same site | Reads the pages the site lists there too. |
| `languages` | `ar`, `en` | Pages that declare another language are not taken in by themselves; empty keeps every language, and a page that declares none is kept. |
| `allow_host` | one host name (administrators) | The one host inside the own network this site may reach. |
| `credential_ref` | the name of a connected system (administrators) | Signs the crawl's requests to the site's own host. A system that signs with `hmac` is refused. |

## A crawl

A crawl follows only links within the site and its paths, honours `robots.txt` and its crawl delay, waits
between requests, and asks for each known page conditionally (ETag, Last-Modified), so an unchanged page costs
one short request. It keeps a page's title and main content: the `<main>` or `<article>` block, or the block
holding the most text, without navigation, headers, footers, side panels and cookie banners, with headings,
lists, tables and Arabic text kept; a page with no such block keeps its visible text.

Every fetch is checked against private addresses: a private, loopback, link-local or metadata address is
refused before the request and again at connection time, redirects are never followed blindly (each hop is
checked again), and credentials never follow a redirect off the site's host. The one host named in
`allow_host` is the only exception.

Linked PDF, Word and Excel files within the paths are fetched by their own job (at most 20 MB, conditional on
their ETag), stored as documents through the upload pipeline's virus scan, and can be taken in like pages once
their text is read.

`POST /api/v1/webcrawl/targets/{id}/recrawl` reads the site now, and starts no second crawl while one waits or
runs. Sites with a schedule are looked at every hour. A crawl that stops without ending (its server went away)
is ended after an hour as `failed` with the reason `interrupted`.

`GET /api/v1/webcrawl/targets/{id}/runs` lists the crawls: when each started and ended, the pages it read, and
the items taken in, updated or left for review. A site is `failed` when no page of it could be read.

### Reasons

`last_error` of a site, `error` of a crawl and `fault` of a page are codes, some with a number after a colon.
A `completed` crawl can carry one too, for what it left undone.

| Code | Meaning |
|---|---|
| `address`, `no_such_site` | Not a web address, or no website there. |
| `private_address` | Inside a private network, and not the host in `allow_host`. |
| `no_answer`, `timeout`, `redirects` | The site did not answer, took too long, or sent the crawler in circles. |
| `http:<status>` | The site's own answer, as `http:403`. |
| `too_large:<bytes>` | The page is larger than this. |
| `robots` | `robots.txt` asks programs not to read the site. |
| `credential`, `client` | The credential does not work, or the crawler could not start. |
| `page_limit:<pages>` | The crawl stopped at `webcrawl.max_pages`. |
| `errors_in_a_row:<pages>` | It gave up after this many pages in a row that could not be read. |
| `sitemap` | The sitemap could not be read; linked pages were. |
| `no_right`, `not_taken_in` | The person it works for may not add items, or some pages were refused. |
| `interrupted` | It broke off before its end. |

## From pages to knowledge

`GET /api/v1/webcrawl/targets/{id}/pages` lists the pages with their state, and `.../pages/{page_id}` gives the
text the crawler kept and how the item made from it differs. `POST .../import` takes pages in:

```json
{ "page_ids": ["0197..."], "publish": true }
```

With `publish` the items are published, else they are drafts. **Search and the assistant find published items
only.** The same call publishes a draft or a retired item later. The answer counts what was added, updated and
left out because another page of the site says the same (`aliased_count`).

After every crawl:

- A page whose text changed gives its item the new text as the item's next `version`. A name somebody gave the
  item stays.
- On a `review` site a **published** item keeps its text and waits for a decision instead (`needs_review`).
  `GET .../changes` lists these, the oldest first. Take the site's text by importing the page again, or keep
  ours with `POST .../changes/{page_id}/keep`: the item then waits again only when the page changes once more.
- A page that two complete crawls in a row did not find, or that the site answers with 404 or 410, has its item
  retired (`expired`: no longer found or cited; the item and its history stay). When the page comes back, publish
  it again.
- A page whose item somebody deleted can be taken in again by choosing it; a crawl leaves it alone.

A `watch_only` site takes nothing in. When the text of a page changes, the change feed carries a
`webcrawl.page_changed` event with the lines added and removed (at most 50 each way), for flows and
notifications to act on.

## Agents

Two read-only tools: `webcrawl.propose_scope` proposes include and exclude patterns from the pages a
crawl found (main sections in; tags, search, sign-in and feeds out) for a person to put on the
site (**Suggest paths** in its settings), and `webcrawl.summarise_changes` says in a few lines what one run
changed. No tool starts a crawl or opens a host of the own network.

## Configuration

| Key | Default | What it does |
|---|---|---|
| `webcrawl.enabled` | false | Lets crawls start (adding, reading again, schedules). While it is off these answer `503 feature_unavailable`. |
| `webcrawl.max_depth` | 6 | The depth a new site gets when none is given. |
| `webcrawl.max_pages` | see `config.example.json` | The most pages one crawl reads. |
| `webcrawl.max_page_bytes` | see `config.example.json` | The largest page body read. |
| `webcrawl.request_timeout_secs` | see `config.example.json` | Each request's timeout. |

## A build without the crawler

The crawler is the `webcrawl` cargo feature of the `attome` crate, on by default; it turns on the
`webcrawl` features of `attome-ai` (the crawler's agent actions), `attome-api` (its admin routes) and
`attome-sales` (the website enrichment source, which reads through the crawler's guarded fetch). A lean
binary (`--no-default-features --features solo-lean`) leaves all of it out: no crawler routes or
actions, crawl jobs drain as no-ops, and website enrichment finds nothing (Y4-T3). The crawler's tables
stay, since its platform bundle is applied either way.
