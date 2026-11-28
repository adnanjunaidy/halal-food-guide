"use client";

import { useEffect, useRef } from "react";
import type { PlaceDTO } from "@/lib/types";
import { formatDate, formatDistance, hostOf, isChecking, LABEL_TEXT } from "./labels";

interface Props {
  place: PlaceDTO;
  selected: boolean;
  onSelect: (id: string) => void;
}

const CHECKED_BY: Record<string, string> = {
  osm_tag: "OpenStreetMap tag",
  claude: "Claude, from the source below",
  community: "Claude, from community sources",
  web_search: "Claude, from a web search",
  no_evidence: "automatic check",
  failed: "automatic check",
};

export default function PlaceCard({ place: p, selected, onSelect }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const checking = isChecking(p);
  const meta = [p.kind?.replace(/_/g, " "), p.cuisine, p.address].filter(Boolean).join(" · ");

  return (
    <article
      ref={ref}
      className={`card ${selected ? "card-selected" : ""}`}
      onClick={() => onSelect(p.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) onSelect(p.id);
      }}
      tabIndex={0}
      aria-current={selected}
    >
      <header className="card-head">
        <h3>{p.name}</h3>
        <span className="distance">{formatDistance(p.distanceM)}</span>
      </header>
      {meta && <p className="meta">{meta}</p>}

      <div className="badges">
        {checking ? (
          <span className="badge badge-checking">
            <span className="spinner" aria-hidden /> Checking…
          </span>
        ) : (
          <>
            <span className={`badge badge-${p.label}`}>{LABEL_TEXT[p.label]}</span>
            {p.label !== "unclear" && (
              <span className="confidence" title="How sure the check is of this label">
                {Math.round(p.confidence * 100)}% confidence
              </span>
            )}
          </>
        )}
        {!checking && p.classifiedBy === "community" && (
          <span className="badge badge-community" title="Based on Reddit, forums, directories or reviews, not the business itself">
            Community-reported
          </span>
        )}
        {p.status === "research" && <span className="badge badge-queued">Community check queued</span>}
        {p.category === "store" && <span className="badge badge-store">Store</span>}
        {p.certifier && <span className="badge badge-cert">Certifier: {p.certifier}</span>}
      </div>

      {!checking && p.evidence && <p className="evidence">{p.evidence}</p>}

      {!checking && (
        <footer className="card-foot">
          {p.sourceUrl && (
            <a href={p.sourceUrl} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
              Source: {hostOf(p.sourceUrl)}
            </a>
          )}
          <span>
            Checked {formatDate(p.checkedAt)}
            {p.classifiedBy && CHECKED_BY[p.classifiedBy] ? ` · ${CHECKED_BY[p.classifiedBy]}` : ""}
          </span>
        </footer>
      )}
    </article>
  );
}
