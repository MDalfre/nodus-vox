// Small line icons, drawn here to avoid a dependency. They take the colour of the text around them.

import { ReactNode } from "react";

function Icon({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {children}
    </svg>
  );
}

type Props = { title?: string };

export const Mic = ({ title }: Props) => (
  <Icon title={title}>
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
  </Icon>
);

export const MicOff = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.5V5a3 3 0 0 0-5.9-.7" />
    <path d="M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.4 2.3M12 18v4M8 22h8M3 3l18 18" />
  </Icon>
);

export const PhoneOff = () => (
  <Icon>
    <path d="M3 15c5-5 13-5 18 0l-2.5 2.5-3.5-2v-3a10 10 0 0 0-6 0v3l-3.5 2Z" />
  </Icon>
);

export const Screen = () => (
  <Icon>
    <rect x="2" y="4" width="20" height="13" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </Icon>
);

export const Hash = () => (
  <Icon>
    <path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />
  </Icon>
);

export const Plus = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

export const Copy = () => (
  <Icon>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </Icon>
);

export const Exit = () => (
  <Icon>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
  </Icon>
);

export const Stop = () => (
  <Icon>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
  </Icon>
);

export const NoConnection = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M12 3 2 20h20ZM12 10v4M12 17.5v0" />
  </Icon>
);

/** A friend we reach directly: two ends joined. */
export const Direct = ({ title }: Props) => (
  <Icon title={title}>
    <circle cx="5" cy="12" r="2.5" />
    <circle cx="19" cy="12" r="2.5" />
    <path d="M7.5 12h9" />
  </Icon>
);

/** A friend we reach through the server: the line bends through a third point. */
export const Relayed = ({ title }: Props) => (
  <Icon title={title}>
    <circle cx="4" cy="17" r="2.2" />
    <circle cx="20" cy="17" r="2.2" />
    <circle cx="12" cy="6" r="2.2" />
    <path d="m5.5 15 5-7M18.5 15l-5-7" />
  </Icon>
);

/** No connection at all: two ends apart. */
export const Unlinked = ({ title }: Props) => (
  <Icon title={title}>
    <circle cx="5" cy="12" r="2.5" />
    <circle cx="19" cy="12" r="2.5" />
    <path d="M7.5 12h2.5M14 12h2.5M10 8l4 8" />
  </Icon>
);
