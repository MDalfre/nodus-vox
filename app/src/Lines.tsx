import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, ReactNode } from "react";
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

export function Lines({ lines }: { lines: Line[] }) {
  return (
    <>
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
            <p>
              <Linked text={line.text} />
            </p>
          </div>
        );
      })}
    </>
  );
}
