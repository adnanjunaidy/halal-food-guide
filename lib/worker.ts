import { db } from "./db";
import { classifyBatch, ClaudeCliError, type ClassifyInput } from "./claude";
import { gatherWebsiteEvidence, HALAL_RE, isFetchableWebsite } from "./website";
import { osmUrlFromId } from "./overpass";
import { researchBatch, type ResearchInput } from "./research";
import type { EvidenceSource, PlaceRow } from "./types";

const FETCH_CONCURRENCY = 6;
const MAX_ATTEMPTS = 5;
const MAX_RESEARCH_ATTEMPTS = 3;
const LIMIT_PAUSE_MS = 60 * 60 * 1000;
const ERROR_PAUSE_MS = 2 * 60 * 1000;

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : fallback;
}

const batchSize = () => envInt("CLASSIFY_BATCH_SIZE", 15, 1, 20);
const researchBatchSize = () => envInt("COMMUNITY_BATCH_SIZE", 5, 1, 10);

/** Community research (Reddit, forums, reviews via web search) is on unless COMMUNITY_CHECK=off. */
export function communityEnabled(): boolean {
  return (process.env.COMMUNITY_CHECK ?? "").trim().toLowerCase() !== "off";
}

interface WorkerState {
  running: boolean;
  pausedUntil: number | null;
  lastError: string | null;
  timer: ReturnType<typeof setInterval> | null;
  /** How many more places the community search may look up before waiting for the next search. */
  researchBudget: number;
}

const g = globalThis as unknown as { __halalWorker?: WorkerState };
const state: WorkerState = (g.__halalWorker ??= {
  running: false,
  pausedUntil: null,
  lastError: null,
  timer: null,
  researchBudget: 0,
});
state.researchBudget ??= 0;

export function workerStatus() {
  const paused = state.pausedUntil && state.pausedUntil > Date.now() ? state.pausedUntil : null;
  return { pausedUntil: paused, lastError: paused ? state.lastError : null, researchActive: state.researchBudget > 0 };
}

/**
 * Web searches cost far more usage than reading a website, so each search
 * only allows a limited number of community lookups, nearest places first.
 */
export function grantResearchBudget(): void {
  state.researchBudget = communityEnabled() ? envInt("COMMUNITY_MAX_PER_SEARCH", 40, 1, 500) : 0;
}

/** Make sure at least n community lookups can run, e.g. for places the user asked about by name. */
export function ensureResearchBudget(n: number): void {
  if (communityEnabled()) state.researchBudget = Math.max(state.researchBudget, n);
}

/** Where a place goes once the website check has left it unclear. */
function afterUnclear(): "research" | "done" {
  return communityEnabled() ? "research" : "done";
}

function fallbackUrl(row: PlaceRow): string | null {
  return row.website ?? osmUrlFromId(row.id) ?? row.google_maps_url;
}

/** Step 2a: fetch the website and decide whether there is anything worth sending to Claude. */
async function gatherEvidence(row: PlaceRow): Promise<void> {
  const sources: EvidenceSource[] = [];
  let reached = false;
  const hasSite = isFetchableWebsite(row.website);
  if (hasSite) {
    const ev = await gatherWebsiteEvidence(row.website!);
    reached = ev.reached;
    sources.push(...ev.sources);
  }

  if (row.google_reviews_json && row.google_maps_url) {
    try {
      const reviews = (JSON.parse(row.google_reviews_json) as string[]).filter((t) => HALAL_RE.test(t));
      if (reviews.length) {
        sources.push({
          url: row.google_maps_url,
          text: "Customer reviews (second-hand, weaker than the business's own statement): " +
            reviews.map((r) => `"${r}"`).join(" | ").slice(0, 900),
        });
      }
    } catch {
      /* ignore malformed cache */
    }
  }

  const now = Date.now();
  if (sources.length === 0) {
    // Nothing to read: no point spending a Claude call on it. A name alone is not treated as proof.
    const base = !hasSite
      ? "No website or reviews are available to check."
      : reached
        ? "Its website does not mention halal."
        : "Its website could not be loaded.";
    const why = HALAL_RE.test(row.name) ? `The name says halal, but nothing confirms it. ${base}` : base;
    db()
      .prepare(
        `UPDATE places SET label='unclear', confidence=0, evidence=?, source_url=?, certifier=NULL,
           classified_by='no_evidence', status=?, evidence_json=NULL, attempts=0, last_error=NULL, checked_at=?
         WHERE id=?
           AND (report_outcome IS NULL OR report_outcome='no_answer')`,
      )
      .run(why, hasSite && reached ? row.website : fallbackUrl(row), afterUnclear(), now, row.id);
    return;
  }

  db()
    .prepare(`UPDATE places SET evidence_json=?, status='ready' WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`)
    .run(JSON.stringify(sources), row.id);
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        try {
          await fn(item);
        } catch (e) {
          console.error("[worker] evidence step failed:", e);
        }
      }
    }),
  );
}

