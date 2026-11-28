import { db, tx, TTL_MS } from "./db";
import { bbox, haversineM } from "./geo";
import { fetchOverpass, fetchOverpassByName, type Candidate } from "./overpass";
import { fetchGooglePlaces, googleEnabled, sameBusiness, type GooglePlace } from "./google";
import { communityEnabled, ensureResearchBudget, grantResearchBudget, kickWorker, workerStatus } from "./worker";
import type { PlaceDTO, PlaceRow, QueueInfo, SearchResponse } from "./types";

function maxNewPerSearch(): number {
  const n = Number(process.env.MAX_NEW_PER_SEARCH);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 300;
}

function rowsInCircle(lat: number, lon: number, radiusM: number): (PlaceRow & { distanceM: number })[] {
  const b = bbox(lat, lon, radiusM);
  const rows = db()
    .prepare(`SELECT * FROM places WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`)
    .all(b.minLat, b.maxLat, b.minLon, b.maxLon) as unknown as PlaceRow[];
  return rows
    .map((r) => ({ ...r, distanceM: haversineM(lat, lon, r.lat, r.lon) }))
    .filter((r) => r.distanceM <= radiusM)
    .sort((a, b2) => a.distanceM - b2.distanceM);
}

function toDTO(r: PlaceRow & { distanceM: number }): PlaceDTO {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    kind: r.kind,
    cuisine: r.cuisine,
    lat: r.lat,
    lon: r.lon,
    address: r.address,
    phone: r.phone,
    website: r.website,
    label: r.label,
    confidence: r.confidence,
    evidence: r.evidence,
    sourceUrl: r.source_url,
    certifier: r.certifier,
    classifiedBy: r.classified_by,
    status: r.status,
    checkedAt: r.checked_at,
    report:
      r.report_outcome && r.reported_at
        ? { outcome: r.report_outcome, note: r.report_note, at: r.reported_at }
        : null,
    distanceM: Math.round(r.distanceM),
  };
}

/** Current state of everything known inside the circle. Also nudges the worker. */
export function getPlaces(lat: number, lon: number, radiusM: number): SearchResponse {
  kickWorker();
  const rows = rowsInCircle(lat, lon, radiusM);
  const queue: QueueInfo = { checking: 0, retrying: 0, deferred: 0, research: 0, ...workerStatus() };
  for (const r of rows) {
    if (r.status === "pending" || r.status === "ready") queue.checking++;
    else if (r.status === "retry") queue.retrying++;
    else if (r.status === "deferred") queue.deferred++;
    else if (r.status === "research") queue.research++;
  }
  return { places: rows.map(toDTO), queue };
}

/** Step 1 of classification: OSM tags, no AI. */
function tagLabel(tag: string) {
  return tag === "only"
    ? { label: "fully_halal", evidence: "OpenStreetMap lists this place as serving only halal food (diet:halal=only)." }
    : { label: "halal_options", evidence: "OpenStreetMap lists this place as offering halal food (diet:halal=yes)." };
}

