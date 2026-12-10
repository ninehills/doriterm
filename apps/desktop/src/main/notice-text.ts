import { type NoticeText, noticeText as textOf } from "@doriface/protocol";
import type { DesktopLocale, DesktopNotice } from "../shared/bridge.ts";

/**
 * What the OS shows, as the web app's notices write it (#1908): `agent@machine`, then where and what it waits on, from
 * the notice's cleaned context; with none, the fixed text per kind. A test speaks of this computer.
 */
export const noticeText = (notice: DesktopNotice, locale: DesktopLocale = "en"): NoticeText =>
  notice.kind === "test" && notice.context === undefined
    ? {
        title: "Doriterm",
        body: locale === "zh-CN" ? "此电脑上的通知功能正常。" : "Notifications on this computer work.",
      }
    : textOf(notice.kind, notice.context);
