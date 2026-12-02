import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bell } from 'lucide-react';
import type { AppNotification } from '../types';
import { api } from '../lib/api';
import { timeAgo } from '../lib/catalog';

const POLL_MS = 45_000;

/** Header bell: unread count, dropdown list, polls while the tab is visible. */
export default function NotificationBell() {
  const [list, setList] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const load = useCallback(() => {
    api.notifications().then((r) => { setList(r.notifications); setUnread(r.unread); }).catch(() => {});
  }, []);

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, POLL_MS);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [load]);

  // Refresh on every page change (also covers the first render).
  useEffect(() => { setOpen(false); load(); }, [pathname, load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const markRead = (ids?: string[]) => {
    const newlyRead = list.filter((n) => !n.read && (!ids || ids.includes(n.id))).length;
    setList((l) => l.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)));
    setUnread((u) => Math.max(0, u - newlyRead));
    api.markRead(ids).catch(load);
  };

  const openOne = (n: AppNotification) => {
    if (!n.read) markRead([n.id]);
    setOpen(false);
    if (n.link) navigate(n.link);
  };

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-full p-2 text-ink hover:bg-sunken"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell className="size-5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[11px] font-semibold leading-[18px] text-canvas">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-canvas shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-medium">Notifications</p>
            {unread > 0 && <button onClick={() => markRead()} className="text-xs text-muted underline hover:text-ink">Mark all read</button>}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {list.length === 0 ? (
              <li className="px-4 py-8 text-center text-sm text-muted">No notifications yet. Matches and claim updates will show up here.</li>
            ) : list.map((n) => (
              <li key={n.id}>
                <button onClick={() => openOne(n)} className={`flex w-full gap-3 px-4 py-3 text-left hover:bg-sunken ${n.read ? '' : 'bg-sunken/50'}`}>
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : 'bg-accent'}`} aria-hidden />
                  <span className="min-w-0">
                    <span className={`block text-sm ${n.read ? '' : 'font-medium'}`}>{n.title}</span>
                    <span className="mt-0.5 block text-xs text-muted">{n.body}</span>
                    <span className="mt-1 block text-[11px] text-muted">{timeAgo(n.created_at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
