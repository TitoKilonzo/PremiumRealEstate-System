/** Database filters for what one person is still allowed to see. */
export const visibleTo = (me: string) => ({ NOT: { hiddenFor: { has: me } } });
export const unreadMessages = (me: string) => ({ readAt: null, deletedAt: null, senderId: { not: me }, ...visibleTo(me), conversation: { OR: [{ userAId: me }, { userBId: me }] } });
export const missedCalls = (me: string) => ({ calleeId: me, seenAt: null, answeredAt: null, endedAt: { not: null }, ...visibleTo(me) });
