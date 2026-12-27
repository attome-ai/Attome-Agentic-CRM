# Local model servers

Attome's AI features use an OpenAI-compatible generation server and, for hybrid search, an
embedding server. Both can run on the same machine as Attome, so no prompt or document leaves it.
`deploy/model-servers/docker-compose.yml` has three optional profiles; none is needed to run Attome.

| Profile | What it serves | Address | Needs |
|---|---|---|---|
| `tei` | Embeddings (`BAAI/bge-m3`, Arabic and English) | `http://127.0.0.1:8088` | CPU |
| `llamacpp` | Generation from a GGUF model file | `http://127.0.0.1:8081/v1` | CPU; the `.gguf` in `deploy/model-servers/models` |
| `vllm` | Generation from a Hugging Face model | `http://127.0.0.1:8000/v1` | NVIDIA GPU |

```sh
docker compose -f deploy/model-servers/docker-compose.yml --profile tei up -d
MODEL_FILE=qwen2.5-7b-instruct-q4_k_m.gguf \
  docker compose -f deploy/model-servers/docker-compose.yml --profile llamacpp up -d
```

Then point Attome at them in `config.json` and restart it:

```json
"inference": {
  "ai": { "enabled": true, "fields": true, "chat": true, "semantic_search": true, "workflow_nodes": true },
  "generation": { "base_url": "http://127.0.0.1:8081/v1", "model": "qwen2.5-7b-instruct" },
  "embedding": { "base_url": "http://127.0.0.1:8088", "model": "BAAI/bge-m3" }
}
```

Before the first generation, add the model to the AI model catalogue (`ai_model`, with
`provider_model_id` equal to `generation.model`) and approve it: generation refuses a model that is
not approved. Give it an `input_cost` and `output_cost` per million tokens if money budgets
(`inference.spend`) should count it.

To run one task on another approved model (a small fast one for classification, a larger one
for answers), name it per action id; `agent.turn` covers chat and agent turns:

```json
"inference": { "task_models": { "record.classify": "<ai_model id>", "agent.turn": "<ai_model id>" } }
```

The model's provider must use the `openai-completions` protocol; its Base URL and key come from the
provider record.

An endpoint outside this machine or its private network is refused at boot unless
`inference.allow_external_provider` is true; an outside embedding endpoint is always refused.
Pin the images by digest for production.

## Reranking

The `rerank` profile serves a cross-encoder (`BAAI/bge-reranker-v2-m3`) through text-embeddings-
inference on `127.0.0.1:8089`. Set `inference.rerank.base_url` to `http://127.0.0.1:8089` and
`inference.rerank.model` to the model id. With an embedding model configured, knowledge retrieval
fuses the keyword and vector results; with a reranker too, the top 50 passages are reordered by
the reranker's score. A reranker that fails leaves the fused order and counts
`attome_search_leg_degraded_total{leg="knowledge_rerank"}`.

## Speech to text

The `speech` profile starts a faster-whisper server on `127.0.0.1:8090`. Set
`inference.speech.base_url` to `http://127.0.0.1:8090/v1` and `inference.speech.model` to the
model id. Recordings are customer data: the speech server must be inside the deployment whatever
`allow_external_provider` says. One upload is at most 25 MiB; the answer carries the text, the
language and timed segments.

## Reading text from images

The `ocr` profile serves a vision-language model (Qwen2.5-VL by default) on `127.0.0.1:8091`. Set
`inference.ocr.base_url` to `http://127.0.0.1:8091/v1` and `inference.ocr.model` to the model id.
PNG, JPEG and WebP images up to 10 MiB are read; the model is told to transcribe the text exactly,
Arabic as Arabic, with each row of a table on a line of its own. Like speech, it must be inside the
deployment.

With it, stored files are found by what only a picture in them says: a scanned page, a PDF page
whose text cannot be made out, a photo of a receipt (`docs/search-builder.md`, "Attached files").

- A background job looks for such pages every minute and reads them one after the other, the newest
  upload first. A page is sent as a grey PNG of up to 2.4 million pixels.
- Without a model the pages wait, and so they do while its server does not answer. They are read once
  one is there, files stored long before included.
- A page the model fails to read is tried eight times, later and later, over about a day. Another
  `inference.ocr.model` starts again with the pages the last one could not read.
- The files of an image field (a contact's photo) are not sent, nor those of a field that is labelled
  sensitive or encrypted, whose text search never shows.
- On a processor a page can take minutes. Raise `inference.ocr.request_timeout_secs` there, to 300 for
  example: the default is 60 seconds, and a page that takes longer counts as failed.

## Model packs

`deploy/model-servers/ai-packs.json` lists the local model profiles (`cpu`, `gpu`): each model's
role, server address, licence, the tasks it was tested on and its weight files with SHA-256 and
size. `attome init --ai <profile> --ai-dir <dir>` (or with `--from-bundle <dir>`) checks every
weight file in the directory against the manifest, turns AI on in the written configuration with
generation and embeddings pointed at the profile's servers, and prints the `docker compose`
command that starts them. It never downloads weights. A profile is installable only once it is
approved, which needs every file's checksum and size from weights that were downloaded, tested and
scored; until then `init` lists it and refuses.

## Model catalogue and routing

`inference.catalogue` lists the models the gateway may route a task to. Each entry says what the
model can do and which data it may see:

```json
"inference": {
  "allow_external_provider": false,
  "catalogue": [
    { "id": "qwen3-8b", "self_hosted": true, "capabilities": ["chat", "tools"],
      "max_context": 32768, "cost_per_1k_tokens": 0,
      "allowed_labels": ["public", "internal", "personal", "financial", "health", "secret"] },
    { "id": "frontier-large", "capabilities": ["chat", "tools", "vision"],
      "max_context": 200000, "cost_per_1k_tokens": 0.015,
      "allowed_labels": ["public", "internal"] }
  ]
}
```

- `capabilities`: any of `chat`, `tools`, `vision`, `embeddings`.
- `allowed_labels`: the sensitivity labels of content the model may receive, from `public`,
  `internal`, `personal`, `financial`, `health` and `secret`. Unset means `public` and `internal`.
- `adapter`: `openai_compatible` (the only one today).
- `max_concurrent`: for a `self_hosted` model, how many calls it serves at once (default 4).
  Further calls queue: a chat call waits up to 10 seconds, a background job as long as it takes,
  and background jobs never take the last slot.

Each AI task names what it needs (capabilities, the smallest context it fits in, small or large),
and the router picks the **cheapest** model that meets those needs and may receive the request's
highest label; a cost tie goes to the smaller or larger model as the task prefers. The data rules
come first and are never traded for price:

- content goes only to a model whose `allowed_labels` include its label;
- `secret` content goes only to a `self_hosted` model;
- without `inference.allow_external_provider`, only `self_hosted` models receive anything.

When no model qualifies the task is refused with an error naming the task and the label, rather
than sent somewhere it should not go. An empty catalogue (the default) changes nothing: tasks run
on `inference.generation` or their `inference.task_models` entry.

When the chosen model fails (a server error, a timeout), is busy or has its breaker open, a routed
call moves to the next model the same rules allow, cheapest first, and the answer records which
models were passed over and why. It never falls back to a model the content's label rules out. A
refusal of the request itself (too long, malformed) is returned at once rather than retried
elsewhere.
