"use client";
// The menu that asks how to start. The front page and the app both use it, each with its own two keys.
// A native dialog: Esc closes it, focus stays inside and goes back to the key that opened it.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { LAUNCH } from "../content/copy.ts";

const useInBrowser = () => useSyncExternalStore(() => () => {}, () => true, () => false);

export function LaunchDialog({ onClose, guest, own }: { onClose(): void; guest: React.ReactNode; own: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ready = useInBrowser();
  useEffect(() => {
    const d = dialog.current;
    if (!d || d.open) return;
    // Old browsers and test documents without showModal still show it.
    if (d.showModal) d.showModal();
    else d.setAttribute("open", "");
  }, [ready]);
  const close = () => {
    if (dialog.current?.close) dialog.current.close();
    else onClose();
  };
  if (!ready) return null;
  return createPortal(
    <dialog ref={dialog} className="launch" aria-labelledby="launch-title" onClose={onClose} onClick={(e) => e.target === dialog.current && close()}>
      <div>
        <h2 id="launch-title">{LAUNCH.title}</h2>
        <section>
          {guest}
          <p>{LAUNCH.guest}</p>
        </section>
        <section>
          {own}
          <p>{LAUNCH.own}</p>
        </section>
        <button type="button" className="shut" aria-label={LAUNCH.close} onClick={close}>×</button>
      </div>
    </dialog>,
    document.body,
  );
}
