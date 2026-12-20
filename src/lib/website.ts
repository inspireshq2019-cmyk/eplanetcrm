import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { q, q1, tx } from "./db";
import { addLead, type IncomingLead } from "./ad-leads";
import { open, sha256 } from "./secret-box";

// The Eplanet WordPress site. Each connection has its own address (a secret token in the path) and key.
// Every request carries X-Eplanet-Timestamp and X-Eplanet-Signature: sha256=HMAC(key, timestamp + "\n" + body).

export type WebsiteSource = { id: number; branch_id: number; key: string; name: string };

export async function websiteSource(token: string): Promise<WebsiteSource | null> {
  const s = await q1<{ id: number; branch_id: number; secret_enc: string | null; name: string }>(
    "select id, branch_id, secret_enc, name from lead_sources where kind='website' and active and url_token_hash=$1", [sha256(token)]);
  if (!s?.secret_enc) return null;
  const { key } = JSON.parse(open(s.secret_enc)) as { key: string };
  return { id: s.id, branch_id: s.branch_id, key, name: s.name };
}

/** True when the request was signed with this connection's key within the last 10 minutes. */
export function signedBy(key: string, timestamp: string | null, signature: string | null, body: string) {
  if (!timestamp || !signature || !/^\d{9,12}$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 600) return false;
  const want = Buffer.from("sha256=" + createHmac("sha256", key).update(`${timestamp}\n${body}`).digest("hex"));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

const DESTS = new Set(["AU", "UK", "CA", "US", "NZ", "EU"]);
const LEVELS = new Set(["FOUNDATION", "DIPLOMA", "BACHELOR", "MASTER", "DOCTORATE"]);
const str = (v: unknown, max = 300) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

export type WebsiteLead = {
  kind: "assessment" | "booking";
  reference: string;
  site?: string;
  data: Record<string, unknown>;
  answers?: [string, string][];
  consent?: { processing?: boolean; processing_text?: string; marketing?: boolean; version?: string; given_at_utc?: string; page?: string; language?: string };
  attribution?: Record<string, string>;
  matches?: { course?: string; university?: string }[];
};

/** Adds a website enquiry as a lead (or to the student who already has that mobile or email). */
export async function saveWebsiteLead(eventId: string, src: WebsiteSource, w: WebsiteLead) {
  const d = w.data ?? {};
  const answers: [string, string][] = (Array.isArray(w.answers) ? w.answers : [])
    .filter((a) => Array.isArray(a) && a.length === 2).map(([k, v]) => [str(k, 120), str(v, 500)] as [string, string]).filter(([, v]) => v);
  const shown = (w.matches ?? []).map((m) => `${str(m.course, 200)} (${str(m.university, 150)})`).filter((x) => x !== " ()");
  if (shown.length) answers.push(["Courses shown on the website", shown.join("; ")]);
  const a = w.attribution ?? {};
  const from = [a.utm_source, a.utm_medium, a.utm_campaign].map((x) => str(x, 80)).filter(Boolean).join(" / ") || str(a.ref, 200);
  if (from) answers.push(["Came from", from]);
  answers.push(["Website reference", str(w.reference, 40)]);

  const dests = [str(d.destination, 4), ...(Array.isArray(d.altDestinations) ? d.altDestinations.map((x) => str(x, 4)) : [])].filter((x) => DESTS.has(x));
  const lead: IncomingLead & { destinations: string[]; level: string | null; intake: string | null } = {
    channel: "website", full: str(d.fullName, 200), email: str(d.email, 150), phone: str(d.mobile, 40), answers,
    submittedAt: w.consent?.given_at_utc ? new Date(w.consent.given_at_utc.replace(" ", "T") + "Z") : null,
    destinations: [...new Set(dests)], level: LEVELS.has(str(d.level, 20)) ? str(d.level, 20) : null, intake: w.kind === "assessment" ? str(d.intake, 50) || null : null,
  };
  if (lead.submittedAt && Number.isNaN(lead.submittedAt.getTime())) lead.submittedAt = null;
  const booking = w.kind === "booking";
  const about = `website ${booking ? "counselling request" : "free assessment"} (${str(w.reference, 40)})`;
  const c = w.consent ?? {};
  const consent = `Website ${booking ? "counselling request" : "free assessment"}: ${str(c.processing_text, 180) || "agreed to the privacy notice"} (wording ${str(c.version, 20) || "?"}, ${str(c.language, 4) === "bn" ? "Bangla" : "English"})`;
  const timeLabel = answers.find(([k]) => k === "Preferred time")?.[1];
  const when = booking ? [str(d.date, 10), timeLabel || str(d.time, 20)].filter(Boolean).join(", ") : "";

  return tx(async (db) => {
    const r = await addLead(db, src.branch_id, lead, {
      source: "website", about, tags: ["ad-lead", "website", booking ? "counselling-request" : "free-assessment", ...(c.marketing ? ["marketing-ok"] : [])],
      consent,
      task: { title: (name, existing) => booking ? `Confirm counselling request: ${name}${when ? ` (${when})` : ""}` : existing ? `Call back ${name}: new website assessment` : `Call new website lead: ${name}`, due: "1 hour", priority: "high" },
    });
    await db.query("update lead_events set status=$2, contact_id=$3 where id=$1", [eventId, r.status, r.contactId]);
    await db.query("update lead_sources set last_lead_at=now(), last_error=null, last_error_at=null where id=$1", [src.id]);
    return r;
  });
}

type CourseRow = { title: string; university: string; country_code: string; level: string; field: string | null; intakes: string[]; tuition_per_year: string | null;
  currency: string | null; fee_year: string | null; ielts: string | null; ielts_min_band: string | null; pte: string | null; toefl_ibt: string | null;
  min_qualification: string | null; scholarship: boolean | null; url: string | null; notes: string | null; checked_on: string | null };

const num = (v: string | null) => (v && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);

/** The course list in the shape the website's free assessment reads. Only courses a student-visa applicant can take, with an official link. */
export async function websiteCourses() {
  const rows = await q<CourseRow>(
    `select c.title, p.name university, p.country_code, c.level, c.field, c.intakes, c.tuition_per_year::text, c.currency, c.fee_year, c.ielts, c.ielts_min_band,
            c.pte, c.toefl_ibt, c.min_qualification, c.scholarship, c.url, c.notes, to_char(c.checked_on, 'YYYY-MM-DD') checked_on
       from courses c join partners p on p.id=c.partner_id
      where c.active and c.level in ('FOUNDATION','DIPLOMA','BACHELOR','MASTER','DOCTORATE') and c.url like 'https://%'
        and coalesce(c.notes,'') !~* '(no CRICOS|online only)'
      order by p.name, c.title`);
  return rows.map((r) => ({
    t: r.title, u: r.university, c: r.country_code === "GB" ? "UK" : r.country_code, l: r.level, f: r.field ?? "other", i: (r.intakes ?? []).join(", "),
    q: r.min_qualification ?? "", ie: num(r.ielts), ib: num(r.ielts_min_band), p: num(r.pte), to: num(r.toefl_ibt),
    fee: r.tuition_per_year ? Number(r.tuition_per_year) : null, cur: r.currency ?? "", fy: r.fee_year ?? "", s: !!r.scholarship, url: r.url!, chk: r.checked_on ?? "",
  }));
}

export async function noteSync(sourceId: number) {
  await q("update lead_sources set last_sync_at=now() where id=$1", [sourceId]);
}
