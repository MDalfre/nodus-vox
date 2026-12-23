// Gets a picture ready for the chat: small enough to send to every friend, and without the
// metadata a photo may carry (where it was taken, the camera).

/** Same limit as the core's `MAX_IMAGE_BYTES`. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** The longest side after shrinking: plenty for a screenshot, small enough to send quickly. */
export const MAX_SIDE = 1920;
/** What a file picker offers; the core checks the bytes again. */
export const ACCEPTED_TYPES = "image/png,image/jpeg,image/gif,image/webp";

/** Lower qualities to try, in order, when a picture is still too big. */
const QUALITIES = [0.85, 0.7, 0.5];

export type Prepared = {
  /** For `<img src>` on our side. */
  url: string;
  /** The bytes, in base64, for the `send_image` command. */
  base64: string;
};

/** The size of a picture once shrunk to fit `MAX_SIDE`, keeping its shape. */
export function fit(width: number, height: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const isAccepted = (type: string) => ACCEPTED_TYPES.split(",").includes(type);

/**
 * GIFs go as they are, to keep their animation. Everything else is drawn again, shrunk, as WebP:
 * a 1080p screenshot ends up at a few hundred KB. Throws a message fit for the user.
 */
export async function prepareImage(file: Blob): Promise<Prepared> {
  if (!isAccepted(file.type)) throw new Error("Only PNG, JPEG, GIF and WebP images can be sent.");
  let blob: Blob = file;
  if (file.type !== "image/gif") {
    const bitmap = await createImageBitmap(file).catch(() => {
      throw new Error("That image could not be read.");
    });
    const { width, height } = fit(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    for (const quality of QUALITIES) {
      blob = await canvas.convertToBlob({ type: "image/webp", quality });
      if (blob.size <= MAX_IMAGE_BYTES) break;
    }
  }
  if (blob.size > MAX_IMAGE_BYTES) throw new Error("The image is too big (5 MB at most).");
  const url = await blobToDataUrl(blob);
  return { url, base64: url.slice(url.indexOf(",") + 1) };
}

export function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("That image could not be read."));
    reader.readAsDataURL(blob);
  });
}

/** The first picture among pasted or dropped items, if any. */
export function firstImage(items: DataTransfer | null): File | undefined {
  return [...(items?.files ?? [])].find((file) => file.type.startsWith("image/"));
}
