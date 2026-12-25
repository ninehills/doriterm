import { describe, expect, test } from "bun:test";
import { openLocalPath, type OpenPathDeps, type PathFacts } from "../src/main/open-path.ts";
import { documentExtensions } from "../src/main/open-path-types.ts";

const FILE: PathFacts = { file: true, directory: false, executable: false };
const PLATFORMS = ["win32", "darwin", "linux"] as const satisfies readonly NodeJS.Platform[];

interface Rig {
  readonly platform?: NodeJS.Platform;
  /** Where each clicked path really points; a path not listed resolves to itself. */
  readonly links?: Readonly<Record<string, string>>;
  readonly mimeType?: string | null;
}

async function open(path: string, { platform = "darwin", links = {}, mimeType = null }: Rig = {}) {
  const opened: string[] = [];
  const revealed: string[] = [];
  const mimeAsked: string[] = [];
  const deps: OpenPathDeps = {
    platform,
    stat: async () => FILE,
    resolve: async (clicked) => links[clicked] ?? clicked,
    mimeType: async (target) => {
      mimeAsked.push(target);
      return mimeType;
    },
    openPath: async (handed) => {
      opened.push(handed);
      return "";
    },
    showItemInFolder: (shown) => void revealed.push(shown),
  };
  const answer = await openLocalPath(path, "open", deps);
  return { answer, opened, revealed, mimeAsked };
}

/** Dependencies that open `.pdf` files unless a test replaces a part with a missing or failing one. */
function failing(overrides: Partial<OpenPathDeps>) {
  const opened: string[] = [];
  const revealed: string[] = [];
  const deps: OpenPathDeps = {
    platform: "darwin",
    stat: async () => FILE,
    resolve: async (path) => path,
    mimeType: async () => null,
    openPath: async (path) => {
      opened.push(path);
      return "";
    },
    showItemInFolder: (path) => void revealed.push(path),
    ...overrides,
  };
  return { deps, opened, revealed };
}

/** Launchers, shortcuts, installers, disk images and macro-enabled documents: never handed to the OS on any platform. */
const KNOWN_LAUNCHERS = [
  [".app", ".command", ".sh", ".bash", ".zsh", ".fish", ".csh", ".ksh", ".tool", ".terminal", ".workflow", ".scpt"],
  [".applescript", ".action", ".bat", ".cmd", ".com", ".exe", ".msi", ".msix", ".appx", ".ps1", ".psm1", ".vbs"],
  [".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta", ".scr", ".cpl", ".lnk", ".jar", ".pkg", ".mpkg", ".dmg", ".deb"],
  [".rpm", ".appimage", ".desktop", ".run", ".bin", ".py", ".pl", ".rb"],
  [".url", ".website", ".pif", ".scf", ".msc", ".chm", ".reg", ".inf", ".ins", ".isp", ".appref-ms", ".application"],
  [".xbap", ".vsto", ".settingcontent-ms", ".library-ms", ".search-ms", ".searchconnector-ms", ".wsc", ".sct"],
  [".diagcab", ".gadget", ".msp", ".mst", ".rdp", ".ica", ".theme", ".themepack", ".deskthemepack", ".ahk", ".au3"],
  [".pyw", ".pyz"],
  [".docm", ".dotm", ".xlsm", ".xltm", ".xlsb", ".xlam", ".xll", ".pptm", ".potm", ".ppsm", ".ppam", ".sldm"],
  [".accdb", ".mdb"],
  [".fileloc", ".inetloc", ".webloc", ".mailloc", ".afploc", ".ftploc", ".mobileconfig", ".shortcut"],
  [".jnlp", ".flatpakref", ".flatpakrepo", ".snap", ".kdelnk", ".iso", ".img", ".vhd", ".vhdx"],
].flat();

