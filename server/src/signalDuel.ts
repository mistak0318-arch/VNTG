import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { loadCloses, type DayBar } from "./dailyCloses.js";
import { loadLiveFeats, scoreFeat } from "./signalSamples.js";
import { engineOf } from "./signalEngines.js";
import type { SignalConfig } from "./signalLight.js";
import { jVerdictBook } from "./jRadar.js";

/**
 * **옛 신호등(세대 6) vs J 신호등(세대 7) — 실전 나란히** (2026-12-21).
 *
 * 벤티지가 고른 길: 신호등을 J레이더로 갈아 끼우되 옛것은 「뒤에서 계속 돌려 나란히」. 파일로 얼려 두면
 * 「8~12월의 옛 성적 vs 1월~ 새 성적」이 되어 **장이 다른 두 기간**을 견주게 된다. 같은 날짜에 둘이 무엇을
 * 골랐는지 매일 적어야 진짜 비교다.
 *
 * ## 무엇을 적나 — 거래일마다 한 줄
 *
 *   gen6  세대 6 초록 — 마감 뒤 정리가 만든 오늘치 재료(`signalSamplesLive`, 거래대금 상위 250)를 세대 6 설정으로 채점
 *   j     J A(진입) — 같은 마감 기준 J레이더 판정(전 종목)
 *   jB    J B(대기)
 *
 * ⚠️ 모집단이 다르다 — 세대 6 은 그날 표본 재료가 있는 250종목 안에서, J 는 전 종목에서 고른다. 실전 신호등이
 * 그렇게 돌았으므로 그대로 둔다(화면에 적는다).
 *
 * ## 성적 — 읽을 때 일봉 캐시로 (조회 0회)
 *
 * 다음 날 **시가에 사서** 1·5·20 거래일 뒤 종가. 같은 창의 **전 종목 단순평균**을 시장으로 빼서 초과도 낸다.
 * 수수료·세금은 안 뺀다 — 두 쪽에 똑같이 붙는 값이라 비교에는 상관없다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, "..", "data", "signalDuel.json");

interface DuelDay {
  /** YYYYMMDD */
  date: string;
  at: string;
  gen6: string[];
  j: string[];
  jB: string[];
  /** 세대 6 을 잰 모집단 크기 */
  pool6: number;
  /** J 가 본 체 통과 종목 수 */
  poolJ: number;
}

interface DuelFile {
  days: DuelDay[];
}

async function load(): Promise<DuelFile> {
  try {
    const j = JSON.parse(await readFile(FILE, "utf-8")) as DuelFile;
    return { days: Array.isArray(j.days) ? j.days : [] };
  } catch {
    return { days: [] };
  }
}

async function save(f: DuelFile): Promise<void> {
  await mkdir(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(f), "utf-8");
  await rename(tmp, FILE);
}

/**
 * **옛 신호등 = 바꾸기 직전 실제로 돌던 설정** (2026-12-21). 처음엔 세대 6 으로 박았는데, 미니PC 에서 돌던 건
 * 세대 5 였다(전환 로그 「옛 엔진 gen5」). 전환 때 보관한 `signalConfig.archive-*.json` 중 가장 새것 —
 * 벤티지가 손본 값까지 그대로 — 을 쓰고, 없으면 표식의 옛 엔진, 그것도 없으면 세대 6.
 */
