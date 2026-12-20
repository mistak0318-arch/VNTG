import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { FEE_RATE, TAX_RATE } from "./cisAccount.js";
import { loadCloses, type DayBar } from "./dailyCloses.js";
import { loadLedger } from "./dailyStore.js";
import { isIndexLikeTheme, loadThemes } from "./naverThemes.js";
import { loadRoster, rosterDays } from "./themeRoster.js";
import { getCommonStockCodes, getSharesMap, getStockIndex } from "./stockListCache.js";
import { peekSnapshot } from "./marketSnapshot.js";
import { getRealtime, peekRealtime, shouldRun, subCode } from "./realtimeHub.js";
import { RealtimeClient } from "./realtimeClient.js";
import { analyzeTape } from "./tapeRepeat.js";
import {
  JR_DEFAULT,
  evalStock,
  flowIdx,
  idxAtOrBefore,
  metricsAt,
  passesUniverse,
  runBacktest,
  sanitizeConfig,
  simulateExit,
  themeDay,
  type BtResult,
  type CondResult,
  type ExitReason,
  type FlowSeries,
  type HotTheme,
  type JRadarConfig,
  type LiveExtra,
  type StockMetrics,
  type StockSeries,
  type ThemeDef,
  type Tier,
} from "./jRadarEngine.js";

/**
 * **J레이더 — 입출력** (2026-12-20). 판정은 전부 `jRadarEngine` 이 한다. 여기는 재료를 모으고
 * 설정·담은 종목·백테스트 결과를 파일에 둔다.
 *
 * ## 조회 수 — 0회
 *
 *  · 일봉: `dailyCloses` 캐시(이미 메모리에 있다) · 수급: 종목별 원장 파일 · 테마: 네이버 분류 파일
 *  · 시총: ka10099 하루 캐시(주식수) · 오늘 등락: 전 종목 스냅샷(이미 도는 것) · 체결강도: 실시간 0B
 *  · 체결 무늬: 장중에 A·B 상위 20종목만 0B 를 잠깐 걸어 둔다(`subscribeTransient` — 오래 안 본
 *    것부터 빠지는 자리라 스케줄러 몫을 밀어내지 않는다). ka10003 깔기는 안 한다.
 *
 * ## 기준일
 *
 * 수급·차트는 **마지막 마감일** 기준이다(원장은 마감 뒤에 쌓인다). 장중에는 그 위에 오늘
 * 등락·체결강도·체결 무늬를 얹는다. 화면에 「기준일」을 늘 적는다 — 장중 숫자처럼 보이면 안 된다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, "..", "data");
const CFG_FILE = join(DIR, "jRadar.json");
const HOLD_FILE = join(DIR, "jRadarHold.json");
const BT_FILE = join(DIR, "jRadarBt.json");

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

/** 반쯤 쓰인 파일이 남지 않게 — 임시 파일에 다 쓰고 이름을 바꾼다 */
async function writeJson(file: string, v: unknown): Promise<void> {
  await mkdir(DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(v), "utf-8");
  await rename(tmp, file);
}

/* ───────── 설정 ───────── */

export async function getConfig(): Promise<JRadarConfig> {
  return sanitizeConfig(await readJson<unknown>(CFG_FILE, JR_DEFAULT));
}

export async function saveConfig(input: unknown): Promise<JRadarConfig> {
  const cfg = sanitizeConfig({ ...(await getConfig()), ...((input as object) ?? {}) });
  await writeJson(CFG_FILE, cfg);
  scanCache = null;
  return cfg;
}

export async function resetConfig(): Promise<JRadarConfig> {
  await writeJson(CFG_FILE, JR_DEFAULT);
  scanCache = null;
  return JR_DEFAULT;
}

/* ───────── 재료 ───────── */

function toSeries(code: string, name: string, shares: number, bars: DayBar[], tail: number): StockSeries {
  const b = bars.length > tail ? bars.slice(-tail) : bars;
  return {
    code,
    name,
    shares,
    d: b.map((x) => x.d),
    o: b.map((x) => x.o),
    h: b.map((x) => x.h),
    l: b.map((x) => x.l),
    c: b.map((x) => x.c),
    v: b.map((x) => x.v),
  };
}

/**
 * 공통주 전부의 일봉 시리즈. `tail` 만큼만 잘라 든다 — 레이더는 90일, 백테스트는 신호일 + 100일.
 * 500일 통째로 6칸씩 복사하면 2,600종목에 수십 MB 가 한꺼번에 생긴다.
 */
