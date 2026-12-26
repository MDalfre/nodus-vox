// Short sounds for arrivals, made with Web Audio: no files to load.

const SOUNDS_KEY = "nodusvox.sounds";

/** Friends found this soon after we entered a channel were already there. */
const ENTRY_MS = 5_000;
/** Who left and came back within this long only reconnected. */
export const RECONNECT_MS = 30_000;
/** Several people arriving together make one sound. */
const GAP_MS = 1_500;

/** `[frequency in Hz, start in s, length in s]` of each note. */
type Note = [number, number, number];
const SOUNDS = {
  /** Someone came into the channel: two rising notes. */
  friend: [
    [587, 0, 0.16],
    [880, 0.11, 0.28],
  ],
  /** Someone started watching our screen: shorter, higher and quieter. */
  viewer: [
    [1175, 0, 0.07],
    [1175, 0.1, 0.12],
  ],
} satisfies Record<string, Note[]>;
const VOLUME = { friend: 0.12, viewer: 0.07 };

let context: AudioContext | undefined;
const lastPlayed = { friend: -Infinity, viewer: -Infinity };

export const soundsOn = () => localStorage.getItem(SOUNDS_KEY) !== "0";
export const setSoundsOn = (on: boolean) => localStorage.setItem(SOUNDS_KEY, on ? "1" : "0");

export function play(sound: keyof typeof SOUNDS) {
  const now = performance.now();
  if (!soundsOn() || now - lastPlayed[sound] < GAP_MS) return;
  lastPlayed[sound] = now;
  context ??= new AudioContext();
  void context.resume();
  for (const [frequency, start, length] of SOUNDS[sound]) {
    const at = context.currentTime + start;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    // A quick rise and a slow fall: no clicks.
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(VOLUME[sound], at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + length);
  }
}

/** Tells a real arrival in a channel from friends who were already there or only reconnected. */
export class Arrivals {
  /** When we entered each channel we are in now. */
  private entered = new Map<string, number>();
  private left = new Map<string, number>();

  /** The channels we are in now. */
  setRooms(rooms: string[], now: number) {
    for (const room of this.entered.keys()) if (!rooms.includes(room)) this.entered.delete(room);
    for (const room of rooms) if (!this.entered.has(room)) this.entered.set(room, now);
  }

  /** Whether this one deserves a sound. */
  joined(room: string, id: string, now: number) {
    const entered = this.entered.get(room);
    if (entered === undefined || now - entered < ENTRY_MS) return false;
    return now - (this.left.get(`${room}\n${id}`) ?? -Infinity) >= RECONNECT_MS;
  }

  friendLeft(room: string, id: string, now: number) {
    this.left.set(`${room}\n${id}`, now);
  }
}
