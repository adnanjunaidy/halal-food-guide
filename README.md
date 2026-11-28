# Halal Food Guide

A personal, local web app that finds halal restaurants, butchers, grocers and products in an area. Nothing is
entered by hand: places are pulled from OpenStreetMap (and optionally Google Places), their websites are read, and
each place is labelled **fully halal**, **halal options** or **unclear**.

Built for Windows, runs on your own machine, and needs no API key.

## Setup

Requirements:

- **Node.js 22.13 or newer** (uses the built-in `node:sqlite`, so there is nothing to compile)
- **Claude Code**, installed and logged in (`claude` works in a terminal). It is only used to classify places that
  OpenStreetMap hasn't tagged.

```powershell
git clone https://github.com/adnanjunaidy/halal-food-guide.git
cd halal-food-guide
npm install
npm run dev
```

Open <http://localhost:3000>. The first search of a new area takes up to a minute while OpenStreetMap is queried;
after that the area is served from the local cache.

### Optional settings

Copy `.env.example` to `.env.local` and restart. Everything is optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `GOOGLE_PLACES_API_KEY` | unset | Adds Google Places (New) Text Search for "halal" as a second source, with reviews and websites. |
| `CLAUDE_MODEL` | `sonnet` | Model alias passed to `claude -p --model`. `haiku` uses less of your plan. |
| `CLAUDE_BIN` | found on `PATH` | Full path to `claude.exe` if the app can't find it. |
| `CLASSIFY_BATCH_SIZE` | `15` | Places per Claude call (1 to 20). |
| `MAX_NEW_PER_SEARCH` | `300` | Most unchecked places one search will queue, nearest first. The rest wait for the next search. |
| `COMMUNITY_CHECK` | `on` | Set to `off` to skip the Reddit / community web search for unclear places. |
| `COMMUNITY_MAX_PER_SEARCH` | `40` | Community lookups one search may run, nearest first. Web searches use much more of your plan than website checks. |
| `COMMUNITY_BATCH_SIZE` | `5` | Places per community-search CLI call (1 to 10). |

## How it works

1. **Search.** Type a location (geocoded with Nominatim) or pan the map and press *Search this area*, then pick a
   radius.
2. **Candidates.** The backend asks the Overpass API for everything in the circle that is tagged `diet:halal`,
   restaurants whose cuisine or name suggests halal food, all butchers, and halal-named grocers. With a Google key it
   also runs a Places text search and merges the results by name and position.
3. **Cache.** Results go into `data/halal.db` (SQLite). A place is re-fetched and re-classified only when its data is
   more than 30 days old. A search fully inside an area fetched in the last 30 days makes no Overpass call; use
   *Refresh from OpenStreetMap* to force one.
4. **Classify.**
   - *Step 1, no AI:* `diet:halal=only` becomes fully halal, `diet:halal=yes` becomes halal options.
   - *Step 2, untagged places:* the backend fetches the homepage plus menu, about and FAQ pages and keeps only the
     text around halal mentions. If nothing mentions halal, the place is marked unclear without an AI call.
     Otherwise places are sent to `claude -p --output-format json` in batches of 15, using your existing Claude Code
     login. No Anthropic API key is used; `ANTHROPIC_API_KEY` is removed from the subprocess environment.
   - *Step 3, community check:* many halal restaurants never say so on their own site. Places that are still
     unclear are handed to `claude -p` with only the web search and web fetch tools enabled, five at a time. It
     looks for Reddit threads (r/askTO, r/toronto, r/halal and local subreddits), halal directories such as Zabihah,
     certifier listings, forums, food blogs and reviews about that specific business. Results from these sources
     carry a **Community-reported** badge and are capped at 75% confidence (50% for a single comment or listing),
     so the *Minimum confidence* slider can hide them. A source about a different branch does not count unless it
     says the whole chain is halal. Each search runs at most `COMMUNITY_MAX_PER_SEARCH` lookups; the status line
     offers *Look up the next batch* for the rest.
