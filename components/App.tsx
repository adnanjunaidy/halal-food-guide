"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Category, Label, PlaceDTO, SearchResponse } from "@/lib/types";
import MapView, { type Circle } from "./MapView";
import PlaceCard from "./PlaceCard";
import Products from "./Products";
import { COLOURS, isChecking, LABEL_TEXT } from "./labels";

const DEFAULT_LOCATION = "Greater Toronto Area";
const DEFAULT_COUNTRY = "Canada";
const STORAGE_KEY = "hfg:last-area";
const DEFAULT_CIRCLE: Circle = { lat: 43.7, lon: -79.4, radiusM: 10000 };
const RADII_KM = [1, 2, 5, 10, 15, 25];
const LABELS: Label[] = ["fully_halal", "halal_options", "unclear", "not_halal"];
/** Places you were told are not halal stay hidden until you switch that filter on. */
const DEFAULT_LABELS: Label[] = ["fully_halal", "halal_options", "unclear"];
const LABEL_RANK: Record<Label, number> = { fully_halal: 0, halal_options: 1, unclear: 2, not_halal: 3 };

type Sort = "distance" | "best";

function circleQuery(c: Circle): string {
  return `lat=${c.lat}&lon=${c.lon}&radius=${c.radiusM}`;
}

export default function App() {
  const [tab, setTab] = useState<"places" | "products">("places");
  const [location, setLocation] = useState(DEFAULT_LOCATION);
  const [radiusKm, setRadiusKm] = useState(DEFAULT_CIRCLE.radiusM / 1000);
  const [circle, setCircle] = useState<Circle>(DEFAULT_CIRCLE);
  const [country, setCountry] = useState<string | null>(DEFAULT_COUNTRY);
  const [locating, setLocating] = useState(false);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [labels, setLabels] = useState<Set<Label>>(new Set(DEFAULT_LABELS));
  const [categories, setCategories] = useState<Set<Category>>(new Set(["restaurant", "store"]));
  const [minConf, setMinConf] = useState(0);
  const [sort, setSort] = useState<Sort>("distance");
  const [nameQuery, setNameQuery] = useState("");
  const [lookup, setLookup] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });

  const centreRef = useRef<(() => { lat: number; lon: number }) | null>(null);
  const requestId = useRef(0);

  const search = useCallback(async (c: Circle, force = false) => {
    const id = ++requestId.current;
    // Moving to a different area: don't leave the old area's results on screen.
    setCircle((prev) => {
      if (prev.lat !== c.lat || prev.lon !== c.lon) setData(null);
      return c;
    });
    setLoading(true);
    setError(null);
    setSelectedId(null);
    try {
      const res = await fetch(`/api/search?${circleQuery(c)}${force ? "&force=1" : ""}`);
      const json = await res.json();
      if (id !== requestId.current) return;
      if (!res.ok) throw new Error(json.error ?? "Search failed");
      setData(json);
    } catch (e) {
      if (id !== requestId.current) return;
      setError(e instanceof Error ? e.message : "Search failed");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  /** Fill in the location box and country for a point picked on the map or by the browser. */
  const nameArea = useCallback(async (c: Circle) => {
    try {
      const res = await fetch(`/api/geocode?lat=${c.lat}&lon=${c.lon}`);
      const json = await res.json();
      if (!res.ok || !json.result) return;
      setLocation(json.result.name);
      setCountry(json.result.country ?? null);
    } catch {
      /* the search itself still works without a name */
    }
  }, []);

  const locateMe = useCallback(
    (radiusM: number, onFail?: () => void) => {
      if (!navigator.geolocation) {
        setError("This browser can't share your location. Type a city or postcode instead.");
        onFail?.();
        return;
      }
      setLocating(true);
      setError(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLocating(false);
          const c = { lat: pos.coords.latitude, lon: pos.coords.longitude, radiusM };
          setLocation("My location");
          search(c);
          nameArea(c);
        },
        () => {
          setLocating(false);
          if (onFail) onFail();
          else setError("Couldn't get your location. Allow location access for this page, or type a city or postcode.");
        },
        { timeout: 10000, maximumAge: 5 * 60 * 1000 },
      );
    },
    [search, nameArea],
  );

  // First load: the last area searched, else wherever the browser says we are, else the default area.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon) && Number.isFinite(saved.radiusM)) {
        setLocation(typeof saved.location === "string" ? saved.location : "");
        setCountry(typeof saved.country === "string" ? saved.country : null);
        setRadiusKm(saved.radiusM / 1000);
        search({ lat: saved.lat, lon: saved.lon, radiusM: saved.radiusM });
        return;
      }
    } catch {
      /* no usable saved area */
    }
    // Only locate automatically if this page already has permission; a permission prompt
    // nobody answers would leave the page empty. Otherwise the button asks when pressed.
    const fallback = () => search(DEFAULT_CIRCLE);
    if (!navigator.permissions?.query) {
      fallback();
      return;
    }
    navigator.permissions
      .query({ name: "geolocation" })
      .then((p) => (p.state === "granted" ? locateMe(DEFAULT_CIRCLE.radiusM, fallback) : fallback()))
      .catch(fallback);
  }, [search, locateMe]);

  // Remember the area for next time.
  useEffect(() => {
    if (!data) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...circle, location, country }));
    } catch {
      /* private window or storage disabled */
    }
  }, [data, circle, location, country]);

  // While places are still being checked, poll so results appear as they come in.
  const checking = data?.queue.checking ?? 0;
  const retrying = data?.queue.retrying ?? 0;
  const research = data?.queue.research ?? 0;
  const researching = research > 0 && Boolean(data?.queue.researchActive) && !data?.queue.pausedUntil;
  useEffect(() => {
    if (loading || (checking === 0 && retrying === 0 && !researching)) return;
    const id = requestId.current;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/places?${circleQuery(circle)}`);
        const json = await res.json();
        if (res.ok && id === requestId.current) setData((prev) => ({ ...prev, ...json }));
      } catch {
        /* the next tick will try again */
      }
    }, checking > 0 ? 3000 : researching ? 8000 : 60000);
    return () => clearTimeout(timer);
  }, [data, loading, checking, retrying, researching, circle]);

  /** Re-read the current area from the cache, e.g. after a phone report is saved. */
  const reload = useCallback(async () => {
    const id = requestId.current;
    try {
      const res = await fetch(`/api/places?${circleQuery(circle)}`);
      const json = await res.json();
      if (res.ok && id === requestId.current) setData((prev) => ({ ...prev, ...json }));
    } catch {
      /* the next poll or search will catch up */
    }
  }, [circle]);

  async function searchLocation(e: React.FormEvent) {
    e.preventDefault();
    const q = location.trim();
    if (!q) return;
    if (q.toLowerCase() === DEFAULT_LOCATION.toLowerCase()) {
      setCountry(DEFAULT_COUNTRY);
      search({ ...DEFAULT_CIRCLE, radiusM: radiusKm * 1000 });
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not look up that location");
      const hit = json.results?.[0];
      if (!hit) throw new Error(`Couldn't find "${q}". Try a city, neighbourhood or postcode, with the country if it is a common name.`);
      setCountry(hit.country ?? null);
      await search({ lat: hit.lat, lon: hit.lon, radiusM: radiusKm * 1000 });
    } catch (err) {
      setLoading(false);
      setError(err instanceof Error ? err.message : "Could not look up that location");
    }
  }

  function searchMapArea() {
    const c = centreRef.current?.();
    if (!c) return;
    const next = { lat: c.lat, lon: c.lon, radiusM: radiusKm * 1000 };
    search(next);
    nameArea(next);
  }

  function changeRadius(km: number) {
    setRadiusKm(km);
    search({ ...circle, radiusM: km * 1000 });
  }

  /** Ask OpenStreetMap for a place by name when the halal search didn't list it. */
  async function lookUpByName() {
    const q = nameQuery.trim();
    if (q.length < 3) return;
    const id = requestId.current;
    setLookup({ busy: true, message: null });
    try {
      const res = await fetch(`/api/lookup?q=${encodeURIComponent(q)}&${circleQuery(circle)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Lookup failed");
      if (id !== requestId.current) return;
      setData((prev) => ({ ...prev, places: json.places, queue: json.queue }));
      const n = json.matched.length;
      setLookup({
        busy: false,
        message: n
          ? `OpenStreetMap has ${n} matching place${n === 1 ? "" : "s"} in this area. ${n === 1 ? "It is" : "They are"} being checked now; you can also call and report.`
          : `OpenStreetMap has no food place named "${q}" inside this circle. Try a shorter name or a larger radius.`,
      });
    } catch (e) {
      setLookup({ busy: false, message: e instanceof Error ? e.message : "Lookup failed" });
    }
  }

  const visible = useMemo(() => {
    const needle = nameQuery.trim().toLowerCase();
    const list = (data?.places ?? []).filter((p) =>
      // A name search shows every match, whatever the other filters say.
      needle
        ? p.name.toLowerCase().includes(needle)
        : labels.has(p.label) &&
        categories.has(p.category) &&
        // Places still being checked have no confidence yet; keep them visible unless a minimum is set.
          (minConf === 0 || (!isChecking(p) && p.confidence * 100 >= minConf)),
    );
    if (sort === "best") {
      list.sort(
        (a, b) => LABEL_RANK[a.label] - LABEL_RANK[b.label] || b.confidence - a.confidence || a.distanceM - b.distanceM,
      );
    } else {
      list.sort((a, b) => a.distanceM - b.distanceM);
    }
    return list;
  }, [data, labels, categories, minConf, sort, nameQuery]);

  const counts = useMemo(() => {
    const c = { fully_halal: 0, halal_options: 0, unclear: 0, not_halal: 0, restaurant: 0, store: 0 };
    for (const p of data?.places ?? []) {
      c[p.label]++;
      c[p.category]++;
    }
    return c;
  }, [data]);

  function toggle<T>(set: Set<T>, value: T, apply: (s: Set<T>) => void) {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    apply(next);
  }

  const total = data?.places.length ?? 0;
  const queue = data?.queue;

  return (
    <div className="app">
      <header className="topbar">
        <h1>Halal Food Guide</h1>
        <nav className="tabs" aria-label="Sections">
          <button className={tab === "places" ? "tab tab-on" : "tab"} onClick={() => setTab("places")}>
            Places
          </button>
          <button className={tab === "products" ? "tab tab-on" : "tab"} onClick={() => setTab("products")}>
            Products
          </button>
        </nav>
      </header>

      {tab === "products" ? (
        <Products country={country} />
      ) : (
        <>
          <form className="searchbar" onSubmit={searchLocation}>
            <input
              type="search"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="City, neighbourhood or postcode, anywhere"
              aria-label="Location"
            />
            <select value={radiusKm} onChange={(e) => changeRadius(Number(e.target.value))} aria-label="Radius">
              {RADII_KM.map((km) => (
                <option key={km} value={km}>
                  {km} km
                </option>
              ))}
            </select>
            <button className="primary" disabled={loading}>
              Search
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading || locating}
              onClick={() => locateMe(radiusKm * 1000)}
            >
              {locating ? "Locating…" : "Use my location"}
            </button>
          </form>

          <main className="layout">
            <section className="map-wrap">
              <MapView
                places={visible}
                circle={circle}
                selectedId={selectedId}
                onSelect={setSelectedId}
                centreRef={centreRef}
              />
              <button className="map-button" onClick={searchMapArea} disabled={loading}>
                Search this area
              </button>
              <ul className="legend" aria-label="Pin colours">
                <li><span className="pin" style={{ background: COLOURS.fully_halal }} /> Fully halal</li>
                <li><span className="pin" style={{ background: COLOURS.halal_options }} /> Halal options</li>
                <li><span className="pin" style={{ background: COLOURS.unclear }} /> Unclear</li>
                {counts.not_halal > 0 && (
                  <li><span className="pin" style={{ background: COLOURS.not_halal }} /> Not halal</li>
                )}
                <li><span className="pin pin-store" style={{ background: COLOURS.store }} /> Store</li>
              </ul>
            </section>

            <aside className="sidebar">
              <div className="filters">
                <div className="chips" role="group" aria-label="Label">
                  {LABELS.filter((l) => l !== "not_halal" || counts.not_halal > 0).map((l) => (
                    <button
                      key={l}
                      className={`chip chip-${l} ${labels.has(l) ? "chip-on" : ""}`}
                      aria-pressed={labels.has(l)}
                      onClick={() => toggle(labels, l, setLabels)}
                    >
                      {LABEL_TEXT[l]} <span className="count">{counts[l]}</span>
                    </button>
                  ))}
                </div>
                <div className="chips" role="group" aria-label="Category">
                  <button
                    className={`chip ${categories.has("restaurant") ? "chip-on" : ""}`}
                    aria-pressed={categories.has("restaurant")}
                    onClick={() => toggle(categories, "restaurant", setCategories)}
                  >
                    Restaurants <span className="count">{counts.restaurant}</span>
                  </button>
                  <button
                    className={`chip chip-store ${categories.has("store") ? "chip-on" : ""}`}
                    aria-pressed={categories.has("store")}
                    onClick={() => toggle(categories, "store", setCategories)}
                  >
                    Butchers &amp; grocers <span className="count">{counts.store}</span>
                  </button>
                </div>
                <div className="name-find">
                  <input
                    type="search"
                    value={nameQuery}
                    onChange={(e) => {
                      setNameQuery(e.target.value);
                      setLookup({ busy: false, message: null });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") lookUpByName();
                    }}
                    placeholder="Find a place by name"
                    aria-label="Find a place by name"
                  />
                  {nameQuery.trim().length >= 3 && (
                    <p className="name-find-help">
                      {lookup.busy ? (
                        <>
                          <span className="spinner" aria-hidden /> Asking OpenStreetMap…
                        </>
                      ) : (
                        lookup.message ?? (
                          <>
                            Not in the list?{" "}
                            <button className="link" onClick={lookUpByName}>
                              Look it up in this area
                            </button>{" "}
                            to add it, then call and report what they say.
                          </>
                        )
                      )}
                    </p>
                  )}
                </div>
                <div className="filter-row">
                  <label className="slider">
                    <span>Minimum confidence: {minConf}%</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={10}
                      value={minConf}
                      onChange={(e) => setMinConf(Number(e.target.value))}
                    />
                  </label>
                  <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
                    <option value="distance">Nearest first</option>
                    <option value="best">Best evidence first</option>
                  </select>
                </div>
              </div>

              <div className="status" aria-live="polite">
                {locating && !loading ? (
                  <p>
                    <span className="spinner" aria-hidden /> Finding your location…
                  </p>
                ) : loading ? (
                  <p>
                    <span className="spinner" aria-hidden /> Fetching places from OpenStreetMap. A new area can take up
                    to a minute.
                  </p>
                ) : error ? (
                  <p className="error">
                    {error}{" "}
                    <button className="link" onClick={() => search(circle)}>
                      Try again
                    </button>
                  </p>
                ) : (
                  <p>
                    Showing {visible.length} of {total} places.{" "}
                    {checking > 0 && (
                      <>
                        <span className="spinner" aria-hidden /> Checking {checking} more…{" "}
                      </>
                    )}
                    {data?.cached && (
                      <button className="link" onClick={() => search(circle, true)}>
                        Refresh from OpenStreetMap
                      </button>
                    )}
                  </p>
                )}
                {!loading && queue?.pausedUntil && (
                  <p className="warn">
                    Claude checks are paused until{" "}
                    {new Date(queue.pausedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                    {queue.lastError ? ` (${queue.lastError})` : ""}. {retrying} place{retrying === 1 ? "" : "s"} will be
                    retried automatically.
                  </p>
                )}
                {!loading && !queue?.pausedUntil && retrying > 0 && (
                  <p className="warn">
                    {retrying} place{retrying === 1 ? "" : "s"} couldn&apos;t be checked and will be retried
                    automatically.
                  </p>
                )}
                {!loading && (queue?.deferred ?? 0) > 0 && checking === 0 && (
                  <p className="warn">
                    {queue!.deferred} more places are waiting.{" "}
                    <button className="link" onClick={() => search(circle)}>
                      Check the next batch
                    </button>
                  </p>
                )}
                {!loading && checking === 0 && researching && (
                  <p>
                    <span className="spinner" aria-hidden /> Searching Reddit, directories and reviews for unclear
                    places ({research} left in this area)…
                  </p>
                )}
                {!loading && checking === 0 && research > 0 && !researching && !queue?.pausedUntil && (
                  <p className="warn">
                    {research} unclear place{research === 1 ? " hasn't" : "s haven't"} been looked up in community
                    sources yet.{" "}
                    <button className="link" onClick={() => search(circle)}>
                      Look up the next batch
                    </button>
                  </p>
                )}
                {data?.warnings?.map((w) => (
                  <p key={w} className="warn">
                    {w}
                  </p>
                ))}
              </div>

              <div className="cards">
                {visible.map((p) => (
                  <PlaceCard
                    key={p.id}
                    place={p}
                    selected={p.id === selectedId}
                    onSelect={setSelectedId}
                    area={location}
                    onChanged={reload}
                  />
                ))}
                {!loading && !error && data && visible.length === 0 && (
                  <p className="empty">
                    {nameQuery.trim()
                      ? "No place in the list has that name."
                      : total === 0
                        ? "No halal candidates found in this area. Try a larger radius."
                        : "No places match these filters."}
                  </p>
                )}
              </div>
            </aside>
          </main>
        </>
      )}
    </div>
  );
}
