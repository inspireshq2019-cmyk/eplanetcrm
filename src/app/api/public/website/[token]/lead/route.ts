import { NextResponse, type NextRequest } from "next/server";
import { claimLead, failLead } from "@/lib/ad-leads";
import { q } from "@/lib/db";
import { saveWebsiteLead, signedBy, websiteSource, type WebsiteLead } from "@/lib/website";

// Free assessment and counselling requests from the Eplanet WordPress site (plugin "Eplanet Portal Connect").
// 200 {ok} when saved or already saved; 4xx the site should not retry; 5xx it should.

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const src = await websiteSource(token);
  if (!src) return NextResponse.json({ error: "Unknown connection address" }, { status: 404 });
  const raw = await request.text();
  if (raw.length > 100_000) return NextResponse.json({ error: "Too large" }, { status: 413 });
  if (!signedBy(src.key, request.headers.get("x-eplanet-timestamp"), request.headers.get("x-eplanet-signature"), raw))
    return NextResponse.json({ error: "Wrong key, or the website's clock is more than 10 minutes out" }, { status: 403 });
  let body: Omit<WebsiteLead, "kind"> & { kind: string };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "Bad JSON" }, { status: 400 }); }

  if (body.kind === "test") {
    await q("update lead_sources set last_test_at=now() where id=$1", [src.id]);
    await claimLead(src.id, src.branch_id, "website", `test:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, "test");
    return NextResponse.json({ ok: true, branch: src.name });
  }
  if ((body.kind !== "assessment" && body.kind !== "booking") || typeof body.reference !== "string" || !body.reference || typeof body.data !== "object" || !body.data)
    return NextResponse.json({ error: "Missing enquiry details" }, { status: 400 });

  const site = typeof body.site === "string" ? body.site.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : "";
  const eventId = await claimLead(src.id, src.branch_id, "website", `${site}|${body.reference}`);
  if (!eventId) return NextResponse.json({ ok: true, duplicate: true });
  try {
    const r = await saveWebsiteLead(eventId, src, body as WebsiteLead);
    return NextResponse.json({ ok: true, result: r.status });
  } catch (e) {
    await failLead(eventId, src.id, e instanceof Error ? e.message : "Couldn't save this enquiry");
    return NextResponse.json({ error: "Temporary problem, please retry" }, { status: 500 });
  }
}
