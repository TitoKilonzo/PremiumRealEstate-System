import { API, api } from './api';

export type Attachment = { id: string; name: string; mimeType: string; size: number };
export type Message = { id: string; conversationId: string; senderId: string; body: string; createdAt: string; deletedAt?: string | null; attachment?: Attachment | null };

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const fileUrl = (a: Attachment) => `${API}/attachments/${a.id}`;
export const fileSize = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
export const preview = (m: Message | null) => !m ? 'No messages yet' : m.deletedAt ? '🚫 This message was deleted' : m.body || (m.attachment ? '📎 ' + m.attachment.name : '');

/** Shrinks large photos before upload, which saves data on mobile connections. */
export async function compress(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 300 * 1024) return file;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff'; // JPEG has no transparency
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

export async function sendFile(conversationId: string, original: File, caption = ''): Promise<Message> {
  const file = await compress(original);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 4 MB`);
  const d = await api<{ message: Message }>(`/conversations/${conversationId}/attachments`, {
    method: 'POST', file,
    headers: { 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': encodeURIComponent(file.type), 'X-Caption': encodeURIComponent(caption) },
  });
  return d.message;
}
