import { defineConfig } from "vitest/config";

// The canvas leg only: no vite app plugins.
export default defineConfig({ test: { include: ["test/canvas.test.ts"] } });
