import { useEffect, useRef, useState } from "react";
import { Close } from "./icons";
import { Voice, VoiceState } from "./voice";

type Props = {
  nick: string;
  voice: VoiceState;
  controls: Voice;
  log: string[];
  onClose: () => void;
};

/** The microphones plugged in now. Their names are only known once one has been used. */
function useMicrophones() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const read = () =>
      void navigator.mediaDevices.enumerateDevices().then((all) =>
        // "default" is already the first option of the list.
        setDevices(all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default")),
      );
    read();
    navigator.mediaDevices.addEventListener("devicechange", read);
    return () => navigator.mediaDevices.removeEventListener("devicechange", read);
  }, []);
  return devices;
}

/** A modal panel: microphone, nickname and the network log. */
export function Settings({ nick, voice, controls, log, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const microphones = useMicrophones();
  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} className="settings" onClose={onClose} aria-labelledby="settings-title">
      <div className="card-title">
        <h2 id="settings-title">Settings</h2>
        <button className="quiet icon-button" aria-label="Close" title="Close" onClick={onClose}>
          <Close />
        </button>
      </div>
      <label>
        Microphone
        <select
          value={voice.microphone}
          onChange={(e) => void controls.setMicrophone(e.target.value)}
        >
          <option value="">System default</option>
          {microphones.map((device) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || "Unnamed microphone"}
            </option>
          ))}
        </select>
      </label>
      <label>
        Nickname
        <input value={nick} disabled aria-describedby="nick-help" />
        <small id="nick-help">
          Friends see the nickname inside every message, and it is set when the app starts. To
          change it, restart NodusV and type a new one on the first screen.
        </small>
      </label>
      <details>
        <summary>Network log</summary>
        <pre>{log.join("\n")}</pre>
      </details>
    </dialog>
  );
}
