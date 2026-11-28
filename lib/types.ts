/** "not_halal" is only ever set by the user's own phone report, never by the automatic checks. */
export type Label = "fully_halal" | "halal_options" | "unclear" | "not_halal";
/** What the user was told when they called the place. */
export type ReportOutcome = "fully_halal" | "halal_options" | "not_halal" | "no_answer";
export type Category = "restaurant" | "store";

/**
 * deferred: known, but over the per-search cap; picked up by a later search.
 * pending:  waiting for its website to be fetched.
 * ready:    evidence gathered, waiting for a Claude batch.
 * retry:    Claude call failed; will be retried after next_retry_at.
 * research: still unclear after the website check; waiting for a community web search.
 * done:     classified (or confirmed as having no evidence).
 */
export type Status = "deferred" | "pending" | "ready" | "retry" | "research" | "done";

/**
 * community:  from Reddit, forums, directories or reviews found by web search (second-hand).
 * web_search: a first-party or certifier statement found by web search.
 * user_report: the user called the place and recorded what they were told.
 */
export type ClassifiedBy =
  | "osm_tag" | "claude" | "community" | "web_search" | "no_evidence" | "failed" | "user_report";

export interface EvidenceSource {
  url: string;
  text: string;
}

/** A row of the `places` table. */
export interface PlaceRow {
  id: string;
  source: string;
  name: string;
  category: Category;
  kind: string | null;
  cuisine: string | null;
  lat: number;
  lon: number;
  address: string | null;
  phone: string | null;
  website: string | null;
  osm_halal_tag: string | null;
  google_place_id: string | null;
  google_maps_url: string | null;
  google_reviews_json: string | null;
  evidence_json: string | null;
  label: Label;
  confidence: number;
  evidence: string | null;
  source_url: string | null;
  certifier: string | null;
  classified_by: ClassifiedBy | null;
  status: Status;
  priority: number;
  attempts: number;
  next_retry_at: number | null;
  last_error: string | null;
  fetched_at: number;
  checked_at: number | null;
  community_checked_at: number | null;
  report_outcome: ReportOutcome | null;
  report_note: string | null;
  reported_at: number | null;
}

/** What the browser receives. */
export interface PlaceDTO {
  id: string;
  name: string;
  category: Category;
  kind: string | null;
  cuisine: string | null;
  lat: number;
  lon: number;
  address: string | null;
  phone: string | null;
  website: string | null;
  label: Label;
  confidence: number;
  evidence: string | null;
  sourceUrl: string | null;
  certifier: string | null;
  classifiedBy: ClassifiedBy | null;
  status: Status;
  checkedAt: number | null;
  /** The user's own phone report, if they made one. */
  report: { outcome: ReportOutcome; note: string | null; at: number } | null;
  distanceM: number;
}

export interface QueueInfo {
  /** Places in this area still being fetched or classified. */
  checking: number;
  /** Places in this area whose Claude call failed and is scheduled for retry. */
  retrying: number;
  /** Places in this area over the per-search cap, not yet queued. */
  deferred: number;
  /** Unclear places in this area waiting for a community web search. */
  research: number;
  /** The community search is currently working through its allowance. */
  researchActive: boolean;
  /** Set when Claude classification is paused (e.g. usage limit). Epoch ms. */
  pausedUntil: number | null;
  lastError: string | null;
}

export interface SearchResponse {
  places: PlaceDTO[];
  queue: QueueInfo;
  cached?: boolean;
  fetchedAt?: number;
  warnings?: string[];
}

export interface ProductDTO {
  code: string;
  name: string;
  brand: string | null;
  quantity: string | null;
  image: string | null;
  certifier: string | null;
  labels: string[];
  stores: string | null;
  countries: string | null;
  url: string;
}
