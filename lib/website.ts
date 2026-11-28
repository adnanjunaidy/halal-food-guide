import type { EvidenceSource } from "./types";

const FETCH_TIMEOUT_MS = 12_000;
const MAX_BYTES = 1_500_000;
const MAX_SUBPAGES = 3;
const MAX_CHARS_PER_PLACE = 2200;

/** Words that count as a halal claim. No match anywhere means nothing to classify. */
export const HALAL_RE = /halal|halaal|hallal|helal|zabiha|zabihah|dhabiha|dhabihah|حلال|халяль/i;
const HALAL_RE_G = new RegExp(HALAL_RE.source, "gi");

/** Signals that a kitchen is not exclusively halal. Only reported next to a halal claim. */
const NON_HALAL_RE_G =
  /\b(pork|bacon|ham|pepperoni|prosciutto|chorizo|pancetta|wine|beer|cocktails?|liquor|sake|licensed|lcbo|alcohol|alkohol|schwein\w*|schinken|speck|bier|wein|porc|jambon|lardons?|bi[eè]re|vin|cerdo|jam[oó]n|cerveza|vino|maiale|birra|varkens\w*|spek|wijn)\b/gi;

/** Hosts that only serve login walls or are not the business's own site. */
const SKIP_HOSTS =
  /(^|\.)(facebook\.com|instagram\.com|twitter\.com|x\.com|tiktok\.com|linkedin\.com|youtube\.com|google\.com|yelp\.[a-z.]+|tripadvisor\.[a-z.]+|ubereats\.com|doordash\.com|skipthedishes\.com|grubhub\.com|deliveroo\.[a-z.]+|just-eat\.[a-z.]+|lieferando\.[a-z]+|thuisbezorgd\.nl)$/i;

function isPrivateHost(host: string): boolean {
  return (
    host === "localhost" ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    host.startsWith("[") ||
    !host.includes(".")
  );
}

export function isFetchableWebsite(url: string | null): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return !isPrivateHost(u.hostname) && !SKIP_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

async function fetchHtml(url: string): Promise<{ html: string; finalUrl: string } | null> {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; HalalFoodGuide/0.1; personal local tool)",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-CA,en;q=0.9",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/html|text\/plain/i.test(type)) return null;
    const finalUrl = res.url || url;
    if (!isFetchableWebsite(finalUrl)) return null;
    const buf = await res.arrayBuffer();
    const html = new TextDecoder("utf-8").decode(buf.slice(0, MAX_BYTES));
    return { html, finalUrl };
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'",
  rdquo: '"', ldquo: '"', ndash: "-", mdash: "-", hellip: "...", copy: "(c)", reg: "", trade: "",
};

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

function safeCodePoint(n: number): string {
  try {
    return n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
  } catch {
    return " ";
  }
}

export function htmlToText(html: string): string {
  let s = html;
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? "";
  const desc =
    /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(s)?.[1] ??
    /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(s)?.[1] ??
    "";
  s = s.replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  // Certification logos often carry the only halal claim on a page, in their alt text.
  s = s.replace(/<img\b[^>]*?\balt=["']([^"']{3,120})["'][^>]*>/gi, " [image: $1] ");
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(`${title} . ${desc} . ${s}`);
  return s.replace(/\s+/g, " ").trim();
}

/** Same-site links worth following, best first. */
function findSubpages(html: string, baseUrl: string): string[] {
  const base = new URL(baseUrl);
  const scored = new Map<string, number>();
  const re = /<a\b[^>]*?href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let target: URL;
    try {
      target = new URL(m[1], base);
    } catch {
      continue;
    }
    if (target.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (!/^https?:$/.test(target.protocol)) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|zip|mp4)$/i.test(target.pathname)) continue;
    target.hash = "";
    const key = target.toString();
    if (key === base.toString() || target.pathname === "/" || target.pathname === base.pathname) continue;
    const hay = `${target.pathname} ${m[2].replace(/<[^>]+>/g, " ")}`.toLowerCase();
    let score = 0;
    if (/halal|helal|hallal|zabiha|certif|zertifi/.test(hay)) score = 5;
    else if (/faq|frequently|h[äa]ufig|questions|preguntas|domande|vragen/.test(hay)) score = 4;
    else if (/about|our[- ]story|who[- ]we|[üu]ber[- ]uns|a[- ]propos|qui[- ]sommes|sobre|chi[- ]siamo|over[- ]ons|om[- ]oss/.test(hay)) score = 3;
    else if (/menu|food|speisekarte|carte|carta|kaart|meny/.test(hay)) score = 2;
    if (score > (scored.get(key) ?? 0)) scored.set(key, score);
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SUBPAGES)
    .map(([u]) => u);
}

/** Text windows around each halal mention, merged where they overlap. */
function halalSnippets(text: string, maxSnippets = 4, pad = 220): string[] {
  const ranges: [number, number][] = [];
  HALAL_RE_G.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HALAL_RE_G.exec(text))) {
    // More room after the match: answers ("Are your meats halal? Yes, all...") follow the keyword.
    const start = Math.max(0, m.index - pad * 0.7);
    const end = Math.min(text.length, m.index + m[0].length + pad * 1.4);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1]) last[1] = end;
    else ranges.push([start, end]);
    if (ranges.length > maxSnippets) break;
  }
  return ranges.slice(0, maxSnippets).map(([s, e]) => text.slice(s, e).trim());
}

function nonHalalSignals(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  NON_HALAL_RE_G.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NON_HALAL_RE_G.exec(text)) && out.length < 3) {
    const word = m[0].toLowerCase();
    if (seen.has(word)) continue;
    seen.add(word);
    out.push(text.slice(Math.max(0, m.index - 70), Math.min(text.length, m.index + 70)).trim());
  }
  return out;
}

export interface WebsiteEvidence {
  /** The site was reachable. */
  reached: boolean;
  /** At least one page mentions halal. */
  mentionsHalal: boolean;
  sources: EvidenceSource[];
}

/**
 * Fetch a business's homepage plus a few likely subpages and keep only the
 * text around halal claims (and nearby pork/alcohol mentions).
 */
export async function gatherWebsiteEvidence(website: string): Promise<WebsiteEvidence> {
  const home = await fetchHtml(website);
  if (!home) return { reached: false, mentionsHalal: false, sources: [] };

  const pages: { url: string; text: string }[] = [{ url: home.finalUrl, text: htmlToText(home.html) }];
  const subpages = findSubpages(home.html, home.finalUrl);
  const fetched = await Promise.all(subpages.map((u) => fetchHtml(u)));
  fetched.forEach((p) => {
    if (p) pages.push({ url: p.finalUrl, text: htmlToText(p.html) });
  });

  const sources: EvidenceSource[] = [];
  let budget = MAX_CHARS_PER_PLACE;
  const contrary: string[] = [];
  for (const page of pages) {
    const snippets = halalSnippets(page.text);
    if (snippets.length && budget > 100) {
      const text = snippets.join(" ... ").slice(0, budget);
      budget -= text.length;
      sources.push({ url: page.url, text });
    }
    if (contrary.length < 3) {
      for (const s of nonHalalSignals(page.text)) {
        if (contrary.length < 3) contrary.push(`${s} (${page.url})`);
      }
    }
  }

  const mentionsHalal = sources.length > 0;
  if (mentionsHalal && contrary.length) {
    sources.push({
      url: pages[0].url,
      text: "Possible non-halal items elsewhere on the site: " + contrary.join(" | ").slice(0, 500),
    });
  }
  return { reached: true, mentionsHalal, sources };
}
