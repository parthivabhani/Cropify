import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type * as pc from "playcanvas";
import {
  ChevronDown,
  CloudRain,
  Crosshair,
  Droplets,
  Gauge,
  Leaf,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Thermometer,
  Wind,
  X,
} from "lucide-react";
import { farm, zones } from "@/lib/agri-data";
import { cropProfiles as cropNeeds, type CropId } from "@/lib/crop-profiles";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Crop = CropId;
type Weather = "Current" | "Dry spell" | "Heavy rain" | "Heat wave";
type ForecastMode = "current" | "seven-day" | "custom";
type TimeMode = "live" | "sunrise" | "day" | "sunset" | "night";
type Phase = "night" | "dawn" | "day" | "sunset" | "dusk";
type WeatherPoint = { temperature: number; rain: number; humidity: number; wind?: number };
type WeatherApiState = {
  current: WeatherPoint;
  forecast: Array<WeatherPoint & { day: string }>;
  source: string;
};
type SimResult = ReturnType<typeof simulate>;

const locationCoordinates: Record<string, [number, number]> = {
  "Nashik, Maharashtra": [20.011, 73.79],
  "Nagpur, Maharashtra": [21.1458, 79.0882],
  "Pune, Maharashtra": [18.5204, 73.8567],
};
const CUSTOM_LOCATION = "Custom coordinates";

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

function timeOfDay(date: Date): Phase {
  const hour = date.getHours() + date.getMinutes() / 60;
  if (hour < 5.5 || hour >= 20.5) return "night";
  if (hour < 7) return "dawn";
  if (hour < 17) return "day";
  if (hour < 19) return "sunset";
  return "dusk";
}

const timeModeClock: Record<Exclude<TimeMode, "live">, string> = {
  sunrise: "06:15",
  day: "12:30",
  sunset: "18:10",
  night: "23:00",
};

function formatClock(date: Date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// Bands are agronomic simulation targets, not measurements from a specific farm:
// [absolute floor, ideal start, ideal end, absolute ceiling].
function bandScore(value: number, band: [number, number, number, number]) {
  const [floor, idealStart, idealEnd, ceiling] = band;
  if (value <= floor || value >= ceiling) return 0;
  if (value < idealStart) return clamp(((value - floor) / (idealStart - floor)) * 100);
  if (value <= idealEnd) return 100;
  return clamp(((ceiling - value) / (ceiling - idealEnd)) * 100);
}

function simulate(
  crop: Crop,
  weather: Weather,
  moisture: number,
  n: number,
  p: number,
  k: number,
  irrigation: number,
  duration: number,
  temperature: number,
  rain: number,
  humidity: number,
) {
  const need = cropNeeds[crop];
  const weatherWaterShift =
    weather === "Dry spell"
      ? -18
      : weather === "Heavy rain"
        ? 18
        : weather === "Heat wave"
          ? -12
          : 0;
  const waterBalance = moisture + irrigation * 0.42 + rain * 0.28 + weatherWaterShift;
  const rawWaterScore = bandScore(waterBalance, need.moisture);
  const waterScore = clamp(100 - (100 - rawWaterScore) * need.droughtSensitivity);
  const tempScore = bandScore(temperature, need.temperature);
  const nutrientAverage = (n + p + k) / 3;
  const nutrientScore = clamp(
    100 -
      Math.abs(nutrientAverage - need.nutrientNeed) * 1.55 -
      (nutrientAverage < 12 || nutrientAverage > 96 ? 22 : 0),
  );
  const waterlogging = Math.max(0, waterBalance - need.moisture[2]);
  const diseasePenalty =
    Math.max(0, humidity - need.humidityRisk) * 1.35 +
    (weather === "Heavy rain" ? Math.max(0, humidity - 78) * 0.25 : 0);
  const waterloggingPenalty = waterlogging * (1.2 - need.waterloggingRisk / 150);
  const irrigationPenalty = irrigation > 45 && duration < 12 ? (irrigation - 45) * 0.7 : 0;
  const health = clamp(
    waterScore * 0.38 +
      tempScore * 0.28 +
      nutrientScore * 0.24 +
      10 -
      diseasePenalty -
      waterloggingPenalty -
      irrigationPenalty,
  );
  const survivalFraction =
    health < 12
      ? 0
      : health < 28
        ? 0.2
        : health < 45
          ? 0.48
          : health < 62
            ? 0.72
            : health < 78
              ? 0.9
              : 1;
  const deadPercent = Math.round((1 - survivalFraction) * 100);
  const status: "dead" | "severe" | "moderate" | "healthyBand" =
    health < 12 ? "dead" : health < 45 ? "severe" : health < 70 ? "moderate" : "healthyBand";
  return {
    health,
    waterScore,
    tempScore,
    nutrientScore,
    survivalFraction,
    deadPercent,
    status,
    canopy: clamp(health * 0.95),
    yieldChange: Math.round((health - 70) * 0.11 * 10) / 10,
  };
}

const statusLabel: Record<SimResult["status"], string> = {
  dead: "Failed stand",
  severe: "Severe loss",
  moderate: "Partial survival",
  healthyBand: "Healthy stand",
};

// ───────────────────────────── geometry ─────────────────────────────
// Everything is built from flat-shaded triangles with per-vertex colour, merged into a
// handful of shared meshes. That keeps the scene to a few hundred draw calls and gives
// the clean low-poly look.

type Vec3 = [number, number, number];
type Rgb = [number, number, number];
type Geo = { p: number[]; n: number[]; c: number[] };

const newGeo = (): Geo => ({ p: [], n: [], c: [] });

function hexRgb(hex: string): Rgb {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
function shade([r, g, b]: Rgb, f: number): Rgb {
  return [Math.min(1, r * f), Math.min(1, g * f), Math.min(1, b * f)];
}
function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function tri(g: Geo, a: Vec3, b: Vec3, c: Vec3, col: Rgb) {
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    uz = b[2] - a[2];
  const vx = c[0] - a[0],
    vy = c[1] - a[1],
    vz = c[2] - a[2];
  let nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  // palette colours are sRGB; vertex colours are read as linear, so convert
  const lr = Math.pow(col[0], 2.2),
    lg = Math.pow(col[1], 2.2),
    lb = Math.pow(col[2], 2.2);
  for (const v of [a, b, c]) {
    g.p.push(v[0], v[1], v[2]);
    g.n.push(nx, ny, nz);
    g.c.push(lr, lg, lb, 1);
  }
}
function quad(g: Geo, a: Vec3, b: Vec3, c: Vec3, d: Vec3, col: Rgb) {
  tri(g, a, b, c, col);
  tri(g, a, c, d, col);
}

/** rotate a point around Y then translate */
function place(v: Vec3, yaw: number, at: Vec3): Vec3 {
  const cs = Math.cos(yaw),
    sn = Math.sin(yaw);
  return [v[0] * cs + v[2] * sn + at[0], v[1] + at[1], -v[0] * sn + v[2] * cs + at[2]];
}

function box(g: Geo, at: Vec3, size: Vec3, col: Rgb, yaw = 0) {
  const [hx, hy, hz] = [size[0] / 2, size[1] / 2, size[2] / 2];
  const P = (x: number, y: number, z: number) => place([x, y, z], yaw, at);
  const [a, b, c, d] = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz)];
  const [e, f, h, i] = [P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz)];
  quad(g, e, i, h, f, col); // top
  quad(g, a, b, c, d, shade(col, 0.6)); // bottom
  quad(g, d, c, h, i, shade(col, 0.88));
  quad(g, b, a, e, f, shade(col, 0.88));
  quad(g, c, b, f, h, shade(col, 0.8));
  quad(g, a, d, i, e, shade(col, 0.8));
}

/** tapered prism: rTop 0 gives a cone */
function prism(
  g: Geo,
  at: Vec3,
  rBottom: number,
  rTop: number,
  height: number,
  sides: number,
  col: Rgb,
  twist = 0,
) {
  for (let s = 0; s < sides; s++) {
    const a0 = (s / sides) * Math.PI * 2 + twist,
      a1 = ((s + 1) / sides) * Math.PI * 2 + twist;
    const b0: Vec3 = [at[0] + Math.cos(a0) * rBottom, at[1], at[2] + Math.sin(a0) * rBottom];
    const b1: Vec3 = [at[0] + Math.cos(a1) * rBottom, at[1], at[2] + Math.sin(a1) * rBottom];
    const t0: Vec3 = [at[0] + Math.cos(a0) * rTop, at[1] + height, at[2] + Math.sin(a0) * rTop];
    const t1: Vec3 = [at[0] + Math.cos(a1) * rTop, at[1] + height, at[2] + Math.sin(a1) * rTop];
    const side = shade(col, 0.82 + 0.18 * Math.max(0, Math.cos(a0 - 0.6)));
    if (rTop > 0.0001) quad(g, b0, t0, t1, b1, side);
    else tri(g, b0, t0, b1, side);
    if (rTop > 0.0001) tri(g, [at[0], at[1] + height, at[2]], t1, t0, col);
  }
}

