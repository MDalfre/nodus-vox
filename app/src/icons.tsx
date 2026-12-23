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

export const ChevronDown = () => (
  <Icon>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);

export const Picture = () => (
  <Icon>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="2" />
    <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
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

export const More = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />
  </Icon>
);

export const Close = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);

/** For the invite: a person and a plus. */
export const AddPerson = () => (
  <Icon>
    <circle cx="9" cy="8" r="4" />
    <path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6" />
  </Icon>
);

export const Headphones = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
    <path d="M21 19a2 2 0 0 1-2 2h-1v-6h3ZM3 19a2 2 0 0 0 2 2h1v-6H3Z" />
  </Icon>
);

export const HeadphonesOff = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M3 18v-6a9 9 0 0 1 14.5-7.1M20.4 8.5A9 9 0 0 1 21 12v6" />
    <path d="M21 19a2 2 0 0 1-2 2h-1v-6h3ZM3 19a2 2 0 0 0 2 2h1v-6H3ZM3 3l18 18" />
  </Icon>
);

export const Gear = ({ title }: Props) => (
  <Icon title={title}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
  </Icon>
);

export const Speaker = ({ title }: Props) => (
  <Icon title={title}>
    <path d="M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
  </Icon>
);

/** The sidebar toggle: a panel with a chevron pointing where it will move. */
export const SidebarToggle = ({ open }: { open: boolean }) => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
    <path d={open ? "m16 10-2 2 2 2" : "m14 10 2 2-2 2"} />
  </Icon>
);
