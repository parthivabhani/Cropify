import { createFileRoute } from "@tanstack/react-router";
import {
  askGroq,
  copilotConfig,
  extractRuleWithGroq,
  isLang,
  json,
  rateLimited,
  type CopilotTurn,
} from "@/lib/copilot-server";

// GET reports which providers are configured; POST answers one question.
export const Route = createFileRoute("/api/copilot")({
  server: {
    handlers: {
      GET: () => json(copilotConfig()),
      POST: async ({ request }) => {
        if (!copilotConfig().chat) return json({ error: "not-configured" }, 503);
        if (rateLimited(request, "chat", 20)) return json({ error: "rate-limited" }, 429);
        let body: {
          lang?: unknown;
          question?: unknown;
          history?: unknown;
          task?: unknown;
          statement?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json({ error: "bad-request" }, 400);
        }
        if (body.task === "extract-rule") {
          const statement =
            typeof body.statement === "string" ? body.statement.trim().slice(0, 600) : "";
          if (!statement) return json({ error: "bad-request" }, 400);
          try {
            return json(await extractRuleWithGroq(statement));
          } catch (err) {
            console.error(
              "copilot rule extraction failed:",
              err instanceof Error ? err.message : err,
            );
            return json({ error: "provider-error" }, 502);
          }
        }
        const question =
          typeof body.question === "string" ? body.question.trim().slice(0, 600) : "";
        if (!question || !isLang(body.lang)) return json({ error: "bad-request" }, 400);
        const history: CopilotTurn[] = Array.isArray(body.history)
          ? body.history
              .filter(
                (t): t is CopilotTurn =>
                  !!t &&
                  typeof t === "object" &&
                  ((t as CopilotTurn).role === "user" || (t as CopilotTurn).role === "assistant") &&
                  typeof (t as CopilotTurn).content === "string",
              )
              .slice(-8)
              .map((t) => ({ role: t.role, content: t.content.slice(0, 1200) }))
          : [];
        try {
          return json(await askGroq(body.lang, history, question));
        } catch (err) {
          console.error("copilot chat failed:", err instanceof Error ? err.message : err);
          return json({ error: "provider-error" }, 502);
        }
      },
    },
  },
});
