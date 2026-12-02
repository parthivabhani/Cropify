import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useRef } from "react";
import {
  Mic,
  Volume2,
  VolumeX,
  Send,
  RefreshCw,
  PlusCircle,
  Network,
  CheckCircle2,
  Settings,
  AlertCircle,
  Square,
  Sparkles,
} from "lucide-react";
import { PageHeader, Panel, Chip, Disclaimer } from "@/components/agri/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { tr } from "@/lib/i18n";

export const Route = createFileRoute("/assistant")({
  head: () => ({
    meta: [
      { title: "AI Voice Assistant — Cropify" },
      {
        name: "description",
        content: "Multilingual farmer voice assistant with symbolic context check.",
      },
    ],
  }),
  component: AssistantRoute,
});

interface ExtractedRule {
  id: string;
  text: string;
  conditions: Array<{ keyword: string; variable: string }>;
  consequent: string;
}

interface ChatMessage {
  sender: "farmer" | "assistant";
  text: string;
  lang: string;
  ai?: boolean;
  reasoning?:
    | {
        rules: string[];
        evidence: string;
      }
    | undefined;
}

// Minimal Web Speech API types — TypeScript's DOM lib doesn't ship them yet.
interface SpeechRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean } & ArrayLike<{ transcript: string }>>;
}
interface SpeechRecognitionErrorEvent {
  error: string;
}
interface SpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}
declare const SpeechRecognition: { new (): SpeechRecognition };

