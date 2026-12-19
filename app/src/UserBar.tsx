import { Gear, Headphones, HeadphonesOff, Mic, MicOff } from "./icons";
import { Voice, VoiceState } from "./voice";

type Props = { nick: string; voice: VoiceState; controls: Voice; onSettings: () => void };

/** Always at the bottom of the sidebar: who we are, Mute, Deafen and the settings. */
export function UserBar({ nick, voice, controls, onSettings }: Props) {
  return (
    <div className="userbar">
      <span className="avatar">{[...nick][0]?.toUpperCase()}</span>
      <span className="name" title={nick}>
        {nick}
      </span>
      <button
        className={voice.muted ? "quiet icon-button off" : "quiet icon-button"}
        aria-label={voice.muted ? "Unmute" : "Mute"}
        aria-pressed={voice.muted}
        title={voice.muted ? "Unmute" : "Mute"}
        onClick={() => controls.toggleMute()}
      >
        {voice.muted ? <MicOff /> : <Mic />}
      </button>
      <button
        className={voice.deafened ? "quiet icon-button off" : "quiet icon-button"}
        aria-label={voice.deafened ? "Undeafen" : "Deafen"}
        aria-pressed={voice.deafened}
        title={voice.deafened ? "Undeafen" : "Deafen: hear nobody"}
        onClick={() => controls.toggleDeafen()}
      >
        {voice.deafened ? <HeadphonesOff /> : <Headphones />}
      </button>
      <button
        className="quiet icon-button"
        aria-label="Settings"
        title="Settings"
        onClick={onSettings}
      >
        <Gear />
      </button>
    </div>
  );
}
