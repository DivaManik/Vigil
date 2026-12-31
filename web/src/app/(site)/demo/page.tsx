import type { Metadata } from "next";
import { Demo } from "@/components/demo.tsx";

export const metadata: Metadata = { title: "Test the robot" };

export default function Page() {
  return <Demo />;
}
