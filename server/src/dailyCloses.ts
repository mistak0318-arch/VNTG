import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dropPhantomToday } from "./candleGuard.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { doneToday, markToday } from "./dayMark.js";
import { loadThemes } from "./naverThemes.js";
import { getCommonStockCodes } from "./stockListCache.js";
import { MIN, afterMarketEra, dayFullySettled } from "./marketHours.js";
import { isTradingDate, isTradingDay } from "./tradingDay.js";
import { getKrxPrices, getMarketSnapshot } from "./marketSnapshot.js";

/**
 * 전종목 일봉 종가 캐시 — **누적 수익률의 바탕.**
 *
 * ## 왜 필요한가
 *
 * 테마의 5일·20일 누적을 내려면 과거 값이 있어야 하는데, 방법이 둘뿐이었다:
 *   ① 오늘부터 하루 한 줄씩 쌓는다 → **닷새를 기다려야** 첫 값이 나온다
 *   ② 종목마다 일봉을 받는다 → 6,430종목이면 그만큼 조회다
 *
 * ②를 **하루 한 번만** 하면 된다는 게 이 파일이다. 종목이 여러 테마에 겹치므로
 * 중복을 빼면 3,000종목 안팎이고, 초당 5건 제한으로 10분이면 한 바퀴다.
 * 한 번 받아 두면 그 뒤로는 **조회 0회**로 5일·20일·60일을 전부 낼 수 있다.
 *
 * 그리고 이 캐시는 테마만 쓰는 게 아니다 — 신호등의 테마 기준도, 시세분석의
 * 누적등락률도 같은 값을 본다. 같은 자로 재야 화면끼리 말이 어긋나지 않는다.
 *
 * ## 언제 받나
 *
 * **장 마감 뒤 하루 한 번** — 09/13 까지 16시 이후, 09/14 부터는 애프터마켓이 끝난 **20시 뒤**
 * (2026-09-12 KRX 애프터마켓 개편. 판정은 `marketHours.dayFullySettled`). 장중에 받으면 그날
 * 종가가 아직 아니라서, 다음 날 다시 받을 때까지 어제와 오늘이 섞인 값을 쓰게 된다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, "..", "data");
const FILE = join(DIR, "dailyCloses.json");

const CHART = "/api/dostk/chart";
/**
 * 종목 하나가 갖고 있을 **거래일 수**.
 *
 * ## 70 → 400 (2026-09-01 오전) — **조회가 안 늘었다**
 *
 * 70 이던 것은 「60일 누적까지 보니 넉넉히」라는 이유였다. 그런데 이 캐시는
 * **표본 백테스트의 테마 렌즈**도 쓴다. 거기서 되짚는 구간이 400거래일인데
 * 캐시가 70일뿐이라, 테마 강세는 **최근 60여 일로만 채점되고 있었다.**
 *
 * `ka10081` 은 한 번에 400개 넘게 준다. 그러니 70 은 **받아 놓고 잘라 버리던
 * 값**이었다.
 *
 * ## 400 → 설정값 (2026-09-01 오후)
 *
 * 벤티지: "일단 공짜고 용량 문제 없으니 빠짐없이 죄다 수집하자."
 * "최대 5년치 약 100기가 정도로 두고 5년 지나면 앞에것부터 지워나가는 로직."
 *
 * ⚠️ **한 번 받을 때 오는 것은 한 응답분이다.** 이 값을 5년으로 올려도 과거가
 * 저절로 채워지지 않는다 — 응답이 주는 만큼만 있고, 그다음부터 **하루하루
 * 쌓이면서** 늘어난다. 그래서 옛 값을 **버리지 않고 이어 붙이는** 것이 핵심이다
 * (예전에는 매번 새 응답으로 통째로 갈아치웠다).
 */
export const BAR_KEEP_DEFAULT = 500; // 약 2년(거래일)
export const BAR_KEEP_MAX = 1300; // 약 5년

function keepDays(): number {
  const raw = Number(process.env.VNTG_BAR_KEEP);
  if (!Number.isFinite(raw) || raw <= 0) return BAR_KEEP_DEFAULT;
  return Math.min(Math.round(raw), BAR_KEEP_MAX);
}

/**
 * 하루치 봉 — **받아 놓고 버리던 것들이다.**
 *
 * 예전에는 종가만 남겼다. `ka10081` 응답에는 시가·고가·저가·거래량이 **같이
 * 들어 있는데** 그걸 그대로 흘려보내고 있었다. 그래서 「위쪽 매물 부담」을
 * 전종목에 걸 수가 없었고(고가·저가·거래량이 필요하다), 전종목 사전훑기에서는
 * 날짜 비중으로 **근사**할 수밖에 없었다.
 *
 * 조회는 한 톨도 안 는다. 파일만 커진다 — 종가만 400일이 5.2MB 였으니
 * 다섯 값 5년치도 130MB 안팎이다.
 */
export interface DayBar {
  /** YYYYMMDD */
  d: string;
  o: number;
  h: number;
  l: number;
  /**
   * **정규장 종가** — 뜻이 고정돼 있다 (2026-09-12, KRX 애프터마켓 개편).
   *
   * 신호등 표본·검증표·백테스트가 전부 이 칸을 「정규장 종가」로 알고 쌓여 있다. 9/14 부터
   * 16:00~20:00 이 실거래가 돼도 **여기 뜻은 안 바꾼다** — 바꾸면 9/14 를 경계로 과거와 안 맞는다.
   * 애프터 종가는 아래 `ca` 로 따로 쌓고, 무엇을 쓸지는 나중에 정한다(벤티지 2026-09-12:
   * "둘 다 쌓고 나중에 정한다"). 화면·신호등은 당분간 `c` 다.
   */
  c: number;
  /** 거래량(주) */
  v: number;
  /**
   * **애프터마켓 종가** (9/14~). 옵션이라 **옛 줄은 그대로 읽힌다** — 없으면 「안 쟀다」이지
   * 「0 이다」가 아니다. 같은 날을 두 번 받았고 두 값이 달랐을 때만 채워진다(`mergeBars`).
   */
  ca?: number;
}

