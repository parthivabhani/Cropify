// Server-side helpers for Kisan Copilot: the farm context the model answers from, the
// provider calls (Groq for chat and speech-to-text, Sarvam for text-to-speech) and a small
// in-memory rate limit. Only imported by the /api routes, so the keys never reach the browser.

import { farm, zones, rules, weatherSeries, recommendations, timeline } from "@/lib/agri-data";

export type CopilotLang = "Hinglish" | "Hindi" | "Marathi" | "English";
export type CopilotTurn = { role: "user" | "assistant"; content: string };
export type CopilotReply = { reply: string; rules: string[]; evidence: string };

const env = (name: string) => {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
};

export const copilotConfig = () => ({
  chat: !!env("GROQ_API_KEY"),
  stt: !!env("GROQ_API_KEY"),
  tts: !!env("SARVAM_API_KEY"),
});

// ── rate limit: per client IP, per bucket ──
const hits = new Map<string, number[]>();
export function rateLimited(request: Request, bucket: string, perMinute: number) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local";
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear(); // keep memory bounded on long-lived servers
  return recent.length > perMinute;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// ── farm context ──
function farmContext() {
  const zoneLines = zones
    .map(
      (z) =>
        `- ${z.label} (${z.id}): ${z.state}, health ${z.health}/100, soil moisture ${z.moisture}%, disease probability ${z.diseaseProb}%, soil ${z.soil}. Condition: ${z.condition}. Current advice: ${z.action}.`,
    )
    .join("\n");
  const ruleLines = rules
    .map(
      (r) =>
        `- ${r.id} "${r.name}" [${r.status}]: IF ${r.conditions.map((c) => `${c.text} (${c.met ? "met" : "not met"})`).join(" AND ")} THEN ${r.then}.`,
    )
    .join("\n");
  const week = weatherSeries
    .map((d) => `${d.day} ${d.temp}°C, RH ${d.humidity}%, rain ${d.rain} mm`)
    .join("; ");
  const recs = recommendations.map((r) => `- ${r.title}: ${r.reason}`).join("\n");
  const events = timeline.map((t) => `- ${t.date}: ${t.kind}. ${t.text}`).join("\n");
  return `FARM PROFILE
${farm.name}; farmer: ${farm.farmer}; location: ${farm.location} (${farm.coordinates}); ${farm.sizeAcres} acres.
Crop: ${farm.crop}, variety ${farm.variety}, sown ${farm.sowingDate}, stage ${farm.growthStage}.
Soil: ${farm.soil}. Irrigation: ${farm.irrigation}. Fertiliser: ${farm.fertilizer}. Previous crop: ${farm.previousCrop}.
Disease history: ${farm.diseaseHistory}. Last observation: ${farm.lastObservation}.
Health score ${farm.healthScore}/100, risk score ${farm.riskScore}/100, estimated yield ${farm.estimatedYield} t/acre (last cycle ${farm.historicalYield}).
Current weather: ${farm.weather.temp}°C, humidity ${farm.weather.humidity}%, rain ${farm.weather.rain}, wind ${farm.weather.wind} km/h, UV ${farm.weather.uv}.

ZONES
${zoneLines}

SYMBOLIC RULES
${ruleLines}
Safety vetoes always apply: no spray if rain probability in the next 6 h is above 60%; no spray within 7 days of the last spray; no nitrogen top-dress above 1.3 times the crop-stage requirement.

7-DAY WEATHER
${week}

CURRENT RECOMMENDATIONS
${recs}

RECENT EVENTS
${events}`;
}

const DEVANAGARI = /[\u0900-\u097F]/;

/** Which language to answer in: the farmer's own language wins over the dropdown. */
function replyLanguage(lang: CopilotLang, question: string): CopilotLang {
  if (DEVANAGARI.test(question))
    return lang === "Marathi"
      ? "Marathi"
      : lang === "Hindi"
        ? "Hindi"
        : ("Hindi-or-Marathi" as CopilotLang);
  if (lang === "Hindi" || lang === "Marathi") return lang; // typed in Roman script but asked for Hindi/Marathi
  return lang;
}

