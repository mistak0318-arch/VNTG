import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSection, type HighLow, type IndexCard, type InvestorFlow, type MarketFlow } from "./marketOverview.js";
import type { KiwoomClient } from "./kiwoomClient.js";
import { listMarketTotals } from "./sectorFlowStore.js";

/**
 * 시장 폭(Breadth) 일별 누적.
 *
 * 지금 화면들은 전부 "오늘 스냅샷"만 보여준다. 오늘 상승 900 / 하락 700 이라는 숫자는
 * 그 자체로는 아무 의미가 없고, 지난 20일 흐름 위에 놓아야 비로소 읽힌다.
 * 상승종목 수가 계속 줄어드는데 지수만 오르고 있다면 소수 대형주가 끌고 가는 장이고,
 * 신저가 종목 수가 바닥을 찍고 꺾이면 하락이 마무리 국면일 수 있다.
 *
 * 문제는 이 데이터를 **소급해서 구할 방법이 없다는 것**이다. 키움 API는 과거 날짜의
 * 등락종목수를 주지 않는다. 오늘 저장을 시작하지 않으면 한 달 뒤에도 한 달치가 없다.
 * 그래서 계산도 분석도 나중으로 미루고, 일단 매일 한 줄씩 남기는 것만 먼저 한다.
 *
 * 하루 한 줄 ≒ 300바이트. 1년 모아도 100KB 남짓이라 미니PC 용량에 영향이 없다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, "..", "data");
const FILE = join(DATA_DIR, "breadth.json");

/** 한 시장의 하루치 폭 */
export interface MarketBreadth {
  /** 지수 종가 (그날 폭이 지수와 어떻게 어긋났는지 보려면 같이 있어야 한다) */
  price: number;
  changeRate: number;
  upperLimit: number;
  rising: number;
  flat: number;
  falling: number;
  lowerLimit: number;
  /** 투자자 순매수 (억원 아님 — API 원단위 그대로) */
  foreign: number;
  institution: number;
  individual: number;
}

export interface BreadthDay {
  /** YYYY-MM-DD */
  date: string;
  /** 이 스냅샷을 찍은 시각 — 장중 저장분인지 종가 확정분인지 구분용 */
  at: string;
  /** 장 마감(15:30) 이후에 찍은 값인지. false면 아직 확정 전 */
  afterClose: boolean;
  /** 투자자 수급 세 칸만 나중에 고쳐 적은 시각 (2026-12-28) — 없으면 `at` */
  flowAt?: string;
  /** 수급을 확정 원장에서 읽었다 — 읽을 때만 붙고 저장하지 않는다 */
  flowFinal?: boolean;
  kospi: MarketBreadth;
  kosdaq: MarketBreadth;
  /** 250일 신고가/신저가 종목 수 (시장 통합) */
  newHigh: number;
  newLow: number;
}

// ---------------------------------------------------------------- 저장소

