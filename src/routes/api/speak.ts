import { createFileRoute } from "@tanstack/react-router";
import { copilotConfig, isLang, json, rateLimited, speakWithSarvam } from "@/lib/copilot-server";

export const Route = createFileRoute("/api/speak")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!copilotConfig().tts) return json({ error: "not-configured" }, 503);
        if (rateLimited(request, "tts", 20)) return json({ error: "rate-limited" }, 429);
        let body: { text?: unknown; lang?: unknown };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json({ error: "bad-request" }, 400);
        }
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || !isLang(body.lang)) return json({ error: "bad-request" }, 400);
        try {
          return json({ audio: await speakWithSarvam(text, body.lang), format: "mp3" });
        } catch (err) {
          console.error("copilot speech failed:", err instanceof Error ? err.message : err);
          return json({ error: "provider-error" }, 502);
        }
      },
    },
  },
});
