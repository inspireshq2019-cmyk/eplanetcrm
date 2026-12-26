import Link from "next/link";
import { can, requireUser, scopeWhere } from "@/lib/auth";
import { AgentHome } from "./_agent/home";
import { q, q1 } from "@/lib/db";
import { upcoming } from "@/lib/birthdays";
import { Card, Empty, Notice, PageHeader, Stat, TableWrap } from "@/components/ui";
import { DEST_LABEL, SOURCE_LABEL, STAGE_LABEL, ago, dateTime, daysUntil, date } from "@/lib/format";
import { ACTIVITY_ICON, APP_PHASE_SQL, LEAD_STATUS, PERIODS, PHASES, period, since } from "@/lib/journey";

export const metadata = { title: "Dashboard" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ denied?: string; period?: string }> }) {
  const user = await requireUser();
  if (user.scope === "agent") return <AgentHome user={user} />;
  const { denied, period: periodKey } = await searchParams;
  const per = period(periodKey);

  const p: unknown[] = [];
  const cw = scopeWhere(user, "c", p, { ownerColumn: "owner_id" });
  const bp: unknown[] = [];
  const birthdays = await upcoming(6, scopeWhere(user, "c", bp, { ownerColumn: "owner_id" }), bp);
  const stats = await q1<{ new_leads: number; open_apps: number; won_month: number; waiting: number; visa_open: number; visa_expiring: number }>(
    `select
       (select count(*) from contacts c where ${cw} and c.created_at > now() - interval '7 days') new_leads,
       (select count(*) from applications c where ${cw} and c.status='open') open_apps,
       (select count(*) from applications c where ${cw} and c.status='won' and c.updated_at > date_trunc('month', now())) won_month,
       (select count(*) from checkins c where ${scopeWhere(user, "c", p)} and c.status='waiting' and c.arrived_at::date = current_date) waiting,
       (select count(*) from visa_cases c where ${scopeWhere(user, "c", p)} and c.status in ('preparing','lodged','further_info')) visa_open,
       (select count(*) from visa_cases c where ${scopeWhere(user, "c", p)} and c.status='granted' and c.visa_expiry between current_date and current_date + 90) visa_expiring`,
    p);

  const tasks = await q<{ id: number; title: string; due_at: string | null; priority: string; contact_id: string | null; contact_name: string | null }>(
    `select t.id, t.title, t.due_at, t.priority, t.contact_id, (c.first_name || ' ' || coalesce(c.last_name,'')) contact_name
       from tasks t left join contacts c on c.id=t.contact_id
      where t.assignee_id=$1 and t.status='open' order by t.due_at nulls last limit 8`, [user.id]);

  const p2: unknown[] = [];
  const leads = await q<{ id: string; ref: string; name: string; stage: string; source: string | null; dests: string[]; created_at: string; owner: string | null }>(
    `select c.id, c.ref, c.first_name || ' ' || coalesce(c.last_name,'') name, c.stage, c.source, c.interested_destinations dests, c.created_at, u.name owner
       from contacts c left join users u on u.id=c.owner_id
      where ${scopeWhere(user, "c", p2, { ownerColumn: "owner_id" })} order by c.created_at desc limit 8`, p2);

  const p3: unknown[] = [];
  const pipeline = await q<{ destination: string | null; stage: string; position: number; n: number }>(
    `select a.destination, s.name stage, s.position, count(*) n from applications a join workflow_stages s on s.id=a.stage_id
      where ${scopeWhere(user, "a", p3, { ownerColumn: "owner_id" })} and a.status='open'
      group by 1,2,3 order by 1,3`, p3);
  const byDest = new Map<string, { stage: string; n: number }[]>();
  pipeline.forEach((r) => {
    const k = r.destination ?? "—";
    byDest.set(k, [...(byDest.get(k) ?? []), { stage: r.stage, n: r.n }]);
  });

  // Headline numbers for the chosen period.
  const pH: unknown[] = [];
  const cwH = scopeWhere(user, "c", pH, { ownerColumn: "owner_id" });
  const head = await q1<{ total: number; added: number; converted: number; open_apps: number; enrolled: number }>(
    `select
       (select count(*)::int from contacts c where ${cwH} and c.stage <> 'archived') total,
       (select count(*)::int from contacts c where ${cwH} and ${since("c.created_at", per)}) added,
       (select count(*)::int from contacts c where ${cwH} and ${since("c.created_at", per)} and c.stage = 'client') converted,
       (select count(*)::int from applications c where ${cwH} and c.status = 'open') open_apps,
       (select count(*)::int from applications c where ${cwH} and c.status = 'won' and ${since("c.updated_at", per)}) enrolled`, pH);
  const added = head?.added ?? 0;
  const convRate = added ? Math.round(((head?.converted ?? 0) / added) * 100) : 0;

  // Lead status of students added in the period.
  const pL: unknown[] = [];
  const leadRows = await q<{ stage: string; n: number }>(
    `select c.stage, count(*)::int n from contacts c where ${scopeWhere(user, "c", pL, { ownerColumn: "owner_id" })} and ${since("c.created_at", per)} group by 1`, pL);
  const leadN = (k: string) => leadRows.find((r) => r.stage === k)?.n ?? 0;

  // One journey across all countries: students before they apply, applications after.
  const pJ: unknown[] = [];
  const cwJ = scopeWhere(user, "c", pJ, { ownerColumn: "owner_id" });
  const awJ = scopeWhere(user, "a", pJ, { ownerColumn: "owner_id" });
  const journeyRows = await q<{ phase: string; n: number }>(
    `select case when c.stage = 'lead' then 'enquiry' else 'counselled' end phase, count(*)::int n
       from contacts c
      where ${cwJ} and c.stage <> 'archived' and not exists (select 1 from applications x where x.contact_id = c.id)
      group by 1
     union all
     select ph, count(*)::int from (
       select ${APP_PHASE_SQL} ph, a.status, a.updated_at
         from applications a join workflow_stages s on s.id = a.stage_id
        where ${awJ}) t
      where t.status = 'open' or ${since("t.updated_at", per)}
      group by 1`, pJ);
  const journey = PHASES.map((ph) => ({ ...ph, n: journeyRows.filter((r) => r.phase === ph.key).reduce((a, r) => a + r.n, 0) }));
  const journeyMax = Math.max(1, ...journey.map((j) => j.n));

  // Recent activity across the students this user can see.
  const pA: unknown[] = [];
  const activity = await q<{ id: number; kind: string; body: string | null; created_at: string; who: string | null; contact_id: string | null; student: string | null }>(
    `select a.id, a.kind, a.body, a.created_at, u.name who, c.id contact_id, c.first_name || ' ' || coalesce(c.last_name,'') student
       from activities a join contacts c on c.id = a.contact_id left join users u on u.id = a.user_id
      where ${scopeWhere(user, "c", pA, { ownerColumn: "owner_id" })}
      order by a.created_at desc limit 10`, pA);

  // Students nobody looks after yet, for counsellors to take.
  const pU: unknown[] = [];
  const unassigned = Number((await q1<{ n: number }>(
    `select count(*)::int n from contacts c where ${scopeWhere(user, "c", pU)} and c.owner_id is null and c.stage <> 'archived' and c.sub_agent_id is null`, pU))?.n ?? 0);
  const tz = (await q1<{ timezone: string }>("select timezone from branches where id=$1", [user.primaryBranchId]))?.timezone ?? "UTC";
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(new Date()));
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <>
      <PageHeader
        title={`${greet}, ${user.name.replace(/^Md\.\s*/, "").split(" ")[0]}`}
        subtitle={`${user.roleName} · ${user.scope === "all" ? "All branches" : user.scope === "country" ? "All branches in your country" : user.primaryBranchName}`}
        actions={can(user, "contacts.create") ? <><Link href="/contacts/new" className="btn btn-primary">Add a lead</Link>{can(user, "checkin.manage") && <Link href="/checkin" className="btn">Check in a visitor</Link>}</> : null}
      />
      {unassigned > 0 && can(user, "contacts.edit") && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 py-3 text-sm">
          <span><b>{unassigned} student{unassigned === 1 ? " has" : "s have"} no counsellor yet.</b> {user.scope === "own" ? "Open one and click \u201cTake this student\u201d to look after them." : "Assign them, or let counsellors take them."}</span>
          <Link className="btn btn-sm btn-navy" href="/contacts?owner=none">See them</Link>
        </div>
      )}
      {denied && <div className="mb-5"><Notice tone="warn">Your role doesn't include access to that page. Ask your Branch Head if you need it.</Notice></div>}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate">{per.key === "all" ? "Showing all time" : `Showing the last ${per.label}`}</h2>
        <nav aria-label="Period" className="flex max-w-full gap-1 overflow-x-auto whitespace-nowrap rounded-full border border-line bg-white p-1 text-sm">
          {PERIODS.map((pp) => (
            <Link key={pp.key} href={pp.key === "30d" ? "/" : `/?period=${pp.key}`} aria-current={pp.key === per.key ? "page" : undefined}
              className={`rounded-full px-3 py-1 font-semibold no-underline ${pp.key === per.key ? "bg-navy text-white" : "text-navy hover:bg-sky"}`}>{pp.label}</Link>
          ))}
        </nav>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat label="Total students" value={head?.total ?? 0} hint={`${added} new in this period`} href="/contacts" />
        <Stat label="Active applications" value={head?.open_apps ?? 0} hint={`${head?.enrolled ?? 0} enrolled in this period`} href="/applications" />
        <Stat label="Conversion rate" value={`${convRate}%`} hint={`${head?.converted ?? 0} of ${added} new students became clients`} tone={convRate ? "ok" : undefined} />
        <Stat label="Enrolled" value={head?.enrolled ?? 0} hint="Successful placements in this period" tone="ok" href="/applications?status=won" />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="New leads, 7 days" value={stats?.new_leads ?? 0} href="/contacts?sort=new" />
        <Stat label="Waiting in office" value={stats?.waiting ?? 0} tone={stats?.waiting ? "red" : undefined} href="/checkin" />
        <Stat label="Visa cases open" value={stats?.visa_open ?? 0} href="/visa" />
        <Stat label="Visas expiring, 90 days" value={stats?.visa_expiring ?? 0} tone={stats?.visa_expiring ? "warn" : undefined} href="/visa?expiring=1" />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card title="Student journey, all countries" actions={<Link href="/applications" className="text-sm font-semibold text-red no-underline">View all →</Link>}>
          <ul className="space-y-2.5">
            {journey.map((j) => (
              <li key={j.key} className="grid grid-cols-[9.5rem_minmax(0,1fr)_2.5rem] items-center gap-3" title={j.hint}>
                <span className={`rounded-full px-3 py-1 text-center text-xs font-semibold ${j.cls}`}>{j.label}</span>
                <span className="h-2.5 overflow-hidden rounded-full bg-line" aria-hidden="true"><span className={`block h-full rounded-full ${j.bar}`} style={{ width: `${(j.n / journeyMax) * 100}%` }} /></span>
                <span className="text-right font-semibold tnum">{j.n}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-slate">Enquiry and Counselling count students who haven&rsquo;t applied yet. The other steps count applications, grouped from each country&rsquo;s own steps. Enrolled and Refused/withdrawn cover the selected period.</p>
        </Card>

        <Card title="Lead status, new students this period">
          {added ? (
            <ul className="space-y-3">
              {LEAD_STATUS.map((l) => {
                const n = leadN(l.key);
                return (
                  <li key={l.key} className="flex items-center gap-3">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${l.dot}`} aria-hidden="true" />
                    <span className="flex-1">{l.label}</span>
                    <span className="w-12 text-right text-sm text-slate tnum">{Math.round((n / added) * 100)}%</span>
                    <span className="w-10 text-right font-semibold tnum">{n}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="No new students in this period">Pick a longer period above, or add a lead.</Empty>
          )}
        </Card>
      </div>


      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card title="Newest students and leads" actions={<Link href="/contacts" className="text-sm font-semibold text-red no-underline">All →</Link>} pad={false}>
          {leads.length ? (
            <TableWrap>
              <table className="tbl">
                <thead><tr><th>Name</th><th>Status</th><th>Wants</th><th>Source</th><th>Counsellor</th><th>Added</th></tr></thead>
                <tbody>
                  {leads.map((l) => (
                    <tr key={l.id}>
                      <td><Link href={`/contacts/${l.id}`}>{l.name}</Link><div className="text-xs text-slate">{l.ref}</div></td>
                      <td><span className={`badge ${l.stage === "client" ? "badge-ok" : l.stage === "lead" ? "badge-warn" : ""}`}>{STAGE_LABEL[l.stage]}</span></td>
                      <td>{l.dests.map((d) => DEST_LABEL[d] ?? d).join(", ") || "—"}</td>
                      <td>{SOURCE_LABEL[l.source ?? ""] ?? l.source ?? "—"}</td>
                      <td>{l.owner ?? <span className="badge badge-red">Unassigned</span>}</td>
                      <td className="whitespace-nowrap text-slate">{ago(l.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : (
            <Empty title="No students or leads yet" action={can(user, "contacts.create") ? <Link href="/contacts/new" className="btn btn-primary">Add the first lead</Link> : undefined}>
              Leads from the website, Facebook, walk-ins and events will appear here.
            </Empty>
          )}
        </Card>

        <Card title="My tasks" actions={<Link href="/tasks" className="text-sm font-semibold text-red no-underline">All →</Link>} pad={false}>
          {tasks.length ? (
            <ul className="divide-y divide-line">
              {tasks.map((t) => {
                const overdue = t.due_at && new Date(t.due_at) < new Date();
                return (
                  <li key={t.id} className="flex items-start justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="font-medium">{t.title}</p>
                      {t.contact_id && <Link href={`/contacts/${t.contact_id}`} className="text-xs font-semibold text-navy no-underline">{t.contact_name}</Link>}
                    </div>
                    <span className={`badge ${overdue ? "badge-red" : "badge-grey"}`}>{t.due_at ? (overdue ? "Overdue · " : "") + dateTime(t.due_at) : "No due date"}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="No open tasks">Tasks assigned to you will appear here.</Empty>
          )}
        </Card>
      </div>

      <div className="mt-6">
        <Card title="Recent activity" pad={false}>
          {activity.length ? (
            <ul className="divide-y divide-line">
              {activity.map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-5 py-3">
                  <span className="mt-0.5 text-base" aria-hidden="true">{ACTIVITY_ICON[a.kind] ?? "•"}</span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm">{a.body ?? a.kind}</p>
                    <p className="mt-0.5 text-xs text-slate">
                      {a.contact_id && <Link href={`/contacts/${a.contact_id}`} className="font-semibold text-navy no-underline">{a.student}</Link>}
                      {a.who ? ` · ${a.who}` : ""}
                    </p>
                  </div>
                  <span className="whitespace-nowrap text-xs text-slate">{ago(a.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No recent activity">Notes, calls, stage changes, payments and check-ins will appear here.</Empty>
          )}
        </Card>
      </div>

      {birthdays.length > 0 && (
        <div className="mt-6">
          <Card title="Birthdays this week" actions={can(user, "settings.system") ? <Link href="/settings/birthdays" className="text-sm font-semibold text-red no-underline">Birthday emails →</Link> : null} pad={false}>
            <ul className="grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-3">
              {birthdays.slice(0, 12).map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 bg-white px-5 py-3">
                  <span className="min-w-0"><Link href={`/contacts/${b.id}`} className="font-medium">{b.first_name} {b.last_name}</Link><span className="block text-xs text-slate">{b.counsellor ?? "No counsellor"}</span></span>
                  <span className={`badge ${b.in_days === 0 ? "badge-ok" : "badge-grey"}`}>{b.in_days === 0 ? "🎂 Today" : b.in_days === 1 ? "Tomorrow" : date(b.dob).replace(/\s?\d{4}$/, "")}</span>
                </li>))}
            </ul>
          </Card>
        </div>
      )}

      <div className="mt-6">
        <Card title="Applications in progress, by step" pad={false}>
          {byDest.size ? (
            <div className="grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-3">
              {[...byDest.entries()].map(([dest, rows]) => (
                <div key={dest} className="bg-white p-5">
                  <p className="font-semibold text-navy">{DEST_LABEL[dest] ?? dest}</p>
                  <ul className="mt-3 space-y-1.5 text-sm">
                    {rows.map((r) => (
                      <li key={r.stage} className="flex justify-between gap-3"><span className="text-slate">{r.stage}</span><span className="font-semibold tnum">{r.n}</span></li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No applications in progress">Applications appear here, grouped by country and step, once counsellors start them.</Empty>
          )}
        </Card>
      </div>
    </>
  );
}
