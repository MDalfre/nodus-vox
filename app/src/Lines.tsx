import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, ReactNode, useEffect, useState } from "react";
import { personColor } from "./colors";
import { short } from "./Members";
import { Line, Presence } from "./state";

/** Messages from the same person this close together share one name and time. */
const GROUP_MS = 5 * 60_000;

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fullTime = (at: number) => new Date(at).toLocaleString();

/** "Ana", "Ana and Bruno", "Ana, Bruno and Carolina". */
function list(items: ReactNode[]) {
  return items.map((item, index) => (
    <Fragment key={index}>
      {index > 0 && (index === items.length - 1 ? " and " : ", ")}
      {item}
    </Fragment>
  ));
}

const VERBS: Record<Presence["change"], [one: string, many: string]> = {
  here: ["is here", "are here"],
  joined: ["joined", "joined"],
  reconnected: ["reconnected", "reconnected"],
  left: ["left", "left"],
};

/** "Ana and Bruno joined · Carolina left". */
function PresenceLine({ people, at }: { people: Presence[]; at: number }) {
  const parts = (Object.keys(VERBS) as Presence["change"][])
    .map((change) => {
      const who = people.filter((p) => p.change === change);
      if (who.length === 0) return null;
      const names = who.map((p) => (
        <span key={p.id} title={p.name}>
          {short(p.name)}
        </span>
      ));
      return (
        <Fragment key={change}>
          {list(names)} {VERBS[change][who.length === 1 ? 0 : 1]}
        </Fragment>
      );
    })
    .filter((part) => part !== null);
  return (
    <p className="presence" title={fullTime(at)}>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && " · "}
          {part}
        </Fragment>
      ))}
    </p>
  );
}

/** Web addresses, ending before the punctuation that usually follows them in a sentence. */
const URL = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'"]/g;

/** Text with its web addresses made into links that open in the browser. */
function Linked({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL)) {
    const start = match.index ?? 0;
    parts.push(text.slice(last, start));
    const url = match[0];
    parts.push(
      <a
        key={start}
        href={url}
        onClick={(event) => {
          // The window must not navigate away from the app.
          event.preventDefault();
          void openUrl(url);
        }}
      >
        {url}
      </a>,
    );
    last = start + url.length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

/** A picture over the whole window; a click or Escape closes it. */
function Viewer({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <div className="viewer" role="dialog" aria-label="Image" onClick={onClose}>
      <img src={url} alt="" />
    </div>
  );
}

type PictureProps = {
  url: string | null;
  from: string;
  /** The newest line: once loaded, the picture is scrolled into view (its height was unknown). */
  last: boolean;
  onOpen: (url: string) => void;
};

/** A picture in the chat; a click shows it full size. */
function Picture({ url, from, last, onOpen }: PictureProps) {
  if (url === null) return <p className="cleared">Image cleared to save memory</p>;
  return (
    <button className="picture" title="Show full size" onClick={() => onOpen(url)}>
      <img
        src={url}
        alt={`Image from ${from}`}
        onLoad={(event) => last && event.currentTarget.scrollIntoView({ block: "end" })}
      />
    </button>
  );
}

export function Lines({ lines }: { lines: Line[] }) {
  const [open, setOpen] = useState<string>();
  return (
    <>
      {open && <Viewer url={open} onClose={() => setOpen(undefined)} />}
      {lines.map((line, index) => {
        if (line.kind === "presence") return <PresenceLine key={index} {...line} />;
        if (line.kind === "notice")
          return (
            <p key={index} className="notice" title={fullTime(line.at)}>
              {line.text}
            </p>
          );
        const before = lines[index - 1];
        const continued =
          before?.kind === "message" && before.id === line.id && line.at - before.at < GROUP_MS;
        return (
          <div
            key={index}
            className={`message${line.mine ? " mine" : ""}${continued ? " continued" : ""}`}
            title={fullTime(line.at)}
          >
            {!continued && (
              <div className="who">
                <b
                  title={line.from}
                  style={line.mine ? undefined : { color: personColor(line.id) }}
                >
                  {short(line.from)}
                </b>
                <time dateTime={new Date(line.at).toISOString()}>{clock(line.at)}</time>
              </div>
            )}
            {line.image !== undefined ? (
              <Picture
                url={line.image}
                from={line.from}
                last={index === lines.length - 1}
                onOpen={setOpen}
              />
            ) : (
              <p>
                <Linked text={line.text} />
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}
