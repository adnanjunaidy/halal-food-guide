import type { Label, PlaceDTO } from "@/lib/types";

export const LABEL_TEXT: Record<Label, string> = {
  fully_halal: "Fully halal",
  halal_options: "Halal options",
  unclear: "Unclear",
  not_halal: "Not halal",
};

export const COLOURS = {
  fully_halal: "#15803d",
  halal_options: "#d97706",
  unclear: "#6b7280",
  not_halal: "#b91c1c",
  store: "#7c3aed",
} as const;

/** Pins are coloured by label, except stores, which get their own colour. */
export function pinColour(p: PlaceDTO): string {
  if (p.label === "not_halal") return COLOURS.not_halal;
  return p.category === "store" ? COLOURS.store : COLOURS[p.label];
}

export function isChecking(p: PlaceDTO): boolean {
  return p.status === "pending" || p.status === "ready" || p.status === "deferred";
}

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

export function formatDate(ms: number | null): string {
  if (!ms) return "not yet";
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}
