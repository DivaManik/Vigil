import type { Metadata } from "next";
import { Borrow } from "@/components/borrow.tsx";

export const metadata: Metadata = { title: "Borrow" };

export default function Page() {
  return <Borrow />;
}
