"use client";

import { useEffect, useRef, useState } from "react";
import type { PlaceDTO, ReportOutcome } from "@/lib/types";
import { formatDate, formatDistance, hostOf, isChecking, LABEL_TEXT } from "./labels";

interface Props {
  place: PlaceDTO;
  selected: boolean;
  onSelect: (id: string) => void;
  /** The area being searched, used to find a phone number when OpenStreetMap has none. */
  area: string;
  /** Called after a report is saved or removed, so the list can reload. */
  onChanged: () => void;
}

const CHECKED_BY: Record<string, string> = {
  osm_tag: "OpenStreetMap tag",
  claude: "Claude, from the source below",
  community: "Claude, from community sources",
  web_search: "Claude, from a web search",
  no_evidence: "automatic check",
  failed: "automatic check",
  user_report: "your phone call",
};

const OUTCOME_OPTIONS: { value: ReportOutcome; text: string }[] = [
  { value: "fully_halal", text: "Everything is halal" },
  { value: "halal_options", text: "Only some items are halal" },
  { value: "not_halal", text: "Not halal" },
  { value: "no_answer", text: "No answer, or they weren't sure" },
];

const OUTCOME_SAID: Record<ReportOutcome, string> = {
  fully_halal: "they said everything is halal",
  halal_options: "they said only some items are halal",
  not_halal: "they said it is not halal",
  no_answer: "no clear answer",
};

/** OpenStreetMap can list several numbers; use the first. */
function firstPhone(phone: string): string {
  return phone.split(/[;,/]/)[0].trim();
}

function telHref(phone: string): string {
  return "tel:" + firstPhone(phone).replace(/[^\d+]/g, "");
}

export default function PlaceCard({ place: p, selected, onSelect, area, onChanged }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<ReportOutcome | null>(null);
  const [note, setNote] = useState("");
  const [certifier, setCertifier] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function openForm() {
    setOutcome(p.report?.outcome ?? null);
    setNote(p.report?.note ?? "");
    setCertifier(p.certifier ?? "");
    setFormError(null);
    setOpen(true);
  }

  async function send(url: string, init: RequestInit) {
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Could not save");
      setOpen(false);
      onChanged();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  function saveReport(e: React.FormEvent) {
    e.preventDefault();
    if (!outcome) return;
    send("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, outcome, note, certifier }),
    });
  }

  const checking = isChecking(p);
  const meta = [p.kind?.replace(/_/g, " "), p.cuisine, p.address].filter(Boolean).join(" · ");
  const phoneSearch =
    "https://duckduckgo.com/?q=" +
    encodeURIComponent([p.name, p.address ?? area, "phone number"].filter(Boolean).join(" "));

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
        {!checking && p.classifiedBy === "user_report" && (
          <span className="badge badge-cert" title="You called this place and recorded what they said">
            You called
          </span>
        )}
        {p.status === "research" && <span className="badge badge-queued">Community check queued</span>}
        {p.category === "store" && <span className="badge badge-store">Store</span>}
        {p.certifier && <span className="badge badge-cert">Certifier: {p.certifier}</span>}
      </div>

      {/* A phone report is shown in full just below, so its summary sentence would only repeat it. */}
      {!checking && p.evidence && p.classifiedBy !== "user_report" && <p className="evidence">{p.evidence}</p>}

      {p.report && (
        <p className="report-line">
          You called on {formatDate(p.report.at)}: {OUTCOME_SAID[p.report.outcome]}.
          {p.report.note ? ` “${p.report.note}”` : ""}
        </p>
      )}

      <div className="card-actions" onClick={(e) => e.stopPropagation()}>
        {p.phone ? (
          <a className="action" href={telHref(p.phone)}>
            Call {firstPhone(p.phone)}
          </a>
        ) : (
          <a className="action" href={phoneSearch} target="_blank" rel="noreferrer noopener">
            Find phone number
          </a>
        )}
        {!open && (
          <button type="button" className="action" onClick={openForm}>
            {p.report ? "Change my report" : "Report what they said"}
          </button>
        )}
        {!open && p.report && (
          <button
            type="button"
            className="action action-quiet"
            disabled={saving}
            onClick={() => send(`/api/report?id=${encodeURIComponent(p.id)}`, { method: "DELETE" })}
          >
            Remove my report
          </button>
        )}
      </div>
      {!open && formError && <p className="error">{formError}</p>}

      {open && (
        <form className="report-form" onSubmit={saveReport} onClick={(e) => e.stopPropagation()}>
          <p className="report-hint">
            Worth asking: Is all the meat halal, or only some dishes? Who certifies or supplies it? Do you serve
            pork or alcohol?
          </p>
          <fieldset>
            <legend>What did they say?</legend>
            {OUTCOME_OPTIONS.map((o) => (
              <label key={o.value} className="radio">
                <input
                  type="radio"
                  name={`outcome-${p.id}`}
                  checked={outcome === o.value}
                  onChange={() => setOutcome(o.value)}
                />
                {o.text}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>Certifier or supplier they named (optional)</span>
            <input type="text" value={certifier} maxLength={80} onChange={(e) => setCertifier(e.target.value)} />
          </label>
          <label className="field">
            <span>Notes (optional)</span>
            <textarea
              value={note}
              maxLength={500}
              rows={2}
              placeholder="Who you spoke to and what they said"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {formError && <p className="error">{formError}</p>}
          <div className="report-buttons">
            <button className="primary" disabled={!outcome || saving}>
              {saving ? "Saving…" : "Save report"}
            </button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!checking && (
        <footer className="card-foot">
          {p.sourceUrl && p.classifiedBy !== "user_report" && (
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