async function readAll(): Promise<BreadthDay[]> {
  try {
    const parsed = JSON.parse(await readFile(FILE, "utf-8")) as BreadthDay[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAll(rows: BreadthDay[]): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(rows, null, 2), "utf-8");
}

/** 오래된 것부터 날짜순. 기간을 주면 뒤에서 잘라 최근 N일만 */
export async function listBreadth(days?: number): Promise<BreadthDay[]> {
  const rows = await readAll();
  rows.sort((a, b) => a.date.localeCompare(b.date));
  /*
   * 지난 날의 수급은 **마감 확정 원장**으로 읽는다 (2026-12-28). 15:30 에 굳은 값이라 같은 화면의
   * 시장 신호등과 어긋났다(12/24 외국인 -3,293억 대 -2,559억). 저장 파일은 안 고치고 읽을 때만 맞춘다.
   */
  const today = todayKst().date;
  const fin = new Map((await listMarketTotals().catch(() => [])).map((t) => [t.date, t]));
  const out = rows.map((r) => {
    const t = fin.get(r.date);
    if (r.date === today || !t || t.kospi.length < 3 || t.kosdaq.length < 3) return r;
    const three = (v: number[]) => ({ foreign: v[0], institution: v[1], individual: v[2] });
    return { ...r, flowFinal: true, kospi: { ...r.kospi, ...three(t.kospi) }, kosdaq: { ...r.kosdaq, ...three(t.kosdaq) } };
  });
  return days && days > 0 ? out.slice(-days) : out;
}

// ---------------------------------------------------------------- 수집

function todayKst(): {
  date: string;
  at: string;
  afterClose: boolean;
  beforeOpen: boolean;
  weekend: boolean;
} {
  // 서버가 어느 타임존이든 한국 장 기준으로 판단해야 한다
  const now = new Date();
  const kst = new Date(now.getTime() + (9 * 60 + now.getTimezoneOffset()) * 60_000);
  const date = `${kst.getFullYear()}-${String(kst.getMonth() + 1).padStart(2, "0")}-${String(
    kst.getDate(),
  ).padStart(2, "0")}`;
  const minutes = kst.getHours() * 60 + kst.getMinutes();
  const day = kst.getDay();
  return {
    date,
    at: now.toISOString(),
    afterClose: minutes >= 15 * 60 + 30,
    beforeOpen: minutes < 9 * 60,
    weekend: day === 0 || day === 6,
  };
}

function pickIndex(cards: IndexCard[], name: string): IndexCard | undefined {
  return cards.find((c) => c.name === name);
}

function toMarketBreadth(
  card: IndexCard | undefined,
  /* ⚠️ 예전엔 `MarketFlow[keyof MarketFlow]` 였다 — 2026-10-15 에 MarketFlow 에 날짜·누적 칸이 붙어 더는 통하지 않는다 */
  flow: InvestorFlow | undefined,
): MarketBreadth {
  return {
    price: card?.price ?? 0,
    changeRate: card?.changeRate ?? 0,
    upperLimit: card?.upperLimit ?? 0,
    rising: card?.rising ?? 0,
    flat: card?.flat ?? 0,
    falling: card?.falling ?? 0,
    lowerLimit: card?.lowerLimit ?? 0,
    foreign: flow?.foreign ?? 0,
    institution: flow?.institution ?? 0,
    individual: flow?.individual ?? 0,
  };
}

/** 이 시각(ISO)에 적은 수급이 그날 최종인가 — 애프터마켓이 끝나고 집계가 닫히는 20:12 뒤 */
export function flowSettled(iso: string): boolean {
  return (Math.floor(Date.parse(iso) / 60_000) + 540) % 1440 >= 20 * 60 + 12;
}

/**
 * 오늘치를 한 줄 남긴다.
 *
 * 같은 날 여러 번 불려도 한 줄만 유지한다. 다만 **장 마감 후 값이 장중 값을 덮어쓰도록**
 * 했다 — 종가 확정치가 더 정확하기 때문이다. 반대로 이미 마감 후 값이 저장돼 있으면
 * 장중 값으로 되돌리지 않는다.
 */
export async function captureBreadth(
  client: KiwoomClient,
  opts: { force?: boolean } = {},
): Promise<{ saved: boolean; reason?: string; row?: BreadthDay }> {
  const { date, at, afterClose, beforeOpen, weekend } = todayKst();

  /*
   * 장이 안 열린 시각에는 저장하지 않는다.
   * 키움 API는 개장 전·주말에도 **직전 거래일 값을 그대로** 돌려주므로,
   * 그걸 오늘치로 남기면 같은 수치가 하루 더 쌓여 누적 차트가 왜곡된다.
   * 평일 개장 후에는 장중 값이라도 그날 실제 수치이므로 저장해도 된다.
   */
  if (!opts.force && (weekend || beforeOpen)) {
    return { saved: false, reason: weekend ? "휴장일 — 저장하지 않음" : "개장 전 — 저장하지 않음" };
  }

  const rows = await readAll();
  const existing = rows.find((r) => r.date === date);

  if (existing && !opts.force) {
    /*
     * 지수·상승종목은 종가에서 끝나지만 **투자자 수급은 저녁까지 계속 들어온다** (2026-12-28).
     * 15:30 첫 값을 그날 값으로 굳혀 두어서 외국인이 +1,118억으로 남았다 — 같은 날 16시엔 +5,803억이었다.
     * 수급 세 칸만 20분마다 고쳐 적고, 20:12 를 넘겨 한 번 적으면 끝낸다.
     */
    if (existing.afterClose) {
      const last = existing.flowAt ?? existing.at;
      if (flowSettled(last) || Date.now() - Date.parse(last) < 20 * 60_000) return { saved: false, reason: "이미 종가 확정분 저장됨" };
      const f = (await getSection("flow", client)).data as MarketFlow | undefined;
      if (!f?.kospi || !f?.kosdaq) return { saved: false, reason: "수급 조회 실패 — 그대로 둠" };
      const three = (x: InvestorFlow) => ({ foreign: x.foreign, institution: x.institution, individual: x.individual });
      const row: BreadthDay = { ...existing, flowAt: at, kospi: { ...existing.kospi, ...three(f.kospi) }, kosdaq: { ...existing.kosdaq, ...three(f.kosdaq) } };
      await writeAll(rows.map((r) => (r.date === date ? row : r)));
      return { saved: true, row };
    }
    // 장중 값끼리는 굳이 갱신하지 않는다 (마지막 값이 종가에 가장 가까우므로 마감 후에만 덮어쓴다)
    if (!afterClose) return { saved: false, reason: "장중 저장분 유지" };
  }

  const [indices, flows, highLow] = await Promise.all([
    getSection("indices", client),
    getSection("flow", client),
    getSection("highLow", client),
  ]);

  const cards = (indices.data ?? []) as IndexCard[];
  const flow = flows.data as MarketFlow | undefined;
  const hl = highLow.data as HighLow | undefined;

  const row: BreadthDay = {
    date,
    at,
    afterClose,
    kospi: toMarketBreadth(pickIndex(cards, "KOSPI"), flow?.kospi),
    kosdaq: toMarketBreadth(pickIndex(cards, "KOSDAQ"), flow?.kosdaq),
    /*
     * (2026-09-11 숫자 점검) 예전엔 `hl.high.length` — 화면용 30줄로 잘린 길이였다. 하락장이면
     * 신저가가 늘 정확히 30 으로 포화돼 「신고−신저」가 0 근처에 붙어 있었다(9/07·9/09·9/10 실측).
     * 이제 원 응답 줄 수를 쓴다. **2026-09-11 앞 줄들은 30 에서 잘린 값**이라 그 경계에서 값이 뛴다.
     */
    newHigh: hl?.highCount ?? hl?.high.length ?? 0,
    newLow: hl?.lowCount ?? hl?.low.length ?? 0,
  };

  // 지수를 하나도 못 받았으면 빈 줄을 남기지 않는다 — 나중에 0이 진짜 0인 줄 알면 곤란하다
  if (row.kospi.price === 0 && row.kosdaq.price === 0) {
    return { saved: false, reason: "지수 조회 실패 — 저장하지 않음" };
  }

  const next = rows.filter((r) => r.date !== date);
  next.push(row);
  next.sort((a, b) => a.date.localeCompare(b.date));
  await writeAll(next);
  return { saved: true, row };
}

// ---------------------------------------------------------------- 파생 지표

export interface BreadthPoint {
  date: string;
  /** 수급 세 칸을 적은 시각 — 20:12 전이면 잠정치다 */
  flowAt: string;
  flowFinal: boolean;
  /** 상승 - 하락 (Advance-Decline). 누적하면 A/D Line */
  advanceDecline: number;
  /** 누적 A/D Line — 지수와 벌어지면 다이버전스 */
  adLine: number;
  /** 상승 비율(%) — 전체 대비 상승 종목 비중 */
  risingPct: number;
  /** 보합을 뺀 상승 비율(%) — 시장 신호등과 같은 셈 */
  risingPctMoved: number;
  newHigh: number;
  newLow: number;
  /** 신고가 - 신저가 */
  highLowDiff: number;
  kospiRate: number;
  kosdaqRate: number;
  /** 당일 투자자 순매수 (코스피+코스닥 합산) */
  foreign: number;
  institution: number;
  individual: number;
  /** 누적 순매수 — 방향이 바뀌는 지점이 자금 흐름의 변곡점이다 */
  foreignCum: number;
  instCum: number;
  individualCum: number;
}

/**
 * 저장된 원본에서 읽기 좋은 지표로 변환.
 * 코스피·코스닥을 합쳐서 "시장 전체"로 본다 — 폭은 시장을 가르지 않고 보는 게 낫다.
 */
export function toPoints(rows: BreadthDay[]): BreadthPoint[] {
  let adLine = 0;
  let foreignCum = 0;
  let instCum = 0;
  let individualCum = 0;
  return rows.map((r) => {
    const rising = r.kospi.rising + r.kosdaq.rising;
    const falling = r.kospi.falling + r.kosdaq.falling;
    const flat = r.kospi.flat + r.kosdaq.flat;
    const total = rising + falling + flat;
    const advanceDecline = rising - falling;
    adLine += advanceDecline;

    const foreign = r.kospi.foreign + r.kosdaq.foreign;
    const institution = r.kospi.institution + r.kosdaq.institution;
    const individual = r.kospi.individual + r.kosdaq.individual;
    foreignCum += foreign;
    instCum += institution;
    individualCum += individual;

    return {
      date: r.date,
      advanceDecline,
      adLine,
      risingPct: total > 0 ? (rising / total) * 100 : 0,
      risingPctMoved: rising + falling > 0 ? (rising / (rising + falling)) * 100 : 0,
      newHigh: r.newHigh,
      newLow: r.newLow,
      highLowDiff: r.newHigh - r.newLow,
      kospiRate: r.kospi.changeRate,
      kosdaqRate: r.kosdaq.changeRate,
      foreign,
      institution,
      individual,
      flowAt: r.flowAt ?? r.at,
      flowFinal: r.flowFinal === true || flowSettled(r.flowAt ?? r.at),
      foreignCum,
      instCum,
      individualCum,
    };
  });
}

/**
 * 최근 흐름을 한 문장으로. AI 리포트 프롬프트와 텔레그램에 그대로 넣는다.
 * 데이터가 며칠 안 쌓였으면 억지로 해석하지 않고 그렇다고 말한다.
 */
export function describeBreadth(points: BreadthPoint[]): string {
  if (points.length === 0) return "시장 폭 데이터 없음";
  const last = points[points.length - 1];
  const head = `상승비율 ${last.risingPct.toFixed(0)}% · A/D ${last.advanceDecline > 0 ? "+" : ""}${last.advanceDecline} · 신고가 ${last.newHigh}/신저가 ${last.newLow}`;

  /**
   * 지수와 폭의 어긋남은 **그날 데이터만으로** 판단된다 — 과거 누적이 필요 없다.
   * 지수는 올랐는데 상승 종목이 절반도 안 된다면 소수 대형주가 끌어올린 장이고,
   * 반대로 지수가 빠졌는데 상승 종목이 많다면 지수만 눌린 것이다.
   */
  const divergence =
    last.kospiRate > 0 && last.risingPct < 45
      ? " ⚠ 지수 상승 대비 상승종목 비중이 낮다(소수 주도)"
      : last.kospiRate < 0 && last.risingPct > 55
        ? " ⚠ 지수 하락에도 상승종목이 더 많다(지수만 눌림)"
        : "";

  // 추세 비교는 최소 5일이 있어야 의미가 있다
  if (points.length < 5) {
    return `${head}${divergence} (누적 ${points.length}일 — 추세 판단은 5일 이상부터)`;
  }

  const prev = points.slice(-6, -1);
  const avgRising = prev.reduce((s, p) => s + p.risingPct, 0) / prev.length;
  const diff = last.risingPct - avgRising;
  const trend =
    Math.abs(diff) < 5
      ? "직전 5일과 비슷한 수준"
      : diff > 0
        ? `직전 5일 평균(${avgRising.toFixed(0)}%)보다 확산`
        : `직전 5일 평균(${avgRising.toFixed(0)}%)보다 위축`;

  return `${head} — ${trend}${divergence}`;
}
