import Link from "next/link";

export default function NotFound() {
  return (
    <section className="sheet">
      <h1>This page does not exist</h1>
      <p className="quiet">
        <Link href="/app">Go to Borrow</Link> or <a href="/">back to the front page</a>.
      </p>
    </section>
  );
}
