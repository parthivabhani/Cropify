// Vite configuration for Cropify (TanStack Start + React + Tailwind v4).
import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { nitro } from "nitro/vite";

export default defineConfig(({ command, mode }) => {
  // Server-only secrets (GROQ_API_KEY, SARVAM_API_KEY) come from .env.local in development
  // and from the host's environment settings in production. They are never sent to the browser.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ""))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return {
    server: { port: 5173 },
    resolve: {
      dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/query-core"],
    },
    plugins: [
      tailwindcss(),
      tsConfigPaths({ projects: ["./tsconfig.json"] }),
      // src/server.ts wraps TanStack Start's server entry with an SSR error page.
      tanstackStart({ server: { entry: "server" } }),
      // Production server output. Defaults to Vercel's Build Output API (.vercel/output);
      // set NITRO_PRESET (e.g. "node-server") to target another host.
      ...(command === "build" ? [nitro({ preset: process.env["NITRO_PRESET"] ?? "vercel" })] : []),
      viteReact(),
    ],
  };
});
