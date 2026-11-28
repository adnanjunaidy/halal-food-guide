import { NextResponse } from "next/server";
import { parseCircle } from "@/lib/geo";
import { getPlaces } from "@/lib/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cached state for a circle. The page polls this while classification runs. */
export async function GET(req: Request) {
  const circle = parseCircle(new URL(req.url).searchParams);
  if (!circle) return NextResponse.json({ error: "lat, lon and radius are required" }, { status: 400 });
  return NextResponse.json(getPlaces(circle.lat, circle.lon, circle.radiusM));
}
