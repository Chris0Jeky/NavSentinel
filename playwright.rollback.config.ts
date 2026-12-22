import { defineConfig } from "@playwright/test";
import "./scripts/accept-consent.mjs"; // answer the consent question in test browsers (#455)

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  testIgnore: "**/state-authority-sink.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: "list",
  projects: [
    {
      name: "rollback",
      grep: /@rollback/
    }
  ]
});
