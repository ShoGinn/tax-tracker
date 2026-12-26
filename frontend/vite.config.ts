import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig(async ({ mode }) => {
  let base = "/";
  if (mode === "cloudflare") {
    const { unstable_readConfig } = await import("wrangler");
    const config = unstable_readConfig({
      config: fileURLToPath(new URL("./wrangler.jsonc", import.meta.url)),
      env: "production",
    });
    const mount = config.assets?.base_path ?? "/";
    base = mount.endsWith("/") ? mount : `${mount}/`;
  }

  return {
    base,
    plugins: [react()],
    test: {
      environment: "jsdom",
      setupFiles: "./src/setupTests.ts",
      include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    },
  };
});
