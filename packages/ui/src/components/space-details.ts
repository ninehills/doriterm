import { t } from "../i18n.ts";

/** The avatar hues, in the order a new space takes the least used one. */
export const AVATAR_COLORS = ["teal", "orange", "blue", "violet", "green", "pink"] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

/** A space's git state, given only when it is unusual (another branch, detached, ahead or behind, uncommitted). */
export interface SpaceGit {
  /** Absent when HEAD is detached. */
  readonly branch?: string;
  readonly detached: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly dirty: boolean;
}

/** The branch, or "detached": the part that shrinks to an ellipsis. */
export function gitHead(git: SpaceGit): string {
  return git.detached || git.branch === undefined ? t("detached") : git.branch;
}

/** The star for uncommitted changes, then ahead and behind: these always show whole. */
export function gitCounts(git: SpaceGit): string {
  return `${git.dirty ? "*" : ""}${git.ahead > 0 ? ` \u2191${git.ahead}` : ""}${git.behind > 0 ? ` \u2193${git.behind}` : ""}`;
}

/** `feat/x* \u21912 \u21931`: the branch (or "detached"), a star for uncommitted changes, then ahead and behind. */
export function gitText(git: SpaceGit): string {
  return gitHead(git) + gitCounts(git);
}

/** The same in words, for the tooltip and the accessible name. */
export function gitWords(git: SpaceGit): string {
  return [
    git.detached || git.branch === undefined ? t("Detached HEAD") : t("On {branch}", { branch: git.branch }),
    git.ahead > 0
      ? git.ahead === 1
        ? t("1 commit ahead")
        : t("{count} commits ahead", { count: git.ahead })
      : undefined,
    git.behind > 0
      ? git.behind === 1
        ? t("1 commit behind")
        : t("{count} commits behind", { count: git.behind })
      : undefined,
    git.dirty ? t("uncommitted changes") : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
}
