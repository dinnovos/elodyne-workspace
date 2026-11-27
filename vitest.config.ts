import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Interface tests (`npm test`). Separate from vite.config.ts, which is the app's own.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
    // A fixed zone without daylight saving, so dates and days come out the same on every machine.
    env: { TZ: "America/Bogota" },
  },
});
