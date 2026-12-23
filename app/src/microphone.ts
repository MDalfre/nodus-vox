// The microphone, cleaned up: echo cancellation by the browser, then noise suppression by RNNoise
// (a small neural network running locally, as WebAssembly).

import { loadRnnoise, RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasm from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import rnnoiseWorklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";

export type Microphone = {
  /** What gets sent to friends. */
  stream: MediaStream;
  /** `false` if only the browser's weaker filter could be used. */
  filtered: boolean;
  setEnabled: (enabled: boolean) => void;
  /** Loudness of what is being sent: the RMS of the latest samples, from 0 to 1. */
  level: () => number;
  stop: () => void;
};

/** `deviceId` empty means the system's default microphone. */
export async function openMicrophone(deviceId: string): Promise<Microphone> {
  // One noise filter is enough: two in a row distort the voice.
  const audio = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };
  const open = (constraints: MediaTrackConstraints) =>
    navigator.mediaDevices.getUserMedia({ audio: constraints });
  // The chosen one may have been unplugged since: then the default will do.
  const raw = deviceId
    ? await open({ ...audio, deviceId: { exact: deviceId } }).catch(() => open(audio))
    : await open(audio);
  // RNNoise only works at 48 kHz.
  const context = new AudioContext({ sampleRate: 48_000 });
  const source = context.createMediaStreamSource(raw);
  const analyser = context.createAnalyser();
  const output = context.createMediaStreamDestination();
  let stream = output.stream;
  let filtered = true;

  try {
    const wasmBinary = await loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm });
    await context.audioWorklet.addModule(rnnoiseWorklet);
    const rnnoise = new RnnoiseWorkletNode(context, { wasmBinary, maxChannels: 1 });
    source.connect(rnnoise);
    rnnoise.connect(output);
    rnnoise.connect(analyser);
  } catch (e) {
    console.error("RNNoise unavailable", e);
    await raw.getAudioTracks()[0].applyConstraints({ noiseSuppression: true });
    source.connect(analyser);
    stream = raw;
    filtered = false;
  }
  await context.resume();

  const samples = new Float32Array(analyser.fftSize);
  const tracks = [...new Set([...raw.getTracks(), ...stream.getTracks()])];
  return {
    stream,
    filtered,
    setEnabled: (enabled) => tracks.forEach((track) => (track.enabled = enabled)),
    level: () => {
      analyser.getFloatTimeDomainData(samples);
      const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
      return Math.min(1, Math.sqrt(power));
    },
    stop: () => {
      tracks.forEach((track) => track.stop());
      void context.close();
    },
  };
}
