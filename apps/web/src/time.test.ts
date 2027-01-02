import { describe, expect, it } from 'vitest';
import { dayLabel, lastSeen } from './time';

describe('chat times', () => {
  const now = new Date(2027, 0, 2, 10, 0);
  it('names today and yesterday across a year boundary', () => {
    expect(dayLabel(new Date(2027, 0, 2, 0, 1).toISOString(), now)).toBe('Today');
    expect(dayLabel(new Date(2027, 0, 1, 23, 59).toISOString(), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 11, 20).toISOString(), now)).toContain('2026');
  });
  it('says nothing when last seen is hidden', () => {
    expect(lastSeen({ online: false, lastSeenAt: null })).toBe('');
    expect(lastSeen({ online: true })).toBe('online');
  });
});
