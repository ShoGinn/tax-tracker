import { spawnSync } from "node:child_process";

const checkout = spawnSync("git", ["rev-parse", "--verify", "HEAD"], { encoding: "utf8" });
if (checkout.status !== 0 || process.env.VITE_BUILD_SHA !== checkout.stdout.trim()) {
  console.error("Deploy requires a Git checkout and VITE_BUILD_SHA matching its full commit SHA.");
  process.exitCode = 1;
}
