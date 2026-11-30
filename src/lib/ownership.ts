import "server-only";
import { z } from "zod";
import { audit, can, canSeeBranch, type CurrentUser } from "./auth";
import { q1, tx } from "./db";

// Who looks after a student. A counsellor can take an unassigned student, and then keeps them
// until they transfer them to someone else. Branch heads and managers can still move anyone
// (e.g. when a counsellor leaves).

/** Roles that look after students and can be given them. */
const CAN_OWN = ["counsellor", "branch_head", "operations_manager", "country_director", "owner"];

export const isManager = (u: CurrentUser) => u.scope !== "own" && u.scope !== "agent" && can(u, "contacts.edit");

type Contact = { id: string; branch_id: number; owner_id: string | null; name: string };
async function contact(id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  return q1<Contact>("select id, branch_id, owner_id, trim(first_name || ' ' || coalesce(last_name,'')) name from contacts where id=$1", [id]);
}
async function staffMember(id: string, branchId: number) {
  if (!z.uuid().safeParse(id).success) return null;
  return q1<{ id: string; name: string }>(
    `select u.id, u.name from users u where u.id=$1 and u.active and u.sub_agent_id is null and u.role_key = any($3::text[])
        and (u.primary_branch_id=$2 or exists (select 1 from user_branches ub where ub.user_id=u.id and ub.branch_id=$2) or u.role_key in ('owner','country_director'))`,
    [id, branchId, CAN_OWN]);
}

/**
 * Gives the student to a new counsellor, with their open applications and open tasks for this student,
 * a line on the timeline, and a task for the new counsellor when someone else made the change.
 */
async function move(u: CurrentUser, c: Contact, to: { id: string; name: string } | null, how: "take" | "transfer" | "assign", reason?: string | null) {
  const from = c.owner_id ? await q1<{ name: string }>("select name from users where id=$1", [c.owner_id]) : null;
  const ok = await tx(async (db) => {
    // Taking only works while nobody has the student, even if two counsellors click at once.
    const r = how === "take"
      ? await db.query("update contacts set owner_id=$2, updated_at=now() where id=$1 and owner_id is null", [c.id, to!.id])
      : await db.query("update contacts set owner_id=$2, updated_at=now() where id=$1 and owner_id is not distinct from $3", [c.id, to?.id ?? null, c.owner_id]);
    if (!r.rowCount) return false;
    if (to && c.owner_id) {
      await db.query("update applications set owner_id=$2, updated_at=now() where contact_id=$1 and status='open' and owner_id=$3", [c.id, to.id, c.owner_id]);
      await db.query("update tasks set assignee_id=$2 where contact_id=$1 and status='open' and assignee_id=$3", [c.id, to.id, c.owner_id]);
    } else if (to) {
      await db.query("update applications set owner_id=$2, updated_at=now() where contact_id=$1 and status='open' and owner_id is null", [c.id, to.id]);
      await db.query("update tasks set assignee_id=$2 where contact_id=$1 and status='open' and assignee_id is null", [c.id, to.id]);
    }
    const line = how === "take" ? `${to!.name} took this student.`
      : !to ? `Unassigned (was ${from?.name ?? "nobody"}).`
      : `${how === "transfer" ? "Transferred" : "Assigned"} ${from ? `from ${from.name} ` : ""}to ${to.name}${reason ? `. Reason: ${reason}` : "."}`;
    await db.query("insert into activities(contact_id,kind,body,user_id) values($1,'system',$2,$3)", [c.id, line, u.id]);
    if (to && to.id !== u.id) {
      await db.query(
        "insert into tasks(title,description,due_at,priority,assignee_id,branch_id,contact_id,created_by) values($1,$2,now() + interval '1 day','normal',$3,$4,$5,$6)",
        [`New student for you: ${c.name}`, `${u.name} ${how === "transfer" ? "transferred" : "assigned"} this student to you${reason ? `: ${reason}` : ""}. Read their timeline and introduce yourself.`, to.id, c.branch_id, c.id, u.id]);
    }
    return true;
  });
  if (ok) await audit(u, "update", "contact", c.id, { owner_id: c.owner_id }, { owner_id: to?.id ?? null, how });
  return ok;
}

/** A counsellor takes an unassigned student in their branch. */
export async function takeStudent(u: CurrentUser, contactId: string): Promise<{ ok?: string; error?: string }> {
  const c = await contact(contactId);
  if (!c || u.scope === "agent" || !can(u, "contacts.edit") || !canSeeBranch(u, c.branch_id)) return { error: "You can't take this student." };
  if (!CAN_OWN.includes(u.role)) return { error: "Only counsellors and managers can look after students." };
  if (c.owner_id) {
    const who = await q1<{ name: string }>("select name from users where id=$1", [c.owner_id]);
    return { error: c.owner_id === u.id ? "This student is already yours." : `${who?.name ?? "Another counsellor"} already looks after this student.` };
  }
  return (await move(u, c, { id: u.id, name: u.name }, "take")) ? { ok: `${c.name} is now your student.` } : { error: "Someone else took this student a moment ago." };
}

/** The counsellor who has the student hands them on; managers can move anyone. */
export async function transferStudent(u: CurrentUser, contactId: string, toId: string, reason: string | null): Promise<{ ok?: string; error?: string }> {
  const c = await contact(contactId);
  if (!c || u.scope === "agent" || !can(u, "contacts.edit") || !canSeeBranch(u, c.branch_id)) return { error: "You can't change who looks after this student." };
  const manager = isManager(u);
  if (!manager && c.owner_id !== u.id) return { error: "Only the student's own counsellor (or a manager) can transfer them." };
  if (!toId) {
    if (!manager) return { error: "Choose the counsellor to transfer to." };
    return (await move(u, c, null, "assign")) ? { ok: "The student is now unassigned." } : { error: "Someone changed this a moment ago. Reload the page." };
  }
  if (toId === c.owner_id) return { error: "That counsellor already looks after this student." };
  const to = await staffMember(toId, c.branch_id);
  if (!to) return { error: "Choose a counsellor in this student's branch." };
  const how = manager && c.owner_id !== u.id ? "assign" : "transfer";
  return (await move(u, c, to, how, reason)) ? { ok: `${c.name} is now with ${to.name}.` } : { error: "Someone changed this a moment ago. Reload the page." };
}

/** Counsellors who can be given a student in this branch (for the transfer list). */
export async function ownersForBranch(branchId: number) {
  const { q } = await import("./db");
  return q<{ id: string; name: string }>(
    `select distinct u.id, u.name from users u left join user_branches ub on ub.user_id=u.id
      where u.active and u.sub_agent_id is null and u.role_key = any($2::text[]) and (u.primary_branch_id=$1 or ub.branch_id=$1) order by u.name`,
    [branchId, CAN_OWN]);
}

/** Reception gives a new (unassigned) visitor to a counsellor from the check-in page. Never takes a student from someone. */
export async function allocateNew(u: CurrentUser, contactId: string, toId: string) {
  const c = await contact(contactId);
  if (!c || c.owner_id || !canSeeBranch(u, c.branch_id)) return false;
  const to = await staffMember(toId, c.branch_id);
  return to ? move(u, c, to, "assign") : false;
}
