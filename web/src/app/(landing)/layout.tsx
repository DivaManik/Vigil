import type { Metadata, Viewport } from "next";
import "./landing.css";

// The front page has its own look and its own root: nothing from the app's styles or wallet code is loaded here.
export const metadata: Metadata = {
  title: "Vigil: borrow against your shares, a robot watches the loan",
  description: "A test project: borrow test dollars against test Tesla shares, keep the amounts private, and let a robot watch the loan.",
};
export const viewport: Viewport = { themeColor: "#bdb9b1" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body data-tone="day">{children}</body>
    </html>
  );
}
