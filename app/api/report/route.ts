import { NextResponse } from "next/server";
import { clearReport, OUTCOMES, saveReport } from "@/lib/report";
import type { ReportOutcome } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (v: unknown) => (typeof v === "string" ? v : null);

/** Save what the user was told when they called a place. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = text(body?.id);
  const outcome = text(body?.outcome) as ReportOutcome | null;
  if (!id || !outcome || !OUTCOMES.includes(outcome)) {
    return NextResponse.json({ error: "id and a valid outcome are required" }, { status: 400 });
  }
  const ok = saveReport(id, { outcome, note: text(body?.note), certifier: text(body?.certifier) });
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Unknown place" }, { status: 404 });
}

/** Remove the user's report for a place. */
export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  return clearReport(id)
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Unknown place" }, { status: 404 });
}