5. **Background.** Classification runs in a background loop. The page polls and fills in pins and cards as results
   arrive. If the CLI fails or hits a usage limit, the batch is marked unclear and retried later (one hour after a
   usage limit, otherwise 5, 10, 20 and 40 minutes; after five failures it waits for the 30-day refresh).

The classifier returns, per place: `label`, `confidence` (0 to 1), `evidence` (one sentence), `source_url` and
`certifier`. It is told never to guess, so thin evidence gives "unclear". A halal-sounding name or cuisine is not
treated as evidence. Community reports are second-hand: they can be out of date or wrong, which is why they are
labelled and capped rather than treated like a statement from the business.

### Products

The Products tab searches [Open Food Facts](https://world.openfoodfacts.org) for items carrying a halal label and
shows the certifier when the product lists one. The data is crowd-sourced; check the packaging.

## Data schema

```sql
places(
  id TEXT PRIMARY KEY,        -- 'osm:node/123' | 'google:<placeId>'
  source TEXT,                -- 'osm' | 'google' | 'osm+google'
  name TEXT, category TEXT,   -- category: 'restaurant' | 'store'
  kind TEXT, cuisine TEXT, lat REAL, lon REAL, address TEXT, phone TEXT, website TEXT,
  osm_halal_tag TEXT,         -- raw diet:halal value
  google_place_id TEXT, google_maps_url TEXT, google_reviews_json TEXT,
  evidence_json TEXT,         -- [{url, text}] snippets sent to the classifier
  label TEXT,                 -- 'fully_halal' | 'halal_options' | 'unclear'
  confidence REAL, evidence TEXT, source_url TEXT, certifier TEXT,
  classified_by TEXT,         -- 'osm_tag' | 'claude' | 'community' | 'web_search' | 'no_evidence' | 'failed'
  status TEXT,                -- 'deferred' | 'pending' | 'ready' | 'retry' | 'research' | 'done'
  priority REAL, attempts INTEGER, next_retry_at INTEGER, last_error TEXT,
  fetched_at INTEGER,         -- source data pulled (30-day TTL)
  checked_at INTEGER,         -- last classified
  community_checked_at INTEGER -- last looked up in Reddit / community sources
)
searches(id, lat, lon, radius_m, fetched_at, place_count, google_used)
geocode_cache(query PRIMARY KEY, results_json, fetched_at)
product_searches(query PRIMARY KEY, results_json, fetched_at)
```

Delete `data/halal.db` to start from an empty cache.

## Project layout

```
app/api/search     pull candidates for a circle and queue classification
app/api/places     cached state for a circle (polled by the page)
app/api/geocode    location lookup (Nominatim)
app/api/products   Open Food Facts search
lib/overpass.ts    OpenStreetMap candidates
lib/google.ts      optional Google Places source
lib/website.ts     website fetching and halal-snippet extraction
lib/claude.ts      Claude Code CLI subprocess (Windows-safe) and reply validation
lib/research.ts    community check: Reddit, directories and reviews via Claude Code web search
lib/worker.ts      background queue, batching, retries
lib/search.ts      caching, upserts, tag-based labels
components/        map, list, filters, product search
```

## Limits worth knowing

- OpenStreetMap lists a website for only a minority of restaurants. Places without one depend on the community
  check, or on a Google key supplying a website or reviews.
- The community check reads Reddit and other sites through Claude Code's web search, not through Reddit's API, so
  it needs no Reddit account. It finds what a search engine surfaces, which is not every thread.
- Labels are a starting point, not a certification. The evidence sentence and source link on each card show where a
  label came from; confirm with the business when it matters.
- Website text is passed to Claude as untrusted data with all tools disabled, and a source link is only accepted if
  it is one of the pages the app fetched. The community check can only search and read the web; it has no file or
  command tools.
- The public Overpass servers are shared and sometimes slow or busy; a failed search can simply be retried.
- This is a single-user local tool. Don't expose it to the internet.
