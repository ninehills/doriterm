/**
 * Machine mutes (#2567). A device mutes a machine by its core's permanent id, so the mute holds whichever host the page
 * and the notices go through. A notice names its machine as the core that carries it does (no machine for that core's
 * own terminals, else the name that core gives it), so both the web trigger and a host's push service resolve it
 * through that core's ids before they compare.
 */

/** A core the traffic goes through: its own permanent id, and the permanent id of each machine it added, by its name. */
export interface RouteCores {
  readonly self: string;
  readonly byName: ReadonlyMap<string, string>;
}

/** `self` is the core's hello id; `machines` its `machine.list` (each machine's name there and permanent id). */
export const routeCores = (
  self: string,
  machines: readonly { readonly name: string; readonly id: string }[],
): RouteCores => ({ self, byName: new Map(machines.map((machine) => [machine.name, machine.id])) });

/** What a muted machine is kept as in `PushPrefs.muted`: its core's permanent id, the same through every host. */
export const muteKey = (core: string): string => `core:${core}`;

/** The permanent id of the core a notice's machine runs on; undefined for a name `cores` does not list. */
export const coreOfMachine = (machine: string | undefined, cores: RouteCores): string | undefined =>
  machine === undefined ? cores.self : cores.byName.get(machine);

const LEGACY_LOCAL = "local";
const LEGACY_MACHINE = "machine:";

/**
 * The mutes with those kept before #2567 (`local`, `machine:<name>`) rewritten as `muteKey`s. Those were named as the
 * core that holds them names its machines, and `cores` is that core, so each keeps the machine it meant there. One
 * naming a machine `cores` does not list stays as it is and matches no machine.
 */
export function migrateMuted(muted: readonly string[], cores: RouteCores): readonly string[] {
  const keys = muted.map((key) => {
    if (key === LEGACY_LOCAL) return muteKey(cores.self);
    if (!key.startsWith(LEGACY_MACHINE)) return key;
    const core = cores.byName.get(key.slice(LEGACY_MACHINE.length));
    return core === undefined ? key : muteKey(core);
  });
  return [...new Set(keys)];
}

/** Whether `muted` silences notices from `machine`, named as the core `cores` describe names it. */
export function machineMuted(muted: readonly string[], machine: string | undefined, cores: RouteCores): boolean {
  const core = coreOfMachine(machine, cores);
  return core !== undefined && migrateMuted(muted, cores).includes(muteKey(core));
}
