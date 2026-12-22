// A small pop-up menu (for "⋯" and the right click) and a confirmation dialog.

import { KeyboardEvent, ReactNode, useEffect, useRef } from "react";

export type MenuItem = { label: string; danger?: boolean; onSelect: () => void };

/** Where the menu opens: its top-left corner, or its top-right with `alignRight`. */
export type MenuPlace = { x: number; y: number; alignRight?: boolean };

type MenuProps = { items: MenuItem[]; place: MenuPlace; onClose: () => void };

export function Menu({ items, place, onClose }: MenuProps) {
  const menu = useRef<HTMLUListElement>(null);

  useEffect(() => {
    menu.current?.querySelector("button")?.focus();
    const outside = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("mousedown", outside);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  /** Arrows move between items, Escape closes. */
  function keys(event: KeyboardEvent) {
    if (event.key === "Escape") return onClose();
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...(menu.current?.querySelectorAll("button") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  }

  const style = place.alignRight
    ? { top: place.y, right: window.innerWidth - place.x }
    : { top: place.y, left: place.x };
  return (
    <ul ref={menu} className="menu" role="menu" style={style} onKeyDown={keys}>
      {items.map((item) => (
        <li key={item.label} role="none">
          <button
            role="menuitem"
            className={item.danger ? "danger" : undefined}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  );
}

type ConfirmProps = {
  title: string;
  children: ReactNode;
  confirm: string;
  /** The confirm button is a plain "go ahead" rather than a red "this removes something". */
  safe?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/** A modal question. The browser's own <dialog> keeps the focus inside and closes on Escape. */
export function Confirm({ title, children, confirm, safe, onConfirm, onCancel }: ConfirmProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="confirm" onClose={onCancel}>
      <h2>{title}</h2>
      <p>{children}</p>
      <div className="row">
        <button onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className={safe ? "primary" : "stop"} onClick={onConfirm}>
          {confirm}
        </button>
      </div>
    </dialog>
  );
}