interface Store {
  /** 마지막으로 한 바퀴 돈 시각 (ISO) */
  builtAt: string;
  /** 종목코드 → 종가 배열 (옛날 → 최신). `bars` 에서 파생한다 */
  closes: Record<string, number[]>;
  /** 종목코드 → 일봉 (옛날 → 최신) */
  bars?: Record<string, DayBar[]>;
}

const EMPTY: Store = { builtAt: "", closes: {}, bars: {} };
let cache: Store | null = null;

/**
 * **읽는 중이면 그 약속을 같이 기다린다** (2026-10-07 — 서버가 반복해서 죽던 진짜 원인).
 *
 * 예전엔 `if (cache) return cache` 뒤에 곧바로 `await readFile` 이었다. 그 사이는 **캐시가 아직 빈 구간**이라,
 * 그동안 들어온 요청이 **저마다 84MB 파일을 읽고 저마다 JSON.parse** 했다. 종목 상세 한 번에 이 함수를 부르는
 * 경로가 여러 곳이고(열다섯 곳 넘는다) 화면을 빠르게 여러 개 띄우면 동시 요청이 수십이라 —
 * 84MB × 수십 = **수 GB**. 실측(10/07 00:25): 30초 만에 heap +680MB, 곧 `FATAL ERROR ... heap out of memory`.
 *
 * 한 번만 읽게 하면 끝난다. 캐시가 찰 때까지 들어온 요청은 **같은 약속**을 받아 기다린다.
 */
let loading: Promise<Store> | null = null;

/**
 * **마지막으로 쓴 때** (2026-10-29) — 안 쓰는 동안 미리 놓으려고 적어 둔다.
 * 자세한 사정은 `signalSamples.dropSamplesIfIdle` 머리말.
 */
let lastUse = 0;

export async function loadCloses(): Promise<Store> {
  lastUse = Date.now();
  if (cache) return cache;
  if (loading) return loading;
  loading = readOnce().finally(() => {
    loading = null;
  });
  return loading;
}

/**
 * 안 쓴 지 `idleMs` 를 넘었으면 놓는다 — **이 서버에서 되찾을 수 있는 가장 큰 덩어리**다.
 *
 * ⚠️ 읽는 중(`loading`)이면 안 건드린다. 그 약속을 기다리는 요청들이 있다.
 */
export function dropClosesIfIdle(idleMs: number): number {
  if (!cache || loading || lastUse === 0) return 0;
  if (Date.now() - lastUse < idleMs) return 0;
  const had = Object.keys(cache.bars ?? {}).length;
  cache = null;
  return had;
}

/**
 * 캐시를 놓는다 — **메모리가 빡빡할 때 되찾을 수 있는 가장 큰 덩어리**다 (2026-10-07).
 * 수백 MB 를 한 번에 돌려주고, 다음에 필요하면 다시 읽는다(단일 비행이라 그때도 한 번만 읽는다).
 */
export function dropClosesCache(): number {
  const had = cache ? Object.keys(cache.bars ?? {}).length : 0;
  cache = null;
  return had;
}

async function readOnce(): Promise<Store> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(await readFile(FILE, "utf-8")) as Store;
    const bars = raw.bars && typeof raw.bars === "object" ? raw.bars : {};
    /*
     * `closes` 는 **파생값**이다 (2026-09-01). 옛 파일에는 `closes` 만 있으므로
     * 그건 그대로 읽고, 새 파일에는 `bars` 에서 만든다 — 두 벌로 저장하면
     * 파일이 두 배가 되고, 무엇보다 **둘이 어긋날 수 있다.**
     */
    const closes: Record<string, number[]> =
      Object.keys(bars).length > 0
        ? Object.fromEntries(Object.entries(bars).map(([k, v]) => [k, v.map((b) => b.c)]))
        : raw.closes && typeof raw.closes === "object"
          ? raw.closes
          : {};
    cache = { builtAt: String(raw.builtAt ?? ""), closes, bars };
  } catch {
    cache = EMPTY;
  }
  return cache;
}

/**
 * 종목 하나의 일봉 — **없으면 빈 배열.**
 *
 * 옛 파일(종가만)로 도는 동안에는 비어 있다. 부르는 쪽은 그때 예전 방식으로
 * 물러설 수 있어야 한다 — 「없다」를 「0」으로 읽으면 안 된다.
 */
export async function loadBars(code: string): Promise<DayBar[]> {
  const { bars } = await loadCloses();
  return bars?.[code] ?? [];
}

/** 캐시가 일봉까지 들고 있나 — 화면이 「아직 종가만 있습니다」를 말할 수 있게 */
export async function hasBars(): Promise<{ codes: number; withBars: number }> {
  const s = await loadCloses();
  return { codes: Object.keys(s.closes).length, withBars: Object.keys(s.bars ?? {}).length };
}

/**
 * 종목 하나의 최근 N일 누적 수익률(%).
 *
 * 종가가 모자라면 `null` — **짧은 걸로 대신 세지 않는다.** 사흘치로 「5일 누적」을
 * 만들면 그건 다른 값이다.
 */
export function cumOf(closes: number[] | undefined, days: number): number | null {
  if (!closes || closes.length < days + 1) return null;
  const from = closes[closes.length - 1 - days];
  const to = closes[closes.length - 1];
  return from > 0 ? ((to - from) / from) * 100 : null;
}

