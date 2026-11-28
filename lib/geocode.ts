import { db, TTL_MS } from "./db";
import { USER_AGENT } from "./geo";

export interface GeocodeResult {
  name: string;
  lat: number;
  lon: number;
  /** English country name, e.g. "United Kingdom". */
  country: string | null;
  /** ISO 3166-1 alpha-2, lower case. */
  countryCode: string | null;
}

interface NominatimAddress {
  suburb?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  county?: string;
  state?: string;
  country?: string;
  country_code?: string;
}

interface NominatimPlace {
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: NominatimAddress;
  error?: string;
}

function cached<T>(key: string): T | null {
  const hit = db().prepare(`SELECT results_json, fetched_at FROM geocode_cache WHERE query=?`).get(key) as
    | { results_json: string; fetched_at: number }
    | undefined;
  return hit && Date.now() - hit.fetched_at < TTL_MS ? (JSON.parse(hit.results_json) as T) : null;
}

function store(key: string, value: unknown): void {
  db()
    .prepare(
      `INSERT INTO geocode_cache (query, results_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(query) DO UPDATE SET results_json=excluded.results_json, fetched_at=excluded.fetched_at`,
    )
    .run(key, JSON.stringify(value), Date.now());
}

async function nominatim(path: string, params: Record<string, string>): Promise<unknown> {
  const qs = new URLSearchParams({ ...params, format: "jsonv2", addressdetails: "1" });
  const res = await fetch(`https://nominatim.openstreetmap.org/${path}?${qs}`, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Geocoder returned HTTP ${res.status}`);
  return res.json();
}

/** Look up a place name anywhere in the world. */
export async function geocode(query: string): Promise<GeocodeResult[]> {
  const q = query.trim().toLowerCase().slice(0, 120);
  if (!q) return [];
  const key = `world:${q}`;
  const hit = cached<GeocodeResult[]>(key);
  if (hit) return hit;

  const json = (await nominatim("search", { q, limit: "5" })) as NominatimPlace[];
  const results: GeocodeResult[] = json
    .filter((r) => r.lat && r.lon)
    .map((r) => ({
      name: r.display_name ?? q,
      lat: Number(r.lat),
      lon: Number(r.lon),
      country: r.address?.country ?? null,
      countryCode: r.address?.country_code ?? null,
    }));
  store(key, results);
  return results;
}

/** Name the area around a point (for "use my location" and map searches). */
export async function reverseGeocode(lat: number, lon: number): Promise<GeocodeResult | null> {
  // About 1 km precision is plenty for naming an area, and keeps the cache useful.
  const key = `rev:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cached<GeocodeResult>(key);
  if (hit) return hit;

  const r = (await nominatim("reverse", { lat: String(lat), lon: String(lon), zoom: "12" })) as NominatimPlace;
  if (r.error || !r.address) return null;
  const a = r.address;
  const locality = a.suburb ?? a.city_district ?? a.town ?? a.village ?? a.city ?? a.municipality ?? a.county;
  const city = a.city ?? a.town ?? a.municipality;
  const parts = [locality, city !== locality ? city : undefined, a.country].filter(Boolean);
  const result: GeocodeResult = {
    name: parts.join(", ") || r.display_name || "This area",
    lat,
    lon,
    country: a.country ?? null,
    countryCode: a.country_code ?? null,
  };
  store(key, result);
  return result;
}
