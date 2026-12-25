import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SpaceRow, type Space } from "./space-row.tsx";

const space: Space = { id: "s1", name: "skydive", tabs: 2, color: "teal" };

describe("SpaceRow on the rail", () => {
  test("names the avatar without a native title tooltip", () => {
    const markup = renderToStaticMarkup(<SpaceRow space={space} rail />);
    expect(markup).toContain('aria-label="skydive"');
    expect(markup).not.toContain("title=");
  });

  test("the full row keeps the name's title for a cut-short name", () => {
    expect(renderToStaticMarkup(<SpaceRow space={space} />)).toContain('title="skydive"');
  });
});
