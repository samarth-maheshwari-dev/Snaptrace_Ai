import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MyClaim, PublicHandover, PublicItem } from '../types';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { timeAgo } from '../lib/catalog';
import ItemCard, { ItemThumb } from '../components/ItemCard';
import { RequireSignIn } from '../components/SignIn';

const HANDOVER_STATUS: Record<PublicHandover['status'], { label: string; cls: string }> = {
  arranging: { label: 'Pick a time', cls: 'bg-warning-soft text-warning' },
  scheduled: { label: 'Scheduled', cls: 'bg-accent/10 text-accent' },
  completed: { label: 'Returned', cls: 'bg-success-soft text-success' },
  cancelled: { label: 'Cancelled', cls: 'bg-sunken text-muted' },
};

export function HandoverRow({ h }: { h: PublicHandover }) {
  const st = HANDOVER_STATUS[h.status];
  const who = h.my_role === 'owner' ? `Found by ${h.finder_name}` : h.my_role === 'finder' ? `Owner: ${h.owner_name}` : `${h.owner_name} · found by ${h.finder_name}`;
  const needsMe = h.status === 'arranging' && h.my_role !== 'staff' && (!h.meet_at || h.proposed_by !== h.my_role);
  const plan = h.meet_at ? `${h.place}, ${new Date(h.meet_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'No time yet';
  return (
    <Link to={`/handover/${h.id}`} className="card flex items-center gap-4 p-4 hover:border-ink">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{h.item_title}</p>
        <p className="text-sm text-muted">{who} · {plan}</p>
        {needsMe && <p className="mt-1 text-sm font-medium text-accent">Action needed: {h.meet_at ? 'accept or suggest a time' : 'choose how and when to meet'}</p>}
      </div>
      <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${st.cls}`}>{st.label}</span>
    </Link>
  );
}

const CLAIM_STATUS: Record<MyClaim['status'], { label: string; cls: string; help: string }> = {
  pending: { label: 'Under review', cls: 'bg-warning-soft text-warning', help: 'Staff are checking your proof.' },
  approved: { label: 'Approved', cls: 'bg-success-soft text-success', help: 'Arrange the handover below.' },
  rejected: { label: 'Not approved', cls: 'bg-sunken text-muted', help: "Your proof didn't match. Visit the desk if you think this is wrong." },
};

function Activity() {
  const [items, setItems] = useState<PublicItem[] | null>(null);
  const [claims, setClaims] = useState<MyClaim[] | null>(null);
  const [handovers, setHandovers] = useState<PublicHandover[]>([]);

  useEffect(() => {
    api.listItems({ mine: '1' }).then(setItems).catch(() => setItems([]));
    api.myClaims().then(setClaims).catch(() => setClaims([]));
    api.handovers.mine().then(setHandovers).catch(() => setHandovers([]));
  }, []);

  return (
    <div className="space-y-14">
      {handovers.length > 0 && (
        <section>
          <h2 className="font-display text-3xl">Handovers</h2>
          <p className="mt-1 text-sm text-muted">Verified matches. Agree how and when the item changes hands.</p>
          <div className="mt-5 space-y-3">
            {handovers.map((h) => <HandoverRow key={h.id} h={h} />)}
          </div>
        </section>
      )}

      <section>
        <h2 className="font-display text-3xl">Your claims</h2>
        <div className="mt-5 space-y-3">
          {claims === null ? <div className="h-20 animate-pulse rounded-2xl bg-sunken" /> : claims.length === 0 ? (
            <p className="card p-6 text-sm text-muted">You haven't claimed anything. <Link to="/search" className="underline">Search with a photo</Link>.</p>
          ) : claims.map((c) => {
            const st = CLAIM_STATUS[c.status];
            return (
              <div key={c.id} className="card flex items-center gap-4 p-4">
                {c.item && <Link to={`/item/${c.item.id}`} className="size-14 shrink-0 overflow-hidden rounded-xl"><ItemThumb item={c.item} /></Link>}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{c.item?.title ?? 'Item removed'}</p>
                  <p className="text-sm text-muted">{st.help} · {timeAgo(c.created_at)}</p>
                </div>
                <span className={`rounded-full px-3 py-1 text-xs font-medium ${st.cls}`}>{st.label}</span>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h2 className="font-display text-3xl">Your reports</h2>
        <div className="mt-5">
          {items === null ? <div className="h-40 animate-pulse rounded-2xl bg-sunken" /> : items.length === 0 ? (
            <p className="card p-6 text-sm text-muted">No reports yet. <Link to="/report" className="underline">Report an item</Link>.</p>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((i) => <ItemCard key={i.id} item={i} />)}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default function MyActivityPage() {
  const { user } = useAuth();
  return (
    <div className="container-page py-12">
      <p className="eyebrow">Account</p>
      <h1 className="mt-3 font-display text-5xl">{user ? `Hi, ${user.name.split(' ')[0]}` : 'Sign in'}</h1>
      <div className="mt-10">
        <RequireSignIn reason="See your reports and the status of your claims.">
          <Activity />
        </RequireSignIn>
      </div>
    </div>
  );
}
