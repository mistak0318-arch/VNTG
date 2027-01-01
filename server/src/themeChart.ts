import type { KiwoomClient } from "./kiwoomClient.js";
import { loadCloses, type DayBar } from "./dailyCloses.js";
import { listThemes } from "./customThemes.js";
import { themeStrength } from "./themeStrength.js";
import { getMarketSnapshot } from "./marketSnapshot.js";

/**
 * **테마 추이 차트** (2026-12-15 — 벤티지: MTN 「반도체 vs 비반도체」 선 그래프를 보고
 * "테마들도 각 테마별 등락률로 저렇게 그래프로 보여주면 확 눈에 보일 것 같거든. 기간을 선택해서 …
 * 거래대금 몇천억 이상만 … 테마를 내가 골라가지고 … 겹쳐서도 … 통계로도").
 *
 * ## 무엇을 재나
 *
 * 테마 하나를 **동일가중 지수**로 만든다 — 첫날 100, 그다음은 날마다 「구성종목 하루 등락률의 단순평균」을
 * 이어 곱한다. MAP·대세 테마가 쓰는 「단순평균」과 같은 자라 숫자가 서로 맞는다.
 * 종목이 중간에 상장·거래정지돼도 그날 잴 수 있는 종목만 평균하므로 선이 끊기지 않는다.
 *
 * ## 조회는 0 회
 *
 * 일봉은 `dailyCloses` 원장(전종목, 하루 한 번), 구성종목은 파일(내 태그·네이버 분류),
 * 오늘 장중 점은 이미 돌고 있는 시세 스냅샷. 키움을 새로 부르지 않는다.
 *
 * ## 거래대금은 어림값
 *
 * 원장에 거래대금 칸이 없어서 **종가 × 거래량**으로 센다(스냅샷의 거래대금 어림과 같은 방식).
 * 거르기 문턱(몇백억·몇천억)을 가르는 데는 충분하다.
 *
 * ## 시총 1,000억 이하 종목은 뺀다
 *
 * MAP 지도와 같은 문턱이다. 안 빼면 같은 테마가 지도와 차트에서 다른 등락률을 말한다.
 */

export const CHART_DAYS = [5, 10, 20, 60, 120, 250] as const;
export type ChartDays = (typeof CHART_DAYS)[number];
export type ChartSource = "mine" | "naver";

/** MAP 지도와 같은 문턱 — 시총 1,000억(억원) 이하는 뺀다 */
const MIN_CAP = 1000;

export interface ChartTheme {
  key: string;
  name: string;
  /** 내 태그만 — 인포스탁에서 옮겨 온 것인가 */
  imported?: boolean;
  /** 구성종목 수(문턱 뒤) / 그중 기간 안에 한 번이라도 잰 수 */
  members: number;
  measured: number;
  /** 지수 — dates 와 같은 길이. 첫 칸 100. 아직 잴 수 없는 날은 null */
  series: (number | null)[];
  /** 기간 수익률(%) = 마지막 지수 − 100 */
  ret: number | null;
  /** 구성종목 순매수 합(억원) — 내 태그만. 마감 원장이라 장중엔 `last`(YYYYMMDD) 까지 (2027-01-01) */
  flow?: { last: string; fgn5: number; org5: number; fgn20: number; org20: number } | null;
  /** 기간 하루 평균 거래대금(억원, 어림) */
  avgValue: number;
  /** 마지막 날 거래대금(억원, 어림) */
  lastValue: number;
  /** 최대 낙폭(%) — 기간 안 고점 대비 가장 깊이 빠진 정도(음수) */
  mdd: number | null;
  /** 하루 등락률의 표준편차(%) */
  vol: number | null;
  /** 오른 날 / 잰 날 */
  upDays: number;
  days: number;
  /** 가장 좋았던 날·나빴던 날(%) */
  best: number | null;
  worst: number | null;
  /** 기간 동안 오른 종목 비율(%) */
  breadth: number | null;
  /**
   * 구성종목 — 기간 등락률 순 (2026-12-19 — 벤티지: "테마 추이에서 테마 선택하면은 테마별 종목을 확인할 수 있게").
   * ret 기간 %, today 마지막 칸 하루 %, avgValue 기간 하루 평균 거래대금(억, 어림)
   */
  stocks: { code: string; name: string; ret: number | null; today: number | null; avgValue: number }[];
}

