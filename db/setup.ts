// Creates the schema and loads reference data. Safe to run more than once.
// Usage: DATABASE_URL=postgres://... npx tsx db/setup.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { dbConfig } from "./connection";
import { BRANCHES, COUNTRIES, DHAKA_STAFF, INSURERS, ROLES, WORKFLOWS } from "./seed-data";

const DIR = __dirname;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const COUNTRY_BY_NAME: Record<string, string> = {
  Australia: "AU", Canada: "CA", France: "FR", Germany: "DE", Ireland: "IE", Malta: "MT", Netherlands: "NL",
  "New Zealand": "NZ", Spain: "ES", USA: "US", "United Kingdom": "GB", Sweden: "SE",
};
const DEST_TO_COUNTRY: Record<string, string> = { AU: "AU", UK: "GB", CA: "CA", US: "US", NZ: "NZ" };

async function main() {
  const db = new Client(dbConfig("setup"));
  await db.connect();
  await db.query("create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())");

  // 1. Migrations
  for (const f of readdirSync(join(DIR, "migrations")).filter((x) => x.endsWith(".sql")).sort()) {
    const done = await db.query("select 1 from schema_migrations where version=$1", [f]);
    if (done.rowCount) continue;
    await db.query("begin");
    try {
      const sql = readFileSync(join(DIR, "migrations", f), "utf8").replace(/create table schema_migrations[\s\S]*?\);/, "");
      await db.query(sql);
      await db.query("insert into schema_migrations(version) values ($1)", [f]);
      await db.query("commit");
      console.log("applied", f);
    } catch (e) { await db.query("rollback"); throw e; }
  }

  // 2. Countries, branches, roles
  for (const [code, name, cur] of COUNTRIES)
    await db.query("insert into countries(code,name,currency) values($1,$2,$3) on conflict (code) do update set name=excluded.name, currency=excluded.currency", [code, name, cur]);
  for (const b of BRANCHES)
    await db.query(
      `insert into branches(code,name,country_code,city,address,phone,email,timezone,currency,is_head_office,receipt_prefix)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (code) do update set name=excluded.name, address=excluded.address, phone=excluded.phone, email=excluded.email, timezone=excluded.timezone`,
      [b.code, b.name, b.country, b.city, b.address, b.phone, b.email, b.timezone, b.currency, !!b.head, `${b.code}-R`]);
  for (const r of ROLES)
    await db.query(
      `insert into roles(key,name,description,scope,permissions,is_system) values($1,$2,$3,$4,$5,true)
       on conflict (key) do nothing`, [r.key, r.name, r.description, r.scope, r.permissions]);

  // 3. Pilot staff (Dhaka). Placeholder addresses end in .invalid so nobody can sign in until a real email is set.
  const dhk = (await db.query("select id from branches where code='DHK'")).rows[0].id;
  for (const s of DHAKA_STAFF) {
    const slug = s.name.toLowerCase().replace(/^md\.\s*/, "").replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
    await db.query(
      `insert into users(email,name,title,role_key,primary_branch_id) values($1,$2,$3,$4,$5) on conflict (email) do nothing`,
      [`${slug}@pending.eplanetintl.invalid`, s.name, s.title, s.role, dhk]);
  }

  // The owner's real work email, so the first person can sign in and add everyone else (Settings › Staff).
  const ownerEmail = (process.env.OWNER_EMAIL ?? "").trim().toLowerCase();
  if (ownerEmail) {
    const domains = (process.env.ALLOWED_EMAIL_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail) || (domains.length && !domains.includes(ownerEmail.split("@")[1])))
      throw new Error(`OWNER_EMAIL must be a work address on ${domains.join(" or ") || "your domain"}.`);
    const taken = await db.query("select 1 from users where lower(email)=$1", [ownerEmail]);
    if (!taken.rowCount) {
      const r = await db.query(
        `update users set email=$1 where id=(select id from users where role_key='owner' and email like '%.invalid' order by created_at limit 1)`, [ownerEmail]);
      console.log(r.rowCount ? `owner account set to ${ownerEmail}` : "no owner account waiting for an email");
    }
  }

  // Staff photos already published on the website team page.
  const PHOTOS: Record<string, string> = {
    "Shah Zaman Bhuiyan": "team-shah-zaman-bhuiyan", "Abdullah Al Masum": "team-abdullah-al-masum", "Md. Saiful Adnan": "team-saiful-adnan",
    "Sonia Akter": "team-sonia-akter", "Kaniz Sanjana": "team-kaniz-sanjana", "Farjana Lima": "team-farjana-lima",
    "Md. Junaidul Islam": "team-junaidul-islam", "Happy Akter": "team-happy-akter", "Shahnoor Alam Bhuiyan": "team-shahnoor-alam-bhuiyan",
  };
  for (const [n, f] of Object.entries(PHOTOS)) await db.query("update users set photo_url=$1 where name=$2 and photo_url is null", [`/staff/${f}.jpg`, n]);

  // 4. Workflows, stages, checklists
  for (const w of WORKFLOWS) {
    const ex = await db.query("select id from workflows where name=$1", [w.name]);
    if (ex.rowCount) continue;
    const wid = (await db.query("insert into workflows(name,service,destination) values($1,'admission',$2) returning id", [w.name, w.destination])).rows[0].id;
    let pos = 0;
    for (const raw of w.stages) {
      pos++;
      const won = raw.endsWith("*"), lost = raw.endsWith("✗");
      const name = raw.replace(/[*✗]$/, "").trim();
      await db.query("insert into workflow_stages(workflow_id,position,name,outcome,commission_trigger) values($1,$2,$3,$4,$5)",
        [wid, pos, name, won ? "won" : lost ? "lost" : null, won]);
    }
    let cpos = 0;
    for (const [name, type] of w.checklist)
      await db.query("insert into checklist_items(workflow_id,name,doc_type,position) values($1,$2,$3,$4)", [wid, name, type, ++cpos]);
  }

  // 5. Partners (Eplanet partner list) and OSHC insurers
  const inst = parseCsv(readFileSync(join(DIR, "data/institutions.csv"), "utf8")).slice(1);
  let np = 0;
  for (const [name, dest, country] of inst) {
    const cc = COUNTRY_BY_NAME[country?.trim()] ?? DEST_TO_COUNTRY[dest?.trim()] ?? null;
    const kind = /college|institute|tafe|school|academy/i.test(name) && !/university/i.test(name) ? "college" : "university";
    const r = await db.query("insert into partners(name,kind,country_code,is_partner) values($1,$2,$3,true) on conflict (name,country_code) do update set is_partner=true where partners.is_partner=false", [name.trim(), kind, cc]);
    np += r.rowCount ?? 0;
  }
  for (const n of INSURERS)
    await db.query("insert into partners(name,kind,country_code,is_partner) values($1,'insurer','AU',false) on conflict (name,country_code) do nothing", [n]);

  // 6. Checked courses from the website's course list.
  // Some catalogue rows name a university differently from the partner list; file those courses under the partner.
  const CATALOGUE_ALIASES: Record<string, string> = {
    "Federation University": "Federation University Australia",
    "CQUniversity Australia": "CQUniversity (Central Queensland University)",
    "Charles Sturt University Sydney Melbourne": "Charles Sturt University (Sydney and Melbourne)",
    "Victoria University Sydney": "Victoria University (Sydney and Brisbane)",
    "University of Canberra, Sydney Hills": "University of Canberra (Sydney Hills)",
    "University of the Sunshine Coast (UniSC Adelaide)": "University of the Sunshine Coast (Adelaide)",
    "Think Education (Torrens Global Education)": "Think Education",
  };
  // Courses an earlier run filed under the catalogue's own name move to the partner; the empty record is removed if nothing uses it.
  for (const [from, to] of Object.entries(CATALOGUE_ALIASES)) {
    const o = await db.query("select id, country_code from partners where name=$1 and not is_partner", [from]);
    if (!o.rowCount) continue;
    const t = await db.query("select id from partners where name=$1 and country_code=$2", [to, o.rows[0].country_code]);
    if (!t.rowCount) continue;
    await db.query("update courses c set partner_id=$2 where partner_id=$1 and not exists (select 1 from courses d where d.partner_id=$2 and d.title=c.title)", [o.rows[0].id, t.rows[0].id]);
    // Leftover courses are duplicates of ones the partner already has. Not in a transaction here, so a failed delete changes nothing else.
    await db.query("delete from courses where partner_id=$1", [o.rows[0].id]);
    try { await db.query("delete from partners where id=$1", [o.rows[0].id]); } catch { /* still referenced elsewhere: keep it */ }
  }
  const crows = parseCsv(readFileSync(join(DIR, "data/courses.csv"), "utf8"));
  const head = crows[0];
  const col = (r: string[], k: string) => r[head.indexOf(k)] ?? "";
  let nc = 0;
  for (const r of crows.slice(1)) {
    const uni = CATALOGUE_ALIASES[col(r, "university").trim()] ?? col(r, "university").trim();
    const cc = DEST_TO_COUNTRY[col(r, "country")] ?? col(r, "country");
    let p = await db.query("select id from partners where name=$1 and country_code=$2", [uni, cc]);
    if (!p.rowCount) p = await db.query("insert into partners(name,kind,country_code,is_partner) values($1,'university',$2,false) returning id", [uni, cc]);
    const fee = col(r, "tuition_per_year");
    const res = await db.query(
      `insert into courses(partner_id,title,level,field,intakes,tuition_per_year,currency,fee_year,ielts,url,notes,checked_on,
                           pte,toefl_ibt,ielts_min_band,min_qualification,scholarship,details_loaded)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,true) on conflict (partner_id,title) do update set
         level=excluded.level, field=excluded.field, intakes=excluded.intakes, tuition_per_year=excluded.tuition_per_year,
         currency=excluded.currency, fee_year=excluded.fee_year, ielts=excluded.ielts, url=excluded.url, notes=excluded.notes,
         checked_on=excluded.checked_on, pte=excluded.pte, toefl_ibt=excluded.toefl_ibt, ielts_min_band=excluded.ielts_min_band,
         min_qualification=excluded.min_qualification, scholarship=excluded.scholarship, details_loaded=true
       where excluded.checked_on > coalesce(courses.checked_on, date '1900-01-01') or not courses.details_loaded`,
      [p.rows[0].id, col(r, "title"), col(r, "level"), col(r, "field"),
       col(r, "intakes") ? col(r, "intakes").split(/[;,/]\s*/) : [],
       fee ? Number(fee) : null, col(r, "currency") || null, col(r, "fee_year") || null,
       col(r, "ielts") || null, col(r, "course_url") || null, col(r, "notes") || null, col(r, "checked") || null,
       col(r, "pte") || null, col(r, "toefl_ibt") || null, col(r, "ielts_min_band") || null, col(r, "min_qualification") || null,
       col(r, "scholarship") ? col(r, "scholarship") === "yes" : null]);
    nc += res.rowCount ?? 0;
  }

  // 7. Oxford International colleges: applications go by email through Oxford International (toolkit received 2026-12-31).
  // Added once per college; a route already set up in the CRM with the same email is left alone.
  const oi = await db.query(
    `insert into partners(name,kind,country_code,is_partner,website) values('Oxford International Education Group','aggregator','GB',false,'https://www.oxfordinternational.com')
     on conflict (name,country_code) do update set kind=partners.kind returning id`);
  const OI_CC = "CC dtamang@oxfordinternational.com and slama@oxfordinternational.com on every email. Use this address to send extra documents and chase up applications.";
  for (const [college, email] of [
    ["University of Greenwich International College", "uogadmissions@oxfordinternational.com"],
    ["Bangor University International College", "bangoradmissions@oxfordinternational.com"],
    ["International College Dundee", "dundeeadmissions@oxfordinternational.com"],
    ["Edinburgh Napier University International College", "enuadmissions@oxfordinternational.com"],
    ["University of Kent International College", "kentadmissions@oxfordinternational.com"],
    ["University of Roehampton", "roehampton@oxfordinternational.com"],
    ["Ravensbourne University London", "ravensbourne@oxfordinternational.com"],
    ["University of Winchester", "uowadmissions@oxfordinternational.com"],
  ]) {
    await db.query(
      `insert into partner_routes(partner_id,route_kind,via_partner_id,method,email,notes,preferred)
       select p.id,'master_agent',$3,'email',$2,$4, not exists (select 1 from partner_routes x where x.partner_id=p.id and x.active)
         from partners p
        where p.name=$1 and p.country_code='GB'
          and not exists (select 1 from partner_routes x where x.partner_id=p.id and lower(x.email)=lower($2))`,
      [college, email, oi.rows[0].id, OI_CC]);
  }

  const counts = await db.query(`select (select count(*) from branches) b, (select count(*) from roles) r, (select count(*) from users) u,
    (select count(*) from workflows) w, (select count(*) from partners) p, (select count(*) from courses) c`);
  console.log("ready:", counts.rows[0], `(+${np} partners, ${nc} courses added or refreshed this run)`);
  await db.end();

  // Private file storage for student documents (Supabase). Created once; an existing bucket is left alone.
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (url && key) {
    const bucket = process.env.STORAGE_BUCKET ?? "documents";
    const r = await fetch(`${url}/storage/v1/bucket`, {
      method: "POST", headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ id: bucket, name: bucket, public: false, file_size_limit: 15 * 1024 * 1024 }),
    });
    const body = await r.text();
    if (r.ok) console.log(`created private storage bucket "${bucket}"`);
    else if (/already exists|duplicate/i.test(body)) console.log(`storage bucket "${bucket}" already exists`);
    else throw new Error(`Couldn't create the storage bucket (${r.status}): ${body.slice(0, 200)}`);
    const check = await fetch(`${url}/storage/v1/bucket/${bucket}`, { headers: { apikey: key, authorization: `Bearer ${key}` } });
    const info = (await check.json().catch(() => ({}))) as { public?: boolean };
    if (info.public) throw new Error(`Storage bucket "${bucket}" is public. Make it private in Supabase before going live.`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