let oldCfgCache: { cfg: SignalConfig; label: string } | null = null;
async function oldConfig(): Promise<{ cfg: SignalConfig; label: string } | null> {
  if (oldCfgCache) return oldCfgCache;
  const data = join(here, "..", "data");
  try {
    const names = (await readdir(data)).filter((n) => /^signalConfig\.archive-.*\.json$/.test(n)).sort();
    for (const n of names.reverse()) {
      const c = JSON.parse(await readFile(join(data, n), "utf-8")) as SignalConfig;
      if (c && Array.isArray(c.checks) && c.engine !== "jradar") return (oldCfgCache = { cfg: c, label: c.engine ?? "옛 설정" });
    }
  } catch {
    /* 폴더가 없으면 아래로 */
  }
  try {
    const m = JSON.parse(await readFile(join(data, "jSignalSwitch.json"), "utf-8")) as { from?: string | null };
    const e = m.from ? engineOf(m.from) : undefined;
    if (e) return (oldCfgCache = { cfg: e.config, label: e.id });
  } catch {
    /* 표식 없음 */
  }
  const g6 = engineOf("gen6");
  return g6 ? (oldCfgCache = { cfg: g6.config, label: g6.id }) : null;
}

/** 마감 뒤에 한 번 — 같은 날은 덮어쓴다(재료가 늦게 고쳐졌을 수 있다). 마지막 400일만 */
export async function runDuelPick(client: KiwoomClient): Promise<string> {
  const live = await loadLiveFeats();
  if (!live || live.rows.length === 0) return "오늘치 표본 재료가 없다 — 건너뜀";
  const old = await oldConfig();
  if (!old) return "옛 신호등 설정을 못 찾았다";
  const g6 = old.cfg;
  const regime = g6.regimeMode === "bull" || g6.regimeMode === "bear" ? g6.regimeMode : undefined;
  const scored = live.rows
    .map((r) => ({ code: r.code, sc: scoreFeat(r, g6, regime) }))
    .filter((x) => x.sc?.level === "green")
    .sort((a, b) => (b.sc?.score ?? 0) - (a.sc?.score ?? 0));

  const book = await jVerdictBook(client, 0);
  if (!book) return "J 판정 장부를 못 만들었다";
  if (book.asOf !== live.date) return `날짜가 안 맞는다 — 표본 ${live.date} · J ${book.asOf}. 건너뜀`;
  const j: string[] = [];
  const jB: string[] = [];
  let poolJ = 0;
  for (const [code, v] of book.map) {
    if (v.stage !== "universe") poolJ += 1;
    if (v.stage === "eval" && v.tier === "A") j.push(code);
    if (v.stage === "eval" && v.tier === "B") jB.push(code);
  }

  const f = await load();
  const day: DuelDay = { date: live.date, at: new Date().toISOString(), gen6: scored.map((x) => x.code), j, jB, pool6: live.rows.length, poolJ };
  const i = f.days.findIndex((d) => d.date === live.date);
  if (i >= 0) f.days[i] = day;
  else f.days.push(day);
  f.days.sort((a, b) => a.date.localeCompare(b.date));
  if (f.days.length > 400) f.days = f.days.slice(-400);
  await save(f);
  duelCache = null;
  return `${live.date} 옛 신호등(${old.label}) 초록 ${day.gen6.length} · J A ${j.length} · B ${jB.length}`;
}

/* ───────── 성적 ───────── */

export interface DuelSide {
  /** 고른 건수(종목×날) */
  n: number;
  /** 하루 평균 몇 종목 */
  perDay: number;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /** 시장(전 종목 단순평균) 대비 */
  ex5: number | null;
  ex20: number | null;
  win5: number | null;
  win20: number | null;
  /** 결과가 난 건수 */
  n5: number;
  n20: number;
}

export interface DuelSummary {
  days: number;
  first: string | null;
  last: string | null;
  sides: { gen6: DuelSide; j: DuelSide; jB: DuelSide };
  recent: { date: string; gen6: number; j: number; jB: number }[];
  note: string;
}

let duelCache: { at: number; data: DuelSummary } | null = null;

function idxOf(bars: DayBar[], d: string): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].d <= d) {
      ans = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans >= 0 && bars[ans].d === d ? ans : -1;
}

