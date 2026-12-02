import crypto from "node:crypto";
import express, { type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { notify, type NotifyInput } from "./notify";
import { adminEmails, rateLimit, requireUser } from "./security";
import type { Store } from "./store";
import type { Claim, Handover, HandoverRole, Item, SessionUser } from "./types";

/**
 * Handover = what happens after staff approve a claim. Owner and finder agree on HOW (drop at the
 * lost & found desk, or meet in person) and WHEN, can chat, get a reminder, and both confirm when
 * the item has changed hands. Emails / ids never leave the server; the portal is the only channel.
 */
export const DESK_PLACE = "Lost & found desk";
const REMINDER_LEAD_MS = 60 * 60 * 1000;
const MAX_MESSAGES = 200;

const ah = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res).catch(next); };
const bg = (p: Promise<unknown>) => { p.catch((e) => console.error("[handover]", e)); };
const link = (h: Handover) => `/handover/${h.id}`;
const first = (name: string) => name.split(" ")[0] || name;
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

type Viewer = HandoverRole | "staff";

export function roleOf(h: Handover, user: SessionUser): Viewer | null {
  const email = user.email.toLowerCase();
  if (h.owner_id === user.sub || h.owner_email.toLowerCase() === email) return "owner";
  if ((h.finder_id && h.finder_id === user.sub) || h.finder_email.toLowerCase() === email) return "finder";
  if (user.role === "admin") return "staff";
  return null;
}

/** What the browser sees: no emails, no account ids. */
export function toPublicHandover(h: Handover, viewer: Viewer) {
  const { owner_email: _oe, finder_email: _fe, owner_id: _oi, finder_id, ...rest } = h;
  return {
    ...rest,
    owner_name: first(h.owner_name),
    finder_name: first(h.finder_name),
    /** False for items logged by an office (seed data) with no app account: desk only. */
    finder_has_account: Boolean(finder_id),
    my_role: viewer,
  };
}

const emailOf = (h: Handover, r: HandoverRole) => (r === "owner" ? h.owner_email : h.finder_email);
const nameOf = (h: Handover, r: HandoverRole) => first(r === "owner" ? h.owner_name : h.finder_name);
const other = (r: HandoverRole): HandoverRole => (r === "owner" ? "finder" : "owner");
const parties = (h: Handover): HandoverRole[] => (h.finder_id ? ["owner", "finder"] : ["owner"]);

/** Called from the approve route. Idempotent per claim. */
export async function createHandover(db: Store, claim: Claim, item: Item): Promise<Handover> {
  const existing = (await db.handovers()).find((h) => h.claim_id === claim.id);
  if (existing) return existing;
  const now = new Date().toISOString();
  const h: Handover = {
    id: crypto.randomUUID(),
    claim_id: claim.id,
    item_id: item.id,
    item_title: item.title,
    owner_id: claim.claimer_id,
    owner_email: claim.claimer_email,
    owner_name: claim.claimer_name,
    finder_id: item.reporter_id,
    finder_email: item.contact_email,
    finder_name: item.contact_name,
    // No finder account (office-logged item): the item is already at the desk.
    ...(item.reporter_id ? {} : { method: "desk" as const, place: DESK_PLACE }),
    status: "arranging",
    owner_done: false,
    finder_done: false,
    reminded: false,
    messages: [],
    created_at: now,
    updated_at: now,
  };
  await db.addHandover(h);
  return h;
}

/** Notifications sent right after approval, pointing both people to the handover page. */
export function approvalNotices(h: Handover, studentId: string): NotifyInput[] {
  const out: NotifyInput[] = [{
    to: h.owner_email, kind: "claim_approved", link: link(h),
    title: `Approved: "${h.item_title}" is yours`,
    body: h.finder_id
      ? `Staff verified your proof. ${first(h.finder_name)} found it. Choose how to get it back: collect it at the ${DESK_PLACE}, or meet ${first(h.finder_name)} on campus. Pick a time on SnapTrace.`
      : `Staff verified your proof. The item is at the ${DESK_PLACE}. Pick a time to collect it (bring ID ${studentId}).`,
  }];
  if (h.finder_id) out.push({
    to: h.finder_email, kind: "item_returned", link: link(h),
    title: `Owner found for "${h.item_title}"`,
    body: `Staff verified that ${first(h.owner_name)} owns the item you found. Please agree how to hand it over: drop it at the ${DESK_PLACE}, or meet ${first(h.owner_name)} on campus. Open SnapTrace to pick a time.`,
  });
  return out;
}

