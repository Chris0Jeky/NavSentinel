import { defineConfig } from "@playwright/test";
import "./scripts/accept-consent.mjs"; // answer the consent question in test browsers (#455)

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/corpus*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  projects: [
    {
      name: "corpus",
      grep: /@corpus/
    }
  ]
});
