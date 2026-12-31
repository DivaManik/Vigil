import type { Metadata } from "next";
import { Ready } from "@/components/ready.tsx";

export const metadata: Metadata = { title: "Before real money" };

export default function Page() {
  return <Ready />;
}
