import { useLayoutEffect } from "react";

/**
 * Where the document rests while the phone shell shows: one pixel down, so a tap on iOS's status bar, which only ever
 * scrolls the document to its top, has a scroll to make (#2533).
 */
export const PARKED_AT = 1;

/** Whether the status bar's tap reaches this page: iOS on an iPhone or iPad, the iPad asking as a Mac with touch. */
export function statusBarTapReaches(nav: Pick<Navigator, "userAgent" | "maxTouchPoints">): boolean {
  return (
    /\b(iPhone|iPad|iPod)\b/.test(nav.userAgent) || (/\bMacintosh\b/.test(nav.userAgent) && nav.maxTouchPoints > 1)
  );
}

const editing = (focused: Element | null): boolean =>
  focused instanceof HTMLElement &&
  (focused.isContentEditable || focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement);

/** The list drawn at the middle of the screen: the nearest scroller around what is drawn there that has room to scroll. */
export function listInView(doc: Document): HTMLElement | null {
  const view = doc.defaultView;
  if (view === null) return null;
  let at = doc.elementFromPoint(view.innerWidth / 2, view.innerHeight / 2)?.closest("[data-scroll-viewport]") ?? null;
  while (at instanceof HTMLElement && at.scrollHeight - at.clientHeight < 1)
    at = at.parentElement?.closest("[data-scroll-viewport]") ?? null;
  return at instanceof HTMLElement ? at : null;
}

/**
 * The status bar's tap on a phone (#2533). iOS answers it by scrolling the document's own scroller to the top and
 * nothing else, but the phone's screens fill the viewport and scroll inside their own lists: the push stack keeps every
 * screen in one cell, so the document cannot be the list's scroller. So the document is one pixel taller than the
 * viewport (styles.css, `data-status-bar-rest`) and rests one pixel down. A scroll to its top with no finger on the page
 * and no field being edited is the tap: it takes the list in view to its top, and the document rests again.
 *
 * A navigation is not the tap either: the router scrolls the document to its top on each one, so a scroll to the top
 * counts only at the address the document came to rest at.
 *
 * A finger that moves the page its pixel is not the tap; the page rests again when it lifts. While a field is edited
 * iOS scrolls the document itself to show it, so nothing is read then, and the page rests again once the keyboard is
 * down (the visual viewport back at full height).
 */
export function useStatusBarTop(on: boolean): void {
  // The app's root is sticky while the phone shell shows: switched as a terminal opens, the whole page would restyle
  // with it (phone-agent-open-restyle.e2e.ts). Only the pixel to rest on comes and goes with the list screens.
  useLayoutEffect(() => {
    if (!statusBarTapReaches(navigator)) return undefined;
    const root = document.documentElement;
    root.setAttribute("data-status-bar-top", "");
    return () => root.removeAttribute("data-status-bar-top");
  }, []);
  // A layout effect: its cleanup runs before an opening terminal's own layout effects, so the terminal measures its
  // keyboard with the document already back at the top (phone-key-bar.e2e.ts).
  useLayoutEffect(() => {
    if (!on || !statusBarTapReaches(navigator)) return undefined;
    const root = document.documentElement;
    root.setAttribute("data-status-bar-rest", "");
    const viewport = window.visualViewport;
    let touching = false;
    // The address the document came to rest at; null while it is not resting.
    let restingAt: string | null = null;
    const keyboardDown = (): boolean => viewport === null || viewport.height >= window.innerHeight - 1;
    const rest = (): void => {
      if (touching || editing(document.activeElement) || !keyboardDown()) return;
      window.scrollTo({ top: PARKED_AT, behavior: "instant" });
      restingAt = Math.round(window.scrollY) === PARKED_AT ? location.href : null;
    };
    const onScroll = (): void => {
      const top = Math.round(window.scrollY);
      if (top === PARKED_AT) {
        restingAt = touching || editing(document.activeElement) ? null : location.href;
        return;
      }
      const tapped =
        top === 0 && restingAt === location.href && !touching && !editing(document.activeElement) && keyboardDown();
      restingAt = null;
      if (tapped) listInView(document)?.scrollTo({ top: 0, behavior: "smooth" });
      rest();
    };
    const onTouchStart = (): void => {
      touching = true;
      restingAt = null;
    };
    const onTouchEnd = (event: Event): void => {
      touching = "touches" in event && event.touches instanceof TouchList && event.touches.length > 0;
      rest();
    };
    rest();
    const options = { capture: true, passive: true } as const;
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("touchstart", onTouchStart, options);
    window.addEventListener("touchend", onTouchEnd, options);
    window.addEventListener("touchcancel", onTouchEnd, options);
    window.addEventListener("focusout", rest);
    viewport?.addEventListener("resize", rest);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("touchstart", onTouchStart, options);
      window.removeEventListener("touchend", onTouchEnd, options);
      window.removeEventListener("touchcancel", onTouchEnd, options);
      window.removeEventListener("focusout", rest);
      viewport?.removeEventListener("resize", rest);
      // A terminal measures its keyboard from the page's top and focuses a field the browser may scroll into view: it
      // opens with the document at the top and no pixel to scroll.
      if (Math.round(window.scrollY) === PARKED_AT) window.scrollTo({ top: 0, behavior: "instant" });
      root.removeAttribute("data-status-bar-rest");
    };
  }, [on]);
}