// icosahedron, subdivided once and jittered: a soft, irregular low-poly blob for canopies
const ICO = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const v: Vec3[] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ].map((p) => {
    const [x, y, z] = p as Vec3;
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l] as Vec3;
  });
  const f = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  const verts = [...v];
  const cache = new Map<string, number>();
  const mid = (a: number, b: number) => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const p: Vec3 = [
      (verts[a]![0] + verts[b]![0]) / 2,
      (verts[a]![1] + verts[b]![1]) / 2,
      (verts[a]![2] + verts[b]![2]) / 2,
    ];
    const l = Math.hypot(...p);
    verts.push([p[0] / l, p[1] / l, p[2] / l]);
    cache.set(key, verts.length - 1);
    return verts.length - 1;
  };
  const faces: number[][] = [];
  for (const [a, b, c] of f) {
    const ab = mid(a!, b!),
      bc = mid(b!, c!),
      ca = mid(c!, a!);
    faces.push([a!, ab, ca], [b!, bc, ab], [c!, ca, bc], [ab, bc, ca]);
  }
  return { verts, faces };
})();

function blob(g: Geo, at: Vec3, radius: Vec3, col: Rgb, seed: number) {
  const jit = ICO.verts.map((v, i) => {
    const k = 1 + 0.14 * Math.sin(seed * 12.9898 + i * 78.233);
    return [
      at[0] + v[0] * radius[0] * k,
      at[1] + v[1] * radius[1] * k,
      at[2] + v[2] * radius[2] * k,
    ] as Vec3;
  });
  for (const [a, b, c] of ICO.faces) {
    const y = (jit[a!]![1] + jit[b!]![1] + jit[c!]![1]) / 3 - at[1];
    tri(g, jit[a!]!, jit[c!]!, jit[b!]!, shade(col, 0.82 + (0.3 * (y / radius[1] + 1)) / 2));
  }
}

/** a leaf blade: a thin diamond bent along its midrib */
function blade(
  g: Geo,
  base: Vec3,
  length: number,
  width: number,
  yaw: number,
  rise: number,
  col: Rgb,
  droop = 0.35,
) {
  const P = (x: number, y: number, z: number) => place([x, y, z], yaw, base);
  const mid = length * 0.5;
  const tipY = rise * length - droop * length * 0.4;
  const root = P(0, 0, 0),
    tip = P(length, tipY, 0);
  const l = P(mid, rise * mid + 0.02, width / 2),
    r = P(mid, rise * mid + 0.02, -width / 2);
  const lighter = shade(col, 1.12);
  tri(g, root, l, tip, lighter);
  tri(g, root, tip, r, col);
  // back faces so blades read from every angle
  tri(g, root, tip, l, shade(col, 0.8));
  tri(g, root, r, tip, shade(col, 0.75));
}

const PALETTE = {
  leaf: hexRgb("#4f7d32"),
  leafDeep: hexRgb("#3a6327"),
  leafLight: hexRgb("#6f9a3f"),
  stem: hexRgb("#5b7a36"),
  dry: hexRgb("#9a7b48"),
  grain: hexRgb("#c9a24a"),
  fruit: hexRgb("#b8432c"),
  cotton: hexRgb("#efeadb"),
  tuber: hexRgb("#8a6a3e"),
  bark: hexRgb("#5a4632"),
  canopyA: hexRgb("#4d6f33"),
  canopyB: hexRgb("#5f7d3a"),
  canopyC: hexRgb("#3f5f2e"),
  grass: hexRgb("#7c9455"),
  grassDark: hexRgb("#5e7a40"),
  meadow: hexRgb("#93a865"),
  soilWet: hexRgb("#5a3d26"),
  soilDry: hexRgb("#9b7550"),
  gravel: hexRgb("#b9aa8c"),
  wood: hexRgb("#8a6d4e"),
  wall: hexRgb("#e6ddc9"),
  roof: hexRgb("#8c4f37"),
  water: hexRgb("#5d8fa8"),
  metal: hexRgb("#9aa3a0"),
};

/** one plant at the origin, unit scale (about 1 unit tall); jitter gives each variant its own shape */
function plantGeo(crop: Crop, variant: number): Geo {
  const g = newGeo();
  const j = (i: number) => Math.sin(variant * 9.1 + i * 3.7) * 0.5; // -0.5..0.5
  const leafCol =
    variant % 3 === 0 ? PALETTE.leafLight : variant % 3 === 1 ? PALETTE.leaf : PALETTE.leafDeep;
  const stem = (h: number, r = 0.022) => prism(g, [0, 0, 0], r, r * 0.7, h, 5, PALETTE.stem);
  switch (cropNeeds[crop].morphology) {
    case "maize":
    case "sugarcane": {
      const tall = cropNeeds[crop].morphology === "sugarcane" ? 1.15 : 1;
      stem(1.05 * tall, 0.03);
      for (let i = 0; i < 6; i++)
        blade(
          g,
          [0, 0.18 + i * 0.14 * tall, 0],
          0.42 - i * 0.03,
          0.07,
          i * 2.2 + j(i),
          0.55,
          leafCol,
          0.55,
        );
      if (cropNeeds[crop].morphology === "maize")
        prism(g, [0, 1.05, 0], 0.03, 0, 0.18, 4, PALETTE.grain);
      break;
    }
    case "small-grain":
    case "panicle":
    case "rice": {
      for (let s = 0; s < 4; s++) {
        const a = s * 1.6 + j(s),
          r = 0.05;
        const base: Vec3 = [Math.cos(a) * r, 0, Math.sin(a) * r];
        blade(g, base, 0.55, 0.04, a, 1.4, leafCol, 0.25);
        blade(g, base, 0.4, 0.035, a + 1.1, 1.1, leafCol, 0.4);
        if (cropNeeds[crop].morphology !== "rice" || s % 2 === 0) {
          const head = cropNeeds[crop].morphology === "panicle" ? 0.07 : 0.045;
          blob(
            g,
            [base[0] * 2, 0.78 + j(s) * 0.06, base[2] * 2],
            [head * 0.6, head * 1.6, head * 0.6],
            PALETTE.grain,
            variant + s,
          );
        }
      }
      break;
    }
    case "legume":
    case "potato": {
      stem(0.32);
      for (let i = 0; i < 7; i++) {
        const a = i * 0.9 + j(i);
        blob(
          g,
          [Math.cos(a) * 0.16, 0.22 + (i % 3) * 0.07, Math.sin(a) * 0.16],
          [0.1, 0.05, 0.1],
          leafCol,
          variant * 7 + i,
        );
      }
      break;
    }
    case "tomato": {
      stem(0.55, 0.025);
      prism(g, [0.09, 0, 0], 0.012, 0.012, 0.62, 4, PALETTE.wood); // stake
      for (let i = 0; i < 6; i++) {
        const a = i * 1.3 + j(i);
        blob(
          g,
          [Math.cos(a) * 0.13, 0.18 + i * 0.07, Math.sin(a) * 0.13],
          [0.1, 0.06, 0.1],
          leafCol,
          variant * 5 + i,
        );
      }
      for (let i = 0; i < 3; i++)
        blob(
          g,
          [Math.cos(i * 2.1) * 0.15, 0.2 + i * 0.09, Math.sin(i * 2.1) * 0.15],
          [0.04, 0.04, 0.04],
          PALETTE.fruit,
          i,
        );
      break;
    }
    case "onion": {
      blob(g, [0, 0.04, 0], [0.06, 0.05, 0.06], PALETTE.tuber, variant);
      for (let i = 0; i < 6; i++)
        blade(g, [0, 0.05, 0], 0.42, 0.025, i * 1.05 + j(i), 2.4, leafCol, 0.1);
      break;
    }
    case "cotton": {
      stem(0.6, 0.025);
      for (let i = 0; i < 6; i++) {
        const a = i * 1.15 + j(i);
        blob(
          g,
          [Math.cos(a) * 0.15, 0.25 + (i % 3) * 0.1, Math.sin(a) * 0.15],
          [0.1, 0.06, 0.1],
          leafCol,
          variant * 3 + i,
        );
      }
      for (let i = 0; i < 4; i++)
        blob(
          g,
          [Math.cos(i * 1.6) * 0.12, 0.42 + (i % 2) * 0.14, Math.sin(i * 1.6) * 0.12],
          [0.045, 0.045, 0.045],
          PALETTE.cotton,
          i,
        );
      break;
    }
    case "banana": {
      prism(g, [0, 0, 0], 0.07, 0.05, 0.85, 6, PALETTE.stem);
      for (let i = 0; i < 6; i++)
        blade(g, [0, 0.82, 0], 0.62, 0.2, i * 1.05 + j(i), 0.5, leafCol, 0.7);
      break;
    }
  }
  return g;
}

function deadGeo(): Geo {
  const g = newGeo();
  prism(g, [0, 0, 0], 0.02, 0.012, 0.16, 4, PALETTE.dry);
  blade(g, [0, 0.05, 0], 0.28, 0.05, 0.4, -0.15, PALETTE.dry, 0.1);
  blade(g, [0, 0.03, 0], 0.22, 0.04, 2.6, -0.1, shade(PALETTE.dry, 0.85), 0.1);
  return g;
}

