import { db, TTL_MS } from "./db";
import { USER_AGENT } from "./geo";
import type { ProductDTO } from "./types";

/** Open Food Facts label tags that name a certifying body without the word "halal". */
const CERTIFIER_RE =
  /ifanca|isna|jakim|muis|\bhmc\b|\bhma\b|\bavs\b|a-votre-service|achahada|\bmui\b|\bhfa\b|argml|sfcvh|crescent|\bhfsaa\b|\bhfce\b/;

function pretty(tag: string): string {
  return tag
    .replace(/^[a-z]{2}:/, "")
    .split("-")
    .map((w) => (w.length <= 4 && CERTIFIER_RE.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

function certifierFrom(tags: string[]): string | null {
  const hits = tags.filter((t) => {
    const bare = t.replace(/^[a-z]{2}:/, "");
    return bare !== "halal" && (bare.includes("halal") || CERTIFIER_RE.test(bare));
  });
  return hits.length ? [...new Set(hits.map(pretty))].join(", ") : null;
}

type Multi = string | string[] | undefined;

interface OffProduct {
  code?: string;
  product_name?: string;
  product_name_en?: string;
  brands?: Multi;
  quantity?: string;
  labels?: Multi;
  labels_tags?: string[];
  image_front_small_url?: string;
  stores?: Multi;
  countries?: Multi;
  countries_tags?: string[];
}

function list(v: Multi): string[] {
  const arr = Array.isArray(v) ? v : v ? v.split(",") : [];
  return arr.map((x) => x.trim()).filter(Boolean);
}

const FIELDS =
  "code,product_name,product_name_en,brands,quantity,labels,labels_tags,image_front_small_url,stores,countries,countries_tags";

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Open Food Facts returned HTTP ${res.status}`);
  return res.json();
}

/** Open Food Facts' current search service. */
async function searchNew(q: string, countryTag: string | null): Promise<OffProduct[]> {
  // Strip query-syntax characters so the text is treated as plain words.
  const words = q.replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim();
  const query = `${words} labels:"en:halal"${countryTag ? ` countries:"${countryTag}"` : ""}`;
  const params = new URLSearchParams({ q: query, page_size: "48", fields: FIELDS });
  const json = (await getJson(`https://search.openfoodfacts.org/search?${params}`)) as { hits?: OffProduct[] };
  if (!Array.isArray(json.hits)) throw new Error("Open Food Facts returned an unexpected response");
  return json.hits;
}

/** The older search endpoint, used when the new one is unavailable. */
async function searchLegacy(q: string, countryTag: string | null): Promise<OffProduct[]> {
  const params = new URLSearchParams({
    search_terms: q,
    tagtype_0: "labels",
    tag_contains_0: "contains",
    tag_0: "en:halal",
    json: "1",
    page_size: "48",
    fields: FIELDS,
  });
  if (countryTag) {
    params.set("tagtype_1", "countries");
    params.set("tag_contains_1", "contains");
    params.set("tag_1", countryTag);
  }
  const json = (await getJson(`https://world.openfoodfacts.org/cgi/search.pl?${params}`)) as {
    products?: OffProduct[];
  };
  return json.products ?? [];
}

export async function searchProducts(
  query: string,
  country: string | null,
): Promise<{ products: ProductDTO[]; cached: boolean }> {
  const q = query.trim().toLowerCase().slice(0, 80);
  // Open Food Facts country tags are the English name, lower case and hyphenated.
  const slug = (country ?? "").toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
  const countryTag = slug ? `en:${slug}` : null;
  const key = `${slug || "world"}:${q}`;
  const hit = db().prepare(`SELECT results_json, fetched_at FROM product_searches WHERE query=?`).get(key) as
    | { results_json: string; fetched_at: number }
    | undefined;
  if (hit && Date.now() - hit.fetched_at < TTL_MS) {
    return { products: JSON.parse(hit.results_json), cached: true };
  }

  const raw = await searchNew(q, countryTag).catch(() => searchLegacy(q, countryTag));

  const products: ProductDTO[] = raw
    .filter((p) => p.code && (p.product_name_en || p.product_name))
    .map((p) => {
      const tags = p.labels_tags?.length ? p.labels_tags : list(p.labels);
      const countries = p.countries_tags?.length ? p.countries_tags : list(p.countries);
      return {
        code: p.code!,
        name: (p.product_name_en || p.product_name)!.trim(),
        brand: list(p.brands)[0]?.replace(/^[a-z]{2}:/, "") || null,
        quantity: p.quantity?.trim() || null,
        image: p.image_front_small_url || null,
        certifier: certifierFrom(tags.map((t) => t.toLowerCase().replace(/\s+/g, "-"))),
        labels: tags.map(pretty).slice(0, 8),
        stores: list(p.stores).slice(0, 5).join(", ") || null,
        countries: countries.map(pretty).slice(0, 6).join(", ") || null,
        url: `https://world.openfoodfacts.org/product/${p.code}`,
      };
    });

  db()
    .prepare(
      `INSERT INTO product_searches (query, results_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(query) DO UPDATE SET results_json=excluded.results_json, fetched_at=excluded.fetched_at`,
    )
    .run(key, JSON.stringify(products), Date.now());
  return { products, cached: false };
}
