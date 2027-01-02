import { describe, it, expect } from 'vitest';
import { safeType, showsInline, cleanName } from './files.js';

describe('attachment safety', () => {
  it('never shows HTML or SVG inline, whatever type is claimed', () => {
    for (const body of ['<script>alert(1)</script>', '<svg onload="x()"></svg>'])
      expect(showsInline(safeType(Buffer.from(body), 'image/png'))).toBe(false);
  });
  it('recognises real images and audio', () => {
    expect(safeType(Buffer.from('ffd8ffe0', 'hex'), '')).toBe('image/jpeg');
    expect(safeType(Buffer.from('1a45dfa3', 'hex'), 'audio/webm')).toBe('audio/webm');
  });
  it('strips paths from file names', () => {
    expect(cleanName('..\\..\\evil.txt')).toBe('evil.txt');
    expect(cleanName('')).toBe('file');
  });
});