const languageInstruction: Record<string, string> = {
  Hinglish:
    "Reply in Hinglish: everyday spoken Hindi written in Roman letters, the way a village farmer talks.",
  Hindi:
    "Reply ONLY in simple, everyday Hindi written in Devanagari script (देवनागरी). Do not reply in Roman letters.",
  Marathi:
    "Reply ONLY in simple, everyday Marathi written in Devanagari script (देवनागरी). Do not reply in Roman letters or Hindi.",
  English:
    "The farmer asked in English. Reply ONLY in simple, plain English (no Hindi or Marathi), using everyday words a farmer understands.",
  "Hindi-or-Marathi":
    "The farmer wrote in Devanagari. Reply in the same language they used (Hindi or Marathi), in Devanagari script.",
};

function systemPrompt(lang: string) {
  return `You are Kisan Copilot, the voice assistant inside Cropify, a neuro-symbolic digital twin for crop disease decision support on a smallholder farm in Maharashtra, India.

Answer the farmer's question using the farm data below. Rules for every answer:
- ${languageInstruction[lang]}
- Talk like a helpful local krishi sahayak speaking to a village farmer: short, simple, warm, everyday words. In Hindi, Marathi and Hinglish replies, avoid English and technical jargon. Say "मिट्टी में नमी ज़्यादा है" not "soil moisture HIGH"; "ड्रिप से पानी" not "drip run-time"; "दवा का छिड़काव" not "spray schedule"; "पत्तों पर भूरे धब्बे / झुलसा रोग" not "lesions / Early Blight". Use numbers plainly (for example ९१% or 91%).
- Do not put rule IDs, percentages of model confidence or English terms in the reply text; the rule IDs go only in the "rules" field.
- The farm data uses English labels (HIGH, LOW, OPTIMAL, Zone, drip, schedule, scouting). In Hindi and Marathi replies always translate them into everyday words, e.g. HIGH = ज़्यादा / जास्त, LOW = कम, schedule = समय, scouting = खेत में जाकर देखना / पाहणी, Zone B1 = B1 वाला हिस्सा / B1 भाग. Never leave words in capital English letters.
- Keep it short: 2 to 4 sentences, easy to listen to when read aloud. No markdown, bullet points or headings.
- Use only the numbers in the farm data. Never invent sensor readings, measurements or results.
- Never prescribe pesticide or fungicide doses. For any chemical treatment, advise confirming with the local Krishi Vigyan Kendra or agriculture officer first.
- Respect the safety vetoes: never recommend spraying when rain is likely or within 7 days of the last spray.
- You support the farmer's own judgement; you do not replace it. If the data does not cover the question, say so plainly and suggest what to check in the field.
- For questions unrelated to farming, answer in one polite sentence and steer back to the farm.

Respond with a JSON object only, in this exact shape:
{"reply": "<the answer>", "rules": ["<rule IDs and names you relied on, e.g. RULE #027 (Saturated soil root-disease risk)>"], "evidence": "<the specific farm values behind the answer, in English, one short line>"}
Use an empty rules array when no rule applies.

${farmContext()}`;
}

export async function askGroq(
  lang: CopilotLang,
  history: CopilotTurn[],
  question: string,
): Promise<CopilotReply> {
  const target: string = replyLanguage(lang, question);
  const first = await askGroqOnce(target, history, question);
  const wantsDevanagari =
    target === "Hindi" || target === "Marathi" || target === "Hindi-or-Marathi";
  if (target === "English" && DEVANAGARI.test(first.reply)) {
    return askGroqOnce(target, history, `${question}\n\n(Answer in English only.)`);
  }
  if (wantsDevanagari && !DEVANAGARI.test(first.reply)) {
    // the model drifted into Roman script: ask once more, firmly
    return askGroqOnce(
      target,
      history,
      `${question}\n\n(उत्तर केवल देवनागरी लिपि में, सरल गाँव की भाषा में दें।)`,
    );
  }
  return first;
}

