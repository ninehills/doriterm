import { IconButton, Menu, useT } from "@doriface/ui";
import { Ellipsis } from "lucide-react";
import type { ListedSpace } from "./model.ts";
import { SpaceMenuItems } from "./space-actions.tsx";

/** A space's ⋯ at its nav bar's end: the same items as its list row's ⋯ (rename, close). */
export function SpaceMore({ space }: { readonly space: ListedSpace }) {
  const t = useT();
  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          label={t("More for {name}", { name: space.name })}
          icon={<Ellipsis />}
          size="md"
          // The same round control as the + beside it: one style for the nav bar's trailing actions (review of #3780).
          className="rounded-full bg-selected"
        />
      }
    >
      <SpaceMenuItems space={space} reorder={undefined} />
    </Menu>
  );
}
