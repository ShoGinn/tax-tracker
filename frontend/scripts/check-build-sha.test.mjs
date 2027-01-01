import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

describe("deploy build SHA check", () => {
  const cwd = mkdtempSync(join(tmpdir(), "tax-tracker-deploy-"));
  const check = fileURLToPath(new URL("check-build-sha.mjs", import.meta.url));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  let checkoutSha;

  before(() => {
    git("init", "--quiet", "--template=");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "--quiet",
      "--allow-empty",
      "--no-gpg-sign",
      "-m",
      "Create test checkout",
    );
    checkoutSha = git("rev-parse", "HEAD").trim();
  });

  after(() => rmSync(cwd, { recursive: true, force: true }));

  for (const { kind, sha, accepted } of [
    { kind: "matching", sha: () => checkoutSha, accepted: true },
    { kind: "missing", sha: () => undefined, accepted: false },
    { kind: "different", sha: () => "f".repeat(checkoutSha.length), accepted: false },
    { kind: "abbreviated", sha: () => checkoutSha.slice(0, 7), accepted: false },
  ]) {
    it(`checks a ${kind} SHA before deploying`, () => {
      const result = spawnSync(process.execPath, [check], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, VITE_BUILD_SHA: sha() },
      });

      assert.equal(result.status, accepted ? 0 : 1);
      if (!accepted) assert.match(result.stderr, /VITE_BUILD_SHA/);
    });
  }
});
