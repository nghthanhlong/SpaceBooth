import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("independent ownership architecture flag", () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "commitTracking=%s and ownership=%s select exactly one buffer pipeline", async (commit, legacy) => {
      vi.resetModules();
      vi.stubGlobal("window", { location: { search: "?commitTracking=" + commit + "&ownership=" + legacy + "&metrics=true" } });
      const config = await import("./camera");
      expect(config.commitTracking).toBe(commit);
      expect(config.stableOwnership).toBe(legacy);
      expect(config.legacyOwnershipStability).toBe(!commit && legacy);
      expect(config.ownershipMetrics.mode).toBe(commit ? "commit" : "legacy");
      expect(config.ownershipMetrics.legacyStability).toBe(!commit && legacy);
    });
});
