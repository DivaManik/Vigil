import { notFound } from "next/navigation";

// With two root layouts, unknown addresses need a route of their own to show this group's "not found" page.
export default function Missing() {
  notFound();
}
