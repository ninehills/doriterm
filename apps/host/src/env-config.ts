import { DEFAULT_RELAY_URL, pairingWebOrigin } from "@doriface/crypto";
import { DEFAULT_PUSH_SERVICES } from "./push/deliver.ts";

type Env = Readonly<Record<string, string | undefined>>;

export function relayUrlFromEnv(env: Env): string {
  const given = env["DORIFACE_RELAY_URL"]?.trim();
  return given === undefined || given === "" ? DEFAULT_RELAY_URL : given;
}

export function webOriginFromEnv(env: Env): string | undefined {
  const given = env["DORIFACE_WEB_ORIGIN"]?.trim();
  if (given === undefined || given === "") return undefined;
  return pairingWebOrigin(given);
}

/** Parses comma-separated hostnames (or origins) from `DORIFACE_PUSH_SERVICES`; defaults to `DEFAULT_PUSH_SERVICES`. */
export function pushServicesFromEnv(env: Env): readonly string[] {
  const given = env["DORIFACE_PUSH_SERVICES"]?.trim();
  if (given === undefined || given === "") return DEFAULT_PUSH_SERVICES;
  const hosts = given
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
    .map((item) => (URL.canParse(item) ? new URL(item).hostname : item).toLowerCase());
  return hosts.length === 0 ? DEFAULT_PUSH_SERVICES : hosts;
}
