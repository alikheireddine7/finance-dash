import { defineConfig } from "@playwright/test";
const baseURL = `http://127.0.0.1:${process.env.STATEMENTS_FIXTURE_PORT ?? 5179}`;
export default defineConfig({
  testDir: "./tests/statements",
  ...(process.env.STATEMENTS_FIXTURE_PROFILE === "demo" ? { testMatch: "**/demo.spec.ts" } : { testIgnore: "**/demo.spec.ts" }),
  timeout: 45000,
  workers: 1,
  use: {
    baseURL,
    headless: true,
    trace: "retain-on-failure",
  },
  outputDir: "output/playwright/results",
  reporter: [
    ["list"],
    ["html", { outputFolder: "output/playwright/report", open: "never" }],
  ],
  webServer: {
    command: "npx tsx scripts/statement-fixture-server.ts",
    url: `${baseURL}/statements`,
    reuseExistingServer: true,
    timeout: 60000,
  },
});
