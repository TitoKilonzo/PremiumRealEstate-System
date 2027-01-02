import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, money, storedUser, User } from '../api';
import { counties } from '../counties';
import { label, Pager, Select, Status, useList } from './shared';

type Home = { id: string; title: string; slug: string; status: string; price: string; county: string; town: string; propertyType: string; listingType: string; images: { imageUrl: string }[]; description?: string; owner?: { fullName: string } };

const Price = ({ p }: { p: Home }) => <strong className="price">{money(Number(p.price))}{p.listingType === 'RENT' && <small> / month</small>}</strong>;

function HomeCard({ p, children }: { p: Home; children?: React.ReactNode }) {
  return (
    <article className="dash-card">
      {p.images?.[0] && <img src={p.images[0].imageUrl} alt="" loading="lazy" />}
      <div>
        <h3>{p.title}</h3>
        <p className="muted">{p.town}, {p.county} · {label(p.propertyType)}</p>
        <Price p={p} />
        {p.owner && <p className="muted">Listed by {p.owner.fullName}</p>}
        <div className="actions">{children}</div>
      </div>
    </article>
  );
}

export function Overview({ summary, isSeller, isAdmin }: { summary: Record<string, number>; isSeller: boolean; isAdmin: boolean }) {
  const tiles: [string, string, number | undefined, boolean][] = [
    ['My listings', 'listings', summary.listings, isSeller],
    ['Published', 'listings', summary.published, isSeller],
    ['New inquiries', 'received', summary.received, isSeller],
    ['Saved homes', 'saved', summary.saved, true],
    ['Inquiries sent', 'inquiries', summary.sent, true],
    ['Unread messages', 'messages', summary.unread, true],
    ['Waiting for review', 'review', summary.reviews, isAdmin],
  ];
  return <div className="tiles">{tiles.filter(t => t[3]).map(([name, to, n]) => <Link key={name} to={'/dashboard/' + to} className="tile"><span>{name}</span><strong>{n ?? '–'}</strong></Link>)}</div>;
}

export function Browse() {
  const [page, setPage] = useState(1);
  const [county, setCounty] = useState('');
  const [listing, setListing] = useState('');
  const [type, setType] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [note, setNote] = useState('');
  const [enquiring, setEnquiring] = useState('');
  const [message, setMessage] = useState('Is this property still available?');
  const navigate = useNavigate();
  const query = new URLSearchParams(Object.entries({ page: String(page), county, listing, type, maxPrice }).filter(([, v]) => v)).toString();
  const list = useList<Home>('/properties?' + query);
  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };
  const run = async (action: () => Promise<unknown>, done: string) => { try { await action(); setNote(done); } catch (e) { setNote((e as Error).message); } };

  return (
    <>
      <div className="filters">
        <Select name="County" value={county} onChange={filter(setCounty)} options={[['', 'All counties'], ...counties.map(c => [c, c] as [string, string])]} />
        <Select name="Looking to" value={listing} onChange={filter(setListing)} options={[['', 'Buy or rent'], ['SALE', 'Buy'], ['RENT', 'Rent']]} />
        <Select name="Property type" value={type} onChange={filter(setType)} options={[['', 'Any type'], ['HOUSE', 'House'], ['APARTMENT', 'Apartment'], ['LAND', 'Land'], ['COMMERCIAL', 'Commercial']]} />
        <Select name="Maximum price" value={maxPrice} onChange={filter(setMaxPrice)} options={[['', 'No limit'], ['100000', money(100000)], ['500000', money(500000)], ['10000000', money(10000000)], ['25000000', money(25000000)], ['50000000', money(50000000)]]} />
      </div>
      {note && <p className="success" role="status">{note}</p>}
      <Status loading={list.loading} error={list.error} empty={!list.items.length} text="No published properties match these filters." />
      <div className="cards">
        {list.items.map(p => (
          <HomeCard key={p.id} p={p}>
            <button className="btn btn-outline" onClick={() => run(() => api('/favorites/' + p.id, { method: 'POST' }), 'Saved ' + p.title)}>Save</button>
            <button className="btn btn-outline" onClick={() => setEnquiring(enquiring === p.id ? '' : p.id)}>Enquire</button>
            <button className="btn btn-dark" onClick={() => api('/conversations', { method: 'POST', body: { propertyId: p.id } }).then(d => navigate('/dashboard/messages', { state: d.conversation })).catch(e => setNote(e.message))}>Chat with owner</button>
            {enquiring === p.id && (
              <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(() => api('/inquiries', { method: 'POST', body: { propertyId: p.id, message } }), 'Inquiry sent').then(() => setEnquiring('')); }}>
                <select value={message} onChange={e => setMessage(e.target.value)} aria-label="Question">
                  {['Is this property still available?', 'I would like to arrange a viewing.', 'Is the price negotiable?', 'Please send me more details.'].map(m => <option key={m}>{m}</option>)}
                </select>
                <button className="btn btn-dark">Send</button>
              </form>
            )}
          </HomeCard>
        ))}
      </div>
      <Pager page={page} pages={list.pages} onChange={setPage} />
    </>
  );
}

