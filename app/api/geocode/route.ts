import { NextResponse } from "next/server";
import { geocode, reverseGeocode } from "@/lib/geocode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?q=` looks up a place name; `?lat=&lon=` names the area around a point. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = params.get("q") ?? "";
  try {
    if (q.trim()) return NextResponse.json({ results: await geocode(q) });

    const lat = Number(params.get("lat"));
    const lon = Number(params.get("lon"));
    if (params.has("lat") && params.has("lon") && Number.isFinite(lat) && Number.isFinite(lon) &&
        Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return NextResponse.json({ result: await reverseGeocode(lat, lon) });
    }
    return NextResponse.json({ results: [] });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Geocoding failed" }, { status: 502 });
  }
}
