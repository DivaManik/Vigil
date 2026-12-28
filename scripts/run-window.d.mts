export function runWindow(
  env: Record<string, string | undefined>,
  argument: string | undefined,
  now: number,
): { seconds: number; end: number | null };
export function endedEarly(end: number | null, now: number): boolean;
