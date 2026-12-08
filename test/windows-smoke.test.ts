/**
 * Windows-only smoke checks for the bundle. They run in the Windows release job,
 * where the compiled sidecar exists; on Linux they are skipped.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listVolumes } from "#lib/device/volumes.ts";
import { realSpawn } from "#lib/util/spawn.ts";

const windowsOnly = test.skipIf(process.platform !== "win32");

describe("Windows install smoke", () => {
  windowsOnly("the compiled engine greets and exits", async () => {
    const proc = Bun.spawn(["dist/portage.exe", "serve"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const first = await proc.stdout.getReader().read();
      const line = new TextDecoder().decode(first.value ?? new Uint8Array());
      expect(line).toContain("ready");
      proc.stdin.write('{"v":1,"id":"1","type":"shutdown","args":{}}\n');
      expect(await proc.exited).toBe(0);
    } finally {
      proc.kill();
    }
  });

  // A Windows directory fsync fails with EPERM. The transfer must refuse rather
  // than claim a copy is durable, so that refusal is the gate being tested here.
  windowsOnly("directory fsync is refused, never silently skipped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-fsync-"));
    const handle = await open(dir, "r");
    try {
      let failure: unknown;
      try {
        await handle.sync();
      } catch (err) {
        failure = err;
      }
      expect(failure).toBeInstanceOf(Error);
    } finally {
      await handle.close();
    }
  });

  windowsOnly(
    "the live drive is listed by the volume probe",
    async () => {
      const volumes = await listVolumes(realSpawn, {
        platform: "win32",
        isPortageDrive: async () => false,
      });
      expect(volumes.some((v) => v.mountPoint.toLowerCase() === "c:\\")).toBe(true);
    },
    // A cold PowerShell start on a fresh runner outlasts bun's 5 s default.
    30_000,
  );
});
