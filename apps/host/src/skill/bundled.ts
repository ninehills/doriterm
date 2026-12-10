import { HOST_VERSION } from "../host-types.ts";
import type { SkillBundle } from "./agent-skill.ts";
import { readSkillSource } from "./bundle-macro.ts" with { type: "macro" };
import { stampSkill } from "./skill-version.ts";

const bundle = (name: string, files: ReturnType<typeof readSkillSource>): SkillBundle => ({
  name,
  version: HOST_VERSION,
  files: stampSkill(files, HOST_VERSION),
});

/** The `doriterm` skill this host build carries, stamped with the host's version. */
export const BUNDLED_SKILL: SkillBundle = bundle("doriterm", readSkillSource("doriterm"));

/** The skills this host build carries (`doriterm`). */
export const BUNDLED_SKILLS: readonly SkillBundle[] = [BUNDLED_SKILL];
