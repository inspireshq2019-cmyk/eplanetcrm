import type { Metadata } from "next";
import { q1 } from "@/lib/db";
import { readStopToken } from "@/lib/birthdays";
import { stopGreetings } from "./actions";

// Opened from the "Stop birthday emails" link. Nothing changes until the student presses the button,
// because email security scanners open links automatically.
export const metadata: Metadata = {
  title: { absolute: "Birthday emails · e-planet International" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function StopPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const id = readStopToken(token);
  const c = id ? await q1<{ first_name: string; stopped: boolean }>("select first_name, greetings_opt_out_at is not null stopped from contacts where id=$1", [id]) : null;
  return (
    <main className="min-h-dvh bg-mist px-4 py-10">
      <div className="mx-auto grid max-w-md gap-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/eplanet-logo.png" alt="e-planet International" className="mx-auto h-11 w-auto" />
        <section className="card p-6 text-center">
          {!c ? (
            <><p className="font-display text-xl font-bold text-navy">This link isn&apos;t working</p>
              <p className="mt-1 text-slate">Please contact your e-planet counsellor and we&apos;ll stop birthday emails for you.</p></>
          ) : c.stopped || sp.done ? (
            <><p className="font-display text-xl font-bold text-navy">Done, {c.first_name}</p>
              <p className="mt-1 text-slate">We won&apos;t send you birthday emails any more. Your counsellor can still contact you about your studies.</p></>
          ) : (
            <><p className="font-display text-xl font-bold text-navy">Stop birthday emails?</p>
              <p className="mt-1 text-slate">Hi {c.first_name}, press the button and we won&apos;t send you birthday emails any more.</p>
              <form action={stopGreetings} className="mt-5"><input type="hidden" name="token" value={token} /><button className="btn btn-primary" type="submit">Stop birthday emails</button></form></>
          )}
        </section>
      </div>
    </main>
  );
}