export interface ChartResult {
  source: ChartSource;
  days: ChartDays;
  /** YYYYMMDD — 첫 칸은 기준일(지수 100) */
  dates: string[];
  /** 마지막 칸이 장중(스냅샷) 값인가 */
  live: boolean;
  themes: ChartTheme[];
  at: string;
}

const cache = new Map<string, { at: number; v: ChartResult }>();
const TTL = 60_000;

function kstYmd(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * 날짜 축 — 거래일 목록. 삼성전자 일봉을 기준으로 쓴다(빠진 날이 없는 종목).
 * 없으면 아무 종목이나 가장 긴 것으로.
 */
function axisOf(bars: Record<string, DayBar[]>, n: number): string[] {
  let ref = bars["005930"];
  if (!ref || ref.length < n) {
    for (const b of Object.values(bars)) if (!ref || b.length > ref.length) ref = b;
  }
  return (ref ?? []).slice(-n).map((b) => b.d);
}

/** 종목들의 5일·20일 외국인·기관계 순매수를 원장에서 한 번 읽어 두고, 묶음마다 더해 준다 */
async function themeFlow(codes: string[]): Promise<(codes: string[]) => ChartTheme["flow"]> {
  const { flowSums } = await import("./dailyStore.js");
  const [f5, f20] = await Promise.all([5, 20].map((d) => flowSums(codes, d).catch(() => new Map() as Awaited<ReturnType<typeof flowSums>>)));
  return (list) => {
    const have = list.filter((c) => f5.has(c));
    if (have.length === 0) return null;
    const sum = (m: typeof f5, k: "fgn" | "org") => have.reduce((a, c) => a + (m.get(c)?.[k] ?? 0), 0);
    return { last: have.map((c) => f5.get(c)!.last ?? "").sort().pop() ?? "", fgn5: sum(f5, "fgn"), org5: sum(f5, "org"), fgn20: sum(f20, "fgn"), org20: sum(f20, "org") };
  };
}

export async function themeChart(
  client: KiwoomClient,
  source: ChartSource,
  days: ChartDays,
  includeImported: boolean,
): Promise<ChartResult> {
  const ck = `${source}|${days}|${includeImported ? 1 : 0}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TTL) return hit.v;

  const [{ bars = {} }, snap] = await Promise.all([loadCloses(), getMarketSnapshot(client).catch(() => null)]);

  /* 묶음 — 이름과 구성종목 코드 */
  let groups: { key: string; name: string; codes: string[]; imported?: boolean }[];
  if (source === "mine") {
    const all = await listThemes();
    groups = all
      .filter((t) => includeImported || (t.source ?? "manual") === "manual")
      .map((t) => ({ key: t.id, name: t.name, codes: t.codes, imported: (t.source ?? "manual") !== "manual" }));
  } else {
    const { themes } = await themeStrength("kr");
    groups = themes
      .filter((t) => !t.gone)
      .map((t) => ({ key: t.key, name: t.name, codes: (t.stocks ?? []).map((s) => s.code) }));
  }

  /* 축: 기준일 + days 일. 오늘 장중이면 끝에 한 칸 더 */
  const dates = axisOf(bars, days + 1);
  const lastD = dates[dates.length - 1] ?? "";
  const snapD = snap ? kstYmd(snap.at) : "";
  const live = !!snap && snap.traded && snapD > lastD && dates.length > 0;
  if (live) dates.push(snapD);
  const idxOf = new Map(dates.map((d, i) => [d, i]));

  /* 종목마다 축 위의 종가·거래대금을 한 번만 펼쳐 둔다 — 여러 테마에 겹쳐 들어가는 종목이 많다 */
  const perCode = new Map<string, { c: (number | null)[]; tv: number[] } | null>();
  const lineOf = (code: string) => {
    if (perCode.has(code)) return perCode.get(code)!;
    const cap = snap?.byCode.get(code)?.marketCap ?? null;
    if (cap !== null && cap <= MIN_CAP) {
      perCode.set(code, null);
      return null;
    }
    const b = bars[code];
    if (!b || b.length === 0) {
      perCode.set(code, null);
      return null;
    }
    const c = new Array<number | null>(dates.length).fill(null);
    const tv = new Array<number>(dates.length).fill(0);
    for (let i = b.length - 1; i >= 0 && i >= b.length - dates.length - 5; i--) {
      const j = idxOf.get(b[i].d);
      if (j === undefined) continue;
      c[j] = b[i].c > 0 ? b[i].c : null;
      tv[j] = b[i].c * b[i].v / 1e8;
    }
    if (live) {
      const s = snap!.byCode.get(code);
      const prev = c[dates.length - 2];
      if (s && prev !== null && Number.isFinite(s.changeRate)) {
        c[dates.length - 1] = prev * (1 + s.changeRate / 100);
        tv[dates.length - 1] = s.tradeValue ?? 0;
      }
    }
    const v = { c, tv };
    perCode.set(code, v);
    return v;
  };

  const flowOf = source === "mine" ? await themeFlow([...new Set(groups.flatMap((g) => g.codes))]) : null;

  const out: ChartTheme[] = [];
  for (const g of groups) {
    const uniq = [...new Set(g.codes)];
    const lines = uniq.map(lineOf).filter((x): x is { c: (number | null)[]; tv: number[] } => x !== null);
    const stocks = uniq
      .map((code) => {
        const l = perCode.get(code);
        if (!l) return null;
        const first = l.c.find((v) => v !== null) ?? null;
        const last = [...l.c].reverse().find((v) => v !== null) ?? null;
        const k = l.c.length - 1;
        const a = l.c[k - 1];
        const b = l.c[k];
        const tvs = l.tv.slice(1).filter((v) => v > 0);
        return {
          code,
          name: snap?.byCode.get(code)?.name ?? code,
          ret: first && last ? Math.round((last / first - 1) * 10000) / 100 : null,
          today: a && b ? Math.round((b / a - 1) * 10000) / 100 : null,
          avgValue: tvs.length ? Math.round(tvs.reduce((x, y) => x + y, 0) / tvs.length) : 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((x, y) => (y.ret ?? -1e9) - (x.ret ?? -1e9));
    if (lines.length === 0) continue;
    const series = new Array<number | null>(dates.length).fill(null);
    const tvDay = new Array<number>(dates.length).fill(0);
    const rets: number[] = [];
    let idx = 100;
    let started = false;
    for (let i = 0; i < dates.length; i++) {
      for (const l of lines) tvDay[i] += l.tv[i];
      if (i === 0) {
        series[0] = 100;
        started = true;
        continue;
      }
      let sum = 0;
      let n = 0;
      for (const l of lines) {
        const a = l.c[i - 1];
        const b = l.c[i];
        if (a !== null && b !== null && a > 0) {
          sum += (b - a) / a;
          n += 1;
        }
      }
      if (n > 0) {
        const r = sum / n;
        idx *= 1 + r;
        rets.push(r * 100);
      }
      series[i] = started ? idx : null;
    }
    if (rets.length === 0) continue;

    /* 최대 낙폭 */
    let peak = -Infinity;
    let mdd = 0;
    for (const v of series) {
      if (v === null) continue;
      peak = Math.max(peak, v);
      mdd = Math.min(mdd, (v / peak - 1) * 100);
    }
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const vol = rets.length > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) : null;

    /* 기간 상승비율 — 처음 잰 값과 마지막 값으로 종목마다 */
    let up = 0;
    let measured = 0;
    for (const l of lines) {
      const first = l.c.find((v) => v !== null) ?? null;
      const last = [...l.c].reverse().find((v) => v !== null) ?? null;
      if (first === null || last === null) continue;
      measured += 1;
      if (last > first) up += 1;
    }

    const valued = tvDay.slice(1).filter((v) => v > 0);
    out.push({
      key: g.key,
      name: g.name,
      imported: g.imported,
      members: lines.length,
      measured,
      series: series.map((v) => (v === null ? null : Math.round(v * 100) / 100)),
      ret: Math.round((idx - 100) * 100) / 100,
      ...(flowOf ? { flow: flowOf(stocks.map((s) => s.code)) } : {}),
      avgValue: valued.length ? Math.round(valued.reduce((a, b) => a + b, 0) / valued.length) : 0,
      lastValue: Math.round(tvDay[tvDay.length - 1] ?? 0),
      mdd: Math.round(mdd * 100) / 100,
      vol: vol === null ? null : Math.round(vol * 100) / 100,
      upDays: rets.filter((r) => r > 0).length,
      days: rets.length,
      best: Math.round(Math.max(...rets) * 100) / 100,
      worst: Math.round(Math.min(...rets) * 100) / 100,
      breadth: measured > 0 ? Math.round((up / measured) * 1000) / 10 : null,
      stocks,
    });
  }
  out.sort((a, b) => (b.ret ?? -1e9) - (a.ret ?? -1e9));

  const v: ChartResult = { source, days, dates, live, themes: out, at: new Date().toISOString() };
  cache.set(ck, { at: Date.now(), v });
  return v;
}

/**
 * **테마 구성종목 상세** (2026-12-19 — 벤티지: "기간별 등락률도 같이 보여주면 좋을듯 5일 10일 20일 60일 …
 * 수급현황도 보여주면 좋고 외국인이랑 주포랑"). 구성종목 패널을 펼칠 때만 부른다. 조회 0회 —
 * 일봉 원장 + 스냅샷(장중이면 마지막 점) + 수급 원장(억원, 주포 = 투신+연기금+사모).
 */
export interface ThemeMemberRow {
  code: string;
  name: string;
  today: number | null;
  r5: number | null;
  r10: number | null;
  r20: number | null;
  r60: number | null;
  fgn1: number | null;
  fgn5: number | null;
  fgn20: number | null;
  smart1: number | null;
  smart5: number | null;
  smart20: number | null;
}

export async function themeMembers(client: KiwoomClient, codes: string[]): Promise<ThemeMemberRow[]> {
  const { flowSums } = await import("./dailyStore.js");
  const uniq = [...new Set(codes)].slice(0, 120);
  const [{ bars = {} }, snap, f1, f5, f20] = await Promise.all([
    loadCloses(),
    getMarketSnapshot(client).catch(() => null),
    flowSums(uniq, 1).catch(() => new Map()),
    flowSums(uniq, 5).catch(() => new Map()),
    flowSums(uniq, 20).catch(() => new Map()),
  ]);
  const snapD = snap ? kstYmd(snap.at) : "";
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return uniq.map((code) => {
    const b = (bars[code] ?? []).filter((x) => x.c > 0);
    const s = snap?.byCode.get(code);
    const closes = b.map((x) => x.c);
    const lastBarD = b[b.length - 1]?.d ?? "";
    /* 장중(스냅샷이 원장 마지막 날보다 뒤)이면 오늘 점을 하나 붙인다 */
    if (snap?.traded && s && snapD > lastBarD && closes.length > 0 && Number.isFinite(s.changeRate)) {
      closes.push(closes[closes.length - 1] * (1 + s.changeRate / 100));
    }
    const n = closes.length;
    const ret = (k: number) => (n > k ? r2((closes[n - 1] / closes[n - 1 - k] - 1) * 100) : null);
    const g1 = f1.get(code);
    const g5 = f5.get(code);
    const g20 = f20.get(code);
    return {
      code,
      name: s?.name ?? code,
      today: ret(1),
      r5: ret(5),
      r10: ret(10),
      r20: ret(20),
      r60: ret(60),
      fgn1: g1?.fgn ?? null,
      fgn5: g5?.fgn ?? null,
      fgn20: g20?.fgn ?? null,
      smart1: g1?.smart ?? null,
      smart5: g5?.smart ?? null,
      smart20: g20?.smart ?? null,
    };
  });
}