/** 며칠 전 대비 올랐나 — 하루하루의 등락을 세려고 */
export function dailyRates(closes: number[] | undefined, days: number): number[] {
  if (!closes || closes.length < 2) return [];
  const win = closes.slice(-(days + 1));
  const out: number[] = [];
  for (let i = 1; i < win.length; i++) {
    if (win[i - 1] > 0) out.push(((win[i] - win[i - 1]) / win[i - 1]) * 100);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 받아오기                                                            */
/* ------------------------------------------------------------------ */

/**
 * 캐시에 담을 ETF 코드들 — `etfHolders` 가 이미 들고 있는 것을 재사용한다.
 *
 * 「어느 종목을 어느 ETF 가 담았나」를 뒤집어 ETF 쪽 코드만 모은다. 파일에서
 * 읽으므로 조회가 0회다. 파일이 없으면 빈 배열이라 캐시가 예전처럼 돈다.
 */
async function etfCodeList(): Promise<string[]> {
  try {
    const { readFile: rf } = await import("node:fs/promises");
    const raw = JSON.parse(await rf(join(DIR, "etfHolders.json"), "utf-8")) as {
      byStock?: Record<string, { code?: string }[]>;
    };
    const out = new Set<string>();
    for (const list of Object.values(raw.byStock ?? {})) {
      for (const h of list) if (h.code) out.add(h.code);
    }
    return [...out];
  } catch {
    return [];
  }
}

let running: Promise<Store> | null = null;
let progress = { done: 0, total: 0 };

export function closesProgress() {
  return { ...progress, running: running !== null };
}

function n(v: unknown): number {
  const x = Number(String(v ?? "").replace(/[+,\s]/g, ""));
  return Number.isFinite(x) ? x : 0;
}

async function fetchOne(client: KiwoomClient, code: string): Promise<DayBar[]> {
  const base = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  const res = await client.request<Record<string, unknown>>(CHART, "ka10081", {
    stk_cd: code,
    base_dt: base,
    upd_stkpc_tp: "1",
  });
  const rows = dropPhantomToday((res.data?.stk_dt_pole_chart_qry ?? []) as Record<string, unknown>[]);
  /*
   * **다섯 값을 다 담는다** (2026-09-01). 예전에는 종가만 뽑고 나머지를 버렸다 —
   * 같은 응답에 들어 있는데도. 그 탓에 「위쪽 매물 부담」을 전종목에 걸 수 없어
   * 사전훑기에서 날짜 비중으로 근사할 수밖에 없었다. 조회는 한 톨도 안 는다.
   */
  return rows
    .map((r) => ({
      d: String(r.dt ?? ""),
      o: Math.abs(n(r.open_pric)),
      h: Math.abs(n(r.high_pric)),
      l: Math.abs(n(r.low_pric)),
      c: Math.abs(n(r.cur_prc)),
      v: Math.abs(n(r.trde_qty)),
    }))
    .filter((b) => /^\d{8}$/.test(b.d) && b.c > 0)
    /* 응답은 최신 → 옛날 순이다. 뒤집어 옛날 → 최신으로 둔다 */
    .reverse();
}

/**
 * 받은 것과 갖고 있던 것을 **이어 붙인다** — 이 함수가 「5년치」의 핵심이다.
 *
 * ⚠️ 예전에는 새 응답으로 **통째로 갈아치웠다.** 그래서 보관 일수를 아무리 늘려도
 * 한 응답이 주는 만큼(400봉 남짓)에서 멈춘다 — 과거가 저절로 생기지 않기 때문이다.
 * 옛 값을 남기고 겹치는 날짜만 새 값으로 덮으면, 하루하루 지날수록 **뒤로 자란다.**
 *
 * 겹치는 날은 **새 값이 이긴다.** 수정주가(`upd_stkpc_tp:"1"`)라 액면분할·유상증자가
 * 있으면 과거 값이 통째로 다시 계산돼 온다 — 옛 값을 남기면 그 종목만 눈금이
 * 어긋난 채로 남는다.
 *
 * ⚠️ 다만 **분할 전후가 섞인 구간**은 남는다. 응답이 닿지 않는 오래된 날은 옛
 * 눈금 그대로다. 그 종목의 아주 오래된 값은 그만큼 못 믿는다 — 5년을 쌓기로 한
 * 이상 피할 수 없는 대가이고, 숨기지 않는다.
 *
 * ## ⚠️ **딱 하루만 예외** — 애프터 값이 정규장 종가를 덮지 않게 (2026-09-12)
 *
 * 9/14 부터 16:00~20:00 이 KRX 애프터마켓(실거래)이다. 같은 날을 두 번 받으면
 * (정규장 뒤 한 번 · 애프터 뒤 한 번) 나중 응답의 종가가 먼저 받은 정규장 종가를
 * **조용히 덮는다.** `c` 는 정규장 종가라는 뜻으로 표본·검증표·백테스트가 쌓여 있으니
 * 뜻이 바뀌면 9/14 를 경계로 과거와 안 맞는다.
 *
 * 그래서 `opts.afterEraDay` 로 **그날 하루만** 먼저 받은 종가를 `c` 에 남기고 새 종가를
 * `ca` 에 따로 적는다. 시·고·저·거래량은 애프터까지 포함한 쪽이 그날의 전부라 새 값을 쓴다.
 * 나머지 날짜는 예전 그대로 **새 값이 이긴다**(수정주가 때문에 반드시 그래야 한다).
 */
export function mergeBars(
  oldBars: DayBar[],
  got: DayBar[],
  keep: number,
  /**
   * 그날(YYYYMMDD)만 정규장 종가를 지킨다. 9/13 까지는 안 준다 — 주면 안 된다.
   *
   * `regularClose` 는 **15:40 에 따로 찍어 둔 그 종목의 정규장 종가**다(`captureRegularCloses`).
   * 이게 있으면 먼저 받은 줄이 있든 없든 `c` 가 정규장 종가로 고정된다 — 일봉을 하루 한 번만
   * 받아도(20:10) 두 값이 다 남는다. 없으면 예전처럼 「먼저 받은 값이 정규장」으로 본다.
   */
  opts?: { afterEraDay?: string; regularClose?: number },
): DayBar[] {
  if (got.length === 0) return oldBars.slice(-keep);
  const by = new Map<string, DayBar>();
  for (const b of oldBars) by.set(b.d, b);
  for (const b of got) {
    const prev = by.get(b.d);
    if (opts?.afterEraDay && b.d === opts.afterEraDay) {
      /* 15:40 에 찍어 둔 정규장 종가가 있으면 그것이 `c` 다 — 없으면 먼저 받은 값 */
      const reg = opts.regularClose && opts.regularClose > 0 ? opts.regularClose : prev && prev.c > 0 ? prev.c : 0;
      if (reg > 0 && reg !== b.c) {
        by.set(b.d, { ...b, c: reg, ca: b.c });
        continue;
      }
    }
    /*
     * (2026-09-18 전수검증 A7) **어제 이전의 애프터 시대 줄**은 `c`(정규장)·`ca`(애프터)를 지킨다. 위 예외는 「오늘」
     * 하루뿐이라, 다음 날 응답이 어제 줄을 통째로 덮으면 `c` 가 애프터 포함 종가로 바뀌고 `ca` 는 사라졌다 —
     * 표본·검증표가 쌓인 `c` 의 뜻이 하루 지나면 조용히 바뀌던 것. 시·고·저·거래량은 새 값(수정주가)을 쓴다.
     */
    /* 새 종가가 옛 애프터 종가와 딴판이면(수정주가·액면 변경) 옛 c 를 지키면 안 된다 — 0.5% 안일 때만 지킨다 */
    if (b.d !== opts?.afterEraDay && prev && prev.ca !== undefined && prev.ca > 0 && prev.c > 0 && Math.abs(b.c / prev.ca - 1) < 0.005) {
      by.set(b.d, { ...b, c: prev.c, ca: prev.ca });
      continue;
    }
    by.set(b.d, b); // 새 값이 이긴다
  }
  return [...by.values()].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)).slice(-keep);
}