async function universeSeries(client: KiwoomClient, tail: number): Promise<StockSeries[]> {
  const [{ bars }, common, shares, index] = await Promise.all([
    loadCloses(),
    getCommonStockCodes(client),
    getSharesMap(client),
    getStockIndex(client),
  ]);
  const out: StockSeries[] = [];
  for (const code of common) {
    const b = bars?.[code];
    const sh = shares.get(code);
    if (!b || b.length < 62 || !sh) continue;
    out.push(toSeries(code, index.get(code)?.name ?? code, sh, b, tail));
  }
  return out;
}

async function currentThemes(): Promise<ThemeDef[]> {
  const store = await loadThemes();
  return (store.themes ?? [])
    .filter((t) => !isIndexLikeTheme(t.name))
    .map((t) => ({ no: t.no, name: t.name, codes: t.stocks.map((s) => s.code) }));
}

/** 원장에서 수급 네 칸만 — 나머지 아홉 주체와 공매도·대차는 버린다 */
async function flowSeriesOf(code: string): Promise<FlowSeries | null> {
  try {
    const rows = (await loadLedger(code)).flow ?? [];
    if (rows.length === 0) return null;
    return {
      d: rows.map((r) => r.d),
      fgn: rows.map((r) => r.fgn),
      pen: rows.map((r) => r.pen),
      samo: rows.map((r) => r.samo),
      trust: rows.map((r) => r.trust),
    };
  } catch {
    return null;
  }
}

/* ───────── 오늘의 레이더 ───────── */

export interface RadarRow {
  code: string;
  name: string;
  tier: Tier;
  fails: number;
  themes: string[];
  conds: CondResult[];
  metrics: StockMetrics;
  /** 오늘 — 장중 스냅샷(없으면 null) */
  now: { price: number; changeRate: number; tradeValue: number | null } | null;
  /** 지금 산다면 — 기준가(오늘 현재가, 없으면 기준일 종가)로 낸 손절·익절가 */
  plan: { base: number; stop: number; target: number | null };
  /** 정렬 점수 — 외국인 강도(bp) + 통과 칸 */
  score: number;
}

export interface RadarResult {
  /** 수급·차트 기준일 */
  asOf: string;
  at: string;
  live: boolean;
  cfg: JRadarConfig;
  mkt: number | null;
  hot: (HotTheme & { members: number; passed: number })[];
  counts: { universe: number; gated: number; A: number; B: number; C: number };
  A: RadarRow[];
  B: RadarRow[];
  C: RadarRow[];
  /** 체결 무늬를 걸어 둔 종목 수(장중만) */
  tapeWatched: number;
  notes: string[];
}

let scanCache: { at: number; key: string; data: RadarResult } | null = null;

/**
 * **종목 하나의 J 판정** (2026-12-21 — 신호등이 J레이더 기준이 되면서). 레이더 화면은 A·B·C 만
 * 보여 주지만, 신호등은 **아무 종목**이나 묻는다 — 체에서 떨어진 것, 대세 테마 밖인 것까지.
 * 그래서 스캔이 도는 김에 전 종목의 판정을 한 장에 남긴다(조회 0회 · 같은 재료 · 같은 순간).
 */
export type JVerdict =
  | { stage: "universe"; name: string; metrics: StockMetrics }
  | { stage: "theme"; name: string; metrics: StockMetrics }
  | { stage: "eval"; name: string; tier: Tier | null; fails: number; conds: CondResult[]; metrics: StockMetrics; themes: string[] };

export interface JVerdictBook {
  asOf: string;
  at: number;
  live: boolean;
  cfg: JRadarConfig;
  mkt: number | null;
  map: Map<string, JVerdict>;
}
let verdictBook: JVerdictBook | null = null;
/** 스캔이 이미 돌고 있으면 그걸 같이 기다린다 — 신호등이 종목마다 부르면 스캔이 겹쳐 돈다 */
let scanInflight: Promise<RadarResult> | null = null;

/**
 * 판정 장부 — `maxAgeMs` 안이면 있는 걸 그대로, 아니면 스캔을 한 번 돌린다(동시에 여럿이 물어도 한 번).
 */
