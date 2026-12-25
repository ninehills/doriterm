export type Schedule = (step: () => void, ms: number) => () => void;

/** A failed subscribe is tried again after 1 s, then twice as long each time, never later than this. */
export const MAX_RETRY_MS = 30_000;

export const retryDelay = (attempt: number): number => Math.min(1_000 * 2 ** attempt, MAX_RETRY_MS);

/** A refused notice is reported on the tab at most this often: an agent flapping is one error, not one per event. */
export const REFUSAL_REPORT_MS = 60_000;

export const timers: Schedule = (step, ms) => {
  const handle = setTimeout(step, ms);
  return () => clearTimeout(handle);
};
