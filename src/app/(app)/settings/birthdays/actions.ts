"use server";

import { revalidatePath } from "next/cache";
import { audit, can, requireUser } from "@/lib/auth";
import { getSettings, renderEmail, saveSettings, sendBirthdayEmails } from "@/lib/birthdays";
import { sendMail } from "@/lib/mailbox";
import { publicBase } from "@/lib/qr";
import { q1 } from "@/lib/db";
import { loadContactForUser } from "@/lib/access";
import type { ActionResult } from "@/components/action-form";

export async function saveBirthdays(_: ActionResult, f: FormData): Promise<ActionResult> {
  const u = await requireUser();
  if (!can(u, "settings.system")) return { error: "Only owners can change birthday emails." };
  const subject = String(f.get("subject") ?? "").trim();
  const message = String(f.get("message") ?? "").trim();
  if (!subject || subject.length > 150) return { error: "Write a subject of up to 150 characters." };
  if (message.length < 10 || message.length > 3000) return { error: "Write a message of 10 to 3,000 characters." };
  const before = await getSettings();
  const after = { enabled: f.get("enabled") === "on", subject, message, updated_by: u.name, updated_at: new Date().toISOString() };
  await saveSettings(after, u.id);
  await audit(u, "update", "setting", "birthday_emails", before, after);
  revalidatePath("/settings/birthdays");
  return { ok: after.enabled ? "Saved. Birthday emails are on." : "Saved. Birthday emails are off." };
}

export async function sendTestBirthday(): Promise<ActionResult> {
  const u = await requireUser();
  if (!can(u, "settings.system")) return { error: "Only owners can do this." };
  const s = await getSettings();
  const b = await q1<{ name: string; phone: string | null }>("select name, phone from branches where id=$1", [u.primaryBranchId]);
  const first = u.name.split(" ")[0] || u.name;
  const m = renderEmail(s, { id: "00000000-0000-0000-0000-000000000000", first_name: first, last_name: u.name.split(" ").slice(1).join(" ") || null, email: u.email, branch: b?.name ?? "Dhaka", branch_phone: b?.phone ?? null, counsellor: u.name, counsellor_email: null }, `${await publicBase()}/settings/birthdays`);
  try {
    const r = await sendMail({ to: [u.email], fromName: "e-planet International", subject: `[Test] ${m.subject}`, text: m.text, html: m.html });
    return { ok: `Test sent from ${r.from} to ${u.email}. It uses your name in place of the student's.` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't send the test." };
  }
}

export async function runToday(): Promise<ActionResult> {
  const u = await requireUser();
  if (!can(u, "settings.system")) return { error: "Only owners can do this." };
  const r = await sendBirthdayEmails(await publicBase());
  await audit(u, "run", "birthday_emails", null, null, r);
  revalidatePath("/settings/birthdays");
  if (r.reason && !r.sent && !r.failed) return { error: r.reason };
  return { ok: `Sent ${r.sent}, failed ${r.failed}, skipped ${r.skipped}.${r.reason ? ` Stopped: ${r.reason}` : ""}` };
}

/** Staff stop or restart birthday emails for one student (from the student's page). */
export async function setGreetingsOptOut(_: ActionResult, f: FormData): Promise<ActionResult> {
  const u = await requireUser();
  const id = String(f.get("contact_id") ?? "");
  const stop = f.get("stop") === "1";
  const c = await loadContactForUser(u, id);
  if (!c || !can(u, "contacts.edit") || u.scope === "agent") return { error: "You can't change this student." };
  await q1(`update contacts set greetings_opt_out_at = ${stop ? "now()" : "null"} where id=$1 returning id`, [id]);
  await q1("insert into activities(contact_id,kind,body,user_id) values($1,'system',$2,$3) returning id", [id, stop ? "Birthday emails stopped" : "Birthday emails turned back on", u.id]);
  await audit(u, "update", "contact", id, null, { greetings: stop ? "stopped" : "on" });
  revalidatePath(`/contacts/${id}`);
  return { ok: stop ? "Birthday emails stopped for this student." : "Birthday emails turned back on." };
}
