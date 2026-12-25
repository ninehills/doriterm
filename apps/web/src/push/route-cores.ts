import type { HcConnection } from "@doriface/client";
import { migrateMuted, muteKey, type PushPrefs, type RouteCores, routeCores } from "@doriface/protocol";

/**
 * The permanent core ids behind the names the connected core gives its machines (#2567): its own from its hello, each
 * added machine's from `machine.list`. A list that cannot be read leaves only the connected core's own id known.
 */
export async function readRouteCores(connection: Pick<HcConnection, "hello" | "call">): Promise<RouteCores> {
  const self = connection.hello.core.id;
  try {
    return routeCores(self, (await connection.call("machine.list")).machines);
  } catch (error) {
    console.warn(`notifications: cannot read machine.list, so only this host's own mutes apply: ${String(error)}`);
    return routeCores(self, []);
  }
}

/**
 * `prefs` with mutes kept before #2567 rewritten by the connected core's ids, as that core meant them; as they are when
 * none is left or no connection is open.
 */
export async function migratedPrefs(
  prefs: PushPrefs,
  connection: Pick<HcConnection, "hello" | "call"> | undefined,
): Promise<PushPrefs> {
  if (connection === undefined || prefs.muted.every((key) => key.startsWith(muteKey("")))) return prefs;
  return { ...prefs, muted: migrateMuted(prefs.muted, await readRouteCores(connection)) };
}