export function handoverRouter(db: Store) {
  const r = express.Router();
  r.use(requireUser);

  async function load(req: Request, res: Response): Promise<{ h: Handover; role: Viewer } | null> {
    const h = await db.handover(req.params.id);
    const role = h ? roleOf(h, req.user!) : null;
    if (!h || !role) { res.status(404).json({ error: "Handover not found" }); return null; }
    return { h, role };
  }
  const save = async (h: Handover, patch: Partial<Handover>) =>
    (await db.updateHandover(h.id, { ...patch, updated_at: new Date().toISOString() }))!;

  r.get("/mine", ah(async (req, res) => {
    const list = (await db.handovers())
      .map((h) => ({ h, role: roleOf(h, req.user!) }))
      .filter((x): x is { h: Handover; role: HandoverRole } => x.role === "owner" || x.role === "finder")
      .sort((a, b) => b.h.updated_at.localeCompare(a.h.updated_at))
      .map(({ h, role }) => toPublicHandover(h, role));
    res.json(list);
  }));

  r.get("/:id", ah(async (req, res) => {
    const x = await load(req, res);
    if (x) res.json(toPublicHandover(x.h, x.role));
  }));

  const Propose = z.object({
    method: z.enum(["desk", "meet"]),
    place: z.string().trim().max(120).optional(),
    meet_at: z.string().datetime({ offset: true }),
  });

  r.post("/:id/propose", rateLimit({ windowMs: 10 * 60_000, max: 20 }), ah(async (req, res) => {
    const x = await load(req, res);
    if (!x) return;
    const { h, role } = x;
    if (role === "staff") return res.status(403).json({ error: "Only the owner or finder can propose a time." });
    if (h.status === "completed" || h.status === "cancelled") return res.status(409).json({ error: "This handover is already closed." });
    const parsed = Propose.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const { method, meet_at } = parsed.data;
    if (method === "meet" && !h.finder_id) return res.status(400).json({ error: "This item is kept at the desk, so it can only be collected there." });
    const place = method === "desk" ? DESK_PLACE : parsed.data.place;
    if (!place || place.length < 3) return res.status(400).json({ error: "Say where you'd like to meet." });
    const t = Date.parse(meet_at);
    if (t < Date.now() + 5 * 60_000) return res.status(400).json({ error: "Pick a time at least a few minutes from now." });
    if (t > Date.now() + 30 * 86_400_000) return res.status(400).json({ error: "Pick a time within the next 30 days." });

    // With no finder account there's nobody to accept: the desk time is simply booked.
    const auto = !h.finder_id;
    const updated = await save(h, {
      method, place, meet_at: new Date(t).toISOString(), proposed_by: role,
      status: auto ? "scheduled" : "arranging", reminded: false, owner_done: false, finder_done: false,
    });
    res.json(toPublicHandover(updated, role));

    const whereWhen = `${place}, ${when(updated.meet_at!)}`;
    if (auto) {
      bg(notify(db, [
        { to: h.owner_email, kind: "handover_scheduled", link: link(h), title: `Pickup booked: "${h.item_title}"`,
          body: `Collect it at ${whereWhen}. Bring your student / staff ID.` },
        ...adminEmails().map((to): NotifyInput => ({ to, kind: "handover_desk", link: link(h),
          title: `Desk pickup: "${h.item_title}"`, body: `${first(h.owner_name)} will collect it at ${when(updated.meet_at!)}. Keep the item ready.` })),
      ]));
    } else {
      bg(notify(db, [{ to: emailOf(h, other(role)), kind: "handover_proposed", link: link(h),
        title: `${nameOf(h, role)} proposed a time for "${h.item_title}"`,
        body: `${method === "desk" ? "Hand over at the desk" : "Meet in person"}: ${whereWhen}. Accept it or suggest another time on SnapTrace.` }]));
    }
  }));

  r.post("/:id/accept", ah(async (req, res) => {
    const x = await load(req, res);
    if (!x) return;
    const { h, role } = x;
    if (role === "staff") return res.status(403).json({ error: "Only the owner or finder can accept." });
    if (h.status !== "arranging" || !h.proposed_by || !h.meet_at) return res.status(409).json({ error: "There is no proposal to accept." });
    if (h.proposed_by === role) return res.status(409).json({ error: "Waiting for the other person to accept your proposal." });
    const updated = await save(h, { status: "scheduled" });
    res.json(toPublicHandover(updated, role));

    const whereWhen = `${h.place}, ${when(h.meet_at)}`;
    const out: NotifyInput[] = (["owner", "finder"] as const).map((r2) => ({
      to: emailOf(h, r2), kind: "handover_scheduled", link: link(h),
      title: `Confirmed: "${h.item_title}" handover`,
      body: h.method === "desk"
        ? (r2 === "finder" ? `Please drop the item at ${whereWhen}. ${nameOf(h, "owner")} will collect it there.` : `Collect it at ${whereWhen}. Bring your student / staff ID.`)
        : `You're meeting ${nameOf(h, other(r2))} at ${whereWhen}. Mark it as done on SnapTrace once the item has changed hands.`,
    }));
    if (h.method === "desk") {
      out.push(...adminEmails().map((to): NotifyInput => ({ to, kind: "handover_desk", link: link(h),
        title: `Desk handover: "${h.item_title}"`,
        body: `${nameOf(h, "finder")} will drop it off and ${nameOf(h, "owner")} will collect it at ${when(h.meet_at!)}.` })));
    }
    bg(notify(db, out));
  }));

  r.post("/:id/messages", rateLimit({ windowMs: 10 * 60_000, max: 30 }), ah(async (req, res) => {
    const x = await load(req, res);
    if (!x) return;
    const { h, role } = x;
    if (h.status === "cancelled") return res.status(409).json({ error: "This handover was cancelled." });
    const parsed = z.object({ text: z.string().trim().min(1, "Write a message").max(500) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    if (h.messages.length >= MAX_MESSAGES) return res.status(409).json({ error: "This conversation is full. Please visit the desk." });
    const name = role === "staff" ? "Staff" : nameOf(h, role);
    const msg = { id: crypto.randomUUID(), from: role, name, text: parsed.data.text, at: new Date().toISOString() };
    const updated = await save(h, { messages: [...h.messages, msg] });
    res.status(201).json(toPublicHandover(updated, role));

    // One unread "new message" notification per person per handover is enough.
    const out: NotifyInput[] = [];
    for (const r2 of parties(h).filter((p) => p !== role)) {
      const to = emailOf(h, r2).toLowerCase();
      const waiting = (await db.notifications(to, 20)).some((n) => !n.read && n.kind === "handover_message" && n.link === link(h));
      if (!waiting) out.push({ to, kind: "handover_message", link: link(h),
        title: `New message from ${name} about "${h.item_title}"`, body: msg.text.slice(0, 160) });
    }
    bg(notify(db, out));
  }));

  r.post("/:id/done", ah(async (req, res) => {
    const x = await load(req, res);
    if (!x) return;
    const { h, role } = x;
    if (h.status === "completed" || h.status === "cancelled") return res.status(409).json({ error: "This handover is already closed." });
    // Staff closing it (e.g. a desk pickup) completes it for both sides.
    const patch: Partial<Handover> = role === "staff"
      ? { owner_done: true, finder_done: true }
      : role === "owner" ? { owner_done: true } : { finder_done: true };
    const next = { ...h, ...patch };
    // Office-logged items have no finder to confirm; the owner's confirmation is enough.
    const complete = next.owner_done && (next.finder_done || !h.finder_id);
    const updated = await save(h, { ...patch, ...(complete ? { status: "completed" as const } : {}) });
    res.json(toPublicHandover(updated, role));

    if (complete) {
      bg(notify(db, parties(h).map((r2): NotifyInput => ({
        to: emailOf(h, r2), kind: "handover_completed", link: link(h),
        title: `Done: "${h.item_title}" is back with its owner`,
        body: r2 === "owner" ? "Glad you got it back! This case is now closed." : "Thanks for returning it! This case is now closed.",
      }))));
    } else if (role !== "staff") {
      bg(notify(db, [{ to: emailOf(h, other(role)), kind: "handover_proposed", link: link(h),
        title: `${nameOf(h, role)} marked "${h.item_title}" as handed over`,
        body: "Please confirm on SnapTrace once you have it too, so the case can be closed." }]));
    }
  }));

  return r;
}

/** Staff list for the desk. */
export function adminHandovers(db: Store): RequestHandler {
  return ah(async (_req, res) => {
    const list = (await db.handovers()).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    res.json(list.map((h) => toPublicHandover(h, "staff")));
  });
}

/** Every 5 minutes: remind both people about an hour before a scheduled handover. */
export function startHandoverReminders(db: Store) {
  const tick = async () => {
    const now = Date.now();
    for (const h of await db.handovers()) {
      if (h.status !== "scheduled" || h.reminded || !h.meet_at) continue;
      const t = Date.parse(h.meet_at);
      if (t - now > REMINDER_LEAD_MS || t < now - 15 * 60_000) continue;
      await db.updateHandover(h.id, { reminded: true });
      await notify(db, parties(h).map((r2): NotifyInput => ({
        to: emailOf(h, r2), kind: "handover_reminder", link: link(h),
        title: `Reminder: "${h.item_title}" at ${when(h.meet_at!)}`,
        body: `${h.place}. ${h.method === "meet" ? `You're meeting ${nameOf(h, other(r2))}.` : r2 === "finder" ? "Please drop the item at the desk." : "Bring your student / staff ID."}`,
      })));
    }
  };
  setInterval(() => { tick().catch((e) => console.error("[handover reminders]", e)); }, 5 * 60_000).unref();
  tick().catch((e) => console.error("[handover reminders]", e));
}
