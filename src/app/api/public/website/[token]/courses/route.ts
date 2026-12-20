import { NextResponse, type NextRequest } from "next/server";
import { noteSync, signedBy, websiteCourses, websiteSource } from "@/lib/website";

// The course list for the website's free assessment. The site signs the request with an empty body.

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const src = await websiteSource(token);
  if (!src) return NextResponse.json({ error: "Unknown connection address" }, { status: 404 });
  if (!signedBy(src.key, request.headers.get("x-eplanet-timestamp"), request.headers.get("x-eplanet-signature"), ""))
    return NextResponse.json({ error: "Wrong key, or the website's clock is more than 10 minutes out" }, { status: 403 });
  const courses = await websiteCourses();
  await noteSync(src.id);
  return NextResponse.json({ ok: true, count: courses.length, courses }, { headers: { "cache-control": "no-store" } });
}
