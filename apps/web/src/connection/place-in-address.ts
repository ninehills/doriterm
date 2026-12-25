/**
 * Whether the page's address names a place on the shown machine: a phone's space screen or open terminal (`?s=`,
 * `?t=`). While it does, a drop of that machine that a retry can still bring back does not move the view (#2532).
 */
export function placeInAddress(search: string = globalThis.location?.search ?? ""): boolean {
  const params = new URLSearchParams(search);
  return params.has("s") || params.has("t");
}
