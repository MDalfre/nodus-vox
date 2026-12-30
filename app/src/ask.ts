// Asking a friend what is going on on their side: the screen they share, whether they are in voice
// and how their connection is.
//
// Each of those is told once, when the friend sees us arrive. That is not enough: the message can be
// lost while connections settle, and a friend who did not notice us leave (we reopened the app, or
// the connection dropped only on our side) does not see an arrival at all. So whoever sees a friend
// for the first time also asks.

import { parseSignal } from "./rtc";

const KIND = "ask";
/** Asked again after this long, in case the question or the answer was lost. */
export const ASK_AGAIN_MS = 5_000;

/** Apps older than 0.5.4 ignore it. */
export const askSignal = () => JSON.stringify({ kind: KIND });

export const isAsk = (data: string) => parseSignal(data)?.kind === KIND;
