import { NextResponse } from "next/server";
import { geocode } from "@/lib/geocode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (!q.trim()) return NextResponse.json({ results: [] });
  try {
    return NextResponse.json({ results: await geocode(q) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Geocoding failed" }, { status: 502 });
  }
}
