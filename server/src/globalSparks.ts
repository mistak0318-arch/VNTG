import { recordApiCall } from "./apiUsage.js";

/**
 * **해외·환율·선물·코인 줄의 당일 선** (2026-12-04 — 시황 대시보드 키움식 개편).
 *
 * 벤티지가 보낸 키움 증시동향은 다우·나스닥·환율·선물 줄마다 **작은 당일 차트**가 붙어 있다.
 * 우리 글로벌 판(`globalMarket.ts`)은 숫자만 갖고 있어서, 야후 spark 배치로 **하루치 5분봉 종가**를
 * 한꺼번에 받는다. `usFastQuotes` 가 이미 같은 엔드포인트로 현재가만 뽑아 쓰는데, 거기선 선을
 * 버린다 — 여기선 선을 남긴다.
 *
 * 비용: 화면이 묻는 심볼만, 열 개씩 묶어 한 콜. 3분 캐시(줄 하나의 선은 3분이면 충분히 신선하다).
 * 키움 조회는 하나도 안 쓴다.
 */

const SPARK = "https://query1.finance.yahoo.com/v8/finance/spark";
const TTL_MS = 3 * 60_000;
const CHUNK = 10;
/** 그림에 쓸 점 — 5분봉 하루(24시간물 288개)를 이만큼으로 솎는다 */
const MAX_PTS = 96;

export interface SparkLine {
  /** 솎은 종가들 (옛날 → 최신) */
  pts: number[];
  /** 전일 종가 — 점선 기준. 없으면 null */
  prev: number | null;
}

const cache = new Map<string, { at: number; v: SparkLine | null }>();
const inflight = new Map<string, Promise<void>>();

function thin(xs: number[]): number[] {
  if (xs.length <= MAX_PTS) return xs;
  const out: number[] = [];
  const step = (xs.length - 1) / (MAX_PTS - 1);
  for (let i = 0; i < MAX_PTS; i += 1) out.push(xs[Math.round(i * step)]);
  return out;
}

async function fetchChunk(chunk: string[]): Promise<void> {
  try {
    const qs = new URLSearchParams({ symbols: chunk.join(","), range: "1d", interval: "5m" });
    const res = await fetch(`${SPARK}?${qs}`, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
    });
    void recordApiCall("yahoo", "spark", res.ok ? "ok" : res.status === 429 ? "rateLimited" : "failed");
    if (!res.ok) return;
    const body = (await res.json()) as Record<string, { previousClose?: number; chartPreviousClose?: number; close?: (number | null)[] }>;
    for (const sym of chunk) {
      const d = body[sym];
      const pts = (d?.close ?? []).filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0);
      const p = Number(d?.previousClose ?? d?.chartPreviousClose);
      cache.set(sym, {
        at: Date.now(),
        v: pts.length >= 2 ? { pts: thin(pts), prev: Number.isFinite(p) && p > 0 ? p : null } : null,
      });
    }
  } catch {
    /* 한 묶음 실패는 넘어간다 — 줄은 숫자만으로도 읽힌다 */
  }
}

export async function getGlobalSparks(symbols: string[]): Promise<Record<string, SparkLine>> {
  const want = [...new Set(symbols.map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 80);
  const now = Date.now();
  const need = want.filter((s) => {
    const hit = cache.get(s);
    return !hit || now - hit.at >= TTL_MS;
  });
  const jobs: Promise<void>[] = [];
  for (let i = 0; i < need.length; i += CHUNK) {
    const chunk = need.slice(i, i + CHUNK);
    const key = chunk.join(",");
    let job = inflight.get(key);
    if (!job) {
      job = fetchChunk(chunk).finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    jobs.push(job);
  }
  await Promise.all(jobs);
  const out: Record<string, SparkLine> = {};
  for (const s of want) {
    const v = cache.get(s)?.v;
    if (v) out[s] = v;
  }
  if (cache.size > 600) {
    const old = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 200);
    for (const [k] of old) cache.delete(k);
  }
  return out;
}
