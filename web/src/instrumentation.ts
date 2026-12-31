// Runs when the server starts: Zama's key files are fetched before the first visitor needs them.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { warm } = await import("./lib/fhe-key/server.ts");
  // Not awaited: the site starts at once, and a failure here is tried again when somebody asks.
  void warm().catch((error: Error) => console.warn("fhe-key:", error.message));
}
