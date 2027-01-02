import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Building2, ClipboardCheck, Heart, Home, Inbox, LayoutDashboard, LogOut, Menu, MessageCircle, Music, PhoneCall, Plus, Search, Send, UserRound, X } from 'lucide-react';
import { API, api, storedUser } from '../api';
import { useRealtime } from '../realtime';
import ListingForm from '../ListingForm';
import Messages from './Messages';
import Sounds from './Sounds';
import Calls from './Calls';
import { Browse, Inquiries, Listings, Overview, Profile, Review, Saved } from './sections';
import { label } from './shared';
import './dashboard.css';

export default function Dashboard() {
  const [user, setUser] = useState(storedUser);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { socket } = useRealtime();

  const loadSummary = useCallback(() => { api('/dashboard/summary').then(setSummary).catch(() => setUser(storedUser())); }, []);
  const saveUser = (next: NonNullable<typeof user>) => { localStorage.setItem('makazi_user', JSON.stringify(next)); setUser(next); };

  // Confirm the session with the server, so an expired login goes back to the sign-in page.
  useEffect(() => { if (API) api('/me').then(d => saveUser(d.user)).catch(() => setUser(storedUser())); }, []);
  useEffect(() => { setOpen(false); if (API) loadSummary(); }, [pathname, loadSummary]);
  useEffect(() => {
    const events = ['message:new', 'message:deleted', 'call:log'];
    events.forEach(e => socket?.on(e, loadSummary));
    return () => { events.forEach(e => socket?.off(e, loadSummary)); };
  }, [socket, loadSummary]);

  if (!user) return <Navigate to="/login" replace />;

  const isAdmin = user.roles.includes('ADMIN');
  const isSeller = isAdmin || user.roles.some(r => ['SELLER', 'LANDLORD', 'AGENT'].includes(r));
  const links: [string, string, typeof Home, boolean, number?][] = [
    ['', 'Overview', LayoutDashboard, true],
    ['browse', 'Browse homes', Search, true],
    ['saved', 'Saved homes', Heart, true],
    ['inquiries', 'My inquiries', Send, true],
    ['listings', 'My listings', Building2, isSeller],
    ['new', 'Add a property', Plus, isSeller],
    ['received', 'Received inquiries', Inbox, isSeller, summary.received],
    ['messages', 'Messages & calls', MessageCircle, true, summary.unread],
    ['calls', 'Call history', PhoneCall, true, summary.missed],
    ['review', 'Review listings', ClipboardCheck, isAdmin, summary.reviews],
    ['sounds', 'Sounds & chat look', Music, true],
    ['profile', 'Profile & security', UserRound, true],
  ];
  const visible = links.filter(l => l[3]);
  const title = visible.find(l => pathname.replace(/\/$/, '') === ('/dashboard/' + l[0]).replace(/\/$/, ''))?.[1] ?? 'Overview';

  async function logout() {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* the local sign-out still happens */ }
    localStorage.removeItem('makazi_user');
    navigate('/login');
  }

  return (
    <div className="dash">
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <Link to="/" className="brand"><img className="brand-mark-image" src="/brand-mark.svg" alt="" /><span>makazi<span className="brand-dot">.</span></span></Link>
        <nav>
          {visible.map(([to, name, Icon, , count]) => <NavLink key={to} to={'/dashboard/' + to} end><Icon size={19} />{name}{!!count && <em>{count}</em>}</NavLink>)}
        </nav>
        <Link to="/" className="side-link"><Home size={19} />Back to home</Link>
        <button className="side-link" onClick={logout}><LogOut size={19} />Log out</button>
      </aside>
      <main className="dash-main">
        <header>
          <button className="icon menu" onClick={() => setOpen(!open)} aria-label="Toggle menu">{open ? <X /> : <Menu />}</button>
          <h1>{title}</h1>
          <p>{user.fullName}<small>{user.roles.map(label).join(', ')}</small></p>
        </header>
        {title === 'Overview' && <p className="greeting">Welcome, {user.fullName.split(' ')[0]}.</p>}
        <Routes>
          <Route index element={<Overview summary={summary} isSeller={isSeller} isAdmin={isAdmin} />} />
          <Route path="browse" element={<Browse />} />
          <Route path="saved" element={<Saved />} />
          <Route path="inquiries" element={<Inquiries key="sent" box="sent" onChange={loadSummary} />} />
          {isSeller && <Route path="listings" element={<Listings />} />}
          {isSeller && <Route path="new" element={<ListingForm embedded />} />}
          {isSeller && <Route path="received" element={<Inquiries key="received" box="received" onChange={loadSummary} />} />}
          <Route path="messages" element={<Messages me={user.id} onRead={loadSummary} />} />
          <Route path="calls" element={<Calls me={user.id} onSeen={loadSummary} />} />
          {isAdmin && <Route path="review" element={<Review onChange={loadSummary} />} />}
          <Route path="sounds" element={<Sounds userId={user.id} />} />
          <Route path="profile" element={<Profile onSaved={saveUser} />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>
    </div>
  );
}
