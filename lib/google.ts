import { haversineM } from "./geo";
import { normaliseUrl } from "./overpass";
import type { Category } from "./types";

/**
 * Optional second source: Google Places API (New) Text Search.
 * Only used when GOOGLE_PLACES_API_KEY is set. Official API, no scraping.
 */

export interface GooglePlace {
  placeId: string;
  name: string;
  category: Category;
  kind: string | null;
  lat: number;
  lon: number;
  address: string | null;
  phone: string | null;
  website: string | null;
  mapsUrl: string | null;
  reviews: string[];
}

const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.websiteUri",
  "places.googleMapsUri",
  "places.nationalPhoneNumber",
  "places.primaryType",
  "places.types",
  "places.businessStatus",
  "places.reviews",
  "nextPageToken",
].join(",");

const STORE_TYPES = /butcher|grocery|supermarket|market|convenience_store|food_store|wholesaler/;

export function googleEnabled(): boolean {
  return Boolean(process.env.GOOGLE_PLACES_API_KEY?.trim());
}

interface RawPlace {
  id: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude: number; longitude: number };
  websiteUri?: string;
  googleMapsUri?: string;
  nationalPhoneNumber?: string;
  primaryType?: string;
  types?: string[];
  businessStatus?: string;
  reviews?: { text?: { text?: string }; originalText?: { text?: string } }[];
}

async function textSearch(query: string, lat: number, lon: number, radiusM: number): Promise<RawPlace[]> {
  const key = process.env.GOOGLE_PLACES_API_KEY!.trim();
  const out: RawPlace[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 3; page++) {
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify({
        textQuery: query,
        pageSize: 20,
        pageToken,
        locationBias: {
          circle: { center: { latitude: lat, longitude: lon }, radius: Math.min(50000, radiusM) },
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Google Places returned HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const json = (await res.json()) as { places?: RawPlace[]; nextPageToken?: string };
    out.push(...(json.places ?? []));
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export async function fetchGooglePlaces(lat: number, lon: number, radiusM: number): Promise<GooglePlace[]> {
  const batches = await Promise.all([
    textSearch("halal restaurant", lat, lon, radiusM),
    textSearch("halal butcher or halal grocery store", lat, lon, radiusM),
  ]);
  const seen = new Set<string>();
  const out: GooglePlace[] = [];
  for (const p of batches.flat()) {
    const name = p.displayName?.text;
    if (!p.id || !name || !p.location || seen.has(p.id)) continue;
    if (p.businessStatus === "CLOSED_PERMANENTLY") continue;
    // locationBias is only a hint, so enforce the radius here.
    if (haversineM(lat, lon, p.location.latitude, p.location.longitude) > radiusM) continue;
    seen.add(p.id);
    const types = [p.primaryType ?? "", ...(p.types ?? [])].join(" ");
    const reviews = (p.reviews ?? [])
      .map((r) => (r.originalText?.text ?? r.text?.text ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .map((t) => t.slice(0, 400));
    out.push({
      placeId: p.id,
      name,
      category: STORE_TYPES.test(types) ? "store" : "restaurant",
      kind: p.primaryType?.replace(/_/g, " ") ?? null,
      lat: p.location.latitude,
      lon: p.location.longitude,
      address: p.formattedAddress ?? null,
      phone: p.nationalPhoneNumber ?? null,
      website: normaliseUrl(p.websiteUri),
      mapsUrl: p.googleMapsUri ?? null,
      reviews,
    });
  }
  return out;
}

export function normaliseName(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\b(restaurant|the|and|inc|ltd|grill|kitchen)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same business? Close together and one name contains the other. */
export function sameBusiness(
  a: { name: string; lat: number; lon: number },
  b: { name: string; lat: number; lon: number },
): boolean {
  if (haversineM(a.lat, a.lon, b.lat, b.lon) > 120) return false;
  const na = normaliseName(a.name);
  const nb = normaliseName(b.name);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}