/* ------------------------------------------------------------------ */
/* 정규장 종가 찍어 두기 (9/14~)                                         */
/* ------------------------------------------------------------------ */

const RC_DIR = join(DIR, "regularCloses");

/**
 * **15:40 에 전종목 정규장 종가를 찍어 둔다** (2026-09-12).
 *
 * ## 왜 필요한가
 *
 * 9/14 부터 일봉은 두 번 돈다 — 15:55 정규 회차(정규장 기준)와 20:10 마무리(애프터 포함, 9/16 부터).
 * 그런데 그 응답의 종가는 **애프터까지 포함한 값**이다 — 그대로 쓰면 `c`(정규장 종가라는 뜻으로
 * 표본·검증표·백테스트가 쌓여 있는 칸)가 9/14 를 경계로 조용히 뜻이 바뀐다.
 *
 * 일봉을 하루 두 번 받으면 되지만 3,900종목 × 220ms 짜리 한 바퀴를 두 번 도는 값이다.
 * **전종목 스냅샷**(`getMarketSnapshot`, 업종별 조회 몇 십 번)이면 같은 것을 훨씬 싸게 얻는다 —
 * 필요한 건 그 시각의 현재가 하나뿐이다.
 *
 * 날짜별 파일로 남긴다. 20:10 에 일봉을 받을 때 `mergeBars` 가 이 값을 `c` 로 박고 응답 종가를
 * `ca` 로 옮긴다. 파일이 없으면(서버가 꺼져 있었다면) 예전 규칙으로 떨어진다 — 그때는 `c` 가
 * 애프터 종가가 되므로, 그날 줄은 `ca` 가 비어 「둘을 못 갈랐다」가 드러난다.
 */
