/** Decides how a stored file may be served. The type the browser claimed is never trusted on its own. */
export function safeType(data: Buffer, claimed: string): string {
  const at = (offset: number, text: string) => data.subarray(offset, offset + text.length).toString('latin1') === text;
  const audio = claimed.startsWith('audio/');
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (at(0, '\x89PNG')) return 'image/png';
  if (at(0, 'GIF8')) return 'image/gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (at(0, 'RIFF') && at(8, 'WAVE')) return 'audio/wav';
  if (at(0, 'ID3') || (data[0] === 0xff && (data[1] === 0xfb || data[1] === 0xf3))) return 'audio/mpeg';
  if (at(0, 'OggS')) return 'audio/ogg';
  if (at(0, '\x1a\x45\xdf\xa3')) return audio ? 'audio/webm' : 'video/webm';
  if (at(4, 'ftyp')) return audio ? 'audio/mp4' : 'video/mp4';
  if (at(0, '%PDF')) return 'application/pdf';
  // Everything else, including HTML and SVG, is only ever downloaded.
  return 'application/octet-stream';
}

export const showsInline = (type: string) => /^(image|audio|video)\//.test(type);

export const cleanName = (name: string) =>
  name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(-150) || 'file';
