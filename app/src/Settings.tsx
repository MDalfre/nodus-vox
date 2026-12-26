import { useEffect, useRef, useState } from "react";
import { Close } from "./icons";
import { Voice, VoiceState } from "./voice";
import { NetInfo, quality, toPeerNet, verdict } from "./netinfo";
import { play, setSoundsOn, soundsOn } from "./sounds";
import { AppVersion } from "./version";

type Props = {
  nick: string;
  voice: VoiceState;
  controls: Voice;
  log: string[];
  net?: NetInfo;
  checkingNet: boolean;
  onCheckNet: () => void;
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
/** Public addresses and router kind, with what they mean for voice and video. */
function Connection({
  net,
  checking,
  onCheck,
}: {
  net?: NetInfo;
  checking: boolean;
  onCheck: () => void;
}) {
  const peer = net && toPeerNet(net);
  return (
    <section className="connection" aria-labelledby="connection-title">
      <div className="card-title">
        <h3 id="connection-title">Your connection</h3>
        <button className="quiet" onClick={onCheck} disabled={checking}>
          {checking ? "Checking…" : "Check again"}
        </button>
      </div>
      {net && peer ? (
        <>
          <dl>
            <dt>IPv4</dt>
            <dd className={net.v4 ? "yes" : "no"}>{net.v4 ?? "Not found"}</dd>
            <dt>IPv6</dt>
            <dd className={net.v6 ? "yes" : "no"}>{net.v6 ?? "Not available"}</dd>
            <dt>Router</dt>
            <dd className={net.nat === "easy" ? "yes" : net.nat === "hard" ? "no" : ""}>
              {net.nat === "easy"
                ? "Friendly: same public port for everyone"
                : net.nat === "hard"
                  ? "Hard: a new public port for each friend"
                  : "Unknown"}
            </dd>
          </dl>
          <p className={`verdict ${quality(peer)}`}>{verdict(peer, true)}</p>
          <small>
            Friends see only whether you have IPv4 and IPv6 and the router kind, never the
            addresses. The tag next to each name (v6 or v4) shows theirs.
          </small>
        </>
      ) : (
        <p className="hint">{checking ? "Testing your connection…" : "Not tested yet."}</p>
      )}
    </section>
  );
}

export function Settings({
  nick,
  voice,
  controls,
  log,
  net,
  checkingNet,
  onCheckNet,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const microphones = useMicrophones();
  const [sounds, setSounds] = useState(soundsOn);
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
      <label className="check">
        <input
          type="checkbox"
          checked={sounds}
          onChange={(e) => {
            setSoundsOn(e.target.checked);
            setSounds(e.target.checked);
            // So that they know what it sounds like.
            if (e.target.checked) play("friend");
          }}
        />
        Play a sound when a friend enters the channel or starts watching my screen
      </label>
      <label>
        Nickname
        <input value={nick} disabled aria-describedby="nick-help" />
        <small id="nick-help">
          Friends see the nickname inside every message, and it is set when the app starts. To
          change it, restart NodusV and type a new one on the first screen.
        </small>
      </label>
      <Connection net={net} checking={checkingNet} onCheck={onCheckNet} />
      <details>
        <summary>Network log</summary>
        <pre>{log.join("\n")}</pre>
      </details>
      <AppVersion />
    </dialog>
  );
}
