import { createFileRoute } from "@tanstack/react-router";
import { copilotConfig, isLang, json, rateLimited, transcribeWithGroq } from "@/lib/copilot-server";

const MAX_BYTES = 6 * 1024 * 1024; // about two minutes of speech

export const Route = createFileRoute("/api/transcribe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!copilotConfig().stt) return json({ error: "not-configured" }, 503);
        if (rateLimited(request, "stt", 15)) return json({ error: "rate-limited" }, 429);
        let form: FormData;
        try {
          form = await request.formData();
        } catch {
          return json({ error: "bad-request" }, 400);
        }
        const audio = form.get("audio");
        const lang = form.get("lang");
        if (!(audio instanceof Blob) || !isLang(lang)) return json({ error: "bad-request" }, 400);
        if (audio.size === 0 || audio.size > MAX_BYTES) return json({ error: "bad-size" }, 413);
        try {
          return json({ text: await transcribeWithGroq(audio, lang) });
        } catch (err) {
          console.error("copilot transcription failed:", err instanceof Error ? err.message : err);
          return json({ error: "provider-error" }, 502);
        }
      },
    },
  },
});
