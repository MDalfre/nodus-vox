// While we share, friends in the channel get a small picture of the screen every so often, for the
// "live" card they see before clicking Watch. It goes like a chat picture (straight to each
// friend, never through the relay) but is not shown in the chat.

import { blobToDataUrl } from "./image";

/** The picture fits in this box, keeping the screen's shape. */
export const PREVIEW_WIDTH = 640;
export const PREVIEW_HEIGHT = 360;
/** The first one goes as soon as the capture has a frame, then one every this often. */
export const PREVIEW_EVERY_MS = 20_000;
const FIRST_AFTER_MS = 1_000;
/** Same limit as the core's `MAX_PREVIEW_BYTES`. */
const MAX_PREVIEW_BYTES = 256 * 1024;
const QUALITIES = [0.6, 0.4];

/** Chromium's ImageCapture: grabs one frame of a video track, even if nothing is drawing it. */
declare class ImageCapture {
  constructor(track: MediaStreamTrack);
  grabFrame(): Promise<ImageBitmap>;
}

/** The size of a preview for a screen of `width` × `height`. */
export function previewSize(width: number, height: number) {
  const scale = Math.min(1, PREVIEW_WIDTH / width, PREVIEW_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** One preview of `track`, in base64 WebP; `undefined` if no frame could be had. */
async function grab(track: MediaStreamTrack) {
  if (typeof ImageCapture === "undefined" || track.readyState !== "live") return undefined;
  const frame = await new ImageCapture(track).grabFrame().catch(() => undefined);
  if (!frame) return undefined;
  const { width, height } = previewSize(frame.width, frame.height);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.drawImage(frame, 0, 0, width, height);
  frame.close();
  for (const quality of QUALITIES) {
    const blob = await canvas.convertToBlob({ type: "image/webp", quality });
    if (blob.size > MAX_PREVIEW_BYTES) continue;
    const url = await blobToDataUrl(blob);
    return url.slice(url.indexOf(",") + 1);
  }
  return undefined;
}

/** Sends previews of `track` with `send` until the returned function is called. */
export function startPreviews(track: MediaStreamTrack, send: (image: string) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    const image = await grab(track);
    if (stopped) return;
    if (image) send(image);
    timer = setTimeout(tick, PREVIEW_EVERY_MS);
  };
  timer = setTimeout(tick, FIRST_AFTER_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