export async function jVerdictBook(client: KiwoomClient, maxAgeMs: number): Promise<JVerdictBook | null> {
  const cfg = await getConfig();
  if (verdictBook && JSON.stringify(verdictBook.cfg) === JSON.stringify(cfg) && Date.now() - verdictBook.at < maxAgeMs) return verdictBook;
  await scanRadar(client, { force: true });
  return verdictBook;
}
const SCAN_TTL_LIVE = 20_000;
const SCAN_TTL_IDLE = 10 * 60_000;
const TAPE_WATCH = 20;
const C_LIMIT = 40;

export async function scanRadar(client: KiwoomClient, opts: { force?: boolean } = {}): Promise<RadarResult> {
  if (scanInflight) return scanInflight;
  scanInflight = scanRadarInner(client, opts).finally(() => {
    scanInflight = null;
  });
  return scanInflight;
}

async function scanRadarInner(client: KiwoomClient, opts: { force?: boolean }): Promise<RadarResult> {
  const cfg = await getConfig();
  const live = shouldRun();
  const key = JSON.stringify(cfg);
  if (!opts.force && scanCache && scanCache.key === key && Date.now() - scanCache.at < (live ? SCAN_TTL_LIVE : SCAN_TTL_IDLE)) {
    return scanCache.data;
  }
  const all = await universeSeries(client, 90);
  const themes = await currentThemes();
  /* 기준일 — 가장 많은 종목이 가진 마지막 날짜 */
  const lastCount = new Map<string, number>();
  for (const s of all) {
    const d = s.d[s.d.length - 1];
    lastCount.set(d, (lastCount.get(d) ?? 0) + 1);
  }
  const asOf = [...lastCount.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? "";
  const idx = new Map(all.map((s) => [s.code, idxAtOrBefore(s.d, asOf)]));
  const td = themeDay(cfg, asOf, all, (s) => idx.get(s.code) ?? -1, themes);

  const snap = peekSnapshot();
  const store = peekRealtime().store;
  const rows: RadarRow[] = [];
  const verdicts = new Map<string, JVerdict>();
  let universe = 0;
  let gated = 0;
  const passedByTheme = new Map<string, number>();
  for (const s of all) {
    const i = idx.get(s.code) ?? -1;
    if (i < 0 || s.d[i] !== asOf) continue;
    /* 체만 먼저 — 수급 원장(파일)은 체를 넘은 종목만 연다 */
    const m0 = metricsAt(cfg, s, i, null, -1);
    if (!passesUniverse(cfg, m0, i + 1)) {
      verdicts.set(s.code, { stage: "universe", name: s.name, metrics: m0 });
      continue;
    }
    universe += 1;
    const themesOf = td.codeThemes.get(s.code) ?? [];
    if (cfg.themeOn && themesOf.length === 0) {
      verdicts.set(s.code, { stage: "theme", name: s.name, metrics: m0 });
      continue;
    }
    gated += 1;
    const f = await flowSeriesOf(s.code);
    const fi = flowIdx(f, asOf);
    let liveX: LiveExtra | null = null;
    if (live && store) {
      const v = Number(store.getLatest("0B", s.code)?.values?.["228"]);
      const tape = store.getTape(s.code);
      let tapeX: LiveExtra["tape"] = null;
      if (tape.length >= 30) {
        const a = analyzeTape(tape, 30);
        tapeX = { buy: a.buyPatterns, sell: a.sellPatterns };
      }
      liveX = { strength: Number.isFinite(v) && v > 0 ? v : null, tape: tapeX };
    }
    const ev = evalStock(cfg, s, i, f, fi, td.mkt, liveX);
    verdicts.set(s.code, { stage: "eval", name: s.name, tier: ev.tier, fails: ev.fails, conds: ev.conds, metrics: ev.metrics, themes: themesOf.slice(0, 4) });
    if (!ev.tier) continue;
    if (ev.tier === "A") for (const t of themesOf) passedByTheme.set(t, (passedByTheme.get(t) ?? 0) + 1);
    const sn = snap?.byCode.get(s.code) ?? null;
    const nowX = live && sn && sn.price > 0 ? { price: sn.price, changeRate: sn.changeRate, tradeValue: sn.tradeValue } : null;
    const base = nowX?.price ?? ev.metrics.close;
    const passCount = ev.conds.filter((c) => c.pass === true).length;
    rows.push({
      code: s.code,
      name: s.name,
      tier: ev.tier,
      fails: ev.fails,
      themes: themesOf.slice(0, 4),
      conds: ev.conds,
      metrics: ev.metrics,
      now: nowX,
      plan: {
        base,
        stop: Math.round(base * (1 - cfg.stopPct / 100)),
        target: cfg.targetPct !== null ? Math.round(base * (1 + cfg.targetPct / 100)) : null,
      },
      score: Math.round((ev.metrics.fgnBp ?? 0) + passCount * 10),
    });
  }
  const by = (t: Tier) => rows.filter((r) => r.tier === t).sort((a, b) => b.score - a.score);
  const A = by("A");
  const B = by("B");
  const C = by("C").slice(0, C_LIMIT);

  /* 장중이면 A·B 상위에 체결 무늬를 걸어 둔다 — 다음 갱신부터 그 칸이 채워진다 */
  let tapeWatched = 0;
  if (live && RealtimeClient.enabled && (cfg.tapeBuy || cfg.strengthMin !== null)) {
    try {
      const { client: rt, store: st } = await getRealtime(client);
      await rt.connect();
      for (const r of [...A, ...B].slice(0, TAPE_WATCH)) {
        rt.subscribeTransient("0B", subCode(r.code));
        st.watchTape(r.code);
        tapeWatched += 1;
      }
    } catch {
      /* 실시간이 안 붙어도 레이더는 선다 — 장중 칸이 「—」로 남을 뿐 */
    }
  }

  const notes: string[] = [];
  if (!live) notes.push("장이 닫혀 있어 체결강도·체결 무늬는 세지 않았습니다(「—」).");
  else if (tapeWatched > 0) notes.push(`체결 무늬는 A·B 상위 ${tapeWatched}종목에 방금 걸었습니다 — 체결이 30건 넘게 쌓이면 칸이 채워집니다.`);
  if (cfg.themeOn && td.hot.length === 0) notes.push("문턱을 넘은 대세 테마가 없습니다 — 테마 초과수익·상승비율 문턱을 낮춰 보세요.");

  const data: RadarResult = {
    asOf,
    at: new Date().toISOString(),
    live,
    cfg,
    mkt: td.mkt,
    hot: td.hot.map((h) => ({
      ...h,
      members: themes.find((t) => t.no === h.no)?.codes.length ?? 0,
      passed: passedByTheme.get(h.name) ?? 0,
    })),
    counts: { universe, gated, A: A.length, B: B.length, C: by("C").length },
    A,
    B,
    C,
    tapeWatched,
    notes,
  };
  scanCache = { at: Date.now(), key, data };
  verdictBook = { asOf, at: Date.now(), live, cfg, mkt: td.mkt, map: verdicts };
  return data;
}

/* ───────── 백테스트 — 한 번에 하나, 결과는 파일에 ───────── */

interface BtState {
  state: "idle" | "running" | "done" | "error";
  progress: { done: number; total: number };
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  cfg: JRadarConfig | null;
  days: number;
  result: BtResult | null;
}

let bt: BtState = { state: "idle", progress: { done: 0, total: 0 }, startedAt: null, finishedAt: null, error: null, cfg: null, days: 0, result: null };
let btLoaded = false;

export async function getBacktest(): Promise<BtState> {
  if (!btLoaded) {
    btLoaded = true;
    const saved = await readJson<BtState | null>(BT_FILE, null);
    if (saved && bt.state === "idle") bt = { ...saved, state: saved.state === "running" ? "error" : saved.state, error: saved.state === "running" ? "서버가 다시 떠서 끊겼습니다" : saved.error };
  }
  return bt;
}

export async function startBacktest(client: KiwoomClient, days: number): Promise<BtState> {
  await getBacktest();
  if (bt.state === "running") return bt;
  const cfg = await getConfig();
  const d = Math.max(20, Math.min(400, Math.round(days) || 160));
  bt = { state: "running", progress: { done: 0, total: 0 }, startedAt: new Date().toISOString(), finishedAt: null, error: null, cfg, days: d, result: null };
  void (async () => {
    try {
      const all = await universeSeries(client, d + 110);
      const current = await currentThemes();
      const nameOf = new Map(current.map((t) => [t.no, t.name]));
      /*
       * 그날의 테마 구성 — 명부(10/15~)가 있으면 그날 이하 마지막 것, 없으면 가장 이른 것.
       * ⚠️ 명부 이전 날짜는 **나중 구성으로 과거를 재는 것**이라 테마 쪽이 조금 좋아 보일 수 있다
       * (`themeRoster` 머리말 — 되짚기의 거짓말). 화면 주석에 적는다.
       */
      const days0 = await rosterDays();
      const rcache = new Map<string, ThemeDef[]>();
      const themesAt = (date: string): ThemeDef[] => {
        if (days0.length === 0) return current;
        let pick = days0[0];
        for (const r of days0) if (r <= date) pick = r;
        return rcache.get(pick) ?? current;
      };
      for (const r of days0) {
        const roster = await loadRoster(r);
        const kr = roster?.markets?.kr;
        if (!kr) continue;
        rcache.set(
          r,
          Object.entries(kr)
            .filter(([no]) => nameOf.has(Number(no)))
            .map(([no, codes]) => ({ no: Number(no), name: nameOf.get(Number(no)) ?? no, codes })),
        );
      }
      const result = await runBacktest({
        cfg,
        all,
        themesAt,
        flowsOf: flowSeriesOf,
        fee: FEE_RATE,
        tax: TAX_RATE,
        days: d,
        onProgress: (done, total) => {
          bt.progress = { done, total };
        },
      });
      if (days0.length > 0 && result.from < days0[0]) {
        result.notes.push(`테마 구성 명부는 ${days0[0]}부터 있습니다. 그 전 날짜는 그날 이후의 구성으로 재서 테마 쪽이 실제보다 조금 좋아 보일 수 있습니다.`);
      }
      bt = { ...bt, state: "done", finishedAt: new Date().toISOString(), result };
    } catch (err) {
      bt = { ...bt, state: "error", finishedAt: new Date().toISOString(), error: (err as Error).message };
    }
    try {
      await writeJson(BT_FILE, bt);
    } catch {
      /* 못 써도 메모리엔 있다 */
    }
  })();
  return bt;
}

/* ───────── 담은 종목 — 보유·매도·손절 신호 ───────── */

export interface HoldItem {
  code: string;
  name: string;
  /** YYYYMMDD — 산 날 */
  entryDate: string;
  entryPrice: number;
  addedAt: string;
  memo?: string;
}

export interface HoldView extends HoldItem {
  last: number | null;
  /** 지금 수익률(%) — 비용 전 */
  ret: number | null;
  days: number;
  peak: number;
  stop: number;
  target: number | null;
  trailLine: number | null;
  /** 지금 신호 */
  signal: ExitReason | "보유";
  /** 신호가 난 날(마감 기준) — 장중 가격으로 난 것이면 "장중" */
  signalAt: string | null;
  /** 각 매도선까지 남은 거리(%) */
  dist: { stop: number | null; target: number | null; trail: number | null };
  /** 20일선·수급 상태 한 줄씩 */
  checks: { label: string; ok: boolean | null; value: string }[];
}

export async function listHold(): Promise<HoldItem[]> {
  const v = await readJson<HoldItem[]>(HOLD_FILE, []);
  return Array.isArray(v) ? v.filter((x) => x && typeof x.code === "string") : [];
}

export async function addHold(input: Partial<HoldItem>): Promise<HoldItem[]> {
  const code = String(input.code ?? "").replace(/_(AL|NX)$/i, "").toUpperCase();
  if (!/^[0-9A-Z]{6}$/.test(code)) throw new Error("종목코드가 이상합니다");
  const price = Number(input.entryPrice);
  if (!(price > 0)) throw new Error("산 값이 필요합니다");
  const date = String(input.entryDate ?? "").replace(/-/g, "");
  if (!/^\d{8}$/.test(date)) throw new Error("산 날(YYYYMMDD)이 필요합니다");
  const list = (await listHold()).filter((x) => x.code !== code);
  list.push({
    code,
    name: String(input.name ?? code).slice(0, 40),
    entryDate: date,
    entryPrice: price,
    addedAt: new Date().toISOString(),
    memo: input.memo ? String(input.memo).slice(0, 200) : undefined,
  });
  await writeJson(HOLD_FILE, list);
  return list;
}

export async function removeHold(code: string): Promise<HoldItem[]> {
  const list = (await listHold()).filter((x) => x.code !== code);
  await writeJson(HOLD_FILE, list);
  return list;
}

export async function holdViews(client: KiwoomClient): Promise<HoldView[]> {
  const cfg = await getConfig();
  const list = await listHold();
  if (list.length === 0) return [];
  const [{ bars }, shares] = await Promise.all([loadCloses(), getSharesMap(client)]);
  const snap = peekSnapshot();
  const live = shouldRun();
  const out: HoldView[] = [];
  for (const h of list) {
    const b = bars?.[h.code] ?? [];
    const s = toSeries(h.code, h.name, shares.get(h.code) ?? 0, b, 400);
    const f = await flowSeriesOf(h.code);
    const sn = snap?.byCode.get(h.code);
    const livePrice = live && sn && sn.price > 0 ? sn.price : null;
    const stop = h.entryPrice * (1 - cfg.stopPct / 100);
    const target = cfg.targetPct !== null ? h.entryPrice * (1 + cfg.targetPct / 100) : null;
    let signal: HoldView["signal"] = "보유";
    let signalAt: string | null = null;
    let peak = h.entryPrice;
    let days = 0;
    const entryIdx = idxAtOrBefore(s.d, h.entryDate);
    const lastClose = s.c.length ? s.c[s.c.length - 1] : null;
    if (entryIdx >= 0 && s.d[entryIdx] === h.entryDate) {
      const ex = simulateExit(cfg, s, f, entryIdx, h.entryPrice, false);
      peak = ex.peak;
      days = ex.days;
      if (!ex.open) {
        signal = ex.reason;
        signalAt = s.d[ex.exitIdx];
      } else if (ex.pending) {
        /* 마지막 마감일 수급이 이탈 — 다음 시가에 팔 신호 */
        signal = ex.pending;
        signalAt = s.d[s.d.length - 1];
      }
    } else if (entryIdx >= 0 && s.d[entryIdx] < h.entryDate) {
      /* 산 날이 아직 원장에 없다(오늘 산 것) — 0일째 */
      days = 0;
    }
    const last = livePrice ?? lastClose;
    if (last !== null) peak = Math.max(peak, last);
    /* 마감 기준으로 아직 보유면 장중 가격으로 손절·익절을 다시 본다 */
    if (signal === "보유" && livePrice !== null) {
      if (livePrice <= stop) {
        signal = "손절";
        signalAt = "장중";
      } else if (target !== null && livePrice >= target) {
        signal = "익절";
        signalAt = "장중";
      }
    }
    const trailLine = cfg.trailPct !== null && peak > h.entryPrice ? peak * (1 - cfg.trailPct / 100) : null;
    const pct = (a: number | null, b: number | null) => (a !== null && b !== null && b > 0 ? ((a - b) / b) * 100 : null);
    const checks: HoldView["checks"] = [];
    const i = s.c.length - 1;
    if (i >= 19) {
      let t = 0;
      for (let k = i - 19; k <= i; k++) t += s.c[k];
      const ma20 = t / 20;
      checks.push({ label: "20일선 위", ok: s.c[i] >= ma20, value: `${(((s.c[i] - ma20) / ma20) * 100).toFixed(1)}%` });
    }
    const fi = f ? f.d.length - 1 : -1;
    if (f && fi >= 4) {
      const sum = (a: (number | null)[]) => {
        let x = 0;
        for (let k = fi - 4; k <= fi; k++) {
          const v = a[k];
          if (v === null || v === undefined) return null;
          x += v;
        }
        return x / 100;
      };
      const fg = sum(f.fgn);
      const sm = [sum(f.pen), sum(f.samo), sum(f.trust)];
      const smart = sm.every((v) => v !== null) ? (sm as number[]).reduce((a, b) => a + b, 0) : null;
      const both = fg !== null && smart !== null ? fg + smart : null;
      checks.push({ label: "외국인 5일", ok: fg === null ? null : fg > 0, value: fg === null ? "모름" : `${fg >= 0 ? "+" : ""}${Math.round(fg)}억` });
      checks.push({ label: "주포 5일", ok: smart === null ? null : smart > 0, value: smart === null ? "모름" : `${smart >= 0 ? "+" : ""}${Math.round(smart)}억` });
      checks.push({ label: "외국인+주포 5일", ok: both === null ? null : both >= 0, value: both === null ? "모름" : `${both >= 0 ? "+" : ""}${Math.round(both)}억` });
    }
    out.push({
      ...h,
      last,
      ret: pct(last, h.entryPrice),
      days,
      peak,
      stop: Math.round(stop),
      target: target !== null ? Math.round(target) : null,
      trailLine: trailLine !== null ? Math.round(trailLine) : null,
      signal,
      signalAt,
      dist: { stop: pct(stop, last), target: pct(target, last), trail: pct(trailLine, last) },
      checks,
    });
  }
  return out;
}
