import { Download, FileText } from 'lucide-react';
import { Attachment, fileSize, fileUrl } from './files';

export default function AttachmentView({ file }: { file: Attachment }) {
  const url = fileUrl(file);
  if (file.mimeType.startsWith('image/')) return <a href={url} target="_blank" rel="noreferrer"><img className="media" src={url} alt={file.name} loading="lazy" /></a>;
  if (file.mimeType.startsWith('audio/')) return <audio className="media" src={url} controls preload="metadata" />;
  if (file.mimeType.startsWith('video/')) return <video className="media" src={url} controls preload="metadata" playsInline />;
  return (
    <a className="file-card" href={url} download={file.name}>
      <FileText size={28} />
      <span><b>{file.name}</b><small>{fileSize(file.size)}</small></span>
      <Download size={18} />
    </a>
  );
}
