/**
 * The window manager's objects held on the runner (#3989): USER and GDI objects per process, read with
 * GetGuiResources. They come out of the session's desktop heap; when it runs out, no new process starts there
 * (0xC0000142), and a launch that comes close to it can leave a restored terminal empty. Windows only.
 */
import { execFileSync } from "node:child_process";

const SCRIPT = `
Add-Type -Namespace W -Name Gui -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr h, uint flags);'
$rows = foreach ($p in Get-Process) {
  try { $h = $p.Handle } catch { continue }
  if ($h -eq $null) { continue }
  [pscustomobject]@{ name = $p.ProcessName; user = [W.Gui]::GetGuiResources($h, 1); gdi = [W.Gui]::GetGuiResources($h, 0) }
}
$rows | ConvertTo-Json -Compress`;

interface Row {
  readonly name: string;
  readonly user: number;
  readonly gdi: number;
}

export interface GuiObjects {
  readonly user: number;
  readonly gdi: number;
  readonly byImage: Readonly<Record<string, number>>;
}

export function guiObjects(top = 8): GuiObjects | string {
  if (process.platform !== "win32") return "not Windows";
  try {
    const rows = JSON.parse(
      execFileSync("powershell.exe", ["-NoProfile", "-Command", SCRIPT], { maxBuffer: 16 * 1024 * 1024 }).toString(),
    ) as Row[];
    const byImage = new Map<string, number>();
    for (const row of rows) byImage.set(row.name, (byImage.get(row.name) ?? 0) + row.user);
    return {
      user: rows.reduce((sum, row) => sum + row.user, 0),
      gdi: rows.reduce((sum, row) => sum + row.gdi, 0),
      byImage: Object.fromEntries([...byImage].toSorted((a, b) => b[1] - a[1]).slice(0, top)),
    };
  } catch (error) {
    return String(error).slice(0, 300);
  }
}
