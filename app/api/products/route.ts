import { NextResponse } from "next/server";
import { searchProducts } from "@/lib/off";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = params.get("q") ?? "";
  if (q.trim().length < 2) return NextResponse.json({ products: [] });
  try {
    return NextResponse.json(await searchProducts(q, params.get("country")?.slice(0, 60) || null));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Product search failed" }, { status: 502 });
  }
}
