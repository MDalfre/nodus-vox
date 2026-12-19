// Tells the user when a newer NodusV is on GitHub Releases, and installs it when they choose.

import { relaunch } from "@tauri-apps/plugin-process";
import { check, Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";

/** Wait a little after opening, so that the check does not compete with going online. */
const FIRST_CHECK_MS = 5_000;
/** Then look again now and then, for those who leave the app open for days. */
const CHECK_EVERY_MS = 6 * 60 * 60_000;

type Status =
  | { kind: "none" }
  | { kind: "available"; update: Update }
  | { kind: "downloading"; update: Update; done: number; total?: number }
  | { kind: "failed"; update: Update; error: string };

function useUpdate() {
  const [status, setStatus] = useState<Status>({ kind: "none" });
  const [dismissed, setDismissed] = useState("");

  useEffect(() => {
    // A development build has nothing to update to.
    if (import.meta.env.DEV) return;
    const look = () =>
      check()
        .then(
          (update) =>
            update && setStatus((s) => (s.kind === "none" ? { kind: "available", update } : s)),
        )
        // No internet, GitHub down, or no release yet: try again later, without bothering anyone.
        .catch((e) => console.warn("Update check failed:", e));
    const first = setTimeout(look, FIRST_CHECK_MS);
    const again = setInterval(look, CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, []);

  async function install(update: Update) {
    let done = 0;
    let total: number | undefined;
    setStatus({ kind: "downloading", update, done });
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength;
        if (event.event === "Progress") done += event.data.chunkLength;
        setStatus({ kind: "downloading", update, done, total });
      });
      // On Windows the installer closes the app by itself; elsewhere we restart it.
      await relaunch();
    } catch (e) {
      setStatus({ kind: "failed", update, error: String(e) });
    }
  }

  const hidden = status.kind === "available" && status.update.version === dismissed;
  return {
    status: hidden ? ({ kind: "none" } as Status) : status,
    install,
    later: (version: string) => setDismissed(version),
  };
}

/** A slim bar at the top of the window while an update is available. */
export function UpdateBar() {
  const { status, install, later } = useUpdate();
  if (status.kind === "none") return null;
  const { version } = status.update;

  return (
    <div className="update-bar" role="status">
      {status.kind === "available" && (
        <>
          <p>
            <b>NodusV {version}</b> is available. Updating closes the app for a moment (voice and
            screens included).
          </p>
          <button className="primary" onClick={() => void install(status.update)}>
            Update and restart
          </button>
          <button className="quiet" onClick={() => later(version)}>
            Later
          </button>
        </>
      )}
      {status.kind === "downloading" && (
        <>
          <p>
            Downloading NodusV {version}…
            {status.total ? ` ${Math.round((status.done / status.total) * 100)}%` : ""}
          </p>
          <progress max={status.total ?? 1} value={status.total ? status.done : undefined} />
        </>
      )}
      {status.kind === "failed" && (
        <>
          <p>
            Could not update to {version}: {status.error}
          </p>
          <button onClick={() => void install(status.update)}>Try again</button>
        </>
      )}
    </div>
  );
}
