// Plays one friend's voice at the volume chosen for them, only on this computer.

/** Shared by everyone who is boosted. */
let context: AudioContext | undefined;

export class Playback {
  private audio = new Audio();
  private boost?: { source: MediaStreamAudioSourceNode; gain: GainNode };

  constructor(
    private stream: MediaStream,
    volume: number,
  ) {
    this.audio.srcObject = stream;
    this.setVolume(volume);
  }

  play() {
    return this.audio.play();
  }

  /**
   * 1 is normal. Up to there the audio element does it. Above, it has to go through Web Audio, with
   * the element muted but still playing: Chromium only feeds a friend's stream to Web Audio then.
   */
  setVolume(volume: number) {
    if (volume <= 1) {
      this.unboost();
      this.audio.muted = false;
      this.audio.volume = volume;
      return;
    }
    if (!this.boost) {
      context ??= new AudioContext();
      void context.resume();
      const source = context.createMediaStreamSource(this.stream);
      const gain = context.createGain();
      source.connect(gain).connect(context.destination);
      this.boost = { source, gain };
    }
    this.boost.gain.gain.value = volume;
    this.audio.muted = true;
  }

  stop() {
    this.unboost();
    this.audio.srcObject = null;
  }

  private unboost() {
    this.boost?.source.disconnect();
    this.boost?.gain.disconnect();
    this.boost = undefined;
  }
}
