import { NextResponse, type NextRequest } from "next/server";
import { sendBirthdayEmails } from "@/lib/birthdays";
import { sameSecret } from "@/lib/secret-box";

// Called once a day by Vercel Cron (see vercel.json), which sends "Authorization: Bearer <CRON_SECRET>".
// Without CRON_SECRET set on the hosting, the job refuses to run.

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (secret.length < 16 || !sameSecret(got, secret)) return new NextResponse("Forbidden", { status: 403 });
  const base = (process.env.APP_URL ?? request.nextUrl.origin).replace(/\/$/, "");
  const result = await sendBirthdayEmails(base);
  return NextResponse.json(result);
}
