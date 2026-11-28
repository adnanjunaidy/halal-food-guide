import { NextResponse } from "next/server";
import { parseCircle } from "@/lib/geo";
import { lookupByName } from "@/lib/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Find food places by name inside a circle and add them to the cache, so they can be checked and reported on. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = (params.get("q") ?? "").trim();
  const circle = parseCircle(params);
  if (q.length < 3 || !circle) {
    return NextResponse.json({ error: "A name of at least 3 characters, lat, lon and radius are required" }, { status: 400 });
  }
  try {
    return NextResponse.json(await lookupByName(q, circle.lat, circle.lon, circle.radiusM));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Lookup failed" }, { status: 502 });
  }
}