/** 신호일 d 의 다음 날 시가에 사서 k 거래일 뒤(산 날 포함 k번째 날) 종가 — % */
function fwd(bars: DayBar[] | undefined, d: string, k: number): number | null {
  if (!bars) return null;
  const i = idxOf(bars, d);
  if (i < 0) return null;
  const e = bars[i + 1];
  const x = bars[i + k];
  if (!e || !x || !(e.o > 0) || !(x.c > 0)) return null;
  const r = (x.c / e.o - 1) * 100;
  /* 액면분할·병합 같은 깨진 봉은 뺀다 — 시장 평균(jRadarEngine.marketIndex)과 같은 문턱 */
  return Math.abs(r) > 300 ? null : r;
}

export async function duelSummary(): Promise<DuelSummary> {
  if (duelCache && Date.now() - duelCache.at < 10 * 60_000) return duelCache.data;
  const f = await load();
  const { bars } = await loadCloses();
  const all = bars ?? {};
  const codes = Object.keys(all);

  /* 날짜별 시장 평균 — 같은 날짜를 여러 번 안 세게 한 번만 */
  const mktMemo = new Map<string, number | null>();
  const mkt = (d: string, k: number): number | null => {
    const key = `${d}:${k}`;
    if (mktMemo.has(key)) return mktMemo.get(key)!;
    let s = 0;
    let n = 0;
    for (const c of codes) {
      const r = fwd(all[c], d, k);
      if (r !== null) {
        s += r;
        n += 1;
      }
    }
    const v = n >= 100 ? s / n : null;
    mktMemo.set(key, v);
    return v;
  };

  const side = (pick: (d: DuelDay) => string[]): DuelSide => {
    let n = 0;
    const acc = { d1: [] as number[], d5: [] as number[], d20: [] as number[], ex5: [] as number[], ex20: [] as number[] };
    for (const d of f.days) {
      for (const c of pick(d)) {
        n += 1;
        const r1 = fwd(all[c], d.date, 1);
        const r5 = fwd(all[c], d.date, 5);
        const r20 = fwd(all[c], d.date, 20);
        if (r1 !== null) acc.d1.push(r1);
        if (r5 !== null) {
          acc.d5.push(r5);
          const m = mkt(d.date, 5);
          if (m !== null) acc.ex5.push(r5 - m);
        }
        if (r20 !== null) {
          acc.d20.push(r20);
          const m = mkt(d.date, 20);
          if (m !== null) acc.ex20.push(r20 - m);
        }
      }
    }
    const avg = (a: number[]) => (a.length > 0 ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 100) / 100 : null);
    const win = (a: number[]) => (a.length > 0 ? Math.round((a.filter((x) => x > 0).length / a.length) * 1000) / 10 : null);
    return {
      n,
      perDay: f.days.length > 0 ? Math.round((n / f.days.length) * 10) / 10 : 0,
      d1: avg(acc.d1),
      d5: avg(acc.d5),
      d20: avg(acc.d20),
      ex5: avg(acc.ex5),
      ex20: avg(acc.ex20),
      win5: win(acc.d5),
      win20: win(acc.d20),
      n5: acc.d5.length,
      n20: acc.d20.length,
    };
  };

  const data: DuelSummary = {
    days: f.days.length,
    first: f.days[0]?.date ?? null,
    last: f.days[f.days.length - 1]?.date ?? null,
    sides: { gen6: side((d) => d.gen6), j: side((d) => d.j), jB: side((d) => d.jB) },
    recent: f.days.slice(-10).reverse().map((d) => ({ date: d.date, gen6: d.gen6.length, j: d.j.length, jB: d.jB.length })),
    note:
      "다음 날 시가에 사서 k 거래일 뒤 종가 · 시장 = 같은 창의 전 종목 단순평균 · 비용 안 뺌. " +
      "옛 신호등은 바꾸기 직전 실제로 돌던 설정(세대 5)으로, 그날 표본 재료(거래대금 상위 250) 안에서 고른다. J 는 전 종목에서 — 실전 신호등이 돈 그대로.",
  };
  duelCache = { at: Date.now(), data };
  return data;
}