describe("Open in default app hands the OS only document types (#3411)", () => {
  test("shortcut, launcher and add-in types are shown in their folder on every platform", async () => {
    const types = [".pif", ".url", ".settingcontent-ms", ".application", ".appref-ms", ".msc", ".chm", ".wsc", ".sct"];
    const more = [".pyw", ".reg", ".diagcab", ".xll", ".fileloc", ".inetloc", ".jnlp", ".FILELOC", ".unknown-type"];
    for (const platform of PLATFORMS) {
      for (const ext of [...types, ...more]) {
        // oxlint-disable-next-line no-await-in-loop -- one recorded opener per case
        const { answer, opened, revealed } = await open(`/repo/file${ext}`, { platform });
        expect({ ext, platform, answer, opened }).toEqual({ ext, platform, answer: { revealed: true }, opened: [] });
        expect(revealed).toEqual([`/repo/file${ext}`]);
      }
    }
  });

  test("no launcher type is ever on a platform's document list", () => {
    for (const platform of PLATFORMS) {
      const documents = documentExtensions(platform);
      expect(KNOWN_LAUNCHERS.filter((ext) => documents.has(ext))).toEqual([]);
    }
  });

  test("a link is judged by the file it points at, and the clicked path is the one revealed", async () => {
    const { answer, opened, revealed } = await open("/r/notes.pdf", { links: { "/r/notes.pdf": "/r/build.command" } });
    expect(answer).toEqual({ revealed: true });
    expect([opened, revealed]).toEqual([[], ["/r/notes.pdf"]]);
  });

  test("a link to a document opens, handing the OS the clicked path", async () => {
    const { answer, opened } = await open("/r/latest.pdf", { links: { "/r/latest.pdf": "/r/reports/2026.pdf" } });
    expect(answer).toEqual({ opened: true });
    expect(opened).toEqual(["/r/latest.pdf"]);
  });

  test("on Linux an extensionless file opens only when its content is text", async () => {
    expect((await open("/r/Makefile", { platform: "linux", mimeType: "text/x-makefile" })).answer).toEqual({
      opened: true,
    });
    for (const mimeType of ["application/x-desktop", "application/vnd.appimage", null]) {
      // oxlint-disable-next-line no-await-in-loop -- one recorded opener per case
      const { answer, opened } = await open("/r/launcher", { platform: "linux", mimeType });
      expect({ mimeType, answer, opened }).toEqual({ mimeType, answer: { revealed: true }, opened: [] });
    }
  });

  test("the content type is asked only for an extensionless file on Linux", async () => {
    expect((await open("/r/notes.txt", { platform: "linux" })).mimeAsked).toEqual([]);
    expect((await open("/r/LICENSE", { platform: "darwin" })).mimeAsked).toEqual([]);
    expect((await open("/r/LICENSE", { platform: "win32" })).mimeAsked).toEqual([]);
    expect((await open("/r/LICENSE", { platform: "linux", mimeType: "text/plain" })).mimeAsked).toEqual(["/r/LICENSE"]);
  });

  test("an extensionless file without an execute bit opens on macOS and Windows, as before", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one recorded opener per case
      expect((await open("/r/README", { platform })).answer).toEqual({ opened: true });
    }
  });

  test("an interpreted-language source opens in an editor on macOS and Linux and is shown in its folder on Windows", async () => {
    expect((await open("/r/index.php", { platform: "win32" })).answer).toEqual({ revealed: true });
    expect((await open("/r/index.php", { platform: "darwin" })).answer).toEqual({ opened: true });
    expect((await open("/r/index.php", { platform: "linux" })).answer).toEqual({ opened: true });
  });

  test("a path whose target cannot be resolved is missing, and nothing is opened or shown", async () => {
    const { deps, opened, revealed } = failing({ resolve: async () => null });
    expect(await openLocalPath("/r/notes.pdf", "open", deps)).toEqual({ refused: "missing" });
    expect([opened, revealed]).toEqual([[], []]);
  });

  test("a link whose target is gone by the time it is read is missing, and nothing is opened", async () => {
    const { deps, opened } = failing({
      resolve: async () => "/r/gone.pdf",
      stat: async (path) => (path === "/r/latest.pdf" ? FILE : null),
    });
    expect(await openLocalPath("/r/latest.pdf", "open", deps)).toEqual({ refused: "missing" });
    expect(opened).toEqual([]);
  });

  test("a platform this app does not name gets the strict document list", async () => {
    for (const platform of ["freebsd", "openbsd", "aix", "sunos"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one recorded opener per case
      const { answer, opened } = await open("/r/index.php", { platform });
      expect({ platform, answer, opened }).toEqual({ platform, answer: { revealed: true }, opened: [] });
    }
  });

  test("a link lookup that fails opens nothing", async () => {
    const { deps, opened, revealed } = failing({ resolve: () => Promise.reject(new Error("EACCES")) });
    await expect(openLocalPath("/r/notes.pdf", "open", deps)).rejects.toThrow("EACCES");
    expect([opened, revealed]).toEqual([[], []]);
  });

  test("a content-type query that fails opens nothing on Linux", async () => {
    const { deps, opened } = failing({ platform: "linux", mimeType: () => Promise.reject(new Error("xdg-mime")) });
    await expect(openLocalPath("/r/launcher", "open", deps)).rejects.toThrow("xdg-mime");
    expect(opened).toEqual([]);
  });

  test("one document of every kind opens on every platform, path as is", async () => {
    const kinds = ["notes.txt", "main.ts", "report.PDF", "photo.jpg", "clip.mp4", "bundle.zip", "font.woff2"];
    for (const platform of PLATFORMS) {
      for (const name of kinds) {
        // oxlint-disable-next-line no-await-in-loop -- one recorded opener per case
        const { answer, opened } = await open(`/repo/${name}`, { platform });
        expect({ platform, name, answer, opened }).toEqual({
          platform,
          name,
          answer: { opened: true },
          opened: [`/repo/${name}`],
        });
      }
    }
  });
});
