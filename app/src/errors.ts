// Turns errors into toasts, with a hint of what to do for the ones we recognise.

import { NewToast } from "./toasts";

/** `about` must match our own message, `test` the exception's name or text. */
type Known = { about: RegExp; test: RegExp; text: string; sticky?: boolean };

const KNOWN: Known[] = [
  {
    about: /microphone/i,
    test: /NotAllowedError|Permission denied/i,
    text: "Microphone access is blocked. Allow it in Windows Settings > Privacy & security > Microphone, then join voice again.",
    sticky: true,
  },
  {
    about: /microphone/i,
    test: /NotFoundError|Requested device not found/i,
    text: "No microphone found. Plug one in, or choose another in Settings.",
    sticky: true,
  },
  {
    about: /microphone/i,
    test: /NotReadableError|Could not start/i,
    text: "The microphone is busy or unavailable. Close other apps using it, or choose another in Settings.",
  },
  {
    about: /friend's voice/i,
    test: /NotAllowedError/i,
    text: "The window could not start playing a friend's voice. Click anywhere in it to allow sound.",
  },
  {
    about: /invite|base58|checksum/i,
    test: /./,
    text: "That invite code is not valid. Ask your friend to copy it again.",
  },
];

/** The exception's name and text ("NotAllowedError: Permission denied"). */
function describe(cause: unknown) {
  return cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause ?? "");
}

/** Makes the toast for an error coming from `source` ("Voice", "Screen", "Network"...). */
export function errorToast(source: string, text: string, cause?: unknown): NewToast {
  const detail = `${text} ${describe(cause)}`;
  const match = KNOWN.find((known) => known.about.test(text) && known.test.test(detail));
  return match
    ? { tone: "error", source, text: match.text, sticky: match.sticky }
    : { tone: "error", source, text };
}
