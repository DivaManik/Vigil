import type { Metadata } from "next";
import { History } from "@/components/history.tsx";

export const metadata: Metadata = { title: "History" };

export default function Page() {
  return <History />;
}
