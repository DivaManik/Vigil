"use client";
// The front page's "Try as guest" means: start the guest wallet now, not after a second press.
import { useEffect } from "react";
import { START_KEY, useTryAsGuest } from "@/components/frame.tsx";

export function Arrive() {
  const start = useTryAsGuest();
  useEffect(() => {
    if (sessionStorage.getItem(START_KEY) !== "guest") return;
    sessionStorage.removeItem(START_KEY);
    void start();
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