function markFailed(row: PlaceRow, reason: string, usageLimit: boolean): void {
  const attempts = row.attempts + 1;
  const now = Date.now();
  if (attempts >= MAX_ATTEMPTS) {
    db()
      .prepare(
        `UPDATE places SET label='unclear', confidence=0, classified_by='failed', status='done',
           evidence='The automatic check failed repeatedly; it will be tried again when this entry expires.',
           source_url=?, attempts=?, last_error=?, checked_at=? WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
      )
      .run(fallbackUrl(row), attempts, reason, now, row.id);
    return;
  }
  const delay = usageLimit ? LIMIT_PAUSE_MS : Math.min(60, 5 * 2 ** (attempts - 1)) * 60 * 1000;
  db()
    .prepare(
      `UPDATE places SET label='unclear', confidence=0, status='retry', classified_by=NULL,
         evidence=?, source_url=?, attempts=?, next_retry_at=?, last_error=?, checked_at=? WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
    )
    .run(
      usageLimit
        ? "Not checked yet: Claude usage limit reached. It will be retried automatically."
        : "Not checked yet: the automatic check did not complete. It will be retried automatically.",
      fallbackUrl(row),
      attempts,
      now + delay,
      reason,
      now,
      row.id,
    );
}

/** Step 2b: one `claude -p` call for a batch of places. */
async function classify(rows: PlaceRow[]): Promise<void> {
  const inputs: ClassifyInput[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    cuisine: r.cuisine,
    address: r.address,
    sources: r.evidence_json ? (JSON.parse(r.evidence_json) as EvidenceSource[]) : [],
  }));

  let results;
  try {
    results = await classifyBatch(inputs);
  } catch (e) {
    const limit = e instanceof ClaudeCliError && e.usageLimit;
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[worker] Claude batch failed:", msg);
    state.lastError = msg;
    state.pausedUntil = Date.now() + (limit ? LIMIT_PAUSE_MS : ERROR_PAUSE_MS);
    for (const r of rows) markFailed(r, msg, limit);
    return;
  }

  const now = Date.now();
  const update = db().prepare(
    `UPDATE places SET label=?, confidence=?, evidence=?, source_url=?, certifier=?, classified_by='claude',
       status=?, attempts=0, next_retry_at=NULL, last_error=NULL, checked_at=? WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
  );
  for (const r of rows) {
    const res = results.get(r.id);
    if (!res) {
      markFailed(r, "Claude returned no answer for this place", false);
      continue;
    }
    update.run(
      res.label, res.confidence, res.evidence, res.source_url ?? fallbackUrl(r), res.certifier,
      res.label === "unclear" ? afterUnclear() : "done",
      now, r.id,
    );
  }
  state.lastError = null;
  state.pausedUntil = null;
}

/** Step 3: ask what Reddit, forums, directories and reviews say about places that are still unclear. */
async function research(rows: PlaceRow[]): Promise<void> {
  const inputs: ResearchInput[] = rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, cuisine: r.cuisine, address: r.address, lat: r.lat, lon: r.lon,
  }));

  // A failed lookup leaves the place as it was; after a few tries it stops being queued.
  const giveUpOrRequeue = db().prepare(
    `UPDATE places SET attempts=attempts+1, last_error=?,
       status=CASE WHEN attempts+1 >= ? THEN 'done' ELSE 'research' END,
       community_checked_at=CASE WHEN attempts+1 >= ? THEN ? ELSE community_checked_at END
     WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
  );
  const fail = (r: PlaceRow, reason: string) =>
    giveUpOrRequeue.run(reason, MAX_RESEARCH_ATTEMPTS, MAX_RESEARCH_ATTEMPTS, Date.now(), r.id);

  let results;
  try {
    results = await researchBatch(inputs);
  } catch (e) {
    const limit = e instanceof ClaudeCliError && e.usageLimit;
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[worker] community search failed:", msg);
    state.lastError = msg;
    state.pausedUntil = Date.now() + (limit ? LIMIT_PAUSE_MS : ERROR_PAUSE_MS);
    for (const r of rows) fail(r, msg);
    return;
  }

  const now = Date.now();
  const found = db().prepare(
    `UPDATE places SET label=?, confidence=?, evidence=?, source_url=?, certifier=?, classified_by=?,
       status='done', attempts=0, last_error=NULL, checked_at=?, community_checked_at=? WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
  );
  const nothing = db().prepare(
    `UPDATE places SET evidence=?, status='done', attempts=0, last_error=NULL, community_checked_at=? WHERE id=? AND (report_outcome IS NULL OR report_outcome='no_answer')`,
  );
  for (const r of rows) {
    const res = results.get(r.id);
    if (!res) {
      fail(r, "Claude returned no answer for this place");
    } else if (res.label === "unclear") {
      // Keep the website finding and add what the community search turned up (or didn't).
      const prior = (r.evidence ?? "").replace(/\s*Community search:.*$/, "");
      const note = res.evidence || "No reports were found.";
      nothing.run(`${prior} Community search: ${note}`.trim().slice(0, 500), now, r.id);
    } else {
      found.run(
        res.label, res.confidence, res.evidence, res.source_url, res.certifier,
        res.basis === "community" ? "community" : "web_search",
        now, now, r.id,
      );
    }
  }
  state.lastError = null;
  state.pausedUntil = null;
}

async function loop(): Promise<void> {
  const size = batchSize();
  for (;;) {
    const pending = db()
      .prepare(`SELECT * FROM places WHERE status='pending' ORDER BY priority LIMIT ?`)
      .all(FETCH_CONCURRENCY * 2) as unknown as PlaceRow[];
    if (pending.length) await pool(pending, FETCH_CONCURRENCY, gatherEvidence);

    const morePending =
      (db().prepare(`SELECT COUNT(*) AS n FROM places WHERE status='pending'`).get() as { n: number }).n > 0;
    const paused = state.pausedUntil !== null && state.pausedUntil > Date.now();

    let classified = false;
    if (!paused) {
      const ready = db()
        .prepare(
          `SELECT * FROM places
           WHERE status='ready' OR (status='retry' AND next_retry_at <= ?)
           ORDER BY priority LIMIT ?`,
        )
        .all(Date.now(), size) as unknown as PlaceRow[];
      // Wait for a full batch unless nothing else is on its way.
      if (ready.length >= size || (ready.length > 0 && !morePending)) {
        await classify(ready);
        classified = true;
      }
    }

    // Community research runs last, once the cheaper website checks have caught up.
    let researched = false;
    if (!paused && !morePending && !classified && state.researchBudget > 0 && communityEnabled()) {
      const queued = db()
        .prepare(`SELECT * FROM places WHERE status='research' ORDER BY priority LIMIT ?`)
        .all(Math.min(researchBatchSize(), state.researchBudget)) as unknown as PlaceRow[];
      if (queued.length) {
        state.researchBudget -= queued.length;
        await research(queued);
        researched = true;
      } else {
        state.researchBudget = 0;
      }
    }

    if (!morePending && !classified && !researched) return;
  }
}

/** Start the background loop if it isn't running. Safe to call on every request. */
export function kickWorker(): void {
  if (!state.timer) {
    // Wakes the loop for scheduled retries even when nobody is searching.
    state.timer = setInterval(kickWorker, 60_000);
    state.timer.unref?.();
  }
  if (state.running) return;
  state.running = true;
  loop()
    .catch((e) => console.error("[worker] loop crashed:", e))
    .finally(() => {
      state.running = false;
    });
}
