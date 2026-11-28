import { NextResponse } from "next/server";
import { parseCircle } from "@/lib/geo";
import { runSearch } from "@/lib/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Pull candidates for a circle (Overpass + optional Google), cache them, and queue classification. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const circle = parseCircle(params);
  if (!circle) return NextResponse.json({ error: "lat, lon and radius are required" }, { status: 400 });
  try {
    return NextResponse.json(await runSearch(circle.lat, circle.lon, circle.radiusM, params.get("force") === "1"));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Search failed" }, { status: 502 });
  }
}
