import { expect, test } from "bun:test";
import { layoutsRestored, LAYOUT_LOADING, unreadOf, unreadReason } from "./use-layout-docs.ts";

const FAILED = "doc.get did not answer in time";

test("a layout whose first read failed is not a restored, empty screen: the person is told why instead (#2443)", () => {
  const unread = unreadOf({ phase: "unavailable", reason: FAILED }, undefined);
  const failedFirstRead = { loaded: false, readOnly: null, unread };

  expect(unread).toBe(FAILED);
  expect(layoutsRestored(true, [failedFirstRead])).toBe(false);
  expect(unreadReason([failedFirstRead])).toBe(FAILED);
});

test("a failed re-read of a layout already read keeps that screen, and a machine not connected is not waited for", () => {
  const unread = unreadOf({ phase: "unavailable", reason: FAILED }, { spaces: [] });
  const keptAfterFailedReread = { loaded: true, readOnly: null, unread };
  const notConnected = { loaded: false, readOnly: "bee is offline", unread: unreadOf(undefined, undefined) };

  expect(unread).toBeUndefined();
  expect(layoutsRestored(true, [keptAfterFailedReread, notConnected])).toBe(true);
  expect(unreadReason([keptAfterFailedReread, notConnected])).toBeNull();
});

test("a read that lands clears the reason, and a layout still loading is not restored", () => {
  expect(unreadOf({ phase: "ready", doc: null, version: 1 }, undefined)).toBeUndefined();
  expect(layoutsRestored(true, [{ loaded: false, readOnly: LAYOUT_LOADING }])).toBe(false);
});
