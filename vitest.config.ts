import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname) },
  },
  test: {
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "app/**/*.test.ts",
      "app/**/*.test.tsx",
      "scripts/**/*.test.ts",
      "deployment/**/*.test.ts",
    ],
    environment: "node",
    globals: true,
    globalSetup: ["./src/test/mongo/global-setup.ts"],
    setupFiles: ["./src/test-setup.ts"],
  },
});
