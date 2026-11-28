import { db } from "./db";
import { kickWorker } from "./worker";
import type { ReportOutcome } from "./types";

export const OUTCOMES: ReportOutcome[] = ["fully_halal", "halal_options", "not_halal", "no_answer"];

/** What the business told the caller is first-hand, so it ranks with an OpenStreetMap tag. */
const PHONE_CONFIDENCE = 0.9;

const SAID: Record<Exclude<ReportOutcome, "no_answer">, string> = {
  fully_halal: "Confirmed by phone: the business said everything it serves is halal.",
  halal_options: "Confirmed by phone: the business said only some items are halal.",
  not_halal: "Confirmed by phone: the business said its food is not halal.",
};

export interface ReportInput {
  outcome: ReportOutcome;
  note: string | null;
  certifier: string | null;
}

/**
 * Record what the user was told when they called a place.
 * A clear answer replaces the automatic label and is kept until the user removes it;
 * "no answer" is only noted, and the automatic label stays.
 */
export function saveReport(id: string, input: ReportInput): boolean {
  const now = Date.now();
  const note = input.note?.trim().slice(0, 500) || null;
  const certifier = input.certifier?.trim().slice(0, 80) || null;

  if (input.outcome === "no_answer") {
    const r = db()
      .prepare(`UPDATE places SET report_outcome='no_answer', report_note=?, reported_at=? WHERE id=?`)
      .run(note, now, id);
    return r.changes > 0;
  }

  const r = db()
    .prepare(
      `UPDATE places SET label=?, confidence=?, evidence=?, certifier=COALESCE(?, certifier),
         classified_by='user_report', status='done', attempts=0, next_retry_at=NULL, last_error=NULL,
         checked_at=?, report_outcome=?, report_note=?, reported_at=?
       WHERE id=?`,
    )
    .run(input.outcome, PHONE_CONFIDENCE, SAID[input.outcome], certifier, now, input.outcome, note, now, id);
  return r.changes > 0;
}

/** Remove the user's report. A place it had labelled goes back through the automatic checks. */
export function clearReport(id: string): boolean {
  const row = db().prepare(`SELECT report_outcome FROM places WHERE id=?`).get(id) as
    | { report_outcome: string | null }
    | undefined;
  if (!row) return false;
  if (row.report_outcome && row.report_outcome !== "no_answer") {
    db()
      .prepare(
        `UPDATE places SET label='unclear', confidence=0, evidence='Not checked yet.', certifier=NULL,
           classified_by=NULL, status='pending', priority=0, attempts=0, evidence_json=NULL,
           checked_at=NULL, community_checked_at=NULL,
           report_outcome=NULL, report_note=NULL, reported_at=NULL
         WHERE id=?`,
      )
      .run(id);
    kickWorker();
  } else {
    db().prepare(`UPDATE places SET report_outcome=NULL, report_note=NULL, reported_at=NULL WHERE id=?`).run(id);
  }
  return true;
}
