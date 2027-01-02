/**
 * Makazi's own ringtones, generated in the browser with Web Audio. There are no sound files to download.
 * Choices are saved on this device, per user.
 */
type Note = [frequency: number, start: number, length: number];
type Tone = { name: string; wave: OscillatorType; notes: Note[]; every: number };

export const ringtones: Record<string, Tone> = {
  savanna: { name: 'Savanna Sunrise', wave: 'triangle', every: 2.6, notes: [[392, 0, .25], [494, .22, .25], [587, .44, .25], [784, .66, .6], [587, 1.3, .2], [784, 1.5, .5]] },
  ripple: { name: 'Nyanza Ripple', wave: 'sine', every: 2.4, notes: [[880, 0, .18], [660, .12, .18], [990, .24, .18], [740, .36, .18], [1110, .48, .5], [880, 1.1, .18], [660, 1.22, .45]] },
  breeze: { name: 'Coastal Breeze', wave: 'sine', every: 3, notes: [[523, 0, .7], [659, .35, .7], [880, .7, .9], [784, 1.4, .8]] },
  bounce: { name: 'Matatu Bounce', wave: 'square', every: 1.8, notes: [[330, 0, .1], [330, .18, .1], [440, .36, .14], [330, .62, .1], [554, .8, .14], [440, 1.04, .22]] },
};
export const messageTones: Record<string, Tone> = {
  droplet: { name: 'Droplet', wave: 'sine', every: 0, notes: [[1180, 0, .08], [1570, .07, .16]] },
  knock: { name: 'Door Knock', wave: 'triangle', every: 0, notes: [[240, 0, .07], [240, .13, .07]] },
  bells: { name: 'Two Bells', wave: 'sine', every: 0, notes: [[1046, 0, .25], [1397, .16, .4]] },
  chirp: { name: 'Weaver Chirp', wave: 'triangle', every: 0, notes: [[1760, 0, .06], [2093, .07, .06], [1865, .15, .09]] },
};
const ringback: Tone = { name: 'Ringback', wave: 'sine', every: 3, notes: [[425, 0, .4], [425, .6, .4]] };

export type Kind = 'message' | 'call';
export type SoundSettings = { message: string; call: string; volume: number; wallpaper: string };
const defaults: SoundSettings = { message: 'droplet', call: 'savanna', volume: 0.7, wallpaper: 'rooftops' };

export function loadSettings(userId: string): SoundSettings {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem('makazi_sounds_' + userId) || '{}') }; }
  catch { return { ...defaults }; }
}
export const saveSettings = (userId: string, settings: SoundSettings) => localStorage.setItem('makazi_sounds_' + userId, JSON.stringify(settings));

const customKey = (userId: string, kind: Kind) => `makazi_own_${kind}_${userId}`;
export const customName = (userId: string, kind: Kind) => localStorage.getItem(customKey(userId, kind) + '_name');
export async function saveCustom(userId: string, kind: Kind, file: File) {
  if (!file.type.startsWith('audio/')) throw new Error('Choose an audio file');
  if (file.size > 700 * 1024) throw new Error('Choose a sound smaller than 700 KB');
  const data = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result as string); r.onerror = () => fail(r.error); r.readAsDataURL(file); });
  try { localStorage.setItem(customKey(userId, kind), data); localStorage.setItem(customKey(userId, kind) + '_name', file.name); }
  catch { throw new Error('This browser has no room for that sound'); }
}

let context: AudioContext | undefined;
const audio = () => context ??= new AudioContext();
// Browsers only allow sound after the user has touched the page.
export function unlockSound() { if (audio().state === 'suspended') audio().resume().catch(() => {}); }

function playNotes(tone: Tone, volume: number) {
  const ctx = audio();
  const out = ctx.createGain();
  out.gain.value = volume * (tone.wave === 'square' ? 0.15 : 0.4);
  out.connect(ctx.destination);
  for (const [frequency, start, length] of tone.notes) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const at = ctx.currentTime + start;
    oscillator.type = tone.wave;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(1, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    oscillator.connect(gain).connect(out);
    oscillator.start(at);
    oscillator.stop(at + length + 0.05);
  }
  return () => out.disconnect();
}

/** Plays a chosen sound and returns a function that stops it. */
export function play(userId: string, kind: Kind, loop = false, choice?: string): () => void {
  const settings = loadSettings(userId);
  const id = choice ?? settings[kind];
  if (id === 'silent' || settings.volume === 0) return () => {};
  const own = id === 'own' ? localStorage.getItem(customKey(userId, kind)) : null;
  if (own) {
    const player = new Audio(own);
    player.volume = settings.volume;
    player.loop = loop;
    player.play().catch(() => {});
    return () => player.pause();
  }
  const tones = kind === 'call' ? ringtones : messageTones;
  return repeat(tones[id] ?? tones[defaults[kind]], settings.volume, loop);
}

export const playRingback = () => repeat(ringback, 0.4, true);

function repeat(tone: Tone, volume: number, loop: boolean) {
  let stop = playNotes(tone, volume);
  if (!loop) return () => stop();
  const timer = setInterval(() => { stop(); stop = playNotes(tone, volume); }, tone.every * 1000);
  return () => { clearInterval(timer); stop(); };
}