function treeGeo(variant: number): Geo {
  const g = newGeo();
  const h = 2.2 + (variant % 3) * 0.45;
  prism(g, [0, 0, 0], 0.2, 0.12, h, 6, PALETTE.bark);
  const cols = [PALETTE.canopyA, PALETTE.canopyB, PALETTE.canopyC];
  if (variant % 4 === 3) {
    // conifer-like silhouette for variety
    for (let i = 0; i < 3; i++)
      prism(g, [0, h * 0.55 + i * 0.75, 0], 1.25 - i * 0.32, 0, 1.4, 7, cols[i % 3]!, i * 0.4);
    return g;
  }
  blob(g, [0, h + 0.55, 0], [1.25, 1.0, 1.2], cols[variant % 3]!, variant);
  blob(g, [0.65, h + 0.1, 0.3], [0.85, 0.7, 0.8], cols[(variant + 1) % 3]!, variant + 11);
  blob(g, [-0.6, h + 0.2, -0.35], [0.8, 0.68, 0.82], cols[(variant + 2) % 3]!, variant + 23);
  return g;
}

function shrubGeo(variant: number): Geo {
  const g = newGeo();
  blob(g, [0, 0.3, 0], [0.55, 0.38, 0.5], variant % 2 ? PALETTE.canopyB : PALETTE.canopyC, variant);
  return g;
}

// ───────────────────────────── terrain ─────────────────────────────
const FARM = { hx: 12.5, hz: 9.5 }; // fenced farm half-extents
const FIELD_CENTERS: Array<[number, number]> = [
  [-5.2, -4],
  [0, -4],
  [5.2, -4],
  [-3.5, 4],
  [1.7, 4],
  [6.9, 4],
];
const FIELD = { w: 4.6, d: 3.8 };

function smoothstep(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function terrainHeight(x: number, z: number) {
  const dx = Math.max(0, Math.abs(x) - FARM.hx - 1.5),
    dz = Math.max(0, Math.abs(z) - FARM.hz - 1.5);
  const away = smoothstep(0, 14, Math.hypot(dx, dz));
  const hills =
    1.6 * Math.sin(x * 0.085 + 1.3) * Math.cos(z * 0.07) +
    1.1 * Math.sin(x * 0.045 - z * 0.06 + 0.6) +
    0.35 * Math.sin(x * 0.31 + z * 0.23);
  return away * (hills + 1.2 * away);
}

function terrainGeo(): Geo {
  const g = newGeo();
  const W = 150,
    D = 120,
    sx = 75,
    sz = 60;
  const H = (x: number, z: number): Vec3 => [x, terrainHeight(x, z) - 0.05, z];
  for (let i = 0; i < sx; i++)
    for (let k = 0; k < sz; k++) {
      const x0 = -W / 2 + (i / sx) * W,
        x1 = -W / 2 + ((i + 1) / sx) * W;
      const z0 = -D / 2 + (k / sz) * D,
        z1 = -D / 2 + ((k + 1) / sz) * D;
      const cx = (x0 + x1) / 2,
        cz = (z0 + z1) / 2;
      const inside = Math.abs(cx) < FARM.hx + 1 && Math.abs(cz) < FARM.hz + 1;
      const n = 0.5 + 0.5 * Math.sin(cx * 0.9 + cz * 1.7) * Math.cos(cz * 0.6 - cx * 0.4);
      const base = inside ? PALETTE.meadow : mix(PALETTE.grass, PALETTE.grassDark, n * 0.7);
      const col = shade(base, 0.94 + n * 0.1);
      const a = H(x0, z0),
        b = H(x1, z0),
        c = H(x1, z1),
        d = H(x0, z1);
      tri(g, a, d, b, col);
      tri(g, b, d, c, shade(col, 0.97));
    }
  return g;
}

/** fixed scenery: paths, fence, irrigation channel */
function sceneryGeo(): Geo {
  const g = newGeo();
  // gravel paths between the field rows and around the beds
  box(g, [1, 0.03, 0], [26, 0.06, 1.1], PALETTE.gravel);
  box(g, [-8.2, 0.03, 0], [0.9, 0.06, 18], PALETTE.gravel);
  box(g, [10.2, 0.03, 0], [0.9, 0.06, 18], PALETTE.gravel);
  // fence: posts every 1.6 units with two rails
  const posts: Vec3[] = [];
  for (let x = -FARM.hx; x <= FARM.hx + 0.01; x += 1.6)
    posts.push([x, 0, -FARM.hz], [x, 0, FARM.hz]);
  for (let z = -FARM.hz + 1.6; z < FARM.hz; z += 1.6) posts.push([-FARM.hx, 0, z], [FARM.hx, 0, z]);
  for (const p of posts) box(g, [p[0], 0.45, p[2]], [0.12, 0.9, 0.12], PALETTE.wood);
  for (const y of [0.42, 0.75]) {
    box(g, [0, y, -FARM.hz], [FARM.hx * 2, 0.06, 0.05], shade(PALETTE.wood, 1.08));
    box(g, [0, y, FARM.hz], [FARM.hx * 2, 0.06, 0.05], shade(PALETTE.wood, 1.08));
    box(g, [-FARM.hx, y, 0], [0.05, 0.06, FARM.hz * 2], shade(PALETTE.wood, 1.08));
    box(g, [FARM.hx, y, 0], [0.05, 0.06, FARM.hz * 2], shade(PALETTE.wood, 1.08));
  }
  // irrigation channel along the south fence
  box(g, [1, 0.02, FARM.hz - 0.9], [22, 0.05, 0.55], shade(PALETTE.soilWet, 0.9));
  box(g, [1, 0.05, FARM.hz - 0.9], [21.8, 0.02, 0.4], PALETTE.water);
  return g;
}

/** a field bed with planting ridges; colour follows soil moisture */
function bedGeo(moisture: number, stressed: boolean): Geo {
  const g = newGeo();
  const wet = Math.max(0, Math.min(1, moisture / 100));
  const soil = shade(mix(PALETTE.soilDry, PALETTE.soilWet, wet), stressed ? 1.08 : 1);
  box(g, [0, 0.08, 0], [FIELD.w, 0.16, FIELD.d], shade(soil, 0.92));
  for (let row = 0; row < 4; row++) {
    const z = -1.28 + row * 0.85;
    box(g, [0, 0.2, z], [FIELD.w - 0.3, 0.1, 0.42], soil);
  }
  return g;
}

// ───────────────────────────── 3D scene ─────────────────────────────

type SceneHandles = {
  pc: typeof import("playcanvas");
  app: pc.Application;
  camera: pc.Entity;
  sun: pc.Entity;
  material: pc.StandardMaterial;
  glow: pc.StandardMaterial;
  crops: pc.Entity;
  plants: Array<{ e: pc.Entity; phase: number; yaw: number; amp: number }>;
  probeLight: pc.Entity | null;
};

const PHASE_LIGHT: Record<
  Phase,
  {
    ambient: Rgb;
    fog: Rgb;
    sun: Rgb;
    intensity: number;
    pitch: number;
    yaw: number;
    density: number;
  }
> = {
  day: {
    ambient: [0.34, 0.37, 0.4],
    fog: [0.62, 0.7, 0.72],
    sun: [1, 0.94, 0.82],
    intensity: 1.55,
    pitch: 48,
    yaw: -35,
    density: 0.0065,
  },
  dawn: {
    ambient: [0.36, 0.3, 0.32],
    fog: [0.78, 0.62, 0.52],
    sun: [1, 0.7, 0.48],
    intensity: 1.3,
    pitch: 16,
    yaw: -70,
    density: 0.008,
  },
  sunset: {
    ambient: [0.36, 0.28, 0.3],
    fog: [0.8, 0.55, 0.44],
    sun: [1, 0.58, 0.36],
    intensity: 1.25,
    pitch: 14,
    yaw: 110,
    density: 0.008,
  },
  dusk: {
    ambient: [0.2, 0.2, 0.3],
    fog: [0.36, 0.36, 0.46],
    sun: [0.75, 0.7, 0.9],
    intensity: 0.55,
    pitch: 22,
    yaw: 130,
    density: 0.009,
  },
  night: {
    ambient: [0.17, 0.2, 0.3],
    fog: [0.09, 0.12, 0.19],
    sun: [0.6, 0.7, 1],
    intensity: 0.6,
    pitch: 60,
    yaw: 160,
    density: 0.01,
  },
};

const PHASE_SKY: Record<Phase, string> = {
  day: "linear-gradient(180deg, #a9c9d6 0%, #cbd8d2 55%, #c9d2c1 100%)",
  dawn: "linear-gradient(180deg, #d9a28c 0%, #e8cba4 50%, #d8cdb2 100%)",
  sunset: "linear-gradient(180deg, #c9806c 0%, #e5ae84 50%, #dcc2a2 100%)",
  dusk: "linear-gradient(180deg, #4f5277 0%, #8a7d86 52%, #6b6a78 100%)",
  night: "linear-gradient(180deg, #0b1528 0%, #18263a 55%, #1a2333 100%)",
};

function applyPhase(h: SceneHandles, phase: Phase, dimmed: boolean) {
  const L = PHASE_LIGHT[phase];
  const C = (c: Rgb) => new h.pc.Color(c[0], c[1], c[2]);
  h.app.scene.ambientLight = C(L.ambient);
  h.app.scene.fog.color = C(L.fog);
  h.app.scene.fog.density = L.density;
  h.sun.light!.color = C(L.sun);
  h.sun.light!.intensity = dimmed ? L.intensity * 0.55 : L.intensity;
  h.sun.setEulerAngles(L.pitch, L.yaw, 0);
}

function makeEntity(
  h: SceneHandles,
  mesh: pc.Mesh,
  parent: pc.Entity,
  mat: pc.Material = h.material,
  shadows = true,
) {
  const e = new h.pc.Entity();
  e.addComponent("render", {
    meshInstances: [new h.pc.MeshInstance(mesh, mat)],
    castShadows: shadows,
    receiveShadows: true,
  });
  parent.addChild(e);
  return e;
}

function toMesh(h: { pc: typeof import("playcanvas"); app: pc.Application }, g: Geo) {
  const mesh = new h.pc.Mesh(h.app.graphicsDevice);
  mesh.setPositions(g.p);
  mesh.setNormals(g.n);
  mesh.setColors(g.c);
  mesh.update(h.pc.PRIMITIVE_TRIANGLES);
  return mesh;
}

// ───────────────────────────── UI pieces ─────────────────────────────

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2.5 border-t border-white/10 pt-3 first:border-t-0 first:pt-0">
      <p className="text-[0.62rem] font-semibold tracking-[0.18em] text-lime-200/80 uppercase">
        {tr(title)}
      </p>
      {children}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-white/55">{tr(label)}</span>
      <span className="relative block">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-full cursor-pointer appearance-none rounded-lg border border-white/12 bg-white/[0.06] px-2.5 pr-7 text-[0.78rem] text-white transition-colors hover:bg-white/10 focus:border-lime-200/60 focus:outline-none"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value} className="bg-[#12261b] text-white">
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-white/50" />
      </span>
    </label>
  );
}

