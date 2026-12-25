import { useT, useToastManager } from "@doriface/ui";
import { useEffect, useRef } from "react";
import { installDesktopUpdate } from "../desktop/bridge.ts";
import { onDesktopUpdateNotice } from "../desktop/update-setting.ts";
import { UPDATE_TOAST_ID, updateToast } from "./update-toast.ts";

/** Shows the desktop app's update notices as toasts; renders nothing, and listens to nothing outside the desktop app. */
export function DesktopUpdateToasts() {
  const tr = useT();
  const toasts = useToastManager();
  const manager = useRef(toasts);
  const translate = useRef(tr);
  useEffect(() => {
    manager.current = toasts;
    translate.current = tr;
  });
  useEffect(
    () =>
      onDesktopUpdateNotice((notice) => {
        const shown = updateToast(notice);
        if (shown === null) return manager.current.close(UPDATE_TOAST_ID);
        const { restart, ...toast } = shown;
        const id = manager.current.add({
          ...toast,
          ...(restart
            ? {
                actionProps: {
                  children: translate.current("Restart now"),
                  onClick: () => {
                    manager.current.close(id);
                    installDesktopUpdate();
                  },
                },
              }
            : {}),
        });
      }),
    [],
  );
  return null;
}
