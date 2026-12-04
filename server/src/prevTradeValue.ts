import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { alCode } from "./alCode.js";
import { isTradingDay, lastTradingDay } from "./tradingDay.js";

/**
 * **전일 거래대금** — 목록의 「전일 ±%」를 우리가 직접 낸다 (2026-12-04).
 *
 * 벤티지: "거래대금 표시하는 부분에 전일대비 몇 % 인지 보여줘야지?" → 처음엔 ka10095 줄의
 * 「전일比 거래량」 칸을 그대로 실었는데 숫자가 말이 안 됐다 — 삼성SDI 4,292억에 「전일 -98%」
 * (어제가 21조라는 뜻), 셀트리온은 장중에 -63 → -68 → -71 로 **거래가 쌓일수록 내려갔다.**
 * 벤티지: "그거 니가 다시 재구성 해볼 수 있어? 지금 거래대금 나오는 것들 모두."
 *
 * 그래서 **분자와 분모를 우리가 고른다.**
 * - 분자: 화면에 이미 찍힌 거래대금(`tv`, 통합 = KRX+NXT, 억원)
 * - 분모: 그 세션의 **직전 거래일 하루 거래대금** — ka10081 을 `_AL`(통합)로 받아 그날 줄의 `trde_prica`
 *
 * 둘 다 통합이라 기준이 같다. 우리 일봉 원장(`dailyCloses`)은 KRX 만이라 쓰지 않는다 — NXT 몫(셀트리온 31%)이 빠진다.
 *
 * ## 어느 날과 견주나
 * 화면의 거래대금은 **지금 세션**의 것이다. 거래일 08시(NXT 프리) 뒤면 오늘, 그 전·주말·휴장이면 직전 거래일.
 * 분모는 그 세션의 **바로 전 거래일**. 그래서 주말에 봐도 「금요일 ÷ 목요일」이 나온다(0% 가 아니라).
 *
 * ## 조회 예산
 * 지나간 날의 거래대금은 안 바뀐다 → 종목당 **하루 한 번**이면 된다. 화면 요청은 기다리지 않고
 * 있는 것만 싣고, 없는 종목은 줄에 세워 **배경에서 천천히**(0.5초 간격) 받는다. 다음 새로고침부터 찬다.
 * 파일에 남겨 배포·재시작 뒤에도 다시 안 받는다.
 *
 * ## 단위 검산 ([[number-units-verify-by-product]])
 * `trde_prica` 는 백만원으로 알고 있지만 **곱해서 확인한다**: 거래량 × 종가 ÷ 1억 과 견줘
 * 0.5~2배 밖이면 그 값을 버리고 어림값을 쓰며 `단위의심` 을 센다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, "..", "data", "prevTradeValue.json");
const CHART = "/api/dostk/chart";
const GAP_MS = 500;
const QUEUE_MAX = 600;

interface Entry {
  /** 분모 날짜 YYYYMMDD */
  d: string;
  /** 그날 거래대금(억원) */
  tv: number;
}

let client: KiwoomClient | null = null;
const cache = new Map<string, Entry>();
const queue: string[] = [];
const queued = new Set<string>();
let running = false;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export const prevTvStats = {
  캐시: 0,
  대기: 0,
  받음: 0,
  못받음: 0,
  단위의심: 0,
  마지막오류: null as string | null,
  /** 검산용 한 줄 — 종목·날짜·trde_prica 원값·거래량·종가 */
  표본: null as null | { code: string; d: string; prica: number; qty: number; close: number; tv: number },
};

export function initPrevTradeValue(c: KiwoomClient): void {
  client = c;
  if (!loaded) {
    loaded = true;
    void readFile(FILE, "utf8")
      .then((t) => {
        const j = JSON.parse(t.replace(/^﻿/, "")) as Record<string, Entry>;
        for (const [k, v] of Object.entries(j)) if (v && typeof v.tv === "number") cache.set(k, v);
        prevTvStats.캐시 = cache.size;
      })
      .catch(() => undefined);
  }
}