export async function captureRegularCloses(client: KiwoomClient): Promise<number> {
  const date = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  if (!afterMarketEra(date)) return 0; // 9/13 까지는 일봉 한 바퀴가 곧 정규장 종가다
  /*
   * **휴장일엔 안 찍는다** (2026-09-21 — 벤티지: "두산에너빌리티 종가가 왜 다 다른거야").
   *
   * 여태 요일을 안 봐서 **토·일에도 파일이 생겼다**. 그 시각 키움이 주는 현재가는 금요일의 마지막
   * 체결가 — 9/14 부터는 그게 **애프터 종가**다. 그래서 `2026-09-19.json`·`2026-09-20.json` 에
   * 두산에너빌리티가 85,700(금요일 애프터 종가)으로 들어갔다. 금요일 정규장 종가는 84,900 이다.
   *
   * 그 결과 월요일 종목상세의 「정규장 종가 · 전일 대비」가 **금요일 애프터 기준**으로 나왔다 —
   * 85,300 이 +0.47% 가 아니라 −0.47% 로, 오른 날이 내린 날로 보였다. 월요일 아침 NXT 프리의
   * 괴리율 기준값도 같은 파일을 본다.
   */
  if (!isTradingDay(new Date(`${date}T12:00:00+09:00`))) return 0;
  /*
   * ⚠️ **KRX 가격으로 찍는다** (2026-09-14 고침). 처음엔 시황 스냅샷(통합 KRX+NXT)을 썼는데,
   * 15:30~16:00 엔 KRX 가 닫히고 NXT 만 돌아서 **통합 가격이 곧 NXT 의 그 시각 값**이었다.
   * 「정규장 종가」라고 적은 파일에 NXT 15시 40~50분 값이 들어간 셈이다. KRX 로만 받으면
   * 그 시간 KRX 가격이 곧 정규장 종가다.
   */
  const krx = await getKrxPrices(client).catch(() => new Map<string, number>());
  const out: Record<string, number> = {};
  for (const [code, p] of krx) out[code] = p;
  /*
   * KRX 조회가 통째로 비면 **예전 방식(통합 스냅샷)으로라도** 찍는다. 아예 안 찍으면 20:10 일봉의 `c` 가
   * 애프터 종가로 덮여 더 크게 틀린다 — 조금 섞인 값이 없는 값보다 낫다. 대신 파일에 그렇게 적는다.
   * 8/26 전에는 이 TR 이 `stex_tp: "1"` 을 썼고 그 주석이 「통합은 마감 후 NXT 값을 준다」였다 — 경고는 있었다.
   */
  let source: "KRX" | "통합(대체)" = "KRX";
  if (Object.keys(out).length === 0) {
    source = "통합(대체)";
    const snap = await getMarketSnapshot(client);
    for (const [code, st] of snap.byCode) {
      const p = Math.abs(Number(st.price));
      if (Number.isFinite(p) && p > 0) out[code] = p;
    }
    console.warn("[일봉] KRX 조회가 비어 정규장 종가를 통합 스냅샷으로 대신 찍음 — NXT 값이 섞일 수 있다");
  }
  /*
   * **같은 날 파일과 합친다 — 줄어들지 않는다** (2026-12-08 — 벤티지: "애프터 왜 표시 안 되냐").
   *
   * 15:40 에 두 박자(30분 틱 · 1분 틱)가 각각 찍는다. 12/08 은 첫 번째가 2,622종목, 두 번째가 **2,143종목**
   * 이었고 두 번째가 파일을 **통째로 덮었다** — 업종 조회 몇 개가 조용히 빈 배열로 끝난 것이다
   * (`getKrxPrices` 는 업종 하나가 실패해도 던지지 않는다). SK하이닉스·삼성전자가 빠져 거래대금 상위 100 중
   * 38개만 애프터가 떴고, 20:10 일봉이 빠진 종목의 `c` 를 애프터 종가로 굳힐 뻔했다.
   * 이제 이미 찍힌 값 위에 이번 값을 얹는다. KRX 값이 아닌 「통합(대체)」로는 KRX 로 찍힌 파일을 덮지 않는다.
   */
  let prevCount = 0;
  try {
    const old = JSON.parse(await readFile(join(RC_DIR, `${date}.json`), "utf-8")) as { source?: string; closes?: Record<string, number> };
    const oc = old.closes ?? {};
    prevCount = Object.keys(oc).length;
    if (source !== "KRX" && old.source === "KRX" && prevCount > 0) return prevCount;
    for (const [code, p] of Object.entries(oc)) if (!(code in out)) out[code] = p;
  } catch {
    /* 오늘 첫 번째 — 합칠 것이 없다 */
  }
  const n = Object.keys(out).length;
  if (n === 0) return 0;
  if (krx.size > 0 && krx.size < prevCount) console.warn(`[일봉] 정규장 종가 이번 조회 ${krx.size}종목 — 앞서 찍은 ${prevCount}종목보다 적어 합쳐서 남김`);
  await mkdir(RC_DIR, { recursive: true });
  await writeFile(join(RC_DIR, `${date}.json`), JSON.stringify({ at: new Date().toISOString(), source, closes: out }), "utf-8");
  console.log(`[일봉] 정규장 종가 ${n}종목 찍음 (${date}, ${source})`);
  return n;
}

/** 그날 찍어 둔 정규장 종가 — 없으면 빈 map */
/**
 * **종목 하나의 정규장 종가와 그 앞 장 것** (2026-09-14 — 벤티지: "종목상세에 정규장 종가 애프터장 종가를
 * 구분해서 표시해야겠다. 지금 계속 애프터장 시세가 최신 시세로만 보이니까 얘가 정규장에서 어땠는지를 모르네").
 *
 * 종목 상세가 **1초마다** 부르는 자리라 파일을 매번 읽지 않는다 — 1분 들고 있는다(파일은 하루 한 번 바뀐다).
 * 앞 장 것은 「정규장에서 몇 % 로 마감했나」를 내는 데 쓴다. 파일이 9/14 부터라 그 전 날짜는 없다 — 없으면 null.
 */
let rcMem: { at: number; key: string; cur: { date: string; closes: Map<string, number> } | null; prev: { date: string; closes: Map<string, number> } | null } | null = null;

