import { USER_AGENT } from "./geo";
import type { Category } from "./types";

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

/** Cuisines where a halal kitchen is common enough to be worth checking. */
const CUISINE_RE =
  "halal|pakistani|afghan|middle_eastern|lebanese|turkish|arab|persian|iranian|kebab|shawarma|falafel|" +
  "bangladeshi|somali|egyptian|syrian|moroccan|uyghur|iraqi|yemeni|malaysian|indonesian|indian|biryani|" +
  "palestinian|jordanian|tunisian|algerian|sudanese|uzbek|donair|kurdish|bosnian|albanian|azerbaijani|" +
  "maghreb|oriental|couscous|tajine|d[öo]ner|kebap|lahmacun|pide";

/** Includes the spellings used across Europe (helal, hallal, халяль, döner, kebap...). */
const HALAL_WORDS = "halal|halaal|hallal|helal|zabiha|dhabiha|حلال|халяль";

const NAME_RE =
  `${HALAL_WORDS}|shawarma|shawerma|schawarma|chawarma|kebab|kebap|kabob|kabab|biryani|karahi|tandoori|` +
  "falafel|donair|doner|döner|dürüm|durum|lahmacun|afghan|lahore|karachi|peshawar|kabul|istanbul|damascus|" +
  "beirut|mandi|nihari|bbq hut|desi|dhaba|peri peri|piri piri";

const STORE_NAME_RE =
  `${HALAL_WORDS}|iqbal|madina|medina|desi|bazaar|bazar|basar|middle east|afghan|pakistan|orient|` +
  "istanbul|anatolia|anadolu|maghreb|marrakech|sultan";

const FOOD_AMENITY = "^(restaurant|fast_food|cafe|food_court)$";
const FOOD_SHOP = "^(supermarket|convenience|greengrocer|deli|grocery|food|spices|bakery)$";

export interface Candidate {
  id: string;
  osmUrl: string;
  name: string;
  category: Category;
  kind: string | null;
  cuisine: string | null;
  lat: number;
  lon: number;
  address: string | null;
  phone: string | null;
  website: string | null;
  halalTag: string | null;
}

function buildQuery(lat: number, lon: number, radiusM: number): string {
  const a = `(around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  return `[out:json][timeout:90];
(
  nwr["diet:halal"~"^(yes|only)$"]${a};
  nwr["amenity"~"${FOOD_AMENITY}"]["cuisine"~"${CUISINE_RE}",i]${a};
  nwr["amenity"~"${FOOD_AMENITY}"]["name"~"${NAME_RE}",i]${a};
  nwr["shop"="butcher"]${a};
  nwr["shop"~"${FOOD_SHOP}"]["name"~"${STORE_NAME_RE}",i]${a};
);
out center tags;`;
}

/** Any food place whose name contains the given text, halal-looking or not. */
function buildNameQuery(name: string, lat: number, lon: number, radiusM: number): string {
  const a = `(around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  // Anything that isn't a letter, digit or space becomes a wildcard, which also keeps the query well-formed.
  const re = name.trim().slice(0, 60).replace(/[^\p{L}\p{N} ]/gu, ".").replace(/ +/g, " ");
  return `[out:json][timeout:60];
(
  nwr["amenity"~"^(restaurant|fast_food|cafe|food_court|ice_cream)$"]["name"~"${re}",i]${a};
  nwr["shop"~"^(butcher|supermarket|convenience|greengrocer|deli|grocery|food|spices|bakery|seafood|pastry|confectionery)$"]["name"~"${re}",i]${a};
);
out center tags 25;`;
}

export function normaliseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let u = raw.split(";")[0].trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const parsed = new URL(u);
    if (!parsed.hostname.includes(".")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function toCandidate(el: OverpassElement): Candidate | null {
  const t = el.tags ?? {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  const name = t["name:en"] || t.name || t.brand;
  if (lat == null || lon == null || !name) return null;

  const halal = t["diet:halal"] ?? null;
  if (halal === "no") return null;

  const category: Category = t.shop ? "store" : "restaurant";
  const kind = t.shop || t.amenity || null;
  // A halal-tagged thing that is neither a shop nor a food amenity (e.g. a hotel) is out of scope.
  if (!t.shop && !/^(restaurant|fast_food|cafe|food_court|ice_cream|pub|bar)$/.test(t.amenity ?? "")) {
    return null;
  }

  const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  const address = [street, t["addr:city"]].filter(Boolean).join(", ") || null;

  return {
    id: `osm:${el.type}/${el.id}`,
    osmUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    name,
    category,
    kind,
    cuisine: t.cuisine ? t.cuisine.replace(/;/g, ", ").replace(/_/g, " ") : null,
    lat,
    lon,
    address,
    phone: t.phone || t["contact:phone"] || null,
    website: normaliseUrl(t.website || t["contact:website"] || t.url),
    halalTag: halal === "yes" || halal === "only" ? halal : null,
  };
}

export function fetchOverpass(lat: number, lon: number, radiusM: number): Promise<Candidate[]> {
  return runQuery(buildQuery(lat, lon, radiusM), 100_000);
}

/** Look up food places by name inside a circle, for places the halal search did not pick up. */
export function fetchOverpassByName(name: string, lat: number, lon: number, radiusM: number): Promise<Candidate[]> {
  return runQueryFast(buildNameQuery(name, lat, lon, radiusM), 70_000);
}

async function askEndpoint(endpoint: string, body: string, timeoutMs: number): Promise<Candidate[]> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Overpass ${new URL(endpoint).host} returned HTTP ${res.status}`);
  const json = (await res.json()) as { elements?: OverpassElement[]; remark?: string };
  if (!json.elements) throw new Error("Overpass returned no elements array");
  if (json.remark && /error|timed out/i.test(json.remark) && json.elements.length === 0) {
    throw new Error(`Overpass: ${json.remark}`);
  }
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const el of json.elements) {
    const c = toCandidate(el);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

const failure = (e: unknown) => new Error(`All Overpass servers failed: ${e instanceof Error ? e.message : e}`);

/** Try each server in turn. Used for the large area query, so only one server works on it at a time. */
async function runQuery(query: string, timeoutMs: number): Promise<Candidate[]> {
  const body = "data=" + encodeURIComponent(query);
  let lastErr: unknown;
  for (const endpoint of ENDPOINTS) {
    try {
      return await askEndpoint(endpoint, body, timeoutMs);
    } catch (e) {
      lastErr = e;
    }
  }
  throw failure(lastErr);
}

/**
 * Ask two servers at once and take the first answer. Only for the tiny name
 * lookup, where someone is waiting and a slow server costs more than the query.
 */
async function runQueryFast(query: string, timeoutMs: number): Promise<Candidate[]> {
  const body = "data=" + encodeURIComponent(query);
  try {
    return await Promise.any([ENDPOINTS[0], ENDPOINTS[3]].map((e) => askEndpoint(e, body, timeoutMs)));
  } catch (e) {
    throw failure(e instanceof AggregateError ? e.errors[0] : e);
  }
}

export function osmUrlFromId(id: string): string | null {
  return id.startsWith("osm:") ? `https://www.openstreetmap.org/${id.slice(4)}` : null;
}
