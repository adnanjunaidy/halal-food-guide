"use client";

import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { PlaceDTO } from "@/lib/types";
import { LABEL_TEXT, pinColour } from "./labels";

export interface Circle {
  lat: number;
  lon: number;
  radiusM: number;
}

interface Props {
  places: PlaceDTO[];
  circle: Circle;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Filled with a function returning the current map centre. */
  centreRef: React.MutableRefObject<(() => { lat: number; lon: number }) | null>;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export default function MapView({ places, circle, selectedId, onSelect, centreRef }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const markers = useRef<Map<string, Leaflet.Marker>>(new Map());
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const ring = useRef<Leaflet.Circle | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // Latest props, for the first draw once Leaflet has loaded.
  const latest = useRef({ places, circle });
  latest.current = { places, circle };

  function drawCircle() {
    if (!L.current || !map.current) return;
    const c = latest.current.circle;
    ring.current?.remove();
    ring.current = L.current
      .circle([c.lat, c.lon], {
        radius: c.radiusM,
        color: "#0f766e",
        weight: 1.5,
        dashArray: "6 6",
        fillColor: "#0f766e",
        fillOpacity: 0.04,
        interactive: false,
      })
      .addTo(map.current);
    map.current.fitBounds(ring.current.getBounds(), { padding: [12, 12] });
  }

  function drawMarkers() {
    const leaflet = L.current;
    if (!leaflet || !layer.current) return;
    layer.current.clearLayers();
    markers.current.clear();
    for (const p of latest.current.places) {
      const store = p.category === "store";
      // Unclear places are drawn smaller and underneath, so confirmed ones stand out.
      const unclear = p.label === "unclear";
      const size = unclear ? 13 : 18;
      const icon = leaflet.divIcon({
        className: "",
        html: `<span class="pin ${store ? "pin-store" : ""} ${unclear ? "pin-unclear" : ""}" style="background:${pinColour(p)}"></span>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });
      const m = leaflet
        .marker([p.lat, p.lon], {
          icon,
          title: p.name,
          keyboard: false,
          zIndexOffset: p.label === "fully_halal" ? 2000 : p.label === "halal_options" ? 1000 : 0,
        })
        .bindPopup(
          `<strong>${escapeHtml(p.name)}</strong><br>${LABEL_TEXT[p.label]}${store ? " · store" : ""}`,
          { closeButton: false, offset: [0, -4] },
        )
        .on("click", () => onSelectRef.current(p.id));
      m.addTo(layer.current);
      markers.current.set(p.id, m);
    }
  }

  useEffect(() => {
    let cancelled = false;
    import("leaflet").then((mod) => {
      if (cancelled || !el.current || map.current) return;
      const leaflet = (mod as unknown as { default?: typeof Leaflet }).default ?? mod;
      L.current = leaflet;
      const c = latest.current.circle;
      const m = leaflet.map(el.current, { zoomControl: true }).setView([c.lat, c.lon], 12);
      leaflet
        .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        })
        .addTo(m);
      map.current = m;
      layer.current = leaflet.layerGroup().addTo(m);
      centreRef.current = () => {
        const ctr = m.getCenter();
        return { lat: ctr.lat, lon: ctr.lng };
      };
      drawCircle();
      drawMarkers();
    });
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      centreRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The container changes size between the mobile and desktop layouts.
  useEffect(() => {
    if (!el.current) return;
    const ro = new ResizeObserver(() => map.current?.invalidateSize());
    ro.observe(el.current);
    return () => ro.disconnect();
  }, []);

  useEffect(drawCircle, [circle.lat, circle.lon, circle.radiusM]);
  useEffect(drawMarkers, [places]);

  useEffect(() => {
    if (!selectedId || !map.current) return;
    const m = markers.current.get(selectedId);
    if (!m) return;
    const zoom = Math.max(map.current.getZoom(), 15);
    map.current.setView(m.getLatLng(), zoom, { animate: true });
    m.openPopup();
  }, [selectedId]);

  return <div ref={el} className="map" aria-label="Map of halal places" />;
}
