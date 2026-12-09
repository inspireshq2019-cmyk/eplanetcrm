"use server";

import { redirect } from "next/navigation";
import { q } from "@/lib/db";
import { readStopToken } from "@/lib/birthdays";

export async function stopGreetings(f: FormData) {
  const token = String(f.get("token") ?? "");
  const id = readStopToken(token);
  if (!id) redirect(`/u/stop/${encodeURIComponent(token)}`);
  await q("update contacts set greetings_opt_out_at=now() where id=$1 and greetings_opt_out_at is null", [id]);
  await q("insert into activities(contact_id,kind,body) values($1,'system','Student stopped birthday emails using the link in the email')", [id]);
  redirect(`/u/stop/${token}?done=1`);
}
