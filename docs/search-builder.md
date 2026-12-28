# Search for builders

How a deployment's search finds records, and the settings that shape it. Every `admin` route here needs
an administrator; search itself only ever shows a person the records they may read. In the web app, people
search from the top bar, which leads to every result at `/xrm/search`; administrators find what is
described here under *Search settings* (`/xrm/admin/search/settings`), and developers can see how a search
was read and why each result was found in the *Search lab* (`/xrm/admin/search/lab`).

## What is searched

Each entity is searched by its record title (its primary name attribute), the text of its other
searchable attributes, and what is written about the record ([below](#notes-emails-calls-and-tasks)).
`GET /api/v1/admin/search/entities/{entity}` shows an entity's settings and `PUT` the same path
replaces all of them: what the body leaves out goes back to its default, so send what you read with your
changes (`If-Match` is the `row_version` you read, `"0"` the first time):

| Setting | Meaning |
|---|---|
| `enabled` | Whether search finds the entity's records at all (default `true`). |
| `max_age_days` | Leave out records not changed for this many days (default: none). |
| `boost` | How far up the entity's results stand among the others, 0 to 10 (default 1). |
| `attributes` | Each attribute's `mode`: `key` (its whole value also names the record, below), `text` (full text) or `off` (not searched). |
| `document_embedding`, `image_embedding` | Meaning search over the files attached to the entity's records, and over images; off by default. With `document_embedding` on, the passages of attached files are embedded and `POST /api/v1/search/similar` can return them. With `image_embedding` on and an image-text model configured, the image files of documents attached to the entity's records are embedded for image search (below). |

An attribute's `weight` is kept, but nothing reads it yet; the same is true of the `lang` of a synonym group
or a stop word. To keep an attribute out of search, give it the mode `off`. A changed `enabled` or `boost`
counts at once; the other settings count as records are indexed.

Without a setting, a phone, email, identity number, code, number or reference attribute is a `key`,
as is any attribute the platform fills from a numbering rule, and every other searchable attribute is
`text`. A key is compared without its spaces, hyphens, dots and capitals: `CS-2026-00001`,
`cs202600001` and `CS ٢٠٢٦ ٠٠٠٠١` find the same ticket, and it comes first. A phone is kept in its
international form, so `0501234567` finds `+966501234567` when the deployment's
`core.default_country` is `SA`.

### Notes, emails, calls and tasks

A record is also found by what is on its timeline: notes and the replies to them (`note`,
`note_reply`), emails, calls and messages (`communication`), and tasks and meetings (`activity`).
Such an item is no result of its own. It finds the record it is about, and is shown under it.

- Only somebody who may open both the item and the record finds the record by it. For anybody else
  it is as if the item were not there, in the results and in every count.
- Each of the four is an entity with the settings above. `enabled` off takes that kind out of search
  at once. An attribute with the mode `off` is left out of what is indexed from then on. The other
  settings do nothing for them.
- An item can be found a few seconds after it is saved. The ones that nobody announces, such as a task
  a job writes, are looked for in the background.

## How a query is matched

- **All its words first.** A record that has every word, in its title, its text or its keys, comes
  before one that has some of them. One in the title counts for more than one in the text, and the
  record's own text for a little more than what is written about it.
- **Then what is closest.** When no record has them all, the search returns the records that have
  some of the words, those with more of them higher. The words of one record and of its timeline are
  taken together: `gulf falcon roof` finds the customer Gulf Falcon with an email about a roof, and
  that is no guess. A word of four letters or more that is in none of
  them may be misspelt or half typed, so titles come back too that have a word one letter away from it
  or beginning with it: `Falcn customers` and `Logis customers` find `Gulf Falcon Logistics`. In a long
  word two wrong letters do no harm either. The answer then says `"relaxed": true`, and the results page
  says that these are the closest results. A saved search never alerts on such a result.
- **An identifier is never guessed at.** `INV-2042` that is nowhere finds nothing, not `INV-2043`.
- **Quotes** ask for the words in that order, in the title, the text or one item of the timeline:
  `"net 30 days"`.
- **A minus** leaves out the records that have a word: `compressor -rental`. On a timeline it leaves
  out the items that have it, and not the record they are about.
- **`type:`** searches one entity: `type:account falcon`, accounts found by their notes included.
- **A question that asks for a number** (`how many open tickets`, `كم عدد العملاء`) is searched like
  any other, and its answer carries `route_hint.tool` = `query.execute`: the results are one page of
  records, not the number. The assistant is told the same.

People and the assistant are searched for in the same way; the assistant is given fewer results. Its
one search tool also brings the published knowledge articles that speak of the question
(`docs/agents.md`, "Tools agents get").

## What a result shows

`passages` of a result is the text it was found by, read with the rights of whoever searches: the
sentences around the words that matched, from the record itself, from a file, or from its timeline.

- A person gets one short passage, and none when the title has every word of the query. `marks` says
  which parts of it to highlight (`start` and `length`, in UTF-16 units, as JavaScript counts).
- The assistant gets up to three longer ones for each of the first three results and one for each of
  the others, 4,500 characters in all, without `marks`.
- `field` names the attribute a passage is from. For an item of the timeline, `source_entity`,
  `source_id`, `source_kind` (`email`, `call`, `task` and so on) and `written_at` say which one and
  when, and for a file `page` says where.

## Arabic and English

Arabic is normalised before it is indexed and searched (hamza forms, taa marbuta, alef maqsura,
diacritics and tatweel), so a spelling variant finds the record. A record's title is also found
from its spelling in the other script: `Abdullah`, `Abdallah` and `Abd Allah` find `عبدالله`, and
`Mohammed` finds `محمد` (A25-T12). The title's words are kept as transliteration skeletons, the
consonants of the name in Latin letters; a skeleton under four letters (`Ali`) is left out, since it
would match too many names. A query of one name, or one name written as two words, is looked up
this way.

## After an upgrade

An upgrade can change the rules that prepare text for search. The search indexer then prepares every
indexed record, passage and article again in the background, a little at a time, and nothing has to be
started for it. Until its turn comes, a record may not be found by a word the new rules prepare
differently, nor by an old note or email that was not searched before. When files are read
differently, the stored ones are read again in the same way, the newest first.

## Synonyms, stop words and pins

| Route | What it does |
|---|---|
| `GET`/`POST /api/v1/admin/search/synonyms`, `DELETE .../{id}` | Groups of words searched as one (`invoice`, `bill`, `فاتورة`). |
| `GET`/`POST /api/v1/admin/search/stopwords`, `DELETE .../{word}` | Words left out of queries. |
| `GET`/`POST /api/v1/admin/search/pins`, `DELETE .../{id}` | A record placed at a position for a query. A pin shows only to people who may read its record. |

## Searching by meaning

The setting `search.semantic_entities` names entities whose records a full search also finds by
meaning; it is empty, and the feature off, by default. With an embedding model configured and
semantic search switched on, each of their records' indexed text (title, subtitle and indexed
fields) is embedded in the background, and a full search adds the records nearest the query to
the exact, prefix and word matches, ranked together. A changed record is embedded again. The
nearest 400 are taken before what the person may see is applied, so someone who sees little may
get fewer such matches; word matches are unaffected. Without a model, or when the query cannot be
embedded within two seconds, search works as before.

## Attached files

A file attached to a record (an `attome_document`: uploaded to the Documents library or to a file
field) is found by its text once its upload scan clears it: PDF, Word (`.docx`), Excel (`.xlsx`),
CSV, email (`.eml`) and plain text. What only a picture says, a scanned page or a photo of a receipt,
is read by the deployment's own model when there is one (`docs/model-servers.md`, "Reading text from
images"); until then the file is found by its name and by its other pages. A search result for a file
names, in `page`, the PDF page the query matches best, so the file can open there. A file shows only
to someone who can read the record it is attached to. A file uploaded to a field labelled sensitive
(a confirmed Personal, Financial, Health or Secret label) or encrypted is never indexed, split into
passages, embedded or given to a model to read.

Up to a million characters of a file are read, some 400 pages. It is found by every word in them, up
to some 50,000 different ones, and by quoted words and by numbers on whichever page they are.

The rows of a table stay whole. A result found by one of them shows it on a line of its own, under
the first row of its table, so that a price stands under the word `Price`, also when the table goes
on over the page.

`POST /api/v1/search/similar` takes one of `record` (`{entity, id}`; for a file, `attome_document`
and its id), `text` (up to 4,000 characters) or `image`, and returns the nearest passages the person
may read: records' long fields and, for entities with `document_embedding` on, their files' text,
each with its record, its source and its page. It needs the embedding model and semantic search,
like searching by meaning; without them it answers 503 `feature_unavailable`. Timeline items
(notes, communications) are not among its results.

### Images

Image search uses an image-text model that puts images and short texts in one space: SigLIP 2
(Apache-2.0, multilingual, Arabic included; V2-D1429), served inside the deployment by an
OpenAI-compatible server that takes a `modality`, such as Infinity, and named in
`inference.image_embedding`:

```json
"image_embedding": { "base_url": "http://127.0.0.1:7997/v1", "model": "google/siglip2-base-patch16-224" }
```

For entities with `image_embedding` on, the search indexer embeds each PNG, JPEG, WebP or GIF of at
most 5 MB that is a document attached to one of their records (migration 0346); a file on a field
labelled sensitive is never sent to the model. `/search/similar` then finds images with an `image`
(base64 or a `data:` URL), with `images: true` and a `text` describing them ("a cracked pump
housing"), or with `images: true` and a document's `record`. Each result names the document
(`source_id`, its name as `text`) under the record it is attached to, and only images whose record
the person may read are returned. Without the model an image search answers 503.

## Counts and what people cannot see

Totals and facet counts are counted over the records the person may read, never over the whole
index: a count never reveals that hidden records match.

## Size, quality and status

`GET /api/v1/admin/search/size` gives the index size per entity, `.../quality` the share of searches that
found nothing and of those the same person repeated within half a minute, and `.../status` whether indexing
keeps up with changes.
