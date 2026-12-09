import "server-only";
import { createHmac } from "node:crypto";
import { q, q1 } from "./db";
import { getMailbox, sendMail, validAddress } from "./mailbox";
import { sameSecret } from "./secret-box";

// Birthday emails. Once a day a scheduled job (Vercel Cron → /api/cron/birthdays) finds students whose birthday
// is today in their branch's time zone and emails them a card from the admissions mailbox.
// Safeguards: off until an owner turns it on; one email per student per year (a unique row is claimed before
// sending, so two runs can't both send); never to archived students, students without a valid email, or anyone
// who has opted out. Every email has a link to stop them.

const KEY = "birthday_emails";
export type BirthdaySettings = { enabled: boolean; subject: string; message: string; updated_by?: string; updated_at?: string };

export const DEFAULT_SETTINGS: BirthdaySettings = {
  enabled: false,
  subject: "Happy birthday, {first_name}! 🎉",
  message:
    "Dear {first_name},\n\nEveryone at e-planet International wishes you a very happy birthday! We hope your new year brings you good health, happiness and success in your studies and your plans abroad.\n\nশুভ জন্মদিন! আপনার নতুন বছর আনন্দ ও সাফল্যে ভরে উঠুক।\n\nWith warm wishes,\n{counsellor}\ne-planet International, {branch}",
};

export const PLACEHOLDERS = ["{first_name}", "{full_name}", "{counsellor}", "{branch}", "{branch_phone}"];

export async function getSettings(): Promise<BirthdaySettings> {
  const r = await q1<{ value: BirthdaySettings }>("select value from app_settings where key=$1", [KEY]);
  return { ...DEFAULT_SETTINGS, ...(r?.value ?? {}) };
}

export async function saveSettings(s: BirthdaySettings, userId: string) {
  await q(
    `insert into app_settings(key,value,updated_by,updated_at) values($1,$2,$3,now())
     on conflict (key) do update set value=excluded.value, updated_by=excluded.updated_by, updated_at=now()`,
    [KEY, JSON.stringify(s), userId]);
}

