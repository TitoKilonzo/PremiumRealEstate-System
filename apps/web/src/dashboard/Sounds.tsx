import { useEffect, useRef, useState } from 'react';
import { customName, Kind, loadSettings, messageTones, play, ringtones, saveCustom, saveSettings, SoundSettings } from '../sounds';
import { Select } from './shared';

export default function Sounds({ userId }: { userId: string }) {
  const [settings, setSettings] = useState(() => loadSettings(userId));
  const [note, setNote] = useState('');
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);

  const change = (next: Partial<SoundSettings>) => { const merged = { ...settings, ...next }; setSettings(merged); saveSettings(userId, merged); };
  const listen = (kind: Kind, choice: string) => {
    stop.current();
    const end = play(userId, kind, false, choice);
    const timer = setTimeout(end, 4000);
    stop.current = () => { clearTimeout(timer); end(); };
  };

  const picker = (kind: Kind, title: string, tones: typeof ringtones) => {
    const own = customName(userId, kind);
    return (
      <div className="tone">
        <Select name={title} value={settings[kind]} onChange={v => { change({ [kind]: v }); listen(kind, v); }}
          options={[...Object.entries(tones).map(([id, t]) => [id, t.name] as [string, string]), ...(own ? [['own', 'My sound: ' + own] as [string, string]] : []), ['silent', 'Silent']]} />
        <button type="button" className="btn btn-outline" onClick={() => listen(kind, settings[kind])}>Play</button>
        <label className="btn btn-outline">Use my own<input type="file" accept="audio/*" hidden aria-label={'Upload ' + title} onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) saveCustom(userId, kind, file).then(() => { change({ [kind]: 'own' }); setNote('Saved ' + file.name); }).catch(x => setNote(x.message));
        }} /></label>
      </div>
    );
  };

  return (
    <div className="forms">
      <div className="panel">
        <h2>Sounds</h2>
        {picker('call', 'Call ringtone', ringtones)}
        {picker('message', 'Message tone', messageTones)}
        <label>Volume<input type="range" min="0" max="1" step="0.1" value={settings.volume} onChange={e => change({ volume: Number(e.target.value) })} /></label>
        {note && <p className="muted" role="status">{note}</p>}
      </div>
      <div className="panel">
        <h2>Chat look</h2>
        <Select name="Wallpaper" value={settings.wallpaper} onChange={wallpaper => change({ wallpaper })} options={[['rooftops', 'Rooftops'], ['sunset', 'Nairobi sunset'], ['plain', 'Plain']]} />
      </div>
      <p className="muted">These settings are saved on this device.</p>
    </div>
  );
}
