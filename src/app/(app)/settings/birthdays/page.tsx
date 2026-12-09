import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { q, q1 } from "@/lib/db";
import { getMailbox } from "@/lib/mailbox";
import { getSettings, PLACEHOLDERS, renderEmail, upcoming } from "@/lib/birthdays";
import { date, dateTime } from "@/lib/format";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Notice, PageHeader, Stat, TableWrap } from "@/components/ui";
import { runToday, saveBirthdays, sendTestBirthday } from "./actions";

export const metadata = { title: "Birthday emails" };

const STATUS: Record<string, [string, string]> = { sent: ["Sent", "badge-ok"], failed: ["Failed", "badge-red"], sending: ["Sending", "badge-warn"] };

export default async function BirthdaySettings() {
  const u = await requirePermission("settings.system");
  const [s, box, counts, next, recent] = await Promise.all([
    getSettings(),
    getMailbox(),
    q1<{ with_dob: number; no_dob: number; no_email: number; opted_out: number; sent_year: number }>(
      `select count(*) filter (where dob is not null) with_dob, count(*) filter (where dob is null) no_dob,
              count(*) filter (where dob is not null and coalesce(email,'')='') no_email,
              count(*) filter (where greetings_opt_out_at is not null) opted_out,
              (select count(*) from birthday_emails where status='sent' and year=extract(year from now())::int) sent_year
         from contacts where stage <> 'archived'`),
    upcoming(14),
    q<{ first_name: string; last_name: string | null; contact_id: string; status: string; to_email: string | null; detail: string | null; updated_at: string }>(
      `select c.first_name, c.last_name, e.contact_id, e.status, e.to_email, e.detail, e.updated_at
         from birthday_emails e join contacts c on c.id=e.contact_id order by e.updated_at desc limit 30`),
  ]);
  const preview = renderEmail(s, { id: "x", first_name: "Rahim", last_name: "Uddin", email: "student@example.com", branch: u.primaryBranchName, branch_phone: "+880 1345-203093", counsellor: u.name, counsellor_email: null }, "#");
  return (
    <>
      <PageHeader back={{ href: "/settings", label: "Settings" }} title="Birthday emails" subtitle="Each morning at 9 AM Dhaka time, the CRM emails a birthday card to students whose birthday is today." />
      <div className="grid gap-4">
        {!box && <Notice tone="warn">The admissions mailbox isn&apos;t connected, so birthday emails can&apos;t be sent yet. <Link className="font-semibold text-navy" href="/settings/mailbox">Connect the mailbox</Link></Notice>}
        {box && !s.enabled && <Notice tone="info">Birthday emails are off. Turn them on below when you&apos;re happy with the message.</Notice>}
        {box && s.enabled && <Notice tone="ok">Birthday emails are on and are sent from {box.email}.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Students with a birthday saved" value={counts?.with_dob ?? 0} />
          <Stat label="Missing date of birth" value={counts?.no_dob ?? 0} tone={counts?.no_dob ? "warn" : undefined} hint="They won't get a birthday email" />
          <Stat label="Birthday but no email address" value={counts?.no_email ?? 0} tone={counts?.no_email ? "warn" : undefined} />
          <Stat label={`Sent in ${new Date().getFullYear()}`} value={counts?.sent_year ?? 0} hint={`${counts?.opted_out ?? 0} opted out`} />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title="Message">
            <ActionForm action={saveBirthdays} className="grid gap-4">
              <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="enabled" defaultChecked={s.enabled} className="size-4" /> Send birthday emails automatically</label>
              <Field label="Subject" htmlFor="b-subject"><input id="b-subject" name="subject" className="input" defaultValue={s.subject} maxLength={150} required /></Field>
              <Field label="Message" htmlFor="b-message" hint={<>You can use {PLACEHOLDERS.join(" ")}. {"{counsellor}"} is the student&apos;s counsellor; replies go to them.</>}>
                <textarea id="b-message" name="message" rows={14} className="input !h-auto min-h-72" defaultValue={s.message} maxLength={3000} required />
              </Field>
              <div className="flex flex-wrap gap-2"><Submit>Save</Submit></div>
              {s.updated_by && <p className="text-xs text-slate">Last changed by {s.updated_by}{s.updated_at ? `, ${dateTime(s.updated_at, "Asia/Dhaka")}` : ""}.</p>}
            </ActionForm>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
              <ActionForm action={sendTestBirthday}><Submit className="btn" pending="Sending…">Send me a test</Submit></ActionForm>
              <ActionForm action={runToday}><Submit className="btn" pending="Sending…">Send today&apos;s now</Submit></ActionForm>
            </div>
            <p className="mt-2 text-xs text-slate">&ldquo;Send today&apos;s now&rdquo; sends to anyone whose birthday is today and who hasn&apos;t had this year&apos;s email. Nobody gets two.</p>
          </Card>
          <Card title="Preview">
            <p className="mb-2 text-sm text-slate">Subject: <b className="text-ink">{preview.subject}</b></p>
            <iframe title="Birthday email preview" srcDoc={preview.html} sandbox="" className="h-[560px] w-full rounded-lg border border-line bg-white" />
            <p className="mt-2 text-xs text-slate">The preview shows your last saved message. Every email ends with a link the student can use to stop birthday emails.</p>
          </Card>
        </div>
        <Card title="Birthdays in the next 14 days" pad={false}>
          {next.length === 0 ? <p className="p-5 text-sm text-slate">No birthdays in the next 14 days.</p> : (
            <TableWrap><table className="tbl">
              <thead><tr><th>Student</th><th>Birthday</th><th>Branch</th><th>Counsellor</th><th>Email</th></tr></thead>
              <tbody>{next.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/contacts/${r.id}`} className="font-semibold">{r.first_name} {r.last_name}</Link></td>
                  <td>{r.in_days === 0 ? <span className="badge badge-ok">Today</span> : r.in_days === 1 ? "Tomorrow" : `In ${r.in_days} days`} <span className="text-slate">· {date(r.dob).replace(/\s?\d{4}$/, "")}</span></td>
                  <td>{r.branch}</td>
                  <td>{r.counsellor ?? <span className="text-slate">No counsellor</span>}</td>
                  <td>{r.opted_out ? <span className="badge">Opted out</span> : !r.email ? <span className="badge badge-red">No email</span> : r.status ? <span className={`badge ${STATUS[r.status]?.[1] ?? ""}`}>{STATUS[r.status]?.[0] ?? r.status}</span> : <span className="text-slate">{r.email}</span>}</td>
                </tr>))}</tbody>
            </table></TableWrap>)}
        </Card>
        <Card title="Recently sent" pad={false}>
          {recent.length === 0 ? <p className="p-5 text-sm text-slate">Nothing sent yet.</p> : (
            <TableWrap><table className="tbl">
              <thead><tr><th>Student</th><th>To</th><th>Result</th><th>When</th></tr></thead>
              <tbody>{recent.map((r) => (
                <tr key={r.contact_id + r.updated_at}>
                  <td><Link href={`/contacts/${r.contact_id}`}>{r.first_name} {r.last_name}</Link></td>
                  <td>{r.to_email}</td>
                  <td><span className={`badge ${STATUS[r.status]?.[1] ?? ""}`}>{STATUS[r.status]?.[0] ?? r.status}</span>{r.detail ? <span className="ml-2 text-xs text-slate">{r.detail}</span> : null}</td>
                  <td>{dateTime(r.updated_at, "Asia/Dhaka")}</td>
                </tr>))}</tbody>
            </table></TableWrap>)}
        </Card>
      </div>
    </>
  );
}