export function Saved() {
  const [page, setPage] = useState(1);
  const list = useList<{ id: string; property: Home }>('/my/favorites?page=' + page);
  return (
    <>
      <Status loading={list.loading} error={list.error} empty={!list.items.length} text="Nothing saved yet. Use Browse homes to save properties." />
      <div className="cards">{list.items.map(f => <HomeCard key={f.id} p={f.property}><button className="btn btn-outline" onClick={() => api('/favorites/' + f.property.id, { method: 'DELETE' }).then(list.reload)}>Remove</button></HomeCard>)}</div>
      <Pager page={page} pages={list.pages} onChange={setPage} />
    </>
  );
}

export function Listings() {
  const [page, setPage] = useState(1);
  const list = useList<Home>('/my/properties?page=' + page);
  return (
    <>
      <p><Link className="btn btn-dark" to="/dashboard/new">Add a property</Link></p>
      <Status loading={list.loading} error={list.error} empty={!list.items.length} text="You have no listings yet." />
      {list.items.map(p => <div className="row" key={p.id}><div><b>{p.title}</b><p className="muted">{p.town}, {p.county}</p></div><span className={'badge ' + p.status}>{label(p.status)}</span><strong>{money(Number(p.price))}</strong></div>)}
      <Pager page={page} pages={list.pages} onChange={setPage} />
    </>
  );
}

type Inquiry = { id: string; message: string; status: string; createdAt: string; sender: { id: string; fullName: string }; property: { title: string } };

export function Inquiries({ box, onChange }: { box: 'sent' | 'received'; onChange: () => void }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const list = useList<Inquiry>(`/my/inquiries?box=${box}&page=${page}${status && '&status=' + status}`);
  const statuses: [string, string][] = [['NEW', 'New'], ['CONTACTED', 'Contacted'], ['CLOSED', 'Closed']];
  return (
    <>
      <div className="filters"><Select name="Status" value={status} onChange={v => { setStatus(v); setPage(1); }} options={[['', 'All'], ...statuses]} /></div>
      {error && <p className="form-error">{error}</p>}
      <Status loading={list.loading} error={list.error} empty={!list.items.length} text="No inquiries here." />
      {list.items.map(i => (
        <div className="row" key={i.id}>
          <div><b>{i.property.title}</b><p>{i.message}</p><p className="muted">{box === 'received' ? i.sender.fullName + ' · ' : ''}{new Date(i.createdAt).toLocaleDateString('en-KE')}</p></div>
          {box === 'received' ? (
            <>
              <Select name="Status" value={i.status} options={statuses} onChange={v => api(`/inquiries/${i.id}/status`, { method: 'PATCH', body: { status: v } }).then(() => { list.reload(); onChange(); }).catch(e => setError(e.message))} />
              <button className="btn btn-dark" onClick={() => api('/conversations', { method: 'POST', body: { userId: i.sender.id } }).then(d => navigate('/dashboard/messages', { state: d.conversation })).catch(e => setError(e.message))}>Reply in chat</button>
            </>
          ) : <span className="badge">{label(i.status)}</span>}
        </div>
      ))}
      <Pager page={page} pages={list.pages} onChange={setPage} />
    </>
  );
}

