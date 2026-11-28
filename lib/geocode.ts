import { db, TTL_MS } from "./db";
import { USER_AGENT } from "./geo";

export interface GeocodeResult {
  name: string;
  lat: number;
  lon: number;
}

export async function geocode(query: string): Promise<GeocodeResult[]> {
  const q = query.trim().toLowerCase().slice(0, 120);
  if (!q) return [];
  const hit = db().prepare(`SELECT results_json, fetched_at FROM geocode_cache WHERE query=?`).get(q) as
    | { results_json: string; fetched_at: number }
    | undefined;
  if (hit && Date.now() - hit.fetched_at < TTL_MS) return JSON.parse(hit.results_json);

  const params = new URLSearchParams({ q, format: "jsonv2", limit: "5", countrycodes: "ca,us" });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Geocoder returned HTTP ${res.status}`);
  const json = (await res.json()) as { display_name: string; lat: string; lon: string }[];
  const results: GeocodeResult[] = json.map((r) => ({
    name: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
  }));

  db()
    .prepare(
      `INSERT INTO geocode_cache (query, results_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(query) DO UPDATE SET results_json=excluded.results_json, fetched_at=excluded.fetched_at`,
    )
    .run(q, JSON.stringify(results), Date.now());
  return results;
}
