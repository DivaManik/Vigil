import type { Metadata } from "next";
import { Replay } from "@/components/replay.tsx";

export const metadata: Metadata = { title: "Replay on past prices" };

export default function Page() {
  return <Replay />;
}