function ymd8(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

/** 지금 화면 거래대금이 속한 세션의 **직전 거래일** (YYYYMMDD) */
export function prevSessionDate(now = new Date()): string {
  const sessionToday = isTradingDay(now) && now.getHours() >= 8;
  const session = sessionToday ? now : new Date(`${lastTradingDay(now)}T12:00:00+09:00`);
  return lastTradingDay(session).replace(/-/g, "");
}

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    /* 오래된 날짜는 버린다 — 열쇠가 하루에 한 벌씩 늘지 않게 */
    const keep = prevSessionDate();
    const out: Record<string, Entry> = {};
    for (const [k, v] of cache) if (v.d === keep) out[k] = v;
    void mkdir(dirname(FILE), { recursive: true })
      .then(() => writeFile(FILE, JSON.stringify(out), "utf8"))
      .catch(() => undefined);
  }, 5_000);
}

async function fetchOne(code: string, want: string): Promise<void> {
  if (!client) return;
  const base = ymd8(new Date());
  const { data } = await client.request<{ stk_dt_pole_chart_qry?: Record<string, unknown>[] }>(CHART, "ka10081", {
    stk_cd: alCode(code),
    base_dt: base,
    upd_stkpc_tp: "1",
  });
  const rows = Array.isArray(data.stk_dt_pole_chart_qry) ? data.stk_dt_pole_chart_qry : [];
  const r = rows.find((x) => String(x.dt ?? "") === want);
  if (!r) {
    /* 그날 거래가 없던 종목(신규상장·정지) — 0 으로 적어 두면 「+∞%」가 되니 비워 둔다 */
    prevTvStats.못받음 += 1;
    return;
  }
  const prica = num(r.trde_prica);
  const qty = num(r.trde_qty);
  const close = num(r.cur_prc);
  let tv = prica / 100; // 백만원 → 억원
  const est = (qty * close) / 1e8;
  if (est > 0 && (tv <= 0 || tv / est < 0.5 || tv / est > 2)) {
    prevTvStats.단위의심 += 1;
    tv = est;
  }
  if (!prevTvStats.표본 || code === "005930") prevTvStats.표본 = { code, d: want, prica, qty, close, tv: Math.round(tv) };
  if (tv > 0) {
    cache.set(code, { d: want, tv });
    prevTvStats.받음 += 1;
    prevTvStats.캐시 = cache.size;
    scheduleSave();
  }
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0) {
      const code = queue.shift()!;
      queued.delete(code);
      prevTvStats.대기 = queue.length;
      const want = prevSessionDate();
      if (cache.get(code)?.d === want) continue;
      try {
        await fetchOne(code, want);
      } catch (e) {
        prevTvStats.못받음 += 1;
        prevTvStats.마지막오류 = `${code}: ${String((e as Error)?.message ?? e).slice(0, 120)}`;
      }
      await new Promise((r) => setTimeout(r, GAP_MS));
    }
  } finally {
    running = false;
    prevTvStats.대기 = 0;
  }
}

/**
 * 줄마다 `prevTv`(억원)·`pvr`(전일 대비 %)를 붙인다. 없는 종목은 배경 줄에 세운다.
 * 오늘 거래대금이 없거나(0·null) 분모가 없으면 둘 다 null — 「모른다」를 0% 로 보이지 않는다.
 */
export function attachPrevTv<T extends { code: string }>(rows: T[]): (T & { prevTv: number | null; pvr: number | null })[] {
  const want = prevSessionDate();
  const missing: string[] = [];
  const out = rows.map((r) => {
    const hit = cache.get(r.code);
    const prevTv = hit && hit.d === want ? hit.tv : null;
    if (prevTv === null && /^[0-9A-Z]{6}$/i.test(r.code)) missing.push(r.code);
    const tv = (r as unknown as { tv?: unknown }).tv;
    const pvr = typeof tv === "number" && tv > 0 && prevTv !== null && prevTv > 0 ? (tv / prevTv) * 100 - 100 : null;
    return { ...r, prevTv: prevTv === null ? null : Math.round(prevTv), pvr };
  });
  if (client && missing.length > 0) {
    for (const c of missing) {
      if (queued.has(c) || queue.length >= QUEUE_MAX) continue;
      queued.add(c);
      queue.push(c);
    }
    prevTvStats.대기 = queue.length;
    void drain();
  }
  return out;
}
