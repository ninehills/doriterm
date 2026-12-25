/**
 * The Electron fuse wire every packaged build must carry, read back from the binary by check-fuses.ts. Keys are
 * electron-builder's `electronFuses` names; a fuse left out here keeps Electron's default and is not checked.
 * EnableNodeOptionsEnvironmentVariable stays at its default: with it off, Electron also drops NODE_EXTRA_CA_CERTS from
 * the environment the local host and its terminals inherit (e2e/fused-env.e2e.ts).
 */
export const RELEASE_FUSES = {
  runAsNode: false,
  enableNodeCliInspectArguments: false,
  onlyLoadAppFromAsar: true,
  enableEmbeddedAsarIntegrityValidation: true,
  grantFileProtocolExtraPrivileges: false,
} as const;

/** The e2e flavour differs in exactly one fuse: Playwright's electron.launch attaches through the Node inspector. */
export const E2E_FUSES = { ...RELEASE_FUSES, enableNodeCliInspectArguments: true } as const;

export type FuseProfile = "release" | "e2e";

export const FUSE_PROFILES: Readonly<Record<FuseProfile, Readonly<Partial<Record<string, boolean>>>>> = {
  release: RELEASE_FUSES,
  e2e: E2E_FUSES,
};