function AssistantRoute() {
  const [lang, setLang] = useState("Hinglish");
  const [isRecording, setIsRecording] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true); // Default speak enabled for immersive voice experience
  const [chatText, setChatText] = useState("");
  const [isTyping, setIsTyping] = useState(false);

  // Rule Generator states
  const [farmerStatement, setFarmerStatement] = useState("");
  const [parsingStatement, setParsingStatement] = useState(false);
  const [extractedRule, setExtractedRule] = useState<ExtractedRule | null>(null);

  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([
    {
      sender: "farmer",
      text: "Aaj fasal ko paani dena chahiye kya?",
      lang: "Hinglish",
    },
    {
      sender: "assistant",
      text: "Ji, aaj temperature 27°C hai aur humidity 91% hai. Pichle 48 ghante mein baarish hui hai aur soil moisture pehle se HIGH hai. Rule #027 ke mutabik, root disease ka risk badh sakta hai, isliye aaj evening drip irrigation ko skip karein.",
      lang: "Hinglish",
      reasoning: {
        rules: ["RULE #027 (Saturated soil risk)"],
        evidence: "Humidity 91% + Soil Moisture HIGH + Rain recorded",
      },
    },
  ]);

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const finalTranscriptRef = useRef("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  // Which server-side providers are configured (Groq chat + speech-to-text, Sarvam voice).
  const [providers, setProviders] = useState({ chat: false, stt: false, tts: false });

  useEffect(() => {
    fetch("/api/copilot")
      .then((r) => (r.ok ? r.json() : null))
      .then((p: { chat: boolean; stt: boolean; tts: boolean } | null) => p && setProviders(p))
      .catch(() => {});
  }, []);

  useEffect(() => {
    // scroll only the chat box, never the page
    const box = chatEndRef.current?.parentElement;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [chatHistory, isTyping]);

  const stopSpeaking = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setIsSpeaking(false);
  };

  const speakWithBrowser = (text: string) => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    // Configure voice locales matching speaker dialect
    if (lang === "Hindi" || lang === "Hinglish") {
      utterance.lang = "hi-IN";
    } else if (lang === "Marathi") {
      utterance.lang = "mr-IN";
    } else {
      utterance.lang = "en-IN";
    }
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  // Speak a reply: Sarvam's natural Indian-language voice when configured, else the browser voice.
  const speakText = async (text: string, force = false) => {
    if ((!voiceEnabled && !force) || typeof window === "undefined") return;
    stopSpeaking();
    // speak in the reply's own language: Devanagari text never goes to an English voice
    const voiceLang =
      /[\u0900-\u097F]/.test(text) && (lang === "English" || lang === "Hinglish") ? "Hindi" : lang;
    if (providers.tts) {
      try {
        setIsSpeaking(true);
        const res = await fetch("/api/speak", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, lang: voiceLang }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const { audio } = (await res.json()) as { audio: string };
        const player = new Audio(`data:audio/mpeg;base64,${audio}`);
        audioRef.current = player;
        player.onended = () => setIsSpeaking(false);
        player.onerror = () => setIsSpeaking(false);
        await player.play();
        return;
      } catch {
        setIsSpeaking(false);
      }
    }
    speakWithBrowser(text);
  };

  const submitQueryRef = useRef<((text: string) => void) | null>(null);

  // HTML5 Web Speech Recognition Initialization
  useEffect(() => {
    const SpeechRecognitionClass =
      (window as Window & { SpeechRecognition?: typeof SpeechRecognition }).SpeechRecognition ||
      (window as Window & { webkitSpeechRecognition?: typeof SpeechRecognition })
        .webkitSpeechRecognition;

    if (!SpeechRecognitionClass) {
      console.warn("Browser does not support Speech Recognition APIs.");
      return;
    }

    const rec = new SpeechRecognitionClass();
    rec.continuous = false;
    rec.interimResults = true; // live character-by-character drafts update

    rec.onstart = () => {
      setIsRecording(true);
      finalTranscriptRef.current = "";
      setChatText("");
      toast.info(tr("Microphone capturing... Speak now."));
    };

    rec.onresult = (event: SpeechRecognitionEvent) => {
      let interimTranscript = "";
      let finalTranscript = "";

      for (let i = event.resultIndex; i < event.results.length; ++i) {
        const result = event.results[i]!;
        if (result.isFinal) {
          finalTranscript += result[0]!.transcript;
        } else {
          interimTranscript += result[0]!.transcript;
        }
      }

      if (finalTranscript) {
        finalTranscriptRef.current = finalTranscript;
        setChatText(finalTranscript);
      } else if (interimTranscript) {
        setChatText(interimTranscript);
      }
    };

    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      console.error("Speech recognition capture error:", event.error);
      if (event.error !== "no-speech") {
        toast.error(tr(`Microphone error: ${event.error}`));
      }
      setIsRecording(false);
    };

    rec.onend = () => {
      setIsRecording(false);
      const spokenText = finalTranscriptRef.current;
      if (spokenText && spokenText.trim()) {
        if (submitQueryRef.current) {
          submitQueryRef.current(spokenText.trim());
        }
      }
    };

    recognitionRef.current = rec;
  }, [lang]);

  // Record with the microphone and transcribe on the server (Groq Whisper).
  const startServerRecording = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error(tr("Microphone access was blocked."), {
        description: tr("Allow the microphone in your browser's site settings, then try again."),
      });
      return;
    }
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream);
    recorderRef.current = recorder;
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setIsRecording(false);
      const audio = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (audio.size < 1500) return; // too short to contain speech
      setIsTranscribing(true);
      try {
        const form = new FormData();
        form.append("audio", audio, "speech.webm");
        form.append("lang", lang);
        const res = await fetch("/api/transcribe", { method: "POST", body: form });
        if (!res.ok) throw new Error(String(res.status));
        const { text } = (await res.json()) as { text: string };
        if (text) submitQueryRef.current?.(text);
        else toast.info(tr("No speech detected. Try again a little closer to the microphone."));
      } catch {
        toast.error(tr("Could not transcribe that recording. Please type your question instead."));
      } finally {
        setIsTranscribing(false);
      }
    };
    recorder.start();
    setIsRecording(true);
    setChatText("");
    // stop automatically after 30 seconds
    window.setTimeout(() => recorder.state === "recording" && recorder.stop(), 30_000);
  };

  const handleRecordToggle = () => {
    stopSpeaking();
    if (providers.stt && typeof MediaRecorder !== "undefined" && navigator.mediaDevices) {
      if (isRecording) recorderRef.current?.stop();
      else void startServerRecording();
      return;
    }
    if (!recognitionRef.current) {
      toast.error(tr("Speech Recognition is not supported by your browser."), {
        description: tr(
          "Please open this page in Google Chrome or Safari to capture voice commands.",
        ),
      });
      return;
    }

    if (isRecording) {
      recognitionRef.current.stop();
    } else {
      let langCode = "hi-IN";
      if (lang === "Marathi") {
        langCode = "mr-IN";
      } else if (lang === "English") {
        langCode = "en-US";
      }
      recognitionRef.current.lang = langCode;
      recognitionRef.current.start();
    }
  };

  // Submit parsed text to response loop
  const submitQuery = (text: string) => {
    const userMsg: ChatMessage = {
      sender: "farmer",
      text,
      lang,
    };

    setChatHistory((prev) => [...prev, userMsg]);
    setIsTyping(true);
    setChatText("");

    generateAIResponse(text);
  };

  submitQueryRef.current = submitQuery;

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim()) return;
    submitQuery(chatText.trim());
  };

  // Context-aware query solver (Local precision fallback)
  const generateLocalFallback = (text: string): ChatMessage => {
    const q = text.toLowerCase();
    let reply = "";
    let rules: string[] = [];
    let evidence = "";

    if (
      q.includes("paani") ||
      q.includes("water") ||
      q.includes("irrigation") ||
      q.includes("sinchai") ||
      q.includes("pip")
    ) {
      if (lang === "Hinglish") {
        reply =
          "Aaj soil moisture HIGH hai aur pichle 48 hours mein rain hui hai. Rule #027 ke mutabik, root disease se bachne ke liye aaj drip irrigation skip karein.";
      } else if (lang === "Hindi") {
        reply =
          "आज मिट्टी की नमी उच्च (HIGH) है और पिछले 48 घंटों में बारिश हुई है। नियम #027 के अनुसार, जड़ सड़न से बचने के लिए आज सिंचाई रोक दें।";
      } else if (lang === "Marathi") {
        reply =
          "आज जमिनीतील ओलावा जास्त (HIGH) आहे आणि गेल्या ४८ तासांत पाऊस झाला आहे. नियम #०२७ नुसार, मुळकुज रोग टाळण्यासाठी आज ड्रिप सिंचन बंद ठेवा.";
      } else {
        reply =
          "Soil moisture is currently HIGH and rainfall was recorded in the last 48 hours. According to Rule #027, skip drip irrigation today to prevent root rot.";
      }
      rules = ["RULE #027 (Saturated soil risk)"];
      evidence = "Soil Moisture HIGH + Rain in last 48h";
    } else if (
      q.includes("disease") ||
      q.includes("blight") ||
      q.includes("bimar") ||
      q.includes("rog") ||
      q.includes("daag") ||
      q.includes("scout")
    ) {
      if (lang === "Hinglish") {
        reply =
          "Humidity 91% hone ke karan crop plot mein Early Blight & foliar disease risk 74% hai (Rule #018). Zone B1 mein spotting report hui hai, wahan intensive scouting karein.";
      } else if (lang === "Hindi") {
        reply =
          "हवा में नमी 91% होने के कारण फसल में अगेती झुलसा (Early Blight) का जोखिम 74% है (नियम #018)। ज़ोन B1 में सघन निगरानी की आवश्यकता है।";
      } else if (lang === "Marathi") {
        reply =
          "हवेतील दमटपणा ९१% असल्याने पिकावर अर्ली ब्लाईट रोगाचा धोका ७४% वर पोहोचला आहे (नियम #०१८). झोन B१ मध्ये तातडीने पाहणी करावी.";
      } else {
        reply =
          "Given the 91% relative humidity, Early Blight & foliar risk index is at 74% (Rule #018). Increased disease monitoring is advised in Zone B1.";
      }
      rules = ["RULE #018 (Early Blight environmental risk)"];
      evidence = "Humidity 91% + Crop vegetative stage";
    } else if (
      q.includes("weather") ||
      q.includes("mausam") ||
      q.includes("havaman") ||
      q.includes("temp") ||
      q.includes("rain")
    ) {
      if (lang === "Hinglish") {
        reply =
          "Live farm weather report: Temperature 27°C hai, relative humidity 91% aur pichle 2 din se regular rain chal rahi hai.";
      } else if (lang === "Hindi") {
        reply =
          "खेत मौसम रिपोर्ट: तापमान 27°C है, सापेक्ष आर्द्रता 91% है और पिछले 2 दिनों से बारिश दर्ज की गई है।";
      } else if (lang === "Marathi") {
        reply =
          "शेत हवामान रिपोर्ट: तापमान २७°C आहे, हवेतील दमटपणा ९१% असून गेल्या २ दिवसांत पाऊस झाला आहे.";
      } else {
        reply =
          "Live farm weather update: Temperature is 27°C, relative humidity is 91%, with active rainfall recorded in the last 48 hours.";
      }
      evidence = "Weather API Telemetry";
    } else {
      if (lang === "Hinglish") {
        reply =
          "Aapka query samajh gaya. Crop vegetative phase mein normal grow ho raha hai. Drip irrigation timing ya disease risks ke bare mein poochhein.";
      } else if (lang === "Hindi") {
        reply =
          "फसल वानस्पतिक चरण में स्वस्थ बढ़ रही है। सटीक सिंचाई चक्र या रोग प्रबंधन के बारे में सवाल पूछें।";
      } else if (lang === "Marathi") {
        reply =
          "पिकाची वाढ समाधानकारक आहे. अचूक पाणी व्यवस्थापन किंवा रोग नियंत्रणाबद्दल प्रश्न विचारावेत.";
      } else {
        reply =
          "The crop is growing normally in its vegetative phase. Ask me about precision drip schedules or fungal risk indexes.";
      }
    }

    return {
      sender: "assistant",
      text: reply,
      lang,
      reasoning: rules.length > 0 ? { rules, evidence } : undefined,
    };
  };

  // Ask the Groq-backed copilot; fall back to the built-in replies if it is not configured or fails.
  const generateAIResponse = async (userQuery: string) => {
    let reply: ChatMessage | null = null;
    if (providers.chat) {
      try {
        const history = chatHistory.slice(-8).map((m) => ({
          role: m.sender === "farmer" ? "user" : "assistant",
          content: m.text,
        }));
        const res = await fetch("/api/copilot", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lang, question: userQuery, history }),
        });
        if (res.status === 429) toast.info(tr("Too many questions at once. Please wait a moment."));
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { reply: string; rules: string[]; evidence: string };
        reply = {
          sender: "assistant",
          text: data.reply,
          lang,
          ai: true,
          reasoning:
            data.rules.length || data.evidence
              ? { rules: data.rules, evidence: data.evidence }
              : undefined,
        };
      } catch {
        reply = null;
      }
    }
    if (!reply) {
      await new Promise((r) => setTimeout(r, 600));
      reply = generateLocalFallback(userQuery);
    }
    setIsTyping(false);
    setChatHistory((prev) => [...prev, reply]);
    void speakText(reply.text);
  };

  const handleParseStatement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!farmerStatement.trim()) return;

    setParsingStatement(true);
    setExtractedRule(null);

    if (providers.chat) {
      fetch("/api/copilot", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "extract-rule", statement: farmerStatement }),
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data: { conditions: ExtractedRule["conditions"]; consequent: string }) => {
          if (!data.conditions.length) {
            toast.info(
              tr("That statement doesn't describe a farming condition we can turn into a rule."),
            );
            return;
          }
          setExtractedRule({
            id: `FARMER-RULE-${String(100 + Math.floor(Math.random() * 900))}`,
            text: farmerStatement,
            conditions: data.conditions,
            consequent: data.consequent,
          });
          toast.success(tr("Farmer statement successfully parsed into a symbolic condition rule!"));
        })
        .catch(() => toast.error(tr("Could not parse that statement right now. Please try again.")))
        .finally(() => setParsingStatement(false));
      return;
    }

    setTimeout(() => {
      setParsingStatement(false);
      setExtractedRule({
        id: "FARMER-RULE-089",
        text: farmerStatement,
        conditions: [
          { keyword: "humidity zyada", variable: "Humidity > 85%" },
          { keyword: "teen din rain", variable: "Rainfall > 3 days" },
          { keyword: "crop/fasal", variable: "Crop = Field Crop" },
        ],
        consequent: "Increase Leaf Spot severity probability",
      });
      toast.success(tr("Farmer statement successfully parsed into a symbolic condition rule!"));
    }, 2000);
  };

  const handleSaveExtractedRule = () => {
    toast.success(tr("Extracted rule added to the prototype knowledge base!"), {
      description: tr(
        "Labeled: Farmer-derived Knowledge (unverified). Linked to Crop Ontology node.",
      ),
    });
    setFarmerStatement("");
    setExtractedRule(null);
  };

  return (
    <div className="space-y-8 text-foreground">
      <PageHeader
        eyebrow={tr("Farmer Interface")}
        title={tr("Cropify Voice Assistant")}
        subtitle={tr(
          "A voice-first chat engine bridging natural language with exact logical constraints. Farmers can ask questions in Hindi, Hinglish, Marathi, and English.",
        )}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium",
                providers.chat
                  ? "border-healthy/40 bg-healthy/10 text-healthy"
                  : "border-border bg-surface-2 text-muted-foreground",
              )}
              title={
                providers.chat
                  ? tr("Answers come from the Groq language model, grounded in this farm's data")
                  : tr("Add GROQ_API_KEY on the server to enable live AI answers")
              }
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  providers.chat ? "bg-healthy" : "bg-muted-foreground/60",
                )}
              />
              {providers.chat ? tr("AI online") : tr("Offline replies")}
            </span>
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value)}
              className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus:bg-background text-foreground"
            >
              <option value="Hinglish">{tr("Hinglish")}</option>
              <option value="Hindi">{tr("Hindi (हिंदी)")}</option>
              <option value="Marathi">{tr("Marathi (मराठी)")}</option>
              <option value="English">{tr("English")}</option>
            </select>
            <Button
              variant={voiceEnabled ? "default" : "outline"}
              size="icon"
              onClick={() => {
                setVoiceEnabled(!voiceEnabled);
                toast.info(
                  voiceEnabled ? tr("Voice synthesis disabled") : tr("Voice synthesis enabled"),
                );
              }}
              title={voiceEnabled ? tr("Disable TTS output") : tr("Enable TTS output")}
              className="cursor-pointer animate-rise"
            >
              {voiceEnabled ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-6">
          <Panel
            eyebrow={tr("Chat Interface")}
            title={tr("Conversational Dialogues")}
            className="flex flex-col h-[500px]"
          >
            <div className="flex-1 overflow-y-auto space-y-4 pr-1 pb-4">
              {chatHistory.map((msg, index) => (
                <div
                  key={index}
                  className={`flex flex-col max-w-[85%] animate-rise ${
                    msg.sender === "farmer" ? "ml-auto items-end" : "mr-auto items-start"
                  }`}
                >
                  <span className="mb-1 flex items-center gap-1.5 text-[0.65rem] text-muted-foreground">
                    {msg.sender === "farmer" ? tr("Farmer") : tr("Cropify Assistant")} ·{" "}
                    {tr(msg.lang)}
                    {msg.ai && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-px font-semibold text-primary">
                        <Sparkles className="size-2.5" /> AI
                      </span>
                    )}
                    {msg.sender === "assistant" && (
                      <button
                        type="button"
                        onClick={() => void speakText(msg.text, true)}
                        className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
                        aria-label={tr("Listen to this reply")}
                        title={tr("Listen to this reply")}
                      >
                        <Volume2 className="size-3" />
                      </button>
                    )}
                  </span>
                  <div
                    className={`rounded-xl px-4 py-2.5 text-sm ${
                      msg.sender === "farmer"
                        ? "bg-primary text-primary-foreground font-medium shadow-sm"
                        : "bg-surface-2 border border-border/80"
                    }`}
                  >
                    {tr(msg.text)}
                  </div>
                  {msg.reasoning && (
                    <div className="mt-1.5 w-full bg-background/40 border border-border/40 rounded-lg p-2.5 space-y-1 text-[0.7rem] text-muted-foreground animate-rise">
                      <div className="flex items-center gap-1 font-semibold text-primary">
                        <Network className="size-3" /> {tr("Context Verification")}
                      </div>
                      <p>
                        {tr("Active constraints:")}{" "}
                        <strong className="text-foreground">
                          {msg.reasoning.rules.join(", ")}
                        </strong>
                      </p>
                      <p>
                        {tr("Trigger variables:")} {tr(msg.reasoning.evidence)}
                      </p>
                    </div>
                  )}
                </div>
              ))}
              {isTyping && (
                <div className="flex items-center gap-2 mr-auto text-xs text-muted-foreground p-3 bg-surface-2 rounded-xl border border-border/40 animate-pulse">
                  <RefreshCw className="size-3 animate-spin" /> {tr("Cropify is reasoning...")}
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleSendText} className="flex gap-2 pt-4 border-t border-border/40">
              <Input
                aria-label={tr("Your question")}
                maxLength={600}
                placeholder={tr("Ask about water, spray timings, or plant disease...")}
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                className="text-xs h-9 bg-background/50 focus:bg-background"
              />
              <Button
                type="submit"
                size="sm"
                className="cursor-pointer"
                disabled={!chatText.trim() || isTyping}
                aria-label={tr("Send")}
              >
                <Send className="size-4" />
              </Button>
            </form>
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel
            eyebrow={tr("Speech Telemetry")}
            title={tr("Cropify Voice HUD")}
            className="text-center py-8"
          >
            <div className="flex flex-col items-center gap-6">
              {/* Pulsing microphone layout */}
              <button
                type="button"
                onClick={handleRecordToggle}
                disabled={isTranscribing}
                aria-label={isRecording ? tr("Stop recording") : tr("Start speaking")}
                aria-pressed={isRecording}
                className={cn(
                  "relative p-8 rounded-full border transition-all duration-300 cursor-pointer",
                  isRecording
                    ? "bg-critical/20 border-critical text-critical scale-105"
                    : "bg-primary/10 border-primary/30 text-primary hover:bg-primary/20",
                )}
              >
                {isRecording && (
                  <span className="absolute inset-0 rounded-full bg-critical/25 animate-ping" />
                )}
                <Mic className="size-8" />
              </button>

              <div className="space-y-1">
                <p className="text-sm font-semibold">
                  {isTranscribing
                    ? tr("Transcribing…")
                    : isRecording
                      ? tr("Listening… tap again when you finish")
                      : tr("Click to Speak")}
                </p>
                <p className="text-xs text-muted-foreground max-w-xs leading-relaxed">
                  {providers.stt
                    ? tr("Your voice is transcribed by Whisper in Hindi, Marathi or English")
                    : tr(
                        "Speech-to-text registers Hindi, Marathi, and English voice commands instantly",
                      )}
                </p>
                <p className="text-[0.68rem] text-muted-foreground/80">
                  {providers.tts
                    ? tr("Replies are spoken with Sarvam's Indian-language voices")
                    : tr("Replies are spoken with your browser's voice")}
                </p>
              </div>
              {isSpeaking && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={stopSpeaking}
                  className="gap-1.5"
                >
                  <Square className="size-3" /> {tr("Stop speaking")}
                </Button>
              )}

              {/* Dynamic waveform simulation */}
              <div className="h-10 flex items-center justify-center gap-1">
                {Array.from({ length: 9 }).map((_, i) => (
                  <span
                    key={i}
                    className={cn(
                      "w-1 rounded-full bg-primary transition-all duration-300",
                      isRecording ? "h-8" : "h-2",
                    )}
                    style={{
                      animation: isRecording
                        ? `pulse-soft 1s ease-in-out ${i * 0.1}s infinite`
                        : undefined,
                    }}
                  />
                ))}
              </div>
            </div>
          </Panel>

          <Panel eyebrow={tr("Knowledge Extraction")} title={tr("Conversational Rule Generator")}>
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground leading-relaxed">
                {tr(
                  "Log statements spoken by the farmer to extract informal symbolic heuristics into the knowledge base.",
                )}
              </p>
              <form onSubmit={handleParseStatement} className="space-y-2">
                <Input
                  placeholder={tr(
                    "e.g. Fasal me jab humidity zyada ho to patton par daag aate hain",
                  )}
                  value={farmerStatement}
                  onChange={(e) => setFarmerStatement(e.target.value)}
                  className="text-xs h-9 bg-background/50"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  className="w-full gap-2 cursor-pointer"
                  disabled={parsingStatement}
                >
                  {parsingStatement ? (
                    <>
                      <RefreshCw className="size-3 animate-spin" /> {tr("NLP Parsing...")}
                    </>
                  ) : (
                    <>
                      <PlusCircle className="size-4 text-primary" /> {tr("Parse Claim Statement")}
                    </>
                  )}
                </Button>
              </form>

              {extractedRule && (
                <div className="panel bg-background/40 border border-border/80 p-3 space-y-3 animate-rise">
                  <div className="flex justify-between items-center text-[0.65rem] border-b border-border/30 pb-2">
                    <span className="font-mono text-primary font-semibold">
                      {tr(extractedRule.id)}
                    </span>
                    <Chip tone="symbolic">{tr("Farmer heuristic")}</Chip>
                  </div>
                  <div className="space-y-1.5">
                    <span className="font-mono text-[0.55rem] text-muted-foreground uppercase block">
                      {tr("Extracted conditions:")}
                    </span>
                    <ul className="space-y-1">
                      {extractedRule.conditions.map((cond, cIdx) => (
                        <li
                          key={cIdx}
                          className="flex items-center gap-2 text-xs text-muted-foreground"
                        >
                          <CheckCircle2 className="size-3.5 text-primary shrink-0" />
                          <span>
                            {tr('Matched claim: "')}
                            {tr(cond.keyword)}&quot; →{" "}
                            <strong className="text-foreground">{tr(cond.variable)}</strong>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="text-xs border-t border-border/30 pt-2">
                    <span className="font-mono text-[0.55rem] text-muted-foreground uppercase block">
                      {tr("Consequent logic:")}
                    </span>
                    <p className="text-foreground font-semibold mt-0.5">
                      {tr(extractedRule.consequent)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    onClick={handleSaveExtractedRule}
                    className="w-full cursor-pointer"
                  >
                    {tr("Confirm & Save to Graph")}
                  </Button>
                </div>
              )}
            </div>
          </Panel>
        </div>
      </div>
      <Disclaimer />
    </div>
  );
}