export function Review({ onChange }: { onChange: () => void }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('UNDER_REVIEW');
  const [error, setError] = useState('');
  const list = useList<Home>(`/admin/properties?status=${status}&page=${page}`);
  const decide = (id: string, next: string) => api(`/admin/properties/${id}/review`, { method: 'PATCH', body: { status: next } }).then(() => { list.reload(); onChange(); }).catch(e => setError(e.message));
  return (
    <>
      <div className="filters"><Select name="Show" value={status} onChange={v => { setStatus(v); setPage(1); }} options={[['UNDER_REVIEW', 'Waiting for review'], ['PUBLISHED', 'Published'], ['REJECTED', 'Rejected']]} /></div>
      {error && <p className="form-error">{error}</p>}
      <Status loading={list.loading} error={list.error} empty={!list.items.length} text="Nothing to show." />
      <div className="cards">
        {list.items.map(p => (
          <HomeCard key={p.id} p={p}>
            <p>{p.description}</p>
            {p.status !== 'PUBLISHED' && <button className="btn btn-dark" onClick={() => decide(p.id, 'PUBLISHED')}>Approve</button>}
            {p.status !== 'REJECTED' && <button className="btn btn-outline" onClick={() => decide(p.id, 'REJECTED')}>Reject</button>}
          </HomeCard>
        ))}
      </div>
      <Pager page={page} pages={list.pages} onChange={setPage} />
    </>
  );
}

export function Profile({ onSaved }: { onSaved: (u: User) => void }) {
  const [form, setForm] = useState({ fullName: storedUser()?.fullName ?? '', phone: '' });
  const [passwords, setPasswords] = useState({ current: '', password: '' });
  const [note, setNote] = useState('');
  const [showLastSeen, setShowLastSeen] = useState(true);
  useEffect(() => { api('/privacy').then(d => setShowLastSeen(d.showLastSeen)).catch(() => {}); }, []);
  useEffect(() => { api('/me').then(d => setForm({ fullName: d.user.fullName, phone: d.user.phone ?? '' })).catch(() => {}); }, []);
  return (
    <div className="forms">
      {note && <p className="success" role="status">{note}</p>}
      <form className="panel" onSubmit={e => { e.preventDefault(); api('/me', { method: 'PATCH', body: form }).then(d => { onSaved(d.user); setNote('Profile saved'); }).catch(x => setNote(x.message)); }}>
        <h2>Profile</h2>
        <label>Full name<input required minLength={2} value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} /></label>
        <label>Phone<input value={form.phone} maxLength={25} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
        <button className="btn btn-dark">Save profile</button>
      </form>
      <form className="panel" onSubmit={e => { e.preventDefault(); api('/me/password', { method: 'POST', body: passwords }).then(() => { setPasswords({ current: '', password: '' }); setNote('Password changed'); }).catch(x => setNote(x.message)); }}>
        <h2>Change password</h2>
        <label>Current password<input type="password" required autoComplete="current-password" value={passwords.current} onChange={e => setPasswords({ ...passwords, current: e.target.value })} /></label>
        <label>New password<input type="password" required minLength={10} maxLength={72} autoComplete="new-password" value={passwords.password} onChange={e => setPasswords({ ...passwords, password: e.target.value })} /></label>
        <button className="btn btn-dark">Change password</button>
      </form>
      <div className="panel">
        <h2>Privacy</h2>
        <label>Last seen and online
          <select value={showLastSeen ? 'chats' : 'nobody'} onChange={e => { const next = e.target.value === 'chats'; api('/privacy', { method: 'PATCH', body: { showLastSeen: next } }).then(() => { setShowLastSeen(next); setNote('Privacy saved'); }).catch(x => setNote(x.message)); }}>
            <option value="chats">People I chat with</option>
            <option value="nobody">Nobody</option>
          </select>
        </label>
        <small>If you choose Nobody, you will not see other people's last seen either.</small>
      </div>
    </div>
  );
}
