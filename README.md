# Cropify

**A neuro-symbolic digital twin for explainable, safety-constrained crop disease advice on smallholder farms.**

**Live app:** [getcropify.vercel.app](https://getcropify.vercel.app) · **Poster:** [Poster/Cropify_Poster.pdf](Poster/Cropify_Poster.pdf) · **Parthiv Abhani and Shlok Vij**

Cropify keeps a living digital twin of a farm plot. A low-cost soil sensor reports what is happening in the root zone, a vision model reads leaf photos for disease, and a layer of explicit agronomy rules checks every suggestion before it reaches the farmer. The rules re-weight the model's confidence using the weather and soil, block actions that would be unsafe or wasteful, and explain each decision step by step. The whole app is available in English, Hindi and Marathi.

## How it works

| Step       | What it does                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sense**  | A sensor node (Arduino Uno, 7-in-1 RS485 soil probe over Modbus RTU, capacitive moisture probe, DHT22, ESP8266) sends a validated reading every 30 minutes. |
| **See**    | A leaf photo is scored for early blight, late blight and Septoria leaf spot, with the lesions marked and their severity estimated.                          |
| **Reason** | Evidence rules re-weight the classifier's probabilities using field context. Veto rules block unsafe actions, whatever the diagnosis says.                  |
| **Advise** | The farmer sees the diagnosis, the recommended actions, anything that was blocked and why, and a plain-language message in their language.                  |

The decision flow is: **digital twin → neural prediction → rule validation → safety vetoes → explainable advice.**

### The rule base

| Rule  | Type     | What it encodes                                                                      |
| ----- | -------- | ------------------------------------------------------------------------------------ |
| R-018 | Evidence | Concentric lesions, humid and rainy, 20 to 30 °C: early blight more likely (×1.35)   |
| R-041 | Evidence | Cold nights, long leaf wetness, water-soaked margins: late blight more likely (×1.6) |
| R-033 | Evidence | Small grey-centred spots: Septoria leaf spot more likely (×1.4)                      |
| R-027 | Evidence | Wet soil and high humidity: fungal diseases more likely (×1.1)                       |
| R-052 | Veto     | No spraying when rain is more than 60% likely in the next 6 hours                    |
| R-058 | Veto     | No spraying within 7 days of the previous spray                                      |
| R-063 | Veto     | No nitrogen top-dress above 1.3 times the crop-stage requirement                     |

### Results

Evaluated on scenario studies and a randomised test over 10,000 field states:

- The rules changed the classifier's top diagnosis in **8.7%** of states.
- **No spray was recommended** in any of the 3,637 states where a spray veto applied.
- One complete reasoning pass takes about **1.2 microseconds** at the median.

## Modules

**Core**

- **Farm Twin:** a 3D twin of the plot. Pick a crop, location, weather and irrigation plan, play out the coming week day by day, and get one clear action for each zone. Also zone maps, probe readings, crop health and boundary mapping (satellite, camera and GPS-walk tools).
- **Disease Doctor:** leaf lesion detection with severity, re-weighted by field conditions and checked against the spray rules.
- **Reasoning Engine:** set the field conditions (or pick a scenario), run the pipeline and see the step-by-step trace, the rules that fired, the fused confidence, the recommended actions and anything the rules blocked.
- **Student Research:** field surveys, sensor benchmarking and farmer interviews from visits to a farm at Selu, near Nagpur.
- **Validation Lab:** R1 results interpretation, R2 system performance and R3 outcome validation.

**Field tools:** Kisan Copilot (an AI voice assistant that answers from the farm's own data in Hindi, Marathi, Hinglish or English), Weather, Crop Intelligence, Advisory Reports (PDF export) and Farmer Interviews.

**System:** Scenario Simulator, Knowledge Graph, Architecture, History and Logs, and Sensor Settings.

**Languages:** every page except the public landing page can be switched between English, Hindi and Marathi from the sidebar.

## Tech stack

- [TanStack Start](https://tanstack.com/start) (React 19, file-based routing, SSR) on Vite
- Tailwind CSS v4 with a custom token-based design system (light and dark)
- Radix UI primitives, Recharts, Leaflet and lucide-react
- A dependency-free TypeScript reasoning engine (`src/lib/reasoning-engine.ts`)
- Nitro server output, deployed to Vercel

## AI keys (optional)

Kisan Copilot uses [Groq](https://console.groq.com/keys) for answers and speech-to-text, and [Sarvam AI](https://dashboard.sarvam.ai) for natural Hindi and Marathi voices. Copy `.env.example` to `.env.local` and add the keys; on Vercel, add the same names under **Settings → Environment Variables**. Keys stay on the server. Without them the app still works, with built-in replies and the browser's own voice.

## Getting started

Requires Node.js 20 or later.

```bash
npm install
npm run dev
```

The app runs at http://localhost:5173. The landing page is at `/`, and the app itself starts at `/farm-twin`.

Other scripts:

```bash
npm run build     # production build (.vercel/output)
npm run lint      # eslint
npm run format    # prettier
```

## Deploying to Vercel

The build targets Vercel's Build Output API (Nitro `vercel` preset, see `vite.config.ts` and `vercel.json`), so no extra configuration is needed:

1. Import this repository in Vercel (**Add New → Project**).
2. Keep the defaults. `vercel.json` sets the install and build commands.
3. Deploy.

To build for another host, set `NITRO_PRESET` (for example `NITRO_PRESET=node-server npm run build`).

## Project structure

```
src/
  routes/                   one file per page (index.tsx is the landing page)
  components/agri/          app shell, sidebar, logo, primitives, illustrations, map tools
  components/ui/            Radix-based UI primitives
  lib/agri-data.ts          farm, sensor and domain data
  lib/reasoning-engine.ts   the neuro-symbolic rules engine
  lib/i18n.ts, lib/i18n/    language switching and the Hindi and Marathi dictionaries
  styles.css                design tokens (light and dark) and utilities
public/research/            field photos used on the Student Research page
datasets/                   crop, leaf image, weather, soil and reasoning datasets (see datasets/README.md)
Poster/Cropify_Poster.pdf   A4 project poster
```

## Design

The visual language pairs an organic, illustrated landing page (flowing shapes, grain, forest and lime) with a calm instrument-panel app: linen and forest green in light mode, and near-black with pastel lime in dark mode. Typography is Jost for display and DM Sans for text, with Noto Sans Devanagari for Hindi and Marathi.

## Team

Built by Parthiv Abhani and Shlok Vij under the guidance of Dr. Giridhar Urkude, Department of Computer Science and Engineering, Symbiosis Institute of Technology, Nagpur (Project Based Learning, AY 2026-27).

## Disclaimer

Cropify is a research prototype. Its recommendations are decision support and should be confirmed with a local agronomist before being applied in the field.
