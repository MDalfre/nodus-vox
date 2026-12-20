// Meeting points: the servers (nodus-vox-server) that introduce friends over the internet. A few
// come with the app; users can add their own, kept in this window's storage.

export type MeetingPoint = { name: string; ip: string };

/**
 * Built into the app. The IP must be the server's fixed address: when the server moves, update it
 * here and ship a new version (invites already sent keep the old IP inside them).
 */
export const BUILT_IN: MeetingPoint[] = [{ name: "Global SP #1", ip: "15.228.59.142" }];

const CUSTOM_KEY = "nodusvox.meetingPoints";
/** Same limit as the server's `--name`. */
export const MAX_NAME_CHARS = 32;

export function loadCustom(): MeetingPoint[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(
      (p): p is MeetingPoint => typeof p?.name === "string" && typeof p?.ip === "string",
    );
  } catch {
    return [];
  }
}

export function saveCustom(list: MeetingPoint[]) {
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
}

/** Invites carry an IPv4 address only (4 bytes, port 4001), so that is all we accept. */
export function isIpv4(text: string) {
  const parts = text.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}
