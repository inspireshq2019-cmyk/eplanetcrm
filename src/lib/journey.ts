// One student journey across every country's workflow, for the dashboard.
// Each country names its steps differently (CoE, CAS, I-20, study permit…), so steps are grouped
// into common phases by their names. Students who have not applied yet are counted by their status.

export const PHASES = [
  { key: "enquiry", label: "Enquiry", hint: "New leads, not counselled yet", cls: "bg-sky text-navy", bar: "bg-navy/40" },
  { key: "counselled", label: "Counselling", hint: "Counselled, no application started", cls: "bg-[#f1e8fd] text-[#6b2fb3]", bar: "bg-[#8b5cf6]" },
  { key: "documents", label: "Documents", hint: "Collecting documents", cls: "bg-warn-tint text-warn", bar: "bg-[#e0a800]" },
  { key: "applied", label: "Applied", hint: "Application sent to the institution", cls: "bg-[#fdecdc] text-[#a24a00]", bar: "bg-[#f08a24]" },
  { key: "offer", label: "Offer", hint: "Offer to CoE, CAS, I-20 or LOA, incl. deposits", cls: "bg-ok-tint text-ok", bar: "bg-ok/70" },
  { key: "visa", label: "Visa", hint: "Visa or study permit in progress", cls: "bg-[#dcf5f2] text-[#0f6e66]", bar: "bg-[#14a39a]" },
  { key: "enrolled", label: "Enrolled", hint: "Enrolled in the selected period", cls: "bg-ok-tint text-ok", bar: "bg-ok" },
  { key: "closed", label: "Refused/withdrawn", hint: "Closed in the selected period", cls: "bg-red-tint text-red-dark", bar: "bg-red" },
] as const;
export type Phase = (typeof PHASES)[number]["key"];

/** SQL expression giving an application's phase. Needs aliases `a` (applications) and `s` (workflow_stages). */
export const APP_PHASE_SQL = `case
  when a.status = 'won' or s.outcome = 'won' then 'enrolled'
  when a.status = 'lost' or s.outcome = 'lost' then 'closed'
  when s.name ~* '(visa|study permit|biometric|ds-160|sevis)' then 'visa'
  when s.name ~* '(offer|acceptance|admitted|deposit|paid|cas issued|coe|i-20|attestation|genuine|credibility|financial documents)' then 'offer'
  when s.name ~* '^applied' then 'applied'
  when s.name ~* 'document' then 'documents'
  else 'counselled' end`;

export const PERIODS = [
  { key: "7d", label: "7 days", sql: "interval '7 days'" },
  { key: "30d", label: "30 days", sql: "interval '30 days'" },
  { key: "90d", label: "90 days", sql: "interval '90 days'" },
  { key: "12m", label: "12 months", sql: "interval '12 months'" },
  { key: "all", label: "All time", sql: null },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["key"];

export function period(key: string | undefined) {
  return PERIODS.find((p) => p.key === key) ?? PERIODS[1];
}

/** `col > now() - <interval>` for the chosen period, or `true` for all time. Built only from the fixed list above. */
export function since(col: string, p: (typeof PERIODS)[number]) {
  return p.sql ? `${col} > now() - ${p.sql}` : "true";
}

export const LEAD_STATUS = [
  { key: "lead", label: "New lead", dot: "bg-navy/40" },
  { key: "prospect", label: "Qualified", dot: "bg-[#8b5cf6]" },
  { key: "client", label: "Converted to client", dot: "bg-ok" },
  { key: "archived", label: "Lost or archived", dot: "bg-red" },
] as const;

export const ACTIVITY_ICON: Record<string, string> = {
  note: "📝", call: "📞", email: "✉️", whatsapp: "💬", stage: "➡️", checkin: "🏢", payment: "💳", invoice: "🧾",
  visa: "🛂", oshc: "🩺", task: "✅", system: "⚙️",
};
