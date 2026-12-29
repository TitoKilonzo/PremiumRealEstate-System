import { describe, it, expect } from 'vitest';
import { apiBase } from './apiBase';

describe('apiBase', () => {
  it('normalises every common form of the API address', () => {
    for (const input of ['https://x.com', 'https://x.com/', 'https://x.com/api', 'https://x.com/api/'])
      expect(apiBase(input)).toBe('https://x.com/api');
    expect(apiBase(undefined)).toBe('');
  });
});
