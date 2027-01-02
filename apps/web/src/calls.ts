export type CallRecord = { id: string; conversationId: string; callerId: string; calleeId: string; video: boolean; startedAt: string; answeredAt: string | null; endedAt: string | null; declined: boolean };

const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
export const isMissed = (c: CallRecord, me: string) => c.calleeId === me && !c.answeredAt && !c.declined && !!c.endedAt;

export function callLabel(c: CallRecord, me: string) {
  const kind = c.video ? 'video call' : 'voice call';
  const name = kind[0].toUpperCase() + kind.slice(1);
  if (c.answeredAt) return c.endedAt ? `${name} · ${length(Math.round((Date.parse(c.endedAt) - Date.parse(c.answeredAt)) / 1000))}` : name;
  if (!c.endedAt) return name;
  if (c.declined) return `${name} · Declined`;
  return c.callerId === me ? `${name} · No answer` : `Missed ${kind}`;
}
