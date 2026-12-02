import crypto from "node:crypto";
import type { Store } from "./store";
import type { Notification, NotificationKind } from "./types";

/**
 * Every notification is stored in-app, and mirrored to email when RESEND_API_KEY is set.
 * Delivery problems are logged and swallowed: a failed email must never fail the action
 * (posting an item, approving a claim) that triggered it.
 */
const RESEND_API_KEY = (process.env.RESEND_API_KEY ?? "").trim();
const EMAIL_FROM = (process.env.EMAIL_FROM ?? "SnapTrace <onboarding@resend.dev>").trim();
const APP_URL = (process.env.APP_URL ?? process.env.RENDER_EXTERNAL_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export const emailEnabled = Boolean(RESEND_API_KEY);

export interface NotifyInput {
  to: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function sendEmail(n: Notification) {
  if (!emailEnabled) return;
  const url = n.link ? `${APP_URL}${n.link}` : APP_URL;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px">
<h2 style="margin:0 0 12px">${escapeHtml(n.title)}</h2>
<p style="line-height:1.5">${escapeHtml(n.body)}</p>
<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:#111;color:#fff;border-radius:999px;text-decoration:none">Open SnapTrace</a></p>
<p style="color:#888;font-size:12px">You get this because you used SnapTrace campus lost &amp; found.</p></div>`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: EMAIL_FROM, to: [n.recipient], subject: n.title, html, text: `${n.body}\n\n${url}` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Creates notifications (deduped per recipient+kind+link within one call) and emails them in the background. */
export async function notify(db: Store, inputs: NotifyInput[]): Promise<void> {
  const seen = new Set<string>();
  const now = new Date().toISOString();
  const list: Notification[] = [];
  for (const i of inputs) {
    const to = i.to?.trim().toLowerCase();
    if (!to) continue;
    const key = `${to}|${i.kind}|${i.link ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ id: crypto.randomUUID(), recipient: to, kind: i.kind, title: i.title, body: i.body, link: i.link, read: false, created_at: now });
  }
  if (!list.length) return;
  try {
    await db.addNotifications(list);
  } catch (e) {
    console.error("[notify] could not save notifications:", e instanceof Error ? e.message : e);
  }
  for (const n of list) sendEmail(n).catch((e) => console.error("[notify] email to", n.recipient, "failed:", e instanceof Error ? e.message : e));
}
