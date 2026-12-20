import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

/**
 * The app's version ("0.3.0"), read from `tauri.conf.json` through Tauri; empty until it arrives,
 * and outside Tauri (a plain browser) it stays empty.
 */
export function useAppVersion() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  return version;
}

/** "NodusV 0.3.0", or nothing while the version is unknown. */
export function AppVersion() {
  const version = useAppVersion();
  return version ? <p className="version">NodusV {version}</p> : null;
}
