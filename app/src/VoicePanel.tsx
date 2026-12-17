import { useEffect, useState } from "react";
import { Mic, MicOff, PhoneOff } from "./icons";
import { Voice, VoiceState } from "./voice";

type Props = { state: VoiceState; controls: Voice };

/** Moves while our microphone picks something up. */
function Level({ controls }: { controls: Voice }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setLevel(controls.level()), 100);
    return () => clearInterval(timer);
  }, [controls]);
  return <meter title="Your microphone" min={0} max={1} value={level} />;
}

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

export function VoicePanel({ state, controls }: Props) {
  const microphones = useMicrophones();
  return (
    <div className="voicebar">
      <div>
        <b>Voice connected</b>
        <small>{state.room}</small>
      </div>
      <Level controls={controls} />
      <label>
        Microphone
        <select
          value={state.microphone}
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
      <div className="row">
        <button className={state.muted ? "active" : ""} onClick={() => controls.toggleMute()}>
          {state.muted ? <MicOff /> : <Mic />}
          {state.muted ? "Unmute" : "Mute"}
        </button>
        <button className="danger" onClick={() => controls.leave()}>
          <PhoneOff />
          Leave
        </button>
      </div>
    </div>
  );
}