export async function regularCloseOf(
  code: string,
  today: string,
): Promise<{ date: string; close: number; prevDate: string | null; prevClose: number | null } | null> {
  if (!rcMem || rcMem.key !== today || Date.now() - rcMem.at > 60_000) {
    const cur = await latestRegularCloses(today);
    let prev: typeof cur = null;
    if (cur) {
      const d = new Date(`${cur.date}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      prev = await latestRegularCloses(d.toISOString().slice(0, 10));
    }
    rcMem = { at: Date.now(), key: today, cur, prev };
  }
  const close = rcMem.cur?.closes.get(code);
  if (!rcMem.cur || !close) return null;
  return {
    date: rcMem.cur.date,
    close,
    prevDate: rcMem.prev?.date ?? null,
    prevClose: rcMem.prev?.closes.get(code) ?? null,
  };
}

/**
 * **그 날짜까지 중 가장 최근의 정규장 종가** (2026-09-14).
 *
 * 「정규장 종가 대비 장외 괴리율」이 기준으로 쓴다. 아침(08:00~09:00 NXT 프리)에는 오늘 파일이
 * 아직 없으므로 **앞 장**의 파일이 잡힌다 — 그게 맞는 기준이다. 저녁엔 15:40 에 찍힌 오늘 파일이다.
 * 파일이 있는 날이 곧 장이 선 날이라 영업일 계산을 따로 안 한다. 없으면 `null`.
 */
export async function latestRegularCloses(onOrBefore: string): Promise<{ date: string; closes: Map<string, number> } | null> {
  let names: string[] = [];
  try {
    names = await readdir(RC_DIR);
  } catch {
    return null;
  }
  /*
   * ⚠️ **거래일 파일만 본다** (2026-09-21). 위 주석의 「파일이 있는 날이 곧 장이 선 날」이라는 전제가
   * 깨져 있었다 — 찍는 쪽이 요일을 안 봐서 주말 파일이 쌓였다. 찍는 쪽은 고쳤지만 **이미 생긴
   * 주말 파일**(9/19·9/20 …)이 남아 있으므로 고르는 쪽에서도 거른다. 지우지 않고 건너뛴다.
   */
  const dates = names
    .map((n) => n.replace(/\.json$/, ""))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= onOrBefore && isTradingDate(d))
    .sort();
  const date = dates[dates.length - 1];
  if (!date) return null;
  const closes = await loadRegularCloses(date);
  return closes.size > 0 ? { date, closes } : null;
}

export async function loadRegularCloses(date: string): Promise<Map<string, number>> {
  try {
    const raw = await readFile(join(RC_DIR, `${date}.json`), "utf-8");
    const j = JSON.parse(raw) as { closes?: Record<string, number> };
    return new Map(Object.entries(j.closes ?? {}));
  } catch {
    return new Map();
  }
}

/**
 * 테마에 든 **모든 국내 종목**의 일봉을 받아 저장한다.
 *
 * 실패한 종목은 건너뛰고 계속한다 — 하나 때문에 열 분짜리 작업이 없던 일이 되면
 * 그게 더 나쁘다. 이미 받아 둔 종목의 값은 실패해도 지우지 않는다.
 */
/**
 * @param opts.force **오늘 이미 받은 종목도 다시 받는다** (2026-09-16 점검에서 추가).
 *   아래 `doneToday` 는 재시작 이어받기용 가드인데, 15:55 회차가 `builtAt` 을 오늘로 박아 두면
 *   20:10 「일봉 마무리」가 **전 종목을 건너뛰고 즉시 끝났다** — 애프터 시·고·저·거래량이 영영 안 들어오고
 *   `ca`(애프터 종가)도 한 번도 안 채워지는데 「✅ 2,8xx종목」으로 성공처럼 남았다. 마무리 회차는 force 다.
 */
export async function buildCloses(client: KiwoomClient, opts: { force?: boolean } = {}): Promise<Store> {
  /* (2026-09-18 전수검증 A19) force 는 도는 중이면 조용히 그 결과에 얹혀 끝났다 — 끝나길 기다렸다가 제 몫을 돈다 */
  while (running) {
    if (!opts.force) return running;
    await running.catch(() => undefined);
  }
  running = (async () => {
    const themes = await loadThemes();
    /*
     * **ETF 도 받는다** (2026-09-01).
     *
     * 「ETF 뒷배」 기준이 표본에서 채점 밖이던 이유가 이것이다 — 캐시에 ETF 가
     * 아예 없어서 과거 등락률을 낼 수 없었다(069500·102110·229200 확인).
     *
     * ⚠️ ETF 코드는 **숫자가 아니다** — `0091P0` 처럼 영문이 섞인다. 그래서
     * 예전 필터(`^\d{6}$`)가 통째로 걸러내고 있었다. 여섯 자리 영숫자로 넓힌다.
     *
     * ⚠️ 이걸로 **look-ahead 가 풀리지는 않는다.** 「이 종목을 담은 ETF」 구성이
     * 오늘 것이라, 그 이름표로 과거를 채점하면 테마 강세가 -5.76%p 로 실패한
     * 그 병이 그대로다. 다만 **재볼 수는 있게** 된다 — 테마 강세도 그렇게 재서
     * 결론을 얻었다. 숫자를 그 한계와 함께 읽으면 된다.
     */
    const etfCodes = await etfCodeList();
    /*
     * ## **전종목이다** (2026-09-01 오후) — 예전에는 아니었다
     *
     * 벤티지: "빠짐없이 죄다 수집하자."
     *
     * 예전 목록은 **「테마에 든 종목 + ETF」**였다. 네이버 테마 커버리지가 넓어서
     * 2,400여 개가 나왔고 그래서 전종목처럼 보였지만, **테마에 안 잡힌 종목은
     * 통째로 빠져 있었다.** 그리고 그건 조용한 구멍이다 — 빠진 종목은 화면
     * 어디에도 안 나오니 없는 줄도 모른다.
     *
     * 이제 보통주 전체(`getCommonStockCodes`)를 바탕으로 하고, 거기에 테마·ETF 를
     * 더한다. 보통주 집합은 ETF·ETN·리츠·우선주를 빼므로 ETF 는 따로 넣어야 한다.
     */
    const common = await getCommonStockCodes(client).catch(() => new Set<string>());
    const codes = [
      ...new Set([
        ...common,
        ...themes.themes.flatMap((t) => t.stocks.map((s) => s.code)),
        ...etfCodes,
      ]),
    ].filter((c) => /^[0-9A-Z]{6}$/i.test(c));

    const prev = await loadCloses();
    const bars: Record<string, DayBar[]> = { ...(prev.bars ?? {}) };
    /*
     * 옛 파일에는 종가만 있다. 그건 **버리지 않고** 봉으로 감싸 둔다 — 날짜를
     * 모르니 이어 붙일 수는 없지만, 새로 받기 전까지 화면이 빈 값을 보면 안 된다.
     * 첫 한 바퀴가 끝나면 전부 진짜 봉으로 바뀐다.
     */
    const closes: Record<string, number[]> = { ...prev.closes };
    const keep = keepDays();
    progress = { done: 0, total: codes.length };

    /*
     * **중간에 끊겨도 이어서 받는다.**
     *
     * 열 분짜리 작업이라 그 사이에 서버가 재시작되면(배포·코드 수정) 통째로 날아갔다 —
     * 실제로 세 번 그랬다. 이제 진행분을 **50종목마다 저장**하고, 다시 시작하면
     * 오늘 이미 받은 종목은 건너뛴다.
     */
    const todayKey = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const doneToday = new Set(
      !opts.force && prev.builtAt.slice(0, 10) === todayKey ? Object.keys(prev.bars ?? {}) : [],
    );
    /*
     * 9/14 부터는 **오늘 줄만** 정규장 종가를 지킨다 (2026-09-12) — `mergeBars` 머리 주석 참고.
     * 9/13 까지는 안 준다(`undefined`). 그래야 그날까지 병합이 한 글자도 안 달라진다.
     */
    /* 15:40 에 찍어 둔 정규장 종가 — 있으면 `c` 가 그것으로 고정된다 (2026-09-12) */
    const regClose = afterMarketEra(todayKey) ? await loadRegularCloses(todayKey) : new Map<string, number>();
    const mergeOpts = afterMarketEra(todayKey)
      ? { afterEraDay: todayKey.replace(/-/g, "") }
      : undefined;

    /*
     * (2026-09-18 전수검증 A4) **한 종목도 못 받았으면** `builtAt` 을 오늘로 찍지 않는다 — 키움이 통째로 죽은 날,
     * 어제 봉 그대로인 파일이 「✅ 일봉 2,845종목」으로 남고 `doneToday` 가드가 재시도까지 막았다.
     * 실패를 성공으로 굳히지 않는다. 끝에서 던져 단계가 ❌ 로 적히게 한다.
     */
    let okCount = 0;
    let tried = 0;
    const flush = async () => {
      /*
       * `closes` 는 봉에서 파생한다 — 두 벌로 저장하면 파일이 두 배가 되고,
       * 무엇보다 둘이 어긋날 수 있다. 아직 봉이 없는 종목만 옛 종가를 남긴다.
       */
      const derived: Record<string, number[]> = { ...closes };
      for (const [k, v] of Object.entries(bars)) derived[k] = v.map((b) => b.c);
      const s: Store = { builtAt: okCount > 0 ? new Date().toISOString() : prev.builtAt, closes: {}, bars };
      await mkdir(DIR, { recursive: true });
      await writeFile(FILE, JSON.stringify(s), "utf-8");
      cache = { ...s, closes: derived };
    };

    /*
     * (2026-09-10 전수 점검) 50 → **500종목마다.** 파일이 수십 MB 라 50마다 쓰면 한 바퀴에 80번,
     * 그 쓰기 시간이 수집 시간의 한 몫이었다. 500이면 잃어도 2분치다. 중간에 던져도 그때까지는 남긴다.
     */
    let since = 0;
    try {
      for (const code of codes) {
        progress = { done: progress.done + 1, total: codes.length };
        if (doneToday.has(code)) continue;
        tried += 1;
        try {
          const got = await fetchOne(client, code);
          /* **이어 붙인다.** 갈아치우면 보관 일수를 늘려도 과거가 안 자란다 */
          if (got.length > 0) {
            const opts = mergeOpts ? { ...mergeOpts, regularClose: regClose.get(code) } : undefined;
            bars[code] = mergeBars(bars[code] ?? [], got, keep, opts);
            okCount += 1;
          }
        } catch {
          /* 이 종목만 건너뛴다 — 지난번 값이 있으면 그대로 남는다 */
        }
        if (++since >= 500) {
          since = 0;
          await flush();
        }
        /* 초당 5건 제한 — 한 건에 220ms 면 안전하다 */
        await new Promise((r) => setTimeout(r, 220));
      }
    } catch (e) {
      if (since > 0) await flush().catch(() => undefined);
      throw e;
    }

    await flush();
    /*
     * (2026-09-18 A4) 받을 종목이 있었는데 하나도 못 받았다 — 성공이 아니다.
     *
     * ⚠️ 문턱을 뒀다 (2026-09-21 회귀 점검 🟡). `tried` 는 **이번에 시도한 것만** 센다(이미 받은 종목은 앞에서
     * `continue`). 그래서 **이어받기 회차**에서 남은 서너 종목이 상폐·거래정지라 빈 배열로 오면 `0/3` 이 되어,
     * 하루치가 다 찼는데도 일봉 단계가 ❌ 로 찍히고 재시도 두 번을 헛되이 태웠다.
     * 「키움이 통째로 죽었다」를 잡자는 것이므로 표본이 충분할 때만 판정한다.
     */
    if (tried >= 50 && okCount === 0) throw new Error(`일봉 전종목 실패 — ${tried}종목 중 0종목 (키움 응답 없음)`);
    return cache!;
  })().finally(() => {
    running = null;
  });
  return running;
}

/* ------------------------------------------------------------------ */
/* 하루 1회 스케줄                                                      */
/* ------------------------------------------------------------------ */

let timer: NodeJS.Timeout | null = null;

/**
 * 장 마감 뒤 하루 한 번.
 *
 * 09/13 까지는 **16시 이후**에만 돈다 — 장중에 받으면 그날 종가가 아직 아니다.
 *
 * ## 09/14 부터는 **20시 뒤** (2026-09-12, KRX 애프터마켓 개편)
 *
 * 16:00 은 하필 **애프터마켓 개장 시각과 정확히 겹친다.** 그대로 두면 16시 첫 틱에
 * 한 바퀴가 시작되고, 아래 `builtAt === today` 가드 때문에 **애프터 한복판(16~17시) 값이
 * 그날 종가로 굳은 뒤 다시는 안 받는다.** 애프터가 끝나야(20:00) 그날이 확정된다 —
 * 판정은 `marketHours.dayFullySettled` 한 곳에서 한다.
 *
 * 테마 분류가 아직 없으면 아무것도 안 한다(받을 대상이 없다).
 */
export function startClosesScheduler(client: KiwoomClient): void {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    const store = await loadCloses();
    const kst = new Date(Date.now() + 9 * 3600_000);
    const today = kst.toISOString().slice(0, 10);
    if (store.builtAt.slice(0, 10) === today) return;
    /*
     * ⚠️ **캐시가 아예 없으면 시각을 안 따진다** (2026-08-28).
     *
     * 16시 이후에만 돌게 해 놨더니, 새벽에 처음 배포한 날은 조건에 안 걸려서
     * **하루 종일 시작조차 안 했다.** 화면에는 5일·20일이 계속 「—」로 남았고,
     * 원인이 「아직 안 받았다」인지 「받았는데 값이 없다」인지 구분도 안 됐다.
     * 첫 한 바퀴는 언제든 돈다 — 빈 화면으로 두는 것보다 낫다.
     * (그날 종가가 아직 아닐 수는 있지만, 다음 마감 뒤에 어차피 다시 받는다)
     */
    /*
     * 09/13 까지: 16시 전이면 안 돈다 (예전 그대로).
     * 09/14 부터: 애프터마켓이 끝난 **20:00 뒤**에만. 16:00 은 애프터 개장 시각이라 그때 받으면
     *             장중 값이 그날 종가로 굳는다 (2026-09-12).
     */
    const nowMin = kst.getUTCHours() * 60 + kst.getUTCMinutes();
    /*
     * **정규장 종가를 먼저 찍는다** (2026-09-12) — 15:40~16:00 사이 한 번. 9/14 부터 일봉 한 바퀴는
     * 20:10 에 도는데 그 응답의 종가는 애프터까지 포함한 값이다. 그대로 쓰면 `c` 의 뜻이 바뀐다.
     * 전종목 스냅샷이라 값싸다 — 자세한 사정은 `captureRegularCloses` 머리 주석.
     * 30분 틱이라 15:40~16:00 창 안에 한 번은 들어온다. 이미 찍었으면 그 함수가 파일을 덮을 뿐이다.
     */
    if (afterMarketEra(today) && nowMin > MIN.regularClose && nowMin < MIN.afterOpen) {
      await captureRegularCloses(client).catch((e) => console.warn("[일봉] 정규장 종가 못 찍음", e instanceof Error ? e.message : e));
    }
    const settled = afterMarketEra(today) ? dayFullySettled(today, nowMin) : kst.getUTCHours() >= 16;
    if (!settled && Object.keys(store.closes).length > 0) return;
    const themes = await loadThemes();
    if (themes.themes.length === 0) return;
    try {
      const r = await buildCloses(client);
      console.log(`[dailyCloses] 일봉 캐시 — 종목 ${Object.keys(r.closes).length}개`);
    } catch (err) {
      console.error("[dailyCloses] 실패:", err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => void tick(), 150_000); // 기동 직후는 다른 초기화에 자리를 내준다
  timer = setInterval(() => void tick(), 30 * 60_000);
  /*
   * **정규장 종가 찍기는 따로 1분마다 본다** (2026-09-14 고침).
   *
   * 위 30분 틱은 **서버가 뜬 시각이 박자를 정한다.** 창(15:31~15:59)이 29분이라, 박자가 정각·30분에
   * 걸리면(15:30:30 · 16:00:30) **한 번도 안 들어온다** — 그러면 20:10 일봉의 `c` 가 애프터 종가로
   * 덮인다. 배포(재시작) 시각이 날마다 달라서 **날마다 운에 맡겨진 셈**이었다.
   * 1분 틱으로 15:40~15:59 안에서 **하루 한 번** 찍는다. 실패하면 다음 분에 다시 한다.
   */
  let rcDoneFor = "";
  let rcBusy = false;
  /* 덜 받은 날 다시 하는 횟수 — 한 번이 업종 70여 TR 이라 마감 뒤 파이프라인(15:55) 예산을 지킨다 */
  let rcTries = { day: "", n: 0 };
  setInterval(() => {
    const k = new Date(Date.now() + 9 * 3600_000);
    const day = k.toISOString().slice(0, 10);
    const m = k.getUTCHours() * 60 + k.getUTCMinutes();
    if (!afterMarketEra(day) || m < MIN.regularClose + 10 || m >= MIN.afterOpen) return;
    if (rcDoneFor === day || rcBusy) return;
    rcBusy = true;
    /* 파일에도 — 재시작하면 전종목 KRX 조회를 한 번 더 했다 (2026-09-16 점검) */
    doneToday("regularClose")
      .then(async (done) => {
        if (done) {
          rcDoneFor = day;
          return;
        }
        const n = await captureRegularCloses(client);
        /*
         * 덜 받았으면 「했다」고 적지 않는다 (2026-12-08) — 앞 장 파일의 97% 에 못 미치면 창(15:40~15:59)
         * 안에서 다음 분에 또 한다. 파일은 합쳐지므로 다시 할수록 채워진다.
         */
        const yd = new Date(Date.now() + 9 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
        const prevN = (await latestRegularCloses(yd).catch(() => null))?.closes.size ?? 0;
        if (rcTries.day !== day) rcTries = { day, n: 0 };
        rcTries.n += 1;
        if (n > 0 && (n >= prevN * 0.97 || rcTries.n >= 3)) {
          rcDoneFor = day;
          await markToday("regularClose");
        }
      })
      .catch((e) => console.warn("[일봉] 정규장 종가 못 찍음 — 다음 분에 다시", e instanceof Error ? e.message : e))
      .finally(() => {
        rcBusy = false;
      });
  }, 60_000);
  console.log("[dailyCloses] 일봉 캐시 스케줄러 시작 (하루 1회 — 09/13 까지 16시 이후, 09/14 부터 20시 뒤)");
}