function upsertOsm(c: Candidate, now: number): void {
  const d = db();
  const existing = d.prepare(`SELECT id, osm_halal_tag, fetched_at, report_outcome FROM places WHERE id=?`).get(c.id) as
    | Pick<PlaceRow, "id" | "osm_halal_tag" | "fetched_at" | "report_outcome">
    | undefined;

  const fresh = existing && now - existing.fetched_at < TTL_MS;
  const tagChanged = existing && (existing.osm_halal_tag ?? null) !== c.halalTag;

  // A label the user got by calling the place outranks anything automatic, however old.
  const userLabelled = Boolean(existing?.report_outcome && existing.report_outcome !== "no_answer");

  if (userLabelled || (fresh && !tagChanged)) {
    // Keep its classification, just refresh the basics.
    d.prepare(
      `UPDATE places SET name=?, category=?, kind=?, cuisine=?, lat=?, lon=?,
         address=COALESCE(?, address), phone=COALESCE(?, phone), website=COALESCE(?, website) WHERE id=?`,
    ).run(c.name, c.category, c.kind, c.cuisine, c.lat, c.lon, c.address, c.phone, c.website, c.id);
    return;
  }

  const tagged = c.halalTag ? tagLabel(c.halalTag) : null;
  d.prepare(
    `INSERT INTO places (id, source, name, category, kind, cuisine, lat, lon, address, phone, website,
        osm_halal_tag, label, confidence, evidence, source_url, certifier, classified_by, status,
        attempts, fetched_at, checked_at)
     VALUES (?, 'osm', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, category=excluded.category, kind=excluded.kind, cuisine=excluded.cuisine,
        lat=excluded.lat, lon=excluded.lon,
        address=COALESCE(excluded.address, places.address), phone=COALESCE(excluded.phone, places.phone),
        website=COALESCE(excluded.website, places.website),
        osm_halal_tag=excluded.osm_halal_tag, label=excluded.label, confidence=excluded.confidence,
        evidence=excluded.evidence, source_url=excluded.source_url, certifier=NULL,
        classified_by=excluded.classified_by, status=excluded.status, attempts=0, next_retry_at=NULL,
        last_error=NULL, evidence_json=NULL, community_checked_at=NULL,
        fetched_at=excluded.fetched_at, checked_at=excluded.checked_at`,
  ).run(
    c.id, c.name, c.category, c.kind, c.cuisine, c.lat, c.lon, c.address, c.phone, c.website,
    c.halalTag,
    tagged?.label ?? "unclear",
    tagged ? 0.9 : 0,
    tagged?.evidence ?? "Not checked yet.",
    c.osmUrl,
    tagged ? "osm_tag" : null,
    tagged ? "done" : "deferred",
    now,
    tagged ? now : null,
  );
}

