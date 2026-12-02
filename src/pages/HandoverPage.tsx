import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Building2, CalendarClock, CheckCircle2, MapPin, MessageCircle, Send, Users } from 'lucide-react';
import type { PublicHandover } from '../types';
import { api } from '../lib/api';
import { timeAgo } from '../lib/catalog';
import { useToast } from '../components/Toast';
import { RequireSignIn } from '../components/SignIn';

const POLL_MS = 15_000;
const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** datetime-local value (local time) for "now + minutes", rounded up to 15 min. */
function localInput(minutesFromNow: number) {
  const d = new Date(Date.now() + minutesFromNow * 60_000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STEPS = ['Verified', 'Pick a time', 'Meet', 'Done'] as const;
const stepOf = (h: PublicHandover) => (h.status === 'completed' ? 4 : h.status === 'scheduled' ? 2 : 1);

function Stepper({ h }: { h: PublicHandover }) {
  const at = stepOf(h);
  return (
    <ol className="flex items-center gap-2 text-xs">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span className={`grid size-6 place-items-center rounded-full font-medium ${i < at ? 'bg-ink text-canvas' : i === at ? 'border border-ink text-ink' : 'bg-sunken text-muted'}`}>
            {i < at ? '✓' : i + 1}
          </span>
          <span className={i <= at ? 'text-ink' : 'text-muted'}>{s}</span>
          {i < STEPS.length - 1 && <span className="h-px w-4 bg-line sm:w-8" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function ProposeForm({ h, onSaved }: { h: PublicHandover; onSaved: (h: PublicHandover) => void }) {
  const toast = useToast();
  const [method, setMethod] = useState<'desk' | 'meet'>(h.method ?? 'desk');
  const [place, setPlace] = useState(h.method === 'meet' ? h.place ?? '' : '');
  const [at, setAt] = useState(localInput(120));
  const [busy, setBusy] = useState(false);
  const other = h.my_role === 'owner' ? h.finder_name : h.owner_name;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await api.handovers.propose(h.id, { method, place: method === 'meet' ? place : undefined, meet_at: new Date(at).toISOString() });
      onSaved(saved);
      toast('success', h.finder_has_account ? `Sent to ${other}` : 'Pickup booked');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {h.finder_has_account && (
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ['desk', Building2, 'At the lost & found desk', 'The finder drops it off, the owner collects it. Safest option.'],
            ['meet', Users, `Meet ${other} on campus`, 'Pick a public place, like the library entrance.'],
          ] as const).map(([value, Icon, title, help]) => (
            <label key={value} className={`card flex cursor-pointer gap-3 p-4 ${method === value ? 'border-ink ring-1 ring-ink' : ''}`}>
              <input type="radio" name="method" className="sr-only" checked={method === value} onChange={() => setMethod(value)} />
              <Icon className="mt-0.5 size-5 shrink-0" />
              <span><span className="block font-medium">{title}</span><span className="mt-0.5 block text-sm text-muted">{help}</span></span>
            </label>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {method === 'meet' && (
          <div>
            <label htmlFor="h-place" className="label">Where</label>
            <input id="h-place" className="field" required minLength={3} maxLength={120} value={place}
              onChange={(e) => setPlace(e.target.value)} placeholder="e.g. Library main gate" />
          </div>
        )}
        <div>
          <label htmlFor="h-at" className="label">When</label>
          <input id="h-at" type="datetime-local" className="field" required value={at} min={localInput(10)} onChange={(e) => setAt(e.target.value)} />
        </div>
      </div>
      <button className="btn-primary" disabled={busy}>
        <CalendarClock className="size-4" /> {h.finder_has_account ? (h.meet_at ? 'Suggest this instead' : 'Propose this time') : 'Book pickup'}
      </button>
    </form>
  );
}

function Plan({ h, onSaved }: { h: PublicHandover; onSaved: (h: PublicHandover) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const mine = h.proposed_by === h.my_role;
  const canAct = h.my_role !== 'staff';
  const other = h.my_role === 'owner' ? h.finder_name : h.owner_name;

  async function run(fn: () => Promise<PublicHandover>, ok: string) {
    setBusy(true);
    try { onSaved(await fn()); toast('success', ok); } catch (e) { toast('error', e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  }

  if (h.status === 'completed') {
    return (
      <div className="flex items-start gap-3">
        <CheckCircle2 className="size-6 shrink-0 text-success" />
        <div>
          <p className="font-medium">Handed over. This case is closed.</p>
          <p className="text-sm text-muted">{h.my_role === 'finder' ? 'Thank you for returning it!' : 'Glad it found its way back.'}</p>
        </div>
      </div>
    );
  }
  if (h.status === 'cancelled') return <p className="text-muted">This handover was cancelled by staff. Visit the lost &amp; found desk if you need help.</p>;

  const myDone = h.my_role === 'owner' ? h.owner_done : h.finder_done;
  const otherDone = h.my_role === 'owner' ? h.finder_done : h.owner_done;
  const showForm = canAct && (!h.meet_at || changing);

  return (
    <div className="space-y-5">
      {h.meet_at ? (
        <div className="rounded-xl bg-sunken/60 p-4">
          <p className="eyebrow">{h.status === 'scheduled' ? 'Confirmed plan' : mine ? `Waiting for ${other} to accept` : `${h.proposed_by === 'owner' ? h.owner_name : h.finder_name} proposed`}</p>
          <p className="mt-2 flex items-center gap-2 font-medium"><MapPin className="size-4" /> {h.place}</p>
          <p className="mt-1 flex items-center gap-2"><CalendarClock className="size-4" /> {fmt(h.meet_at)}</p>
          {h.status === 'scheduled' && h.method === 'desk' && (
            <p className="mt-2 text-sm text-muted">{h.my_role === 'finder' ? 'Please drop the item at the desk before this time.' : 'Bring your student / staff ID.'}</p>
          )}
          {h.status === 'scheduled' && h.method === 'meet' && <p className="mt-2 text-sm text-muted">Meet in a public place. Check the item before you leave.</p>}
        </div>
      ) : (
        <p className="text-sm text-muted">
          {h.my_role === 'staff' ? 'Waiting for the owner or finder to propose a time.'
            : h.finder_has_account ? `Nobody has proposed a time yet. Choose how you'd like to hand it over and ${other} will be notified.`
            : 'The item is at the lost & found desk. Pick a time to collect it.'}
        </p>
      )}

      {canAct && h.status === 'arranging' && h.meet_at && !mine && !changing && (
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => run(() => api.handovers.accept(h.id), 'Confirmed')}>Accept</button>
          <button className="btn-outline" disabled={busy} onClick={() => setChanging(true)}>Suggest another time</button>
        </div>
      )}
      {showForm && <ProposeForm h={h} onSaved={(x) => { setChanging(false); onSaved(x); }} />}
      {canAct && h.meet_at && !changing && (mine || h.status === 'scheduled') && (
        <button className="text-sm text-muted underline hover:text-ink" onClick={() => setChanging(true)}>Change time or place</button>
      )}
      {changing && <button className="ml-3 text-sm text-muted underline hover:text-ink" onClick={() => setChanging(false)}>Cancel</button>}

      {h.status === 'scheduled' && !changing && (
        <div className="border-t border-line pt-4">
          {h.my_role === 'staff' ? (
            <button className="btn-primary" disabled={busy} onClick={() => run(() => api.handovers.done(h.id), 'Marked as handed over')}>Mark handed over (staff)</button>
          ) : myDone ? (
            <p className="text-sm text-muted">You confirmed the handover. Waiting for {other} to confirm.</p>
          ) : (
            <>
              {otherDone && <p className="mb-2 text-sm">{other} says the item has been handed over.</p>}
              <button className="btn-accent" disabled={busy} onClick={() => run(() => api.handovers.done(h.id), 'Thanks for confirming')}>
                <CheckCircle2 className="size-4" /> {h.my_role === 'owner' ? 'I got my item back' : 'I handed it over'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Chat({ h, onSaved }: { h: PublicHandover; onSaved: (h: PublicHandover) => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [h.messages.length]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try { onSaved(await api.handovers.message(h.id, text.trim())); setText(''); } catch (err) { toast('error', err instanceof Error ? err.message : 'Not sent'); } finally { setBusy(false); }
  }

  return (
    <section className="card flex flex-col p-5">
      <h2 className="flex items-center gap-2 font-medium"><MessageCircle className="size-4" /> Messages</h2>
      <p className="mt-1 text-xs text-muted">Phone numbers and emails stay private. Keep the conversation here; staff can read it.</p>
      <div ref={box} className="mt-4 max-h-80 space-y-3 overflow-y-auto">
        {h.messages.length === 0 && <p className="py-6 text-center text-sm text-muted">No messages yet. Say hi, or mention when you're free.</p>}
        {h.messages.map((m) => {
          const me = m.from === h.my_role;
          return (
            <div key={m.id} className={`flex ${me ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm ${me ? 'bg-ink text-canvas' : m.from === 'staff' ? 'bg-warning-soft' : 'bg-sunken'}`}>
                {!me && <p className="mb-0.5 text-[11px] font-medium opacity-70">{m.name}</p>}
                <p className="whitespace-pre-wrap break-words">{m.text}</p>
                <p className="mt-0.5 text-[10px] opacity-60">{timeAgo(m.at)}</p>
              </div>
            </div>
          );
        })}
      </div>
      {h.status !== 'cancelled' && (
        <form onSubmit={send} className="mt-4 flex gap-2">
          <input className="field" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a message…" aria-label="Message" />
          <button className="btn-primary px-4" disabled={busy || !text.trim()} aria-label="Send"><Send className="size-4" /></button>
        </form>
      )}
    </section>
  );
}

function Handover({ id }: { id: string }) {
  const [h, setH] = useState<PublicHandover | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.handovers.get(id).then((x) => { setH(x); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Not found'));
  }, [id]);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  if (error && !h) return <p className="card p-6 text-muted">{error}. <Link to="/me" className="underline">Back to my activity</Link></p>;
  if (!h) return <div className="h-64 animate-pulse rounded-2xl bg-sunken" />;

  const who = h.my_role === 'owner' ? `Found by ${h.finder_name}` : h.my_role === 'finder' ? `Owner: ${h.owner_name}` : `Owner ${h.owner_name} · Finder ${h.finder_name}`;
  return (
    <div className="space-y-6">
      <div>
        <p className="eyebrow">Handover</p>
        <h1 className="mt-2 font-display text-4xl">{h.item_title}</h1>
        <p className="mt-1 text-muted">{who} · <Link to={`/item/${h.item_id}`} className="underline">view item</Link></p>
        <div className="mt-5 overflow-x-auto"><Stepper h={h} /></div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <section className="card p-5">
          <h2 className="mb-4 font-medium">How and when</h2>
          <Plan h={h} onSaved={setH} />
        </section>
        {h.finder_has_account || h.messages.length ? <Chat h={h} onSaved={setH} /> : (
          <section className="card p-5 text-sm text-muted">This item was logged by a campus office and is kept at the lost &amp; found desk. Come at your chosen time with your ID.</section>
        )}
      </div>
    </div>
  );
}

export default function HandoverPage() {
  const { id = '' } = useParams();
  return (
    <div className="container-page py-12">
      <RequireSignIn reason="Sign in to arrange getting your item back.">
        <Handover id={id} />
      </RequireSignIn>
    </div>
  );
}