function Range({
  label,
  value,
  onChange,
  max = 100,
  suffix = "%",
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  max?: number;
  suffix?: string;
}) {
  return (
    <label className="block text-xs">
      <span className="mb-1 flex justify-between text-white/55">
        <span>{tr(label)}</span>
        <span className="font-medium text-white tabular-nums">
          {value}
          {suffix}
        </span>
      </span>
      <input
        type="range"
        min="0"
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer accent-[#cdf546]"
      />
    </label>
  );
}

const glass =
  "rounded-2xl border border-white/10 bg-[#0d1d14]/80 text-white shadow-[0_18px_40px_-18px_rgba(0,0,0,0.6)] backdrop-blur-md";

// ───────────────────────────── component ─────────────────────────────

export function FarmSimulationStage() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<SceneHandles | null>(null);
  const orbit = useRef({
    yaw: 35,
    pitch: 30,
    distance: 27,
    target: { yaw: 35, pitch: 30, distance: 27 },
  });
  const motionRef = useRef({ paused: false, wind: 8 });
  const defaultDistance = useRef(27);

  const [location, setLocation] = useState("Nashik, Maharashtra");
  const [customLat, setCustomLat] = useState(
    String(locationCoordinates["Nagpur, Maharashtra"]![0]),
  );
  const [customLon, setCustomLon] = useState(
    String(locationCoordinates["Nagpur, Maharashtra"]![1]),
  );
  const [crop, setCrop] = useState<Crop>("Maize");
  const [weather, setWeather] = useState<Weather>("Current");
  const [forecastMode, setForecastMode] = useState<ForecastMode>("seven-day");
  const [moisture, setMoisture] = useState(58);
  const [nitrogen, setNitrogen] = useState(56);
  const [phosphorous, setPhosphorous] = useState(48);
  const [potassium, setPotassium] = useState(64);
  const [irrigationAmount, setIrrigationAmount] = useState(25);
  const [irrigationStart, setIrrigationStart] = useState("06:00");
  const [irrigationDuration, setIrrigationDuration] = useState(20);
  const [customTemp, setCustomTemp] = useState(27);
  const [customRain, setCustomRain] = useState(0);
  const [customHumidity, setCustomHumidity] = useState(65);
  const [selectedZone, setSelectedZone] = useState("Z3");
  const [paused, setPaused] = useState(false);
  const [day, setDay] = useState(0);
  const [playingWeek, setPlayingWeek] = useState(false);
  useEffect(() => {
    if (!playingWeek) return;
    const timer = window.setInterval(() => {
      setDay((d) => {
        if (d >= 6) {
          setPlayingWeek(false);
          return d;
        }
        return d + 1;
      });
    }, 1400);
    return () => window.clearInterval(timer);
  }, [playingWeek]);
  const [timeMode, setTimeMode] = useState<TimeMode>("live");
  const [clock, setClock] = useState<Date | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [webglError, setWebglError] = useState(false);

  useEffect(() => {
    const syncClock = () => setClock(new Date());
    syncClock();
    const timer = window.setInterval(syncClock, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const selectedClock =
    timeMode === "live" ? clock : new Date(`2026-01-01T${timeModeClock[timeMode]}:00`);
  const phase: Phase = selectedClock ? timeOfDay(selectedClock) : "day";
  const phaseLabel =
    phase === "night"
      ? "Night"
      : phase === "dawn"
        ? "Sunrise"
        : phase === "sunset"
          ? "Sunset"
          : phase === "dusk"
            ? "Dusk"
            : "Daylight";

  // ── live weather ──
  const coords = useMemo<[number, number] | null>(() => {
    if (location !== CUSTOM_LOCATION) return locationCoordinates[location] ?? null;
    const lat = Number(customLat),
      lon = Number(customLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
      return null;
    return [lat, lon];
  }, [location, customLat, customLon]);
  const [weatherApi, setWeatherApi] = useState<WeatherApiState | null>(null);
  const [weatherApiLoading, setWeatherApiLoading] = useState(false);
  useEffect(() => {
    if (!coords) return;
    const [latitude, longitude] = coords;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        setWeatherApiLoading(true);
        fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,relative_humidity_2m_mean&forecast_days=7&timezone=auto`,
          { signal: controller.signal },
        )
          .then((response) => {
            if (!response.ok) throw new Error("Weather API unavailable");
            return response.json() as Promise<{
              current: {
                temperature_2m: number;
                relative_humidity_2m: number;
                precipitation: number;
                wind_speed_10m: number;
              };
              daily: {
                time: string[];
                temperature_2m_max: number[];
                temperature_2m_min: number[];
                precipitation_sum: number[];
                relative_humidity_2m_mean: number[];
              };
            }>;
          })
          .then((data) => {
            setWeatherApi({
              source: "Open-Meteo forecast",
              current: {
                temperature: data.current.temperature_2m,
                humidity: data.current.relative_humidity_2m,
                rain: data.current.precipitation,
                wind: data.current.wind_speed_10m,
              },
              forecast: data.daily.time.map((_, index) => ({
                day: index === 0 ? "Today" : `D+${index}`,
                temperature: Math.round(
                  (data.daily.temperature_2m_max[index]! + data.daily.temperature_2m_min[index]!) /
                    2,
                ),
                rain: Math.round(data.daily.precipitation_sum[index] ?? 0),
                humidity: Math.round(data.daily.relative_humidity_2m_mean[index] ?? 0),
              })),
            });
          })
          .catch((err: unknown) => {
            if (!(err instanceof DOMException && err.name === "AbortError")) setWeatherApi(null);
          })
          .finally(() => setWeatherApiLoading(false));
      },
      location === CUSTOM_LOCATION ? 500 : 0,
    ); // wait for typing to settle on custom coordinates
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [coords, location]);

  // Until live weather arrives, the farm profile's last reading stands in (rather than 0 °C / 0 %).
  const fallbackWeather = {
    temperature: farm.weather.temp,
    rain: 0,
    humidity: farm.weather.humidity,
  };
  const usingFallback = weather === "Current" && forecastMode !== "custom" && !weatherApi;
  const weatherValues =
    weather === "Dry spell"
      ? { temperature: 34, rain: 0, humidity: 35 }
      : weather === "Heavy rain"
        ? { temperature: 25, rain: 38, humidity: 91 }
        : weather === "Heat wave"
          ? { temperature: 42, rain: 0, humidity: 28 }
          : (weatherApi?.current ?? fallbackWeather);
  const baseValues =
    forecastMode === "custom"
      ? { temperature: customTemp, rain: customRain, humidity: customHumidity }
      : weatherValues;

  const forecast =
    forecastMode === "seven-day" && weather === "Current" && weatherApi?.forecast.length
      ? weatherApi.forecast
      : Array.from({ length: 7 }, (_, i) => {
          const wave =
            forecastMode === "custom"
              ? { ...baseValues }
              : {
                  temperature: baseValues.temperature + (i % 3) - 1,
                  rain: Math.max(
                    0,
                    baseValues.rain +
                      (weather === "Heavy rain"
                        ? (i % 2) * 16
                        : weather === "Dry spell"
                          ? 0
                          : i === 3
                            ? 14
                            : 2),
                  ),
                  humidity: clamp(baseValues.humidity + (i % 2 ? 5 : -3)),
                };
          return { day: i === 0 ? "Today" : `D+${i}`, ...wave };
        });

  // The twin plays out the week: day 0 uses current conditions, later days use that day's forecast.
  const dayIndex = Math.min(day, forecast.length - 1);
  const values =
    dayIndex === 0
      ? baseValues
      : {
          temperature: forecast[dayIndex]!.temperature,
          rain: forecast[dayIndex]!.rain,
          humidity: forecast[dayIndex]!.humidity,
        };

  const result = simulate(
    crop,
    weather,
    moisture,
    nitrogen,
    phosphorous,
    potassium,
    irrigationAmount,
    irrigationDuration,
    values.temperature,
    values.rain,
    values.humidity,
  );

  // health of the selected zone on each day of the week, for the timeline
  const weekHealth = forecast.map((d, i) =>
    simulate(
      crop,
      weather,
      moisture,
      nitrogen,
      phosphorous,
      potassium,
      irrigationAmount,
      irrigationDuration,
      i === 0 ? baseValues.temperature : d.temperature,
      i === 0 ? baseValues.rain : d.rain,
      i === 0 ? baseValues.humidity : d.humidity,
    ),
  );

  // One clear action for the selected zone, read from the simulation's own scores.
  const need = cropNeeds[crop];
  const weatherShift =
    weather === "Dry spell"
      ? -18
      : weather === "Heavy rain"
        ? 18
        : weather === "Heat wave"
          ? -12
          : 0;
  const waterBalance = moisture + irrigationAmount * 0.42 + values.rain * 0.28 + weatherShift;
  const nutrientAverage = (nitrogen + phosphorous + potassium) / 3;
  const weakest = Math.min(result.waterScore, result.tempScore, result.nutrientScore);
  const advice: { tone: "good" | "warn" | "bad"; text: string } =
    weakest >= 70
      ? { tone: "good", text: "Conditions suit this crop. Keep the current plan." }
      : result.waterScore === weakest
        ? waterBalance < need.moisture[1]
          ? {
              tone: weakest < 40 ? "bad" : "warn",
              text: "Too little water. Irrigate longer or more often.",
            }
          : {
              tone: weakest < 40 ? "bad" : "warn",
              text: "Too much water. Skip the next irrigation and let the field drain.",
            }
        : result.tempScore === weakest
          ? values.temperature > need.temperature[2]
            ? {
                tone: weakest < 40 ? "bad" : "warn",
                text: "Too hot for this crop. Water early morning and mulch the beds.",
              }
            : {
                tone: weakest < 40 ? "bad" : "warn",
                text: "Too cold for this crop. Growth will slow; protect young plants.",
              }
          : nutrientAverage < need.nutrientNeed
            ? {
                tone: weakest < 40 ? "bad" : "warn",
                text: "Nutrients are low. Add fertiliser as per the soil test.",
              }
            : {
                tone: weakest < 40 ? "bad" : "warn",
                text: "Too much fertiliser. Hold back the next dose.",
              };
  const diseaseWatch = values.humidity > need.humidityRisk;

  const wind =
    weather === "Current"
      ? Math.round(weatherApi?.current.wind ?? farm.weather.wind)
      : weather === "Heavy rain"
        ? 22
        : weather === "Heat wave"
          ? 14
          : 9;
  motionRef.current.wind = wind;
  motionRef.current.paused = paused;

  // results per field, recomputed only when an input changes
  const fieldResults = useMemo(
    () =>
      FIELD_CENTERS.map((_, i) => {
        const zone = zones[i] ?? zones[0]!;
        const r =
          zone.id === selectedZone
            ? simulate(
                crop,
                weather,
                moisture,
                nitrogen,
                phosphorous,
                potassium,
                irrigationAmount,
                irrigationDuration,
                values.temperature,
                values.rain,
                values.humidity,
              )
            : simulate(
                crop,
                weather,
                zone.moisture ?? moisture,
                nitrogen,
                phosphorous,
                potassium,
                irrigationAmount,
                irrigationDuration,
                values.temperature,
                values.rain,
                values.humidity,
              );
        return {
          zoneId: zone.id,
          moisture: zone.id === selectedZone ? moisture : zone.moisture,
          r,
        };
      }),
    [
      crop,
      weather,
      moisture,
      nitrogen,
      phosphorous,
      potassium,
      irrigationAmount,
      irrigationDuration,
      values.temperature,
      values.rain,
      values.humidity,
      selectedZone,
    ],
  );

  // ── build the world once ──
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    let disposed = false;
    let cleanup = () => {};
    import("playcanvas")
      .then((pcMod) => {
        if (disposed) return;
        let app: pc.Application;
        try {
          app = new pcMod.Application(canvas, {
            graphicsDeviceOptions: { antialias: true, alpha: true },
          });
        } catch {
          setWebglError(true);
          return;
        }
        app.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        app.setCanvasFillMode(pcMod.FILLMODE_NONE);
        app.setCanvasResolution(pcMod.RESOLUTION_AUTO);
        const resize = () => {
          app.resizeCanvas(wrap.clientWidth, wrap.clientHeight);
          // portrait screens crop the farm's sides, so pull the camera back
          const portrait = wrap.clientWidth < wrap.clientHeight * 1.1;
          orbit.current.target.distance = portrait ? 40 : 27;
          defaultDistance.current = orbit.current.target.distance;
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(wrap);

        app.scene.fog.type = pcMod.FOG_EXP2;

        const material = new pcMod.StandardMaterial();
        material.diffuse = new pcMod.Color(1, 1, 1);
        material.diffuseVertexColor = true;
        material.gloss = 0.18;
        material.specular = new pcMod.Color(0.04, 0.04, 0.04);
        material.update();
        const glow = new pcMod.StandardMaterial();
        glow.diffuse = new pcMod.Color(0.8, 0.96, 0.27);
        glow.emissive = new pcMod.Color(0.8, 0.96, 0.27);
        glow.emissiveIntensity = 1.4;
        glow.update();

        const world = new pcMod.Entity("Farm");
        app.root.addChild(world);
        const crops = new pcMod.Entity("Crops");
        world.addChild(crops);
        const h: SceneHandles = {
          pc: pcMod,
          app,
          camera: null!,
          sun: null!,
          material,
          glow,
          crops,
          plants: [],
          probeLight: null,
        };

        makeEntity(h, toMesh(h, terrainGeo()), world, material, false);
        makeEntity(h, toMesh(h, sceneryGeo()), world);

        // groves and scattered trees on the hills, kept clear of the fence
        const treeMeshes = [0, 1, 2, 3, 4, 5].map((v) => toMesh(h, treeGeo(v)));
        const shrubMeshes = [0, 1].map((v) => toMesh(h, shrubGeo(v)));
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        let placed = 0;
        for (let tries = 0; placed < 70 && tries < 600; tries++) {
          const x = (rnd() - 0.5) * 120,
            z = (rnd() - 0.5) * 95;
          if (Math.abs(x) < FARM.hx + 3 && Math.abs(z) < FARM.hz + 3) continue;
          const e = makeEntity(h, treeMeshes[placed % treeMeshes.length]!, world);
          const s = 0.8 + rnd() * 0.6;
          e.setLocalPosition(x, terrainHeight(x, z) - 0.05, z);
          e.setLocalScale(s, s, s);
          e.setLocalEulerAngles(0, rnd() * 360, 0);
          placed++;
        }
        // a hedge of trees along the north boundary and a few shrubs in the corner
        for (let i = 0; i < 9; i++) {
          const x = -11 + i * 2.8;
          const e = makeEntity(h, treeMeshes[i % 3]!, world);
          e.setLocalPosition(x, 0, -FARM.hz - 2.4 - (i % 2) * 0.8);
          e.setLocalEulerAngles(0, i * 47, 0);
        }
        for (const [x, z] of [
          [-12, -5.4],
          [-8.4, -8.6],
          [-11.6, -9.2],
        ] as const) {
          const e = makeEntity(h, shrubMeshes[(x * 3) & 1]!, world);
          e.setLocalPosition(x, 0, z);
        }

        const camera = new pcMod.Entity("Camera");
        camera.addComponent("camera", {
          clearColor: new pcMod.Color(0, 0, 0, 0),
          farClip: 160,
          fov: 42,
        });
        const cam = camera.camera as pc.CameraComponent & {
          toneMapping?: number;
          gammaCorrection?: number;
        };
        if ("toneMapping" in cam && pcMod.TONEMAP_ACES !== undefined)
          cam.toneMapping = pcMod.TONEMAP_ACES;
        app.root.addChild(camera);

        const sun = new pcMod.Entity("Sun");
        const pcfConst =
          (pcMod as unknown as Record<string, number>)["SHADOW_PCF3_32F"] ??
          (pcMod as unknown as Record<string, number>)["SHADOW_PCF3"];
        sun.addComponent("light", {
          type: "directional",
          castShadows: true,
          shadowDistance: 48,
          shadowResolution: 2048,
          shadowBias: 0.25,
          normalOffsetBias: 0.06,
          ...(pcfConst !== undefined ? { shadowType: pcfConst } : {}),
        });
        app.root.addChild(sun);
        h.camera = camera;
        h.sun = sun;
        sceneRef.current = h;
        applyPhase(h, phaseRef.current, motionRef.current.paused);
        rebuildRef.current();

        // ── camera orbit, smoothed ──
        const updateCamera = (dt: number) => {
          const o = orbit.current;
          const k = 1 - Math.exp(-dt * 9); // frame-rate independent easing
          o.yaw += (o.target.yaw - o.yaw) * k;
          o.pitch += (o.target.pitch - o.pitch) * k;
          o.distance += (o.target.distance - o.distance) * k;
          const yaw = (o.yaw * Math.PI) / 180,
            pitch = (o.pitch * Math.PI) / 180;
          camera.setPosition(
            Math.sin(yaw) * Math.cos(pitch) * o.distance,
            Math.sin(pitch) * o.distance,
            Math.cos(yaw) * Math.cos(pitch) * o.distance,
          );
          camera.lookAt(0.8, 0, 0);
        };
        let time = 0;
        app.on("update", (dt: number) => {
          updateCamera(dt);
          if (motionRef.current.paused) return;
          time += dt;
          const gust = 0.04 + Math.min(motionRef.current.wind, 30) * 0.004;
          for (const p of h.plants) {
            const s = Math.sin(time * 1.7 + p.phase) * gust * p.amp;
            p.e.setLocalEulerAngles(s * 57, p.yaw, s * 38);
          }
          if (h.probeLight) h.probeLight.enabled = Math.sin(time * 4) > -0.2;
        });

        // ── pointer: drag to orbit, click a field to select it ──
        const touches = new Map<number, { x: number; y: number }>();
        let pinchStart = 0;
        let drag: { x: number; y: number; moved: number } | null = null;
        const onDown = (e: PointerEvent) => {
          touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (touches.size === 2) {
            const [a, b] = [...touches.values()];
            pinchStart = Math.hypot(a!.x - b!.x, a!.y - b!.y);
            drag = null;
            return;
          }
          drag = { x: e.clientX, y: e.clientY, moved: 0 };
          canvas.setPointerCapture(e.pointerId);
        };
        const onMove = (e: PointerEvent) => {
          if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (touches.size === 2 && pinchStart > 0) {
            const [a, b] = [...touches.values()];
            const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
            zoomBy(pinchStart / Math.max(dist, 1));
            pinchStart = dist;
            return;
          }
          if (!drag) return;
          const dx = e.clientX - drag.x,
            dy = e.clientY - drag.y;
          drag.moved += Math.abs(dx) + Math.abs(dy);
          drag.x = e.clientX;
          drag.y = e.clientY;
          const t = orbit.current.target;
          t.yaw -= dx * 0.3;
          t.pitch = Math.max(14, Math.min(72, t.pitch + dy * 0.22));
        };
        const onUp = (e: PointerEvent) => {
          touches.delete(e.pointerId);
          if (touches.size < 2) pinchStart = 0;
          if (drag && drag.moved < 5) {
            const rect = canvas.getBoundingClientRect();
            const near = camera.camera!.screenToWorld(
              e.clientX - rect.left,
              e.clientY - rect.top,
              camera.camera!.nearClip,
            );
            const far = camera.camera!.screenToWorld(
              e.clientX - rect.left,
              e.clientY - rect.top,
              camera.camera!.farClip,
            );
            const t = (0.2 - near.y) / (far.y - near.y);
            if (t > 0 && t < 1) {
              const x = near.x + (far.x - near.x) * t,
                z = near.z + (far.z - near.z) * t;
              const hit = FIELD_CENTERS.findIndex(
                ([cx, cz]) =>
                  Math.abs(x - cx) < FIELD.w / 2 + 0.35 && Math.abs(z - cz) < FIELD.d / 2 + 0.35,
              );
              const zone = hit >= 0 ? zones[hit] : undefined;
              if (zone) setSelectedZone(zone.id);
            }
          }
          drag = null;
        };
        const onWheel = (e: WheelEvent) => {
          e.preventDefault();
          // proportional zoom: the same feel for mouse wheels, trackpads and pinch gestures
          const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
          const delta = Math.max(-120, Math.min(120, e.deltaY * unit));
          zoomBy(Math.exp(delta * (e.ctrlKey ? 0.01 : 0.0022)));
        };
        canvas.addEventListener("pointerdown", onDown);
        canvas.addEventListener("pointermove", onMove);
        canvas.addEventListener("pointerup", onUp);
        canvas.addEventListener("pointercancel", onUp);
        canvas.addEventListener("wheel", onWheel, { passive: false });

        // stop drawing while the twin is scrolled out of view
        const io = new IntersectionObserver(([entry]) => {
          app.autoRender = !!entry?.isIntersecting;
          if (entry?.isIntersecting) app.renderNextFrame = true;
        });
        io.observe(wrap);

        app.start();
        cleanup = () => {
          ro.disconnect();
          io.disconnect();
          canvas.removeEventListener("pointerdown", onDown);
          canvas.removeEventListener("pointermove", onMove);
          canvas.removeEventListener("pointerup", onUp);
          canvas.removeEventListener("pointercancel", onUp);
          canvas.removeEventListener("wheel", onWheel);
          sceneRef.current = null;
          app.destroy();
        };
      })
      .catch(() => setWebglError(true));
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  // ── regrow the crops when any input changes ──
  const cropKey = `${crop}|${selectedZone}|${fieldResults.map((f) => `${f.r.survivalFraction}:${f.r.canopy}:${f.moisture}`).join(",")}`;
  const rebuildRef = useRef<() => void>(() => {});
  rebuildRef.current = () => {
    const h = sceneRef.current;
    if (!h) return;
    for (const child of [...h.crops.children]) child.destroy();
    h.plants = [];
    h.probeLight = null;
    const variants = [0, 1, 2].map((v) => toMesh(h, plantGeo(crop, v)));
    const dead = toMesh(h, deadGeo());
    const morph = cropNeeds[crop].morphology;
    const baseScale =
      morph === "banana"
        ? 1.25
        : morph === "sugarcane" || morph === "maize"
          ? 1.15
          : morph === "tomato" || morph === "cotton"
            ? 0.95
            : 0.8;
    FIELD_CENTERS.forEach(([cx, cz], fi) => {
      const f = fieldResults[fi]!;
      const stressed = f.r.survivalFraction < 0.48;
      const bed = makeEntity(
        h,
        toMesh(h, bedGeo(f.moisture, stressed)),
        h.crops,
        h.material,
        false,
      );
      bed.setLocalPosition(cx, 0, cz);
      const alive = Math.round(32 * f.r.survivalFraction);
      for (let row = 0; row < 4; row++)
        for (let col = 0; col < 8; col++) {
          const idx = row * 8 + col;
          const isAlive = idx < alive;
          const e = makeEntity(h, isAlive ? variants[(idx + fi) % 3]! : dead, h.crops);
          const vigor = isAlive ? 0.55 + (f.r.canopy / 100) * 0.6 : 1;
          const s = baseScale * vigor * (0.92 + ((idx * 37) % 10) / 60);
          e.setLocalPosition(cx - 1.96 + col * 0.56, 0.25, cz - 1.28 + row * 0.85);
          e.setLocalScale(s, s, s);
          const yaw = (idx * 67 + fi * 31) % 360;
          e.setLocalEulerAngles(0, yaw, 0);
          if (isAlive)
            h.plants.push({ e, phase: idx * 0.7 + fi, yaw, amp: morph === "banana" ? 0.6 : 1 });
        }
      if (f.zoneId === selectedZone) {
        // lime outline around the selected bed and a soil probe with a blinking status light
        const ring = newGeo();
        const hw = FIELD.w / 2 + 0.12,
          hd = FIELD.d / 2 + 0.12;
        box(ring, [0, 0.19, -hd], [hw * 2 + 0.1, 0.05, 0.07], [1, 1, 1]);
        box(ring, [0, 0.19, hd], [hw * 2 + 0.1, 0.05, 0.07], [1, 1, 1]);
        box(ring, [-hw, 0.19, 0], [0.07, 0.05, hd * 2], [1, 1, 1]);
        box(ring, [hw, 0.19, 0], [0.07, 0.05, hd * 2], [1, 1, 1]);
        const r = makeEntity(h, toMesh(h, ring), h.crops, h.glow, false);
        r.setLocalPosition(cx, 0, cz);
        const probe = newGeo();
        prism(probe, [0, 0, 0], 0.04, 0.04, 0.95, 6, PALETTE.metal);
        box(probe, [0, 0.98, 0], [0.32, 0.22, 0.06], hexRgb("#2b3a33"));
        box(probe, [0, 1.13, 0.0], [0.36, 0.03, 0.2], hexRgb("#3c4a44"));
        const pe = makeEntity(h, toMesh(h, probe), h.crops);
        pe.setLocalPosition(cx + FIELD.w / 2 - 0.25, 0.16, cz - FIELD.d / 2 + 0.25);
        const light = newGeo();
        box(light, [0, 0, 0], [0.06, 0.06, 0.03], [1, 1, 1]);
        h.probeLight = makeEntity(h, toMesh(h, light), h.crops, h.glow, false);
        h.probeLight.setLocalPosition(cx + FIELD.w / 2 - 0.25, 1.17, cz - FIELD.d / 2 + 0.29);
      }
    });
    h.app.renderNextFrame = true;
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => rebuildRef.current());
    return () => cancelAnimationFrame(id);
  }, [cropKey]);

  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  useEffect(() => {
    if (sceneRef.current) applyPhase(sceneRef.current, phase, paused);
  }, [phase, paused]);

  const reset = () => {
    setLocation("Nashik, Maharashtra");
    setCrop("Maize");
    setWeather("Current");
    setTimeMode("live");
    setForecastMode("seven-day");
    setMoisture(58);
    setNitrogen(56);
    setPhosphorous(48);
    setPotassium(64);
    setIrrigationAmount(25);
    setIrrigationStart("06:00");
    setIrrigationDuration(20);
    setCustomTemp(27);
    setCustomRain(0);
    setCustomHumidity(65);
    setSelectedZone("Z3");
    setDay(0);
    setPlayingWeek(false);
    resetView();
  };
  const zoomBy = (factor: number) => {
    const t = orbit.current.target;
    t.distance = Math.max(12, Math.min(64, t.distance * factor));
  };
  const resetView = () => {
    orbit.current.target = { yaw: 35, pitch: 30, distance: defaultDistance.current };
  };

  const selected = zones.find((z) => z.id === selectedZone);
  const statusTone =
    result.status === "dead"
      ? "border-red-300/40 bg-red-500/20 text-red-100"
      : result.status === "healthyBand"
        ? "border-lime-300/40 bg-lime-400/15 text-lime-100"
        : "border-amber-300/40 bg-amber-400/15 text-amber-100";

  const controls = (
    <div className="space-y-3.5">
      <Section title="Field">
        <Select
          label="Location"
          value={location}
          onChange={setLocation}
          options={[...Object.keys(locationCoordinates), CUSTOM_LOCATION].map((l) => ({
            value: l,
            label: tr(l),
          }))}
        />
        {location === CUSTOM_LOCATION && (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["Latitude", customLat, setCustomLat],
                ["Longitude", customLon, setCustomLon],
              ] as const
            ).map(([label, value, set]) => (
              <label key={label} className="block text-xs">
                <span className="mb-1 block text-white/55">{tr(label)}</span>
                <input
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => set(e.target.value)}
                  className="h-8 w-full rounded-lg border border-white/12 bg-white/[0.06] px-2.5 text-[0.78rem] text-white focus:border-lime-200/60 focus:outline-none"
                />
              </label>
            ))}
            {!coords && (
              <p className="col-span-2 text-[0.65rem] text-amber-200">
                {tr("Enter a valid latitude and longitude.")}
              </p>
            )}
          </div>
        )}
        <Select
          label="Crop"
          value={crop}
          onChange={(v) => setCrop(v as Crop)}
          options={Object.keys(cropNeeds).map((c) => ({ value: c, label: tr(c) }))}
        />
        <div>
          <span className="mb-1 block text-xs text-white/55">{tr("Zone")}</span>
          <div className="grid grid-cols-3 gap-1.5">
            {zones.map((zone) => (
              <button
                key={zone.id}
                type="button"
                onClick={() => setSelectedZone(zone.id)}
                className={cn(
                  "h-8 rounded-lg border text-[0.7rem] font-medium transition-colors",
                  selectedZone === zone.id
                    ? "border-lime-200/70 bg-lime-200/20 text-white"
                    : "border-white/10 bg-white/[0.04] text-white/60 hover:bg-white/10",
                )}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      (() => {
                        const st = fieldResults.find((f) => f.zoneId === zone.id)?.r.status;
                        return st === "healthyBand"
                          ? "bg-lime-300"
                          : st === "moderate"
                            ? "bg-amber-300"
                            : "bg-red-400";
                      })(),
                    )}
                  />
                  {zone.label.replace("Zone ", "")}
                </span>
              </button>
            ))}
          </div>
        </div>
      </Section>
      <Section title="Weather">
        <Select
          label="Weather scenario"
          value={weather}
          onChange={(v) => setWeather(v as Weather)}
          options={(["Current", "Dry spell", "Heavy rain", "Heat wave"] as const).map((w) => ({
            value: w,
            label: tr(w),
          }))}
        />
        <Select
          label="Forecast horizon"
          value={forecastMode}
          onChange={(v) => setForecastMode(v as ForecastMode)}
          options={[
            { value: "current", label: tr("Current") },
            { value: "seven-day", label: tr("Next 7 days") },
            { value: "custom", label: tr("Custom weather") },
          ]}
        />
        {forecastMode === "custom" && (
          <div className="space-y-2 rounded-xl border border-amber-200/15 bg-amber-100/[0.04] p-2.5">
            <Range
              label="Temperature"
              value={customTemp}
              onChange={setCustomTemp}
              max={50}
              suffix="°C"
            />
            <Range
              label="Rainfall"
              value={customRain}
              onChange={setCustomRain}
              max={80}
              suffix=" mm"
            />
            <Range label="Humidity" value={customHumidity} onChange={setCustomHumidity} />
          </div>
        )}
        <Select
          label="Lighting / time of day"
          value={timeMode}
          onChange={(v) => setTimeMode(v as TimeMode)}
          options={[
            { value: "live", label: tr("Live local time") },
            { value: "sunrise", label: `${tr("Sunrise")} · 06:15` },
            { value: "day", label: `${tr("Daylight")} · 12:30` },
            { value: "sunset", label: `${tr("Sunset")} · 18:10` },
            { value: "night", label: `${tr("Night")} · 23:00` },
          ]}
        />
      </Section>
      <Section title="Soil nutrients · mg/kg">
        <div className="grid grid-cols-3 gap-2.5">
          <Range label="N" value={nitrogen} onChange={setNitrogen} />
          <Range label="P" value={phosphorous} onChange={setPhosphorous} />
          <Range label="K" value={potassium} onChange={setPotassium} />
        </div>
        <Range label="Soil moisture" value={moisture} onChange={setMoisture} />
      </Section>
      <Section title="Irrigation plan">
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs">
            <span className="mb-1 block text-white/55">{tr("Start")}</span>
            <input
              type="time"
              value={irrigationStart}
              onChange={(e) => setIrrigationStart(e.target.value)}
              className="h-8 w-full rounded-lg border border-white/12 bg-white/[0.06] px-2 text-[0.78rem] text-white [color-scheme:dark] focus:border-lime-200/60 focus:outline-none"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block text-white/55">{tr("Duration (min)")}</span>
            <input
              type="number"
              min="1"
              max="180"
              value={irrigationDuration}
              onChange={(e) =>
                setIrrigationDuration(Math.max(1, Math.min(180, Number(e.target.value) || 1)))
              }
              className="h-8 w-full rounded-lg border border-white/12 bg-white/[0.06] px-2 text-[0.78rem] text-white focus:border-lime-200/60 focus:outline-none"
            />
          </label>
        </div>
        <Range
          label="Amount"
          value={irrigationAmount}
          onChange={setIrrigationAmount}
          max={80}
          suffix=" mm"
        />
        <p className="text-[0.66rem] text-sky-200/80">
          {tr(
            "Every day at {0} · {1} mm for {2} min"
              .replace("{0}", irrigationStart)
              .replace("{1}", String(irrigationAmount))
              .replace("{2}", String(irrigationDuration)),
          )}
        </p>
      </Section>
      <div className="flex gap-2 border-t border-white/10 pt-3">
        <button
          type="button"
          onClick={() => setPaused((v) => !v)}
          className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#cdf546] text-[0.75rem] font-semibold text-[#0c371b] transition-colors hover:bg-[#dcfb6e]"
        >
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? tr("Resume motion") : tr("Pause motion")}
        </button>
        <button
          type="button"
          onClick={reset}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 px-2.5 text-[0.75rem] text-white/80 transition-colors hover:bg-white/10"
        >
          <RotateCcw className="size-3.5" /> {tr("Reset")}
        </button>
      </div>
    </div>
  );

  const forecastStrip = (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[0.62rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
          {tr("This week")}
        </span>
        <span className="flex items-center gap-1.5 text-[0.6rem] text-white/45">
          <CloudRain className="size-3.5 text-sky-200/80" />
          {weatherApiLoading
            ? tr("Updating live weather…")
            : weatherApi && weather === "Current" && forecastMode === "seven-day"
              ? tr("Live · Open-Meteo")
              : tr("Scenario values")}
        </span>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {forecast.map((f, i) => {
          const h = weekHealth[i]!;
          const tone =
            h.status === "healthyBand"
              ? "bg-lime-300"
              : h.status === "moderate"
                ? "bg-amber-300"
                : "bg-red-400";
          return (
            <button
              key={f.day}
              type="button"
              onClick={() => {
                setPlayingWeek(false);
                setDay(i);
              }}
              aria-pressed={dayIndex === i}
              className={cn(
                "rounded-lg px-0.5 py-1.5 text-center text-[0.6rem] leading-tight transition-colors",
                dayIndex === i
                  ? "bg-lime-200/20 ring-1 ring-lime-200/70"
                  : "bg-white/[0.06] hover:bg-white/[0.12]",
              )}
            >
              <div className="font-semibold text-white/80">{tr(f.day)}</div>
              <div className="mt-0.5 text-[0.72rem] font-semibold text-amber-200 tabular-nums">
                {f.temperature}°
              </div>
              <div className="text-sky-200/90 tabular-nums">{f.rain} mm</div>
              <div
                className="mx-auto mt-1 h-1 w-7 overflow-hidden rounded-full bg-white/10"
                title={`${h.health}%`}
              >
                <div
                  className={cn("h-full rounded-full", tone)}
                  style={{ width: `${h.health}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <p className="text-[0.62rem] text-white/50">
          {tr("Tap a day to see the field on that day")}
        </p>
        <button
          type="button"
          onClick={() => {
            if (!playingWeek && dayIndex >= 6) setDay(0);
            setPlayingWeek((v) => !v);
          }}
          className="inline-flex items-center gap-1 rounded-full bg-[#cdf546] px-2.5 py-1 text-[0.65rem] font-semibold text-[#0c371b] transition-colors hover:bg-[#dcfb6e]"
        >
          {playingWeek ? <Pause className="size-3" /> : <Play className="size-3" />}
          {playingWeek ? tr("Pause") : tr("Play the week")}
        </button>
      </div>
    </div>
  );

  const resultCard = (
    <div>
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-[0.62rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
          {tr("Plant response")} · {selected ? tr(selected.label) : ""} ·{" "}
          {tr(forecast[dayIndex]!.day)}
        </span>
        <Leaf className="size-4 text-lime-200" />
      </div>
      <div className={cn("mb-3 rounded-lg border px-2.5 py-1.5 text-xs font-semibold", statusTone)}>
        {tr(statusLabel[result.status])}
      </div>
      <div
        className={cn(
          "mb-3 rounded-lg px-2.5 py-2 text-[0.72rem] leading-snug",
          advice.tone === "good"
            ? "bg-lime-300/10 text-lime-50"
            : advice.tone === "warn"
              ? "bg-amber-300/10 text-amber-50"
              : "bg-red-400/15 text-red-50",
        )}
      >
        <span className="mb-0.5 block text-[0.58rem] font-semibold tracking-[0.16em] text-white/50 uppercase">
          {tr("What to do")}
        </span>
        {tr(advice.text)}
        {diseaseWatch && (
          <span className="mt-1 block text-amber-200">
            {tr("Humid weather favours disease: check the leaves, and don't spray before rain.")}
          </span>
        )}
      </div>
      <div className="mb-1 flex justify-between text-xs text-white/60">
        <span>{tr("Surviving stand")}</span>
        <span className="text-lime-200 tabular-nums">
          {Math.round(result.survivalFraction * 32)}/32 ·{" "}
          {tr("{0}% lost".replace("{0}", String(result.deadPercent)))}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-[#cdf546] transition-[width] duration-500"
          style={{ width: `${result.survivalFraction * 100}%` }}
        />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
        {(
          [
            [Droplets, "text-sky-300", result.waterScore, "Water"],
            [Gauge, "text-amber-300", result.nutrientScore, "NPK"],
            [Thermometer, "text-orange-300", result.tempScore, "Thermal"],
          ] as const
        ).map(([Icon, tone, score, label]) => (
          <div key={label} className="rounded-lg bg-white/[0.05] px-2 py-1.5">
            <Icon className={cn("mb-0.5 size-3.5", tone)} />
            <span className="font-semibold tabular-nums">{score}%</span>
            <span className="block text-[0.6rem] text-white/45">{tr(label)}</span>
          </div>
        ))}
      </div>
      <p className="mt-2.5 border-t border-white/10 pt-2 text-[0.62rem] text-white/45">
        {tr(cropNeeds[crop].scientificName)} · {tr("Simulated · not measured")}
      </p>
    </div>
  );

  return (
    <section className="relative isolate -mx-4 overflow-hidden rounded-3xl border border-black/10 bg-[#0d1d14] shadow-[0_30px_60px_-30px_rgba(12,55,27,0.55)] sm:-mx-6 lg:-mx-8">
      <div
        ref={wrapRef}
        className="relative h-[440px] lg:h-[720px]"
        style={{ backgroundImage: PHASE_SKY[phase] }}
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 block h-full w-full cursor-grab touch-none active:cursor-grabbing"
          aria-label={tr(
            "3D simulation of the farm plot; drag to orbit, scroll to zoom, click a field to select it",
          )}
        />
        {webglError && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-white/80">
            {tr("3D view unavailable in this browser. The controls and results below still work.")}
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black/35 to-transparent" />

        <div className="absolute top-3 right-3 z-10 flex items-center gap-2 rounded-full border border-white/15 bg-[#0d1d14]/70 px-3 py-1.5 text-[0.7rem] text-white shadow-lg backdrop-blur-md lg:top-4 lg:right-4">
          <Sun className="size-3.5 text-amber-300" />
          <span>
            {tr(phaseLabel)} · {selectedClock ? formatClock(selectedClock) : "--:--"}
          </span>
          <span className="text-white/35">|</span>
          <span className="max-w-[9rem] truncate">
            {location === CUSTOM_LOCATION && coords ? `${coords[0]}, ${coords[1]}` : tr(location)}
          </span>
        </div>

        <div className="absolute bottom-3 left-1/2 z-10 hidden -translate-x-1/2 items-center gap-3 rounded-full border border-white/12 bg-[#0d1d14]/60 py-1 pr-1 pl-3.5 text-[0.65rem] text-white/70 backdrop-blur-md md:flex lg:bottom-4">
          <span className="flex items-center gap-1">
            <Wind className="size-3" /> {wind} km/h
          </span>
          <span className="flex items-center gap-1">
            <CloudRain className="size-3" /> RH {values.humidity}%
          </span>
          <span>{tr("Drag to orbit · scroll to zoom · click a field")}</span>
          <span className="flex overflow-hidden rounded-full bg-white/10">
            <button
              type="button"
              onClick={() => zoomBy(0.8)}
              className="px-2.5 py-1 text-sm leading-none text-white/90 transition-colors hover:bg-white/20"
              aria-label={tr("Zoom in")}
            >
              +
            </button>
            <button
              type="button"
              onClick={() => zoomBy(1.25)}
              className="border-l border-white/15 px-2.5 py-1 text-sm leading-none text-white/90 transition-colors hover:bg-white/20"
              aria-label={tr("Zoom out")}
            >
              −
            </button>
          </span>
          <button
            type="button"
            onClick={resetView}
            className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-white/85 transition-colors hover:bg-white/20"
          >
            <Crosshair className="size-3" /> {tr("Reset view")}
          </button>
        </div>

        <div className="absolute bottom-3 left-3 z-10 flex gap-1.5 lg:hidden">
          <button
            type="button"
            onClick={resetView}
            className="grid size-8 place-items-center rounded-full border border-white/15 bg-[#0d1d14]/70 text-white backdrop-blur-md"
            aria-label={tr("Reset view")}
          >
            <Crosshair className="size-3.5" />
          </button>
        </div>

        {usingFallback && (
          <div className="absolute top-12 right-3 z-10 rounded-full bg-amber-400/20 px-2.5 py-1 text-[0.6rem] text-amber-100 backdrop-blur-md lg:top-14 lg:right-4">
            {tr("Using the farm profile's last reading until live weather loads")}
          </div>
        )}
      </div>

      {/* Desktop: panels float over the scene. Mobile: they stack below it. */}
      <div className="grid gap-3 p-3 sm:grid-cols-2 lg:contents">
        <div
          className={cn(
            glass,
            "order-3 p-4 sm:col-span-2 lg:absolute lg:top-4 lg:left-4 lg:z-10 lg:w-[300px] lg:overflow-y-auto lg:transition-[transform,opacity] lg:duration-300",
            panelOpen
              ? "lg:max-h-[calc(100%-2rem)] lg:opacity-100"
              : "lg:pointer-events-none lg:-translate-x-[110%] lg:opacity-0",
          )}
        >
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="text-[0.62rem] font-semibold tracking-[0.2em] text-lime-200 uppercase">
                {tr("Control center")}
              </p>
              <p className="mt-0.5 text-[0.68rem] text-white/50">
                {tr("Change an input and the field responds")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              className="hidden size-7 place-items-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white lg:grid"
              aria-label={tr("Hide controls")}
            >
              <X className="size-4" />
            </button>
          </div>
          {controls}
        </div>

        {!panelOpen && (
          <button
            type="button"
            onClick={() => setPanelOpen(true)}
            className="absolute top-4 left-4 z-10 hidden items-center gap-2 rounded-full border border-white/15 bg-[#0d1d14]/75 px-3.5 py-2 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-colors hover:bg-[#0d1d14] lg:inline-flex"
          >
            <SlidersHorizontal className="size-3.5" /> {tr("Show controls")}
          </button>
        )}

        <div
          className={cn(
            glass,
            "order-2 p-3.5 lg:absolute lg:top-16 lg:right-4 lg:z-10 lg:w-[340px]",
          )}
        >
          {forecastStrip}
        </div>
        <div
          className={cn(
            glass,
            "order-1 p-4 lg:absolute lg:right-4 lg:bottom-4 lg:z-10 lg:w-[280px]",
          )}
        >
          {resultCard}
        </div>
      </div>
    </section>
  );
}
