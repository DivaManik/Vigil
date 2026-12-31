"use client";

export default function ErrorPage({ reset }: { reset(): void }) {
  return (
    <section className="sheet" role="alert">
      <h1>Something went wrong</h1>
      <p className="quiet">This page stopped working. Press Try again. Your wallets are still kept in this browser.</p>
      <div className="row">
        <button type="button" className="btn" onClick={reset}>
          Try again
        </button>
      </div>
    </section>
  );
}
