const clock = (d: Date) => d.toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' });

/** "Today", "Yesterday" or the date. */
export function dayLabel(value: string, now = new Date()) {
  const d = new Date(value);
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function lastSeen(p?: { online?: boolean; lastSeenAt?: string | null }) {
  if (p?.online) return 'online';
  if (!p?.lastSeenAt) return '';
  const day = dayLabel(p.lastSeenAt);
  return `last seen ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day} at ${clock(new Date(p.lastSeenAt))}`;
}

export const timeOnly = (value: string) => clock(new Date(value));
export const dayAndTime = (value: string) => `${dayLabel(value)}, ${timeOnly(value)}`;