// ── stop link ────────────────────────────────────────────────────────────────────────────────────────
const sigKey = () => {
  const k = process.env.SESSION_SECRET;
  if (!k || k.length < 32) throw new Error("SESSION_SECRET must be set");
  return k;
};
const sig = (contactId: string) => createHmac("sha256", `${sigKey()}:greetings-stop`).update(contactId).digest("base64url").slice(0, 32);
// The token is the student's id followed by a signature, with no dot: a dot makes the address look like a file name.
export const stopToken = (contactId: string) => `${contactId}${sig(contactId)}`;
export function readStopToken(token: string): string | null {
  const id = token.slice(0, 36), s = token.slice(36);
  if (!s || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return sameSecret(s, sig(id)) ? id : null;
}

// ── the email ────────────────────────────────────────────────────────────────────────────────────────
export type Recipient = { id: string; first_name: string; last_name: string | null; email: string; branch: string; branch_phone: string | null; counsellor: string | null; counsellor_email: string | null };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function fill(template: string, r: Recipient) {
  const vals: Record<string, string> = {
    "{first_name}": r.first_name.trim(),
    "{full_name}": [r.first_name, r.last_name].filter(Boolean).join(" ").trim(),
    "{counsellor}": r.counsellor ?? "The e-planet team",
    "{branch}": r.branch,
    "{branch_phone}": r.branch_phone ?? "",
  };
  return template.replace(/\{(first_name|full_name|counsellor|branch|branch_phone)\}/g, (m) => vals[m] ?? m);
}

export function renderEmail(s: BirthdaySettings, r: Recipient, stopUrl: string) {
  const subject = fill(s.subject, r).slice(0, 200);
  const body = fill(s.message, r);
  const text = `${body}\n\n—\nYou're receiving this because you're a student of e-planet International. To stop birthday emails: ${stopUrl}`;
  const paras = body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f3f5fb">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<tr><td style="background:#1b2462;padding:32px 28px;text-align:center">
<div style="font-size:40px;line-height:1">🎂</div>
<div style="margin-top:12px;font-size:26px;font-weight:bold;color:#ffffff">Happy birthday, ${esc(r.first_name.trim())}!</div>
<div style="margin-top:6px;font-size:15px;color:#c9d1f2">শুভ জন্মদিন</div>
</td></tr>
<tr><td style="height:6px;background:#e3262f;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.6">${paras}</td></tr>
<tr><td style="padding:0 28px 24px;font-size:13px;color:#6b7280">e-planet International · ${esc(r.branch)}${r.branch_phone ? ` · ${esc(r.branch_phone)}` : ""}</td></tr>
<tr><td style="padding:16px 28px;background:#f8fafc;font-size:12px;color:#9ca3af">You're receiving this because you're a student of e-planet International. <a href="${esc(stopUrl)}" style="color:#6b7280">Stop birthday emails</a></td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

// ── who has a birthday ───────────────────────────────────────────────────────────────────────────────
// "Today" is the branch's local date. Students born on 29 February are wished on 28 February in other years.
const TODAY = `(now() at time zone coalesce(nullif(b.timezone,''),'Asia/Dhaka'))::date`;
const IS_BIRTHDAY = (day: string) => `(
  (extract(month from c.dob) = extract(month from ${day}) and extract(day from c.dob) = extract(day from ${day}))
  or (extract(month from c.dob) = 2 and extract(day from c.dob) = 29 and extract(month from ${day}) = 2 and extract(day from ${day}) = 28
      and extract(day from (date_trunc('year', ${day}) + interval '2 months' - interval '1 day')) = 28))`;

const RECIPIENT_COLS = `c.id, c.first_name, c.last_name, c.email, b.name branch, b.phone branch_phone, u.name counsellor, u.email counsellor_email`;
const ELIGIBLE = `c.dob is not null and c.stage <> 'archived' and c.greetings_opt_out_at is null and c.email is not null and c.email <> ''`;

/** Students whose birthday is today (branch time) and who haven't been emailed this year. */
export async function dueToday(limit = 300) {
  return q<Recipient & { year: number }>(
    `select ${RECIPIENT_COLS}, extract(year from ${TODAY})::int as year
       from contacts c join branches b on b.id=c.branch_id left join users u on u.id=c.owner_id and u.active
      where ${ELIGIBLE} and ${IS_BIRTHDAY(TODAY)}
        and not exists (select 1 from birthday_emails e where e.contact_id=c.id and e.year=extract(year from ${TODAY})::int and e.status in ('sent','sending'))
      order by c.first_name limit $1`, [limit]);
}

export type RunResult = { sent: number; failed: number; skipped: number; reason?: string };

/** Sends today's birthday emails. Safe to run more than once a day. */
export async function sendBirthdayEmails(base: string): Promise<RunResult> {
  const s = await getSettings();
  if (!s.enabled) return { sent: 0, failed: 0, skipped: 0, reason: "Birthday emails are turned off." };
  if (!(await getMailbox())) return { sent: 0, failed: 0, skipped: 0, reason: "The admissions mailbox isn't connected." };
  const res: RunResult = { sent: 0, failed: 0, skipped: 0 };
  for (const r of await dueToday()) {
    if (!validAddress(r.email.trim())) { res.skipped++; continue; }
    // Claim the student for this year first, so a second run can't send twice. A failed send can be retried.
    const claim = await q1<{ id: number }>(
      `insert into birthday_emails(contact_id,year,status,to_email) values($1,$2,'sending',$3)
       on conflict (contact_id,year) do update set status='sending', to_email=excluded.to_email, detail=null, updated_at=now()
         where birthday_emails.status='failed'
       returning id`, [r.id, r.year, r.email.trim()]);
    if (!claim) { res.skipped++; continue; }
    try {
      const stopUrl = `${base}/u/stop/${stopToken(r.id)}`;
      const m = renderEmail(s, r, stopUrl);
      const sent = await sendMail({
        to: [r.email.trim()], fromName: "e-planet International", subject: m.subject, text: m.text, html: m.html,
        replyTo: r.counsellor_email && validAddress(r.counsellor_email) && !r.counsellor_email.endsWith(".invalid") ? r.counsellor_email : undefined,
        headers: { "List-Unsubscribe": `<${stopUrl}>` },
      });
      await q("update birthday_emails set status='sent', message_id=$2, updated_at=now() where id=$1", [claim.id, sent.id]);
      await q("insert into activities(contact_id,kind,body,meta) values($1,'email',$2,$3)",
        [r.id, `Birthday email sent to ${r.email.trim()}`, JSON.stringify({ birthday: r.year, message_id: sent.id })]);
      res.sent++;
    } catch (e) {
      await q("update birthday_emails set status='failed', detail=$2, updated_at=now() where id=$1", [claim.id, e instanceof Error ? e.message.slice(0, 300) : "Couldn't send"]);
      res.failed++;
      // A mailbox problem affects every email: stop rather than fail each one.
      if (e instanceof Error && /mailbox|connection has expired|reach Google/i.test(e.message)) { res.reason = e.message; break; }
    }
  }
  return res;
}

/** Upcoming birthdays in the next `days` days (branch time), for the settings page and dashboard. */
export async function upcoming(days: number, scopeSql = "true", params: unknown[] = []) {
  const n = params.length + 1;
  return q<{ id: string; first_name: string; last_name: string | null; email: string | null; dob: string; branch: string; counsellor: string | null; in_days: number; opted_out: boolean; status: string | null }>(
    `with x as (
       select c.id, c.first_name, c.last_name, c.email, c.dob, b.name branch, u.name counsellor, c.greetings_opt_out_at is not null opted_out, ${TODAY} today
         from contacts c join branches b on b.id=c.branch_id left join users u on u.id=c.owner_id
        where c.dob is not null and c.stage <> 'archived' and ${scopeSql})
     select x.id, x.first_name, x.last_name, x.email, x.dob::text dob, x.branch, x.counsellor, x.opted_out, d.in_days,
            (select e.status from birthday_emails e where e.contact_id=x.id and e.year=extract(year from x.today + d.in_days)::int) status
       from x cross join lateral (
         select min(g) in_days from generate_series(0, $${n}::int) g
          where ${IS_BIRTHDAY("(x.today + g)").replace(/c\.dob/g, "x.dob")}) d
      where d.in_days is not null
      order by d.in_days, x.first_name limit 200`, [...params, days]);
}
