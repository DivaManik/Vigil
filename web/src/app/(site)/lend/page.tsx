import type { Metadata } from "next";
import { Lend } from "@/components/lend.tsx";

export const metadata: Metadata = { title: "Lend" };

export default function Page() {
  return <Lend />;
}