async function askGroqOnce(
  lang: string,
  history: CopilotTurn[],
  question: string,
): Promise<CopilotReply> {
  const key = env("GROQ_API_KEY");
  if (!key) throw new Error("not-configured");
  const call = (strictJson: boolean) =>
    fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: env("GROQ_MODEL") ?? "openai/gpt-oss-120b",
        temperature: 0.3,
        max_completion_tokens: 900,
        reasoning_effort: "low",
        ...(strictJson ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: systemPrompt(lang) },
          ...history.slice(-8),
          { role: "user", content: question },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    });
  let response = await call(true);
  // Groq rejects replies that fail its JSON check (400); retry once without strict mode
  if (response.status === 400) response = await call(false);
  if (!response.ok) throw new Error(`groq-${response.status}`);
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const raw = data.choices?.[0]?.message?.content ?? "";
  let parsed: Partial<CopilotReply> = {};
  try {
    // without strict mode the JSON can arrive wrapped in text; take the outermost object
    parsed = JSON.parse(
      raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1),
    ) as Partial<CopilotReply>;
  } catch {
    parsed = { reply: raw };
  }
  const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
  if (!reply) throw new Error("empty-reply");
  return {
    reply,
    rules: Array.isArray(parsed.rules)
      ? parsed.rules.filter((r): r is string => typeof r === "string").slice(0, 4)
      : [],
    evidence: typeof parsed.evidence === "string" ? parsed.evidence : "",
  };
}

export type ExtractedRuleOut = {
  conditions: Array<{ keyword: string; variable: string }>;
  consequent: string;
};

/** Turn a farmer's informal statement into explicit IF-THEN conditions. */
export async function extractRuleWithGroq(statement: string): Promise<ExtractedRuleOut> {
  const key = env("GROQ_API_KEY");
  if (!key) throw new Error("not-configured");
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: env("GROQ_MODEL") ?? "openai/gpt-oss-120b",
      temperature: 0.1,
      max_completion_tokens: 700,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `You convert an Indian farmer's informal statement (Hinglish, Hindi, Marathi or English) into a symbolic agronomic rule for a knowledge base.
Return JSON only: {"conditions": [{"keyword": "<the exact words from the statement>", "variable": "<a measurable condition in English, e.g. Humidity > 85%, Rainfall on 3+ consecutive days, Leaf lesions = circular brown>"}], "consequent": "<what the farmer says follows, in English, e.g. Increase leaf spot likelihood>"}.
Use between 1 and 4 conditions. Only use thresholds the farmer states or clearly implies; if no number is given, write the condition qualitatively (for example "Humidity = high"). If the statement is not an agronomic claim, return {"conditions": [], "consequent": ""}.`,
        },
        { role: "user", content: statement },
      ],
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`groq-${response.status}`);
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const parsed = JSON.parse(
    data.choices?.[0]?.message?.content ?? "{}",
  ) as Partial<ExtractedRuleOut>;
  return {
    conditions: Array.isArray(parsed.conditions)
      ? parsed.conditions
          .filter((c) => c && typeof c.keyword === "string" && typeof c.variable === "string")
          .slice(0, 4)
      : [],
    consequent: typeof parsed.consequent === "string" ? parsed.consequent : "",
  };
}

const whisperLanguage: Record<CopilotLang, string | undefined> = {
  Hinglish: "hi",
  Hindi: "hi",
  Marathi: "mr",
  English: "en",
};

export async function transcribeWithGroq(audio: Blob, lang: CopilotLang): Promise<string> {
  const key = env("GROQ_API_KEY");
  if (!key) throw new Error("not-configured");
  const form = new FormData();
  form.append("file", audio, "speech.webm");
  form.append("model", env("GROQ_STT_MODEL") ?? "whisper-large-v3-turbo");
  const language = whisperLanguage[lang];
  if (language) form.append("language", language);
  form.append("response_format", "json");
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`groq-stt-${response.status}`);
  const data = (await response.json()) as { text?: string };
  return (data.text ?? "").trim();
}

const sarvamLanguage: Record<CopilotLang, string> = {
  Hinglish: "hi-IN",
  Hindi: "hi-IN",
  Marathi: "mr-IN",
  English: "en-IN",
};

/** Returns base64-encoded MP3 audio. */
export async function speakWithSarvam(text: string, lang: CopilotLang): Promise<string> {
  const key = env("SARVAM_API_KEY");
  if (!key) throw new Error("not-configured");
  const response = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: { "api-subscription-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      text: text.slice(0, 2400),
      language_code: sarvamLanguage[lang],
      model: env("SARVAM_TTS_MODEL") ?? "bulbul:v3",
      output_audio_codec: "mp3",
      pace: 1,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`sarvam-${response.status}`);
  const data = (await response.json()) as { audios?: string[] };
  const audio = data.audios?.[0];
  if (!audio) throw new Error("empty-audio");
  return audio;
}

export const isLang = (v: unknown): v is CopilotLang =>
  v === "Hinglish" || v === "Hindi" || v === "Marathi" || v === "English";