function mergeGoogle(places: GooglePlace[], lat: number, lon: number, radiusM: number, now: number): void {
  const d = db();
  const known = rowsInCircle(lat, lon, radiusM + 200);
  for (const gp of places) {
    const reviews = gp.reviews.length ? JSON.stringify(gp.reviews) : null;
    const match =
      known.find((r) => r.google_place_id === gp.placeId) ?? known.find((r) => sameBusiness(r, gp));

    if (match) {
      // Enrich the existing record; new website or reviews are worth a re-check if it was a dead end before.
      const gainedEvidence =
        match.classified_by === "no_evidence" && ((!match.website && gp.website) || (!match.google_reviews_json && reviews));
      d.prepare(
        `UPDATE places SET source=CASE WHEN source='osm' THEN 'osm+google' ELSE source END,
           google_place_id=?, google_maps_url=?, google_reviews_json=COALESCE(?, google_reviews_json),
           website=COALESCE(website, ?), address=COALESCE(address, ?), phone=COALESCE(phone, ?)
           ${gainedEvidence ? ", status='deferred', classified_by=NULL, evidence='Not checked yet.'" : ""}
         WHERE id=?`,
      ).run(gp.placeId, gp.mapsUrl, reviews, gp.website, gp.address, gp.phone, match.id);
      continue;
    }

    const id = `google:${gp.placeId}`;
    d.prepare(
      `INSERT INTO places (id, source, name, category, kind, lat, lon, address, phone, website,
          google_place_id, google_maps_url, google_reviews_json, label, confidence, evidence, source_url,
          status, fetched_at)
       VALUES (?, 'google', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unclear', 0, 'Not checked yet.', ?, 'deferred', ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(
      id, gp.name, gp.category, gp.kind, gp.lat, gp.lon, gp.address, gp.phone, gp.website,
      gp.placeId, gp.mapsUrl, reviews, gp.website ?? gp.mapsUrl, now,
    );
  }
}

/** Queue unchecked places in the circle for the worker, nearest first, up to the per-search cap. */
function promoteDeferred(lat: number, lon: number, radiusM: number): void {
  const rows = rowsInCircle(lat, lon, radiusM);
  const active = rows.filter((r) => r.status === "pending" || r.status === "ready").length;
  const room = Math.max(0, maxNewPerSearch() - active);
  const setPriority = db().prepare(`UPDATE places SET priority=? WHERE id=?`);
  const promote = db().prepare(`UPDATE places SET status='pending', priority=? WHERE id=?`);
  const toResearch = db().prepare(`UPDATE places SET status='research', attempts=0, priority=? WHERE id=?`);
  const community = communityEnabled();
  let promoted = 0;
  tx(() => {
    for (const r of rows) {
      if (r.status === "deferred" && promoted < room) {
        promote.run(r.distanceM, r.id);
        promoted++;
      } else if (r.status === "pending" || r.status === "ready" || r.status === "retry" || r.status === "research") {
        // The newest search goes to the front of the queue.
        setPriority.run(r.distanceM, r.id);
      } else if (
        community &&
        r.status === "done" &&
        r.label === "unclear" &&
        r.community_checked_at == null &&
        (r.classified_by === "no_evidence" || r.classified_by === "claude")
      ) {
        // Unclear after the website check and never looked up in community sources.
        toResearch.run(r.distanceM, r.id);
      }
    }
  });
  grantResearchBudget();
}

/** A previous Overpass pull, under 30 days old, that fully contains this circle. */
function findCoveringSearch(lat: number, lon: number, radiusM: number, needGoogle: boolean) {
  const rows = db()
    .prepare(`SELECT lat, lon, radius_m, fetched_at, google_used FROM searches WHERE fetched_at > ? ORDER BY fetched_at DESC`)
    .all(Date.now() - TTL_MS) as { lat: number; lon: number; radius_m: number; fetched_at: number; google_used: number }[];
  return rows.find(
    (s) => haversineM(lat, lon, s.lat, s.lon) + radiusM <= s.radius_m + 1 && (!needGoogle || s.google_used === 1),
  );
}

/**
 * Add food places matching a name to the cache and check them straight away.
 * For places the halal search skipped because nothing about them looked halal.
 */
export async function lookupByName(
  name: string,
  lat: number,
  lon: number,
  radiusM: number,
): Promise<SearchResponse & { matched: string[] }> {
  const found = await fetchOverpassByName(name, lat, lon, radiusM);
  const now = Date.now();
  const toFront = db().prepare(
    `UPDATE places SET priority=0, status=CASE WHEN status='deferred' THEN 'pending' ELSE status END WHERE id=?`,
  );
  tx(() => {
    for (const c of found) {
      upsertOsm(c, now);
      toFront.run(c.id);
    }
  });
  if (found.length) ensureResearchBudget(found.length);
  return { ...getPlaces(lat, lon, radiusM), matched: found.map((c) => c.id) };
}

export async function runSearch(lat: number, lon: number, radiusM: number, force = false): Promise<SearchResponse> {
  const warnings: string[] = [];
  const useGoogle = googleEnabled();
  const covering = force ? undefined : findCoveringSearch(lat, lon, radiusM, useGoogle);
  let fetchedAt = covering?.fetched_at;

  if (!covering) {
    const now = Date.now();
    const [osm, google] = await Promise.all([
      fetchOverpass(lat, lon, radiusM),
      useGoogle
        ? fetchGooglePlaces(lat, lon, radiusM).catch((e: Error) => {
            warnings.push(`Google Places was skipped: ${e.message}`);
            return null;
          })
        : Promise.resolve(null),
    ]);

    tx(() => {
      for (const c of osm) upsertOsm(c, now);
      if (google) mergeGoogle(google, lat, lon, radiusM, now);
      db()
        .prepare(`INSERT INTO searches (lat, lon, radius_m, fetched_at, place_count, google_used) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(lat, lon, radiusM, now, osm.length + (google?.length ?? 0), google ? 1 : 0);
    });
    fetchedAt = now;
  }

  promoteDeferred(lat, lon, radiusM);
  const out = getPlaces(lat, lon, radiusM);
  return { ...out, cached: Boolean(covering), fetchedAt, warnings };
}
