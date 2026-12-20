/**
 * **J레이더 — 판정 엔진** (2026-12-20).
 *
 * 벤티지: "대세 테마로 가야 되는데, 대세 테마는 시장 평균 수익률에 비해서 그 수익률이 더 좋은
 * 테마인 거고, 중요한 거는 수급과 그 차트의 모양이야 … 연기금, 사모펀드, 투신, 주포 3대장 …
 * 체결강도 … 체결에 매수세 유입되는 시그널 … 너무 작은 종목도 안 되는 거고, 시가총액은 내가
 * 조절할 수 있었으면 … 언제 보유하고 언제 매도하는 시그널로, 언제 손절하는 시그널까지 …
 * 후보군은 자동으로 정해주고 … 몇 시점대 후보군 … 기본값으로 모든 설정을 맞춰주고".
 *
 * ## 이 파일은 입출력이 없다
 *
 * 파일도 키움도 안 건드린다. 받은 배열만 잰다. 그래서
 *   · **오늘의 레이더**와 **백테스트**가 같은 `evalStock` · `simulateExit` 를 지난다
 *     (`simEngine` 머리말 — 두 길로 만들면 반드시 어긋나고, 어긋나면 과거 성적이 거짓이 된다).
 *   · 서버를 안 띄우고도 원장 사본으로 기본값을 재 볼 수 있다(로컬 서버는 키움 토큰을 뺏는다).
 *
 * ## 순서 — 시스 신조 그대로: ① 체 ② 관문(대세 테마) ③ 조건 ④ 진입 뒤 추종
 *
 *  ① 체: 시가총액 범위 · 20일 평균 거래대금. 못 넘으면 아예 안 보인다.
 *  ② 관문: 대세 테마(테마 평균 수익률 − 시장 평균 ≥ 문턱, 상승비율, 상위 N) 소속. 끌 수 있다.
 *  ③ 조건: 수급 · 차트 · 장중(체결강도·체결 무늬). 몇 개 떨어졌나로 단을 나눈다.
 *      A 진입 = 전부 통과 · B 대기 = 하나 모자람 · C 관찰 = 둘 이상 모자라도 수급이 들어오기 시작.
 *  ④ 매도: 손절 · 익절 · 고점 대비 트레일링 · 20일선 이탈 · 수급 이탈 · 보유 일수.
 *
 * ## 「모른다」는 통과가 아니다
 *
 * 수급 원장이 얕아 합을 못 내면 **떨어진 것**으로 센다(신호등 커버리지 규칙 — 덜 잰 점수가
 * 부풀려진다). 예외는 장중 두 칸(체결강도·체결 무늬)뿐이다. 장이 끝나 있으면 애초에 잴 수
 * 없는 값이라, 그때는 그 칸을 세지 않는다(화면엔 「—」).
 */

/* ───────── 설정 ───────── */

export type ThemeDays = 5 | 10 | 20;
export type FlowDays = 5 | 10 | 20;

export interface JRadarConfig {
  /* ① 체 */
  /** 시가총액 하한(억원) */
  capMin: number;
  /** 시가총액 상한(억원) — null 이면 없음 */
  capMax: number | null;
  /** 20일 평균 거래대금 하한(억원) */
  tvMin: number;

  /* ② 대세 테마 관문 */
  themeOn: boolean;
  /** 테마 수익률을 재는 기간(거래일) */
  themeDays: ThemeDays;
  /** 테마 평균 수익률 − 시장 평균 수익률 ≥ 이 값(%p) */
  themeExcess: number;
  /** 테마 상승비율(그 기간 오른 구성종목 비율) ≥ 이 값(%) */
  themeBreadth: number;
  /** 위 둘을 넘은 테마 중 초과수익 상위 몇 개까지 */
  themeTop: number;
  /** 구성종목이 이보다 적은 테마는 안 잰다 — 두세 종목짜리 테마는 한 종목이 전부다 */
  themeMinMembers: number;

  /* ③-1 수급 */
  /** 수급 합을 재는 기간(거래일) */
  flowDays: FlowDays;
  /** 외국인 순매수 */
  needFgn: boolean;
  /** 외국인 5일도 순매수 — 길게 사면서 최근에도 사고 있나 */
  needFgn5: boolean;
  /** 주포(투신+연기금+사모) 합 순매수 */
  needSmart: boolean;
  /** 연기금 · 사모 · 투신 각각 */
  needPen: boolean;
  needSamo: boolean;
  needTrust: boolean;
  /** 메이저 넷(외국인·연기금·사모·투신) 중 순매수인 주체가 몇 이상 — 0 이면 안 봄 */
  minMajor: number;
  /**
   * 외국인 강도: 기간 순매수 ÷ 시가총액(bp, 0.01%) ≥ 이 값. null 이면 안 봄.
   * 「샀다/팔았다」 부호만 보면 시총 10조에 1억 산 것도 통과한다. 12/01 부트스트랩에서
   * 살아남은 것은 부호가 아니라 **시총 대비 크기**였다(상위 20% +3.2%p).
   */
  fgnBpMin: number | null;

  /* ③-2 차트 */
  /** 종가 > 20일선 */
  aboveMa20: boolean;
  /** 20일선이 5일 전보다 높다(우상향) */
  ma20Up: boolean;
  /** 정배열 5 > 20 > 60 */
  maAlign: boolean;
  /** 20일선 이격도 ≤ 이 값(%) — 너무 뜬 종목 거르기. null 이면 안 봄 */
  maxGap20: number | null;
  /** 60일 최고가 대비 −N% 안쪽. null 이면 안 봄 */
  nearHighPct: number | null;
  /** 5일 평균 거래량 ÷ 20일 평균 ≥ 이 값(배). null 이면 안 봄 */
  volRatioMin: number | null;
  /** 종목 수익률(테마 기간) − 시장 평균 ≥ 이 값(%p). null 이면 안 봄 */
  stockExcess: number | null;
  /**
   * 20일 변동성(일간 등락률 표준편차, %) ≤ 이 값. null 이면 안 봄.
   * 12/01 부트스트랩에서 **가장 강하게 살아남은 칸**(하위 20% +9.2%p, 시총 통제 뒤 +7.3).
   */
  maxVol20: number | null;

  /* ③-3 장중 — 장이 열려 있고 값이 있을 때만 센다 */
  /** 체결강도 ≥ 이 값. null 이면 안 봄 */
  strengthMin: number | null;
  /** 체결 무늬(같은 수량 반복·연타) 매수 ≥ 매도 */
  tapeBuy: boolean;

  /* ④ 매도 전략 */
  /** 손절: 진입가 대비 −N% */
  stopPct: number;
  /** 익절: 진입가 대비 +N%. null 이면 안 씀 */
  targetPct: number | null;
  /** 트레일링: 진입 뒤 최고 종가 대비 −N% 종가 이탈. null 이면 안 씀 */
  trailPct: number | null;
  /** 종가가 20일선 아래로 */
  exitMa20: boolean;
  /** 외국인+주포 5일 합이 순매도로 돌아서면 */
  exitFlow: boolean;
  /** 최대 보유 거래일 */
  maxHold: number;
}

/**
 * **기본값** — 2026-12-20 원장 사본으로 재서 고른 값(신호 160거래일 · 2026-04-24~12-17 · 공통주 2,573).
 *
 * ⚠️ 이 구간은 **중소형 하락장**이다(공통주 단순평균 5월 초→8월 초 −28%, 20일 뒤 수익률 중앙값 −4%).
 * 그래서 절대 수익률은 어떤 조합도 마이너스였고, 견줄 것은 「같은 기간 시장 대비」다.
 *
 * 무엇이 갈랐나(20일 보유 · 손절 없음 · 테마 관문 켬 · 시장 대비):
 *   외국인 부호만(>0)          −0.8%p   하루 7.3개
 *   + 시총 대비 0.5% 이상       +0.7%p   하루 4.6개   ← 넣음 (12/01 부트스트랩과 같은 방향)
 *   + 시총 대비 1% 이상         +0.9%p   하루 2.8개   (너무 적다)
 *   20일선 조건 둘을 빼면       −2.2%p   ← 차트 조건은 남긴다
 *   이격 상한(15%)을 빼면       −1.7%p   ← 뜬 종목 거르기도 남긴다
 *
 * 매도(위 진입 기준): 손절 −8 · 익절 +20 · 수급 이탈(전날까지 수급 → 다음 시가) · 10일 → 평균 −1.8% ·
 * 시장 대비 −0.4%p · 손익비 0.64 로 잰 조합 중 가장 덜 나빴다. 20일선 이탈 매도는 −1.6%p,
 * 익절 대신 트레일링 12% 는 −1.1%p, 손절 없이 수급 이탈만은 최악 −35%.
 *
 * 대세 테마 관문은 이 구간에서 **켜도 끈 것보다 낫지 않았다**(대부분 −0.2~−0.5%p). 벤티지가
 * 관문으로 고른 것이라 켜 두고, 백테스트가 늘 끈 쪽을 나란히 보여 준다.
 */
export const JR_DEFAULT: JRadarConfig = {
  capMin: 2000,
  capMax: null,
  tvMin: 30,

  themeOn: true,
  themeDays: 20,
  themeExcess: 3,
  themeBreadth: 50,
  themeTop: 20,
  themeMinMembers: 5,

  flowDays: 20,
  needFgn: true,
  needFgn5: true,
  needSmart: false,
  needPen: false,
  needSamo: false,
  needTrust: false,
  minMajor: 2,
  fgnBpMin: 50,

  aboveMa20: true,
  ma20Up: true,
  maAlign: false,
  maxGap20: 15,
  nearHighPct: null,
  volRatioMin: null,
  stockExcess: null,
  maxVol20: null,

  strengthMin: 100,
  tapeBuy: true,

  stopPct: 8,
  targetPct: 20,
  trailPct: null,
  exitMa20: false,
  exitFlow: true,
  maxHold: 10,
};

const num = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const numOrNull = (v: unknown, d: number | null, lo: number, hi: number): number | null => {
  if (v === null) return null;
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
const pick = <T extends number>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(Number(v) as T) ? (Number(v) as T) : d);

/** 밖에서 온 설정을 믿지 않는다 — 칸마다 범위를 다시 잡는다 */
export function sanitizeConfig(input: unknown): JRadarConfig {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const D = JR_DEFAULT;
  return {
    capMin: num(o.capMin, D.capMin, 0, 10_000_000),
    capMax: numOrNull(o.capMax, D.capMax, 0, 10_000_000),
    tvMin: num(o.tvMin, D.tvMin, 0, 100_000),
    themeOn: bool(o.themeOn, D.themeOn),
    themeDays: pick(o.themeDays, [5, 10, 20] as const, D.themeDays),
    themeExcess: num(o.themeExcess, D.themeExcess, -50, 100),
    themeBreadth: num(o.themeBreadth, D.themeBreadth, 0, 100),
    themeTop: Math.round(num(o.themeTop, D.themeTop, 1, 300)),
    themeMinMembers: Math.round(num(o.themeMinMembers, D.themeMinMembers, 2, 50)),
    flowDays: pick(o.flowDays, [5, 10, 20] as const, D.flowDays),
    needFgn: bool(o.needFgn, D.needFgn),
    needFgn5: bool(o.needFgn5, D.needFgn5),
    needSmart: bool(o.needSmart, D.needSmart),
    needPen: bool(o.needPen, D.needPen),
    needSamo: bool(o.needSamo, D.needSamo),
    needTrust: bool(o.needTrust, D.needTrust),
    minMajor: Math.round(num(o.minMajor, D.minMajor, 0, 4)),
    fgnBpMin: numOrNull(o.fgnBpMin, D.fgnBpMin, -1000, 10000),
    aboveMa20: bool(o.aboveMa20, D.aboveMa20),
    ma20Up: bool(o.ma20Up, D.ma20Up),
    maAlign: bool(o.maAlign, D.maAlign),
    maxGap20: numOrNull(o.maxGap20, D.maxGap20, 0, 200),
    nearHighPct: numOrNull(o.nearHighPct, D.nearHighPct, 0, 100),
    volRatioMin: numOrNull(o.volRatioMin, D.volRatioMin, 0, 20),
    stockExcess: numOrNull(o.stockExcess, D.stockExcess, -100, 200),
    maxVol20: numOrNull(o.maxVol20, D.maxVol20, 0.1, 50),
    strengthMin: numOrNull(o.strengthMin, D.strengthMin, 0, 1000),
    tapeBuy: bool(o.tapeBuy, D.tapeBuy),
    stopPct: num(o.stopPct, D.stopPct, 0.5, 50),
    targetPct: numOrNull(o.targetPct, D.targetPct, 1, 500),
    trailPct: numOrNull(o.trailPct, D.trailPct, 1, 80),
    exitMa20: bool(o.exitMa20, D.exitMa20),
    exitFlow: bool(o.exitFlow, D.exitFlow),
    maxHold: Math.round(num(o.maxHold, D.maxHold, 1, 250)),
  };
}

/* ───────── 재료 ───────── */

/** 종목 하나의 일봉 — 옛날 → 최신. `d` 는 YYYYMMDD */
export interface StockSeries {
  code: string;
  name: string;
  /** 상장주식수 — 시가총액 = 주식수 × 종가 */
  shares: number;
  d: string[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
}

/** 종목 하나의 수급 — 옛날 → 최신, 단위 백만원 */
export interface FlowSeries {
  d: string[];
  fgn: (number | null)[];
  pen: (number | null)[];
  samo: (number | null)[];
  trust: (number | null)[];
}

export interface ThemeDef {
  no: number;
  name: string;
  codes: string[];
}

/** 날짜 d 이하의 마지막 칸 — 없으면 −1 */
export function idxAtOrBefore(ds: string[], d: string): number {
  let lo = 0;
  let hi = ds.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ds[mid] <= d) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** i 에서 n 거래일 전 대비 수익률(%) — 모자라면 null */
export function retAt(c: number[], i: number, n: number): number | null {
  if (i - n < 0) return null;
  const a = c[i - n];
  const b = c[i];
  return a > 0 && b > 0 ? ((b - a) / a) * 100 : null;
}

function mean(a: number[], from: number, to: number): number | null {
  if (from < 0 || to >= a.length || from > to) return null;
  let s = 0;
  for (let k = from; k <= to; k++) s += a[k];
  return s / (to - from + 1);
}

/* ───────── ② 대세 테마 — 하루치 ───────── */

export interface HotTheme {
  no: number;
  name: string;
  /** 테마 평균 수익률(%) */
  ret: number;
  /** − 시장 평균(%p) */
  excess: number;
  /** 상승비율(%) */
  breadth: number;
  measured: number;
}

export interface ThemeDay {
  date: string;
  /** 시장 평균 수익률(%) — 공통주 전부, 단순평균 */
  mkt: number | null;
  hot: HotTheme[];
  /** 종목코드 → 걸린 대세 테마 이름(초과수익 높은 순) */
  codeThemes: Map<string, string[]>;
}

/**
 * 그날의 대세 테마. 시장 평균도 **같은 자**(단순평균)로 잰다 — 테마는 단순평균인데 시장은
 * 지수(시총가중)로 재면, 대형주 장세에선 모든 테마가 시장에 지는 것처럼 보인다.
 *
 * `byCode` 는 종목코드 → 시리즈, `idxOf` 는 그 날짜의 칸 번호를 미리 구해 둔 것(백테스트가
 * 날마다 이분탐색을 3,000번 하지 않게).
 */
export function themeDay(
  cfg: JRadarConfig,
  date: string,
  all: StockSeries[],
  idxOf: (s: StockSeries) => number,
  themes: ThemeDef[],
): ThemeDay {
  const n = cfg.themeDays;
  const retOf = new Map<string, number>();
  let sum = 0;
  let cnt = 0;
  for (const s of all) {
    const i = idxOf(s);
    if (i < 0 || s.d[i] !== date) continue; // 그날 거래가 없던 종목(정지)은 빼고 잰다
    const r = retAt(s.c, i, n);
    if (r === null) continue;
    retOf.set(s.code, r);
    sum += r;
    cnt += 1;
  }
  const mkt = cnt > 0 ? sum / cnt : null;
  const hot: HotTheme[] = [];
  if (mkt !== null) {
    for (const t of themes) {
      let ts = 0;
      let tn = 0;
      let up = 0;
      for (const code of t.codes) {
        const r = retOf.get(code);
        if (r === undefined) continue;
        ts += r;
        tn += 1;
        if (r > 0) up += 1;
      }
      if (tn < cfg.themeMinMembers) continue;
      const ret = ts / tn;
      const breadth = (up / tn) * 100;
      const excess = ret - mkt;
      if (excess < cfg.themeExcess || breadth < cfg.themeBreadth) continue;
      hot.push({ no: t.no, name: t.name, ret, excess, breadth, measured: tn });
    }
  }
  hot.sort((a, b) => b.excess - a.excess);
  const top = hot.slice(0, cfg.themeTop);
  const codeThemes = new Map<string, string[]>();
  const byNo = new Map(themes.map((t) => [t.no, t]));
  for (const h of top) {
    for (const code of byNo.get(h.no)?.codes ?? []) {
      const list = codeThemes.get(code);
      if (list) list.push(h.name);
      else codeThemes.set(code, [h.name]);
    }
  }
  return { date, mkt, hot: top, codeThemes };
}

/* ───────── ③ 종목 하나 ───────── */

export type CondGroup = "수급" | "차트" | "장중";

export interface CondResult {
  key: string;
  group: CondGroup;
  label: string;
  /** true 통과 · false 떨어짐 · null 잴 수 없음(장중 칸만 — 세지 않는다) */
  pass: boolean | null;
  /** 화면에 보일 값 한 줄 */
  value: string;
}

export interface StockMetrics {
  close: number;
  /** 억원 */
  cap: number;
  /** 20일 평균 거래대금(억원) */
  tv20: number | null;
  ma5: number | null;
  ma20: number | null;
  ma60: number | null;
  /** 20일선 이격도(%) */
  gap20: number | null;
  /** 60일 최고가 대비(%, 0 이 최고가) */
  fromHi60: number | null;
  volRatio: number | null;
  /** 테마 기간 수익률(%) */
  ret: number | null;
  /** 5·10·20·60일 수익률(%) */
  r5: number | null;
  r20: number | null;
  r60: number | null;
  /** 20일 변동성(%) */
  vol20: number | null;
  /** 외국인 기간 순매수 ÷ 시총(bp) */
  fgnBp: number | null;
  /** 수급 합(억원) — 설정 기간과 5일 */
  flow: { fgn: number | null; pen: number | null; samo: number | null; trust: number | null; smart: number | null; days: number };
  flow5: { fgn: number | null; smart: number | null };
}

export interface LiveExtra {
  /** 체결강도 — 없으면 null */
  strength: number | null;
  /** 체결 무늬 매수·매도 수 — 없으면 null */
  tape: { buy: number; sell: number } | null;
}

/** 수급 i 칸까지 최근 n 칸 합(억원). 하나라도 비면 null — 「모른다」 */
function flowSum(a: (number | null)[], i: number, n: number): number | null {
  if (i - n + 1 < 0) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) {
    const v = a[k];
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    s += v;
  }
  return s / 100;
}

/** 수급 i 칸 — 그 날짜 이하 마지막 줄. 날짜가 어긋나면(원장이 그날을 못 받음) −1 */
export function flowIdx(f: FlowSeries | null, date: string): number {
  if (!f) return -1;
  const i = idxAtOrBefore(f.d, date);
  return i >= 0 && f.d[i] === date ? i : -1;
}

export function metricsAt(cfg: JRadarConfig, s: StockSeries, i: number, f: FlowSeries | null, fi: number): StockMetrics {
  const c = s.c;
  const close = c[i];
  const ma = (n: number) => mean(c, i - n + 1, i);
  const ma5 = ma(5);
  const ma20 = ma(20);
  const ma60 = ma(60);
  let tv20: number | null = null;
  if (i >= 19) {
    let t = 0;
    for (let k = i - 19; k <= i; k++) t += s.c[k] * s.v[k];
    tv20 = t / 20 / 1e8;
  }
  let hi60: number | null = null;
  if (i >= 59) {
    hi60 = 0;
    for (let k = i - 59; k <= i; k++) hi60 = Math.max(hi60, s.h[k] || s.c[k]);
  }
  const v5 = mean(s.v, i - 4, i);
  const v20 = mean(s.v, i - 19, i);
  const fd = cfg.flowDays;
  const pick = (a: (number | null)[] | undefined, n: number) => (f && fi >= 0 && a ? flowSum(a, fi, n) : null);
  const fgn = pick(f?.fgn, fd);
  const pen = pick(f?.pen, fd);
  const samo = pick(f?.samo, fd);
  const trust = pick(f?.trust, fd);
  const smart = pen !== null && samo !== null && trust !== null ? pen + samo + trust : null;
  const cap = (s.shares * close) / 1e8;
  let vol20: number | null = null;
  if (i >= 20) {
    const r: number[] = [];
    for (let k = i - 19; k <= i; k++) if (c[k - 1] > 0) r.push((c[k] / c[k - 1] - 1) * 100);
    if (r.length >= 15) {
      const mu = r.reduce((a, b) => a + b, 0) / r.length;
      vol20 = Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1));
    }
  }
  const pen5 = pick(f?.pen, 5);
  const samo5 = pick(f?.samo, 5);
  const trust5 = pick(f?.trust, 5);
  return {
    close,
    cap,
    tv20,
    ma5,
    ma20,
    ma60,
    gap20: ma20 ? ((close - ma20) / ma20) * 100 : null,
    fromHi60: hi60 ? ((close - hi60) / hi60) * 100 : null,
    volRatio: v5 !== null && v20 ? v5 / v20 : null,
    ret: retAt(c, i, cfg.themeDays),
    r5: retAt(c, i, 5),
    r20: retAt(c, i, 20),
    r60: retAt(c, i, 60),
    vol20,
    fgnBp: fgn !== null && cap > 0 ? (fgn / cap) * 10000 : null,
    flow: { fgn, pen, samo, trust, smart, days: f && fi >= 0 ? Math.min(fd, fi + 1) : 0 },
    flow5: {
      fgn: pick(f?.fgn, 5),
      smart: pen5 !== null && samo5 !== null && trust5 !== null ? pen5 + samo5 + trust5 : null,
    },
  };
}

/** ① 체 — 시총·거래대금·일봉 길이. 못 넘으면 화면에 아예 안 나온다 */
export function passesUniverse(cfg: JRadarConfig, m: StockMetrics, barsLen: number): boolean {
  if (barsLen < 61) return false;
  if (!(m.cap >= cfg.capMin)) return false;
  if (cfg.capMax !== null && m.cap > cfg.capMax) return false;
  if (m.tv20 === null || m.tv20 < cfg.tvMin) return false;
  return true;
}

const fmtEok = (v: number | null) => (v === null ? "모름" : `${v >= 0 ? "+" : ""}${Math.round(v).toLocaleString("ko-KR")}억`);
const fmtPct = (v: number | null, d = 1) => (v === null ? "모름" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`);
const pos = (v: number | null): boolean => v !== null && v > 0;

/** ③ 조건 — 켜 둔 칸만 낸다 */
export function evalConds(cfg: JRadarConfig, m: StockMetrics, mkt: number | null, live: LiveExtra | null): CondResult[] {
  const out: CondResult[] = [];
  const fd = cfg.flowDays;
  const F = m.flow;
  if (cfg.needFgn) out.push({ key: "fgn", group: "수급", label: `외국인 ${fd}일 순매수`, pass: pos(F.fgn), value: fmtEok(F.fgn) });
  if (cfg.needFgn5) out.push({ key: "fgn5", group: "수급", label: "외국인 5일 순매수", pass: pos(m.flow5.fgn), value: fmtEok(m.flow5.fgn) });
  if (cfg.needSmart) out.push({ key: "smart", group: "수급", label: `주포 ${fd}일 순매수`, pass: pos(F.smart), value: fmtEok(F.smart) });
  if (cfg.needPen) out.push({ key: "pen", group: "수급", label: `연기금 ${fd}일 순매수`, pass: pos(F.pen), value: fmtEok(F.pen) });
  if (cfg.needSamo) out.push({ key: "samo", group: "수급", label: `사모 ${fd}일 순매수`, pass: pos(F.samo), value: fmtEok(F.samo) });
  if (cfg.needTrust) out.push({ key: "trust", group: "수급", label: `투신 ${fd}일 순매수`, pass: pos(F.trust), value: fmtEok(F.trust) });
  if (cfg.minMajor > 0) {
    const four = [F.fgn, F.pen, F.samo, F.trust];
    const known = four.every((v) => v !== null);
    const n = four.filter(pos).length;
    out.push({
      key: "major",
      group: "수급",
      label: `메이저 넷 중 ${cfg.minMajor}곳 이상 순매수`,
      pass: known ? n >= cfg.minMajor : false,
      value: known ? `${n}곳` : "모름",
    });
  }
  if (cfg.fgnBpMin !== null) {
    out.push({
      key: "fgnBp",
      group: "수급",
      label: `외국인 ${fd}일 순매수 시총의 ${(cfg.fgnBpMin / 100).toFixed(2)}%+`,
      pass: m.fgnBp !== null ? m.fgnBp >= cfg.fgnBpMin : false,
      value: m.fgnBp === null ? "모름" : `${(m.fgnBp / 100).toFixed(2)}%`,
    });
  }
  if (cfg.aboveMa20) {
    out.push({
      key: "ma20",
      group: "차트",
      label: "종가 > 20일선",
      pass: m.ma20 !== null ? m.close > m.ma20 : false,
      value: m.gap20 === null ? "모름" : `이격 ${fmtPct(m.gap20)}`,
    });
  }
  if (cfg.ma20Up) {
    out.push({ key: "ma20up", group: "차트", label: "20일선 우상향", pass: null, value: "" });
  }
  if (cfg.maAlign) {
    const ok = m.ma5 !== null && m.ma20 !== null && m.ma60 !== null && m.ma5 > m.ma20 && m.ma20 > m.ma60;
    out.push({ key: "align", group: "차트", label: "정배열 5>20>60", pass: ok, value: ok ? "정배열" : "아님" });
  }
  if (cfg.maxGap20 !== null) {
    out.push({
      key: "gap",
      group: "차트",
      label: `20일선 이격 ${cfg.maxGap20}% 이하`,
      pass: m.gap20 !== null ? m.gap20 <= cfg.maxGap20 : false,
      value: fmtPct(m.gap20),
    });
  }
  if (cfg.nearHighPct !== null) {
    out.push({
      key: "high",
      group: "차트",
      label: `60일 고가 −${cfg.nearHighPct}% 안`,
      pass: m.fromHi60 !== null ? m.fromHi60 >= -cfg.nearHighPct : false,
      value: fmtPct(m.fromHi60),
    });
  }
  if (cfg.volRatioMin !== null) {
    out.push({
      key: "vol",
      group: "차트",
      label: `거래량 5일/20일 ${cfg.volRatioMin}배+`,
      pass: m.volRatio !== null ? m.volRatio >= cfg.volRatioMin : false,
      value: m.volRatio === null ? "모름" : `${m.volRatio.toFixed(2)}배`,
    });
  }
  if (cfg.stockExcess !== null) {
    const ex = m.ret !== null && mkt !== null ? m.ret - mkt : null;
    out.push({
      key: "rs",
      group: "차트",
      label: `시장 대비 ${cfg.themeDays}일 ${cfg.stockExcess >= 0 ? "+" : ""}${cfg.stockExcess}%p+`,
      pass: ex !== null ? ex >= cfg.stockExcess : false,
      value: ex === null ? "모름" : `${ex >= 0 ? "+" : ""}${ex.toFixed(1)}%p`,
    });
  }
  if (cfg.maxVol20 !== null) {
    out.push({
      key: "vol20",
      group: "차트",
      label: `20일 변동성 ${cfg.maxVol20}% 이하`,
      pass: m.vol20 !== null ? m.vol20 <= cfg.maxVol20 : false,
      value: m.vol20 === null ? "모름" : `${m.vol20.toFixed(1)}%`,
    });
  }
  if (cfg.strengthMin !== null) {
    const v = live?.strength ?? null;
    out.push({
      key: "strength",
      group: "장중",
      label: `체결강도 ${cfg.strengthMin}+`,
      pass: v === null ? null : v >= cfg.strengthMin,
      value: v === null ? "—" : v.toFixed(0),
    });
  }
  if (cfg.tapeBuy) {
    const t = live?.tape ?? null;
    out.push({
      key: "tape",
      group: "장중",
      label: "체결 무늬 매수 ≥ 매도",
      pass: t === null ? null : t.buy > 0 && t.buy >= t.sell,
      value: t === null ? "—" : `매수 ${t.buy} : 매도 ${t.sell}`,
    });
  }
  return out;
}

/** 20일선 우상향은 이전 값이 필요해서 시리즈를 받아 채운다 */
function fillMa20Up(conds: CondResult[], s: StockSeries, i: number): void {
  const c = conds.find((x) => x.key === "ma20up");
  if (!c) return;
  const now = mean(s.c, i - 19, i);
  const before = mean(s.c, i - 24, i - 5);
  if (now === null || before === null) {
    c.pass = false;
    c.value = "모름";
    return;
  }
  const slope = ((now - before) / before) * 100;
  c.pass = slope > 0;
  c.value = `5일간 ${slope >= 0 ? "+" : ""}${slope.toFixed(1)}%`;
}

export type Tier = "A" | "B" | "C";

export interface StockEval {
  metrics: StockMetrics;
  conds: CondResult[];
  fails: number;
  tier: Tier | null;
}

/**
 * 종목 하나를 i 칸(그날 종가)에서 잰다 — **레이더와 백테스트가 같이 쓰는 유일한 판정.**
 * 체(①)와 관문(②)은 부르는 쪽이 먼저 거른다. 여기는 ③ 조건과 단만 낸다.
 */
export function evalStock(
  cfg: JRadarConfig,
  s: StockSeries,
  i: number,
  f: FlowSeries | null,
  fi: number,
  mkt: number | null,
  live: LiveExtra | null,
  m?: StockMetrics,
): StockEval {
  const metrics = m ?? metricsAt(cfg, s, i, f, fi);
  const conds = evalConds(cfg, metrics, mkt, live);
  fillMa20Up(conds, s, i);
  const fails = conds.filter((c) => c.pass === false).length;
  let tier: Tier | null = null;
  if (fails === 0) tier = "A";
  else if (fails === 1) tier = "B";
  else if (pos(metrics.flow5.fgn) || pos(metrics.flow5.smart)) tier = "C";
  return { metrics, conds, fails, tier };
}

/* ───────── ④ 매도 ───────── */

export type ExitReason = "손절" | "익절" | "트레일링" | "20일선 이탈" | "수급 이탈" | "보유 기간" | "보유 중";

export interface ExitResult {
  /** 판 칸 — 아직 보유 중이면 마지막 칸 */
  exitIdx: number;
  exitPrice: number;
  reason: ExitReason;
  /** 진입 뒤 최고 종가 */
  peak: number;
  /** 보유 거래일 */
  days: number;
  open: boolean;
  /** 아직 보유 중인데 마지막 날 수급이 이탈했다 — 다음 시가에 팔 신호 */
  pending?: ExitReason;
}

/** 외국인+주포(투신·연기금·사모) 5일 합이 순매도인가 — 하나라도 모르면 아니다 */
function flowBroke(f: FlowSeries, date: string): boolean {
  const fi = flowIdx(f, date);
  if (fi < 0) return false;
  const fg = flowSum(f.fgn, fi, 5);
  const pe = flowSum(f.pen, fi, 5);
  const sa = flowSum(f.samo, fi, 5);
  const tr = flowSum(f.trust, fi, 5);
  return fg !== null && pe !== null && sa !== null && tr !== null && fg + pe + sa + tr < 0;
}

/**
 * 진입(entryIdx 칸, entryPrice) 뒤를 하루씩 걷는다.
 *
 * 하루 안의 순서는 모른다(일봉뿐). 그래서 **보수적으로** 잡는다:
 *  · 시가가 이미 손절가 아래면 시가에 판다(갭 하락은 손절가에 못 판다).
 *  · 같은 날 손절가와 익절가를 둘 다 건드렸으면 **손절이 먼저**였다고 친다.
 *  · 트레일링·20일선·기간은 **종가로 판정하고 종가에** 판다(`simRules` 와 같은 가정).
 *  · **수급은 장 끝나고 나온다**(원장은 15:55 뒤). 그래서 「전날까지의 수급이 이탈했으면 오늘
 *    시가에 판다」로 잰다 — 그날 수급으로 그날 종가에 팔면 미래를 보고 판 것이 된다.
 *    산 날은 안 본다(산 날 시가에 이미 아는 값으로 사자마자 파는 꼴이 된다).
 *
 * `entryIsOpen` — 백테스트는 신호 다음 날 시가에 사므로 진입 날도 장중 손절을 본다.
 * 담은 종목(직접 산 값)은 진입 날 장중 순서를 모르니 다음 날부터 본다.
 */
export function simulateExit(
  cfg: JRadarConfig,
  s: StockSeries,
  f: FlowSeries | null,
  entryIdx: number,
  entryPrice: number,
  entryIsOpen: boolean,
): ExitResult {
  const stop = entryPrice * (1 - cfg.stopPct / 100);
  const target = cfg.targetPct !== null ? entryPrice * (1 + cfg.targetPct / 100) : null;
  let peak = entryPrice;
  const last = s.c.length - 1;
  const start = entryIsOpen ? entryIdx : entryIdx + 1;
  for (let k = start; k <= last; k++) {
    const days = k - entryIdx + 1;
    const o = s.o[k] || s.c[k];
    const h = s.h[k] || s.c[k];
    const l = s.l[k] || s.c[k];
    const c = s.c[k];
    const isEntryDay = k === entryIdx;
    /* 시가 — 어제까지의 수급이 이탈했으면 */
    if (cfg.exitFlow && f && k > entryIdx && flowBroke(f, s.d[k - 1])) {
      return { exitIdx: k, exitPrice: o, reason: "수급 이탈", peak, days, open: false };
    }
    /* 장중 — 손절이 먼저 */
    if (!isEntryDay && o <= stop) return { exitIdx: k, exitPrice: o, reason: "손절", peak, days, open: false };
    if (l <= stop) return { exitIdx: k, exitPrice: stop, reason: "손절", peak, days, open: false };
    if (target !== null) {
      if (!isEntryDay && o >= target) return { exitIdx: k, exitPrice: o, reason: "익절", peak, days, open: false };
      if (h >= target) return { exitIdx: k, exitPrice: target, reason: "익절", peak, days, open: false };
    }
    /* 종가 판정 */
    peak = Math.max(peak, c);
    if (cfg.trailPct !== null && peak > entryPrice && c <= peak * (1 - cfg.trailPct / 100)) {
      return { exitIdx: k, exitPrice: c, reason: "트레일링", peak, days, open: false };
    }
    if (cfg.exitMa20 && k >= 19) {
      const ma20 = mean(s.c, k - 19, k);
      if (ma20 !== null && c < ma20) return { exitIdx: k, exitPrice: c, reason: "20일선 이탈", peak, days, open: false };
    }
    if (days >= cfg.maxHold) return { exitIdx: k, exitPrice: c, reason: "보유 기간", peak, days, open: false };
  }
  const pending: ExitReason | undefined =
    cfg.exitFlow && f && last >= 0 && last > entryIdx - (entryIsOpen ? 1 : 0) && flowBroke(f, s.d[last]) ? "수급 이탈" : undefined;
  return { exitIdx: last, exitPrice: s.c[last], reason: "보유 중", peak, days: last - entryIdx + 1, open: true, pending };
}

/** 왕복 비용을 뺀 수익률(%) — `cisAccount` 와 같은 값(부르는 쪽이 넘긴다) */
export function netRet(entry: number, exit: number, fee: number, tax: number): number {
  return ((exit * (1 - fee - tax)) / (entry * (1 + fee)) - 1) * 100;
}

/* ───────── 백테스트 ───────── */

export interface BtTrade {
  code: string;
  name: string;
  /** 신호 난 날(그날 종가로 판정) */
  signal: string;
  /** 산 날(다음 날 시가) */
  entryDate: string;
  entry: number;
  exitDate: string;
  exit: number;
  ret: number;
  /** 같은 기간 시장(공통주 단순평균) 대비 */
  excess: number | null;
  days: number;
  reason: ExitReason;
  themes: string[];
}

export interface BtSummary {
  trades: number;
  /** 하루 평균 A 후보 수(신호일 기준) */
  perDay: number;
  winRate: number | null;
  avg: number | null;
  median: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** 이긴 합 ÷ 진 합 */
  pf: number | null;
  avgExcess: number | null;
  avgDays: number | null;
  worst: number | null;
  best: number | null;
  byReason: Record<string, { n: number; avg: number }>;
  byMonth: { month: string; n: number; avg: number; win: number }[];
}

export function summarizeTrades(trades: BtTrade[], signalDays: number, perDayTotal: number): BtSummary {
  const done = trades;
  const rets = done.map((t) => t.ret);
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const sorted = [...rets].sort((a, b) => a - b);
  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const ex = done.map((t) => t.excess).filter((v): v is number => v !== null);
  const byReason: Record<string, { n: number; avg: number }> = {};
  for (const t of done) {
    const r = (byReason[t.reason] ??= { n: 0, avg: 0 });
    r.avg = (r.avg * r.n + t.ret) / (r.n + 1);
    r.n += 1;
  }
  const months = new Map<string, number[]>();
  for (const t of done) {
    const m = t.entryDate.slice(0, 6);
    const list = months.get(m);
    if (list) list.push(t.ret);
    else months.set(m, [t.ret]);
  }
  const lossSum = Math.abs(losses.reduce((a, b) => a + b, 0));
  return {
    trades: done.length,
    perDay: signalDays > 0 ? perDayTotal / signalDays : 0,
    winRate: rets.length ? (wins.length / rets.length) * 100 : null,
    avg: avg(rets),
    median: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    avgWin: avg(wins),
    avgLoss: avg(losses),
    pf: lossSum > 0 ? wins.reduce((a, b) => a + b, 0) / lossSum : null,
    avgExcess: avg(ex),
    avgDays: avg(done.map((t) => t.days)),
    worst: sorted.length ? sorted[0] : null,
    best: sorted.length ? sorted[sorted.length - 1] : null,
    byReason,
    byMonth: [...months.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, r]) => ({ month, n: r.length, avg: avg(r) ?? 0, win: (r.filter((x) => x > 0).length / r.length) * 100 })),
  };
}

/**
 * 시장 지수(공통주 단순평균 일간 수익률을 이어 붙인 것) — 「같은 기간 시장 대비」를 재는 자.
 * dates[k] → 누적값. 그날 잰 종목이 없으면 전날 값을 잇는다.
 */
export function marketIndex(all: StockSeries[], dates: string[]): Map<string, number> {
  const pos0 = all.map((s) => idxAtOrBefore(s.d, dates[0]));
  const out = new Map<string, number>();
  let lvl = 100;
  out.set(dates[0], lvl);
  const cur = pos0.slice();
  for (let k = 1; k < dates.length; k++) {
    const d = dates[k];
    let sum = 0;
    let n = 0;
    for (let j = 0; j < all.length; j++) {
      const s = all[j];
      let i = cur[j];
      while (i + 1 < s.d.length && s.d[i + 1] <= d) i += 1;
      cur[j] = i;
      if (i <= 0 || s.d[i] !== d) continue;
      const a = s.c[i - 1];
      const b = s.c[i];
      if (a > 0 && b > 0) {
        const r = (b - a) / a;
        /* 권리락·병합으로 튄 하루는 지수를 망친다 — ±35% 를 넘는 칸은 뺀다 */
        if (Math.abs(r) <= 0.35) {
          sum += r;
          n += 1;
        }
      }
    }
    if (n > 0) lvl *= 1 + sum / n;
    out.set(d, lvl);
  }
  return out;
}

export interface BtVariant {
  key: "main" | "flip";
  label: string;
  summary: BtSummary;
  /** 아직 보유 중으로 끝난 거래 수 — 성적에는 안 넣는다(끝나지 않은 승부) */
  openCount: number;
  /** 최근 것부터 300건 */
  trades: BtTrade[];
}

export interface BtResult {
  from: string;
  to: string;
  signalDays: number;
  universe: number;
  variants: BtVariant[];
  notes: string[];
}

export interface BtInput {
  cfg: JRadarConfig;
  /** 공통주 전부(일봉 있는 것) — 시장 평균·테마 평균을 이걸로 잰다 */
  all: StockSeries[];
  /** 그날의 테마 구성 — 명부가 있으면 그날 것, 없으면 가장 가까운 것 */
  themesAt: (date: string) => ThemeDef[];
  flowsOf: (code: string) => Promise<FlowSeries | null>;
  fee: number;
  tax: number;
  /** 신호를 볼 거래일 수(최근부터) */
  days: number;
  onProgress?: (done: number, total: number) => void;
}

/**
 * **백테스트** — 「이 설정으로 과거에 A 후보를 다음 날 시가에 샀다면」.
 *
 * 장중 두 칸(체결강도·체결 무늬)은 과거 값이 없어 **빼고** 잰다. 화면에도 그렇게 적는다.
 * 대세 테마를 켠 것과 끈 것을 **같은 걸음에서** 나란히 잰다 — 벤티지가 고른 「관문」이
 * 성적에 무엇을 하는지가 바로 보이게.
 *
 * 한 종목은 한 번에 한 자리만 잡는다(팔기 전엔 다시 안 산다). 수급 원장은 종목마다 한 번만
 * 읽고 버린다 — 2,600개를 들고 있으면 10월처럼 서버 메모리가 터진다.
 */
export async function runBacktest(inp: BtInput): Promise<BtResult> {
  const { cfg, all } = inp;
  const notes: string[] = [];
  /* 날짜 축 — 최근 400거래일 안의 모든 날짜 */
  const set = new Set<string>();
  for (const s of all) for (let k = Math.max(0, s.d.length - 400); k < s.d.length; k++) set.add(s.d[k]);
  const dates = [...set].sort();
  if (dates.length < 80) return { from: "", to: "", signalDays: 0, universe: 0, variants: [], notes: ["일봉이 모자랍니다"] };
  /* 신호일 — 마지막 날은 다음 날 시가가 없어 뺀다 */
  const sig = dates.slice(Math.max(61, dates.length - 1 - inp.days), dates.length - 1);
  const sigSet = new Set(sig);

  /* ② 날마다 대세 테마 */
  const ptr = all.map(() => -1);
  const dayCtx = new Map<string, { mkt: number | null; codeThemes: Map<string, string[]> }>();
  for (const d of sig) {
    for (let j = 0; j < all.length; j++) {
      const s = all[j];
      let i = ptr[j];
      while (i + 1 < s.d.length && s.d[i + 1] <= d) i += 1;
      ptr[j] = i;
    }
    const idx = new Map(all.map((s, j) => [s, ptr[j]]));
    const td = themeDay(cfg, d, all, (s) => idx.get(s) ?? -1, inp.themesAt(d));
    dayCtx.set(d, { mkt: td.mkt, codeThemes: td.codeThemes });
  }
  const mIdx = marketIndex(all, dates);

  const variants: { key: "main" | "flip"; themeOn: boolean; trades: BtTrade[]; open: number; hits: number }[] = [
    { key: "main", themeOn: cfg.themeOn, trades: [], open: 0, hits: 0 },
    { key: "flip", themeOn: !cfg.themeOn, trades: [], open: 0, hits: 0 },
  ];
  /* 장중 칸은 과거 값이 없다 — 판정에서 빼 둔 설정으로 잰다 */
  const evalCfg: JRadarConfig = { ...cfg, strengthMin: null, tapeBuy: false };

  let done = 0;
  for (const s of all) {
    done += 1;
    if (done % 40 === 0) {
      inp.onProgress?.(done, all.length);
      await new Promise((r) => setImmediate(r));
    }
    if (s.c.length < 62) continue;
    let f: FlowSeries | null = null;
    try {
      f = await inp.flowsOf(s.code);
    } catch {
      f = null;
    }
    const busy = variants.map(() => -1);
    for (let i = 61; i < s.d.length - 1; i++) {
      const d = s.d[i];
      if (!sigSet.has(d)) continue;
      const ctx = dayCtx.get(d);
      if (!ctx) continue;
      const fi = flowIdx(f, d);
      const m = metricsAt(evalCfg, s, i, f, fi);
      if (!passesUniverse(evalCfg, m, i + 1)) continue;
      const themes = ctx.codeThemes.get(s.code) ?? [];
      let ev: StockEval | null = null;
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        if (v.themeOn && themes.length === 0) continue;
        ev ??= evalStock(evalCfg, s, i, f, fi, ctx.mkt, null, m);
        if (ev.tier !== "A") continue;
        v.hits += 1;
        if (i <= busy[vi]) continue;
        const entry = s.o[i + 1] || s.c[i + 1];
        if (!(entry > 0)) continue;
        const ex = simulateExit(evalCfg, s, f, i + 1, entry, true);
        busy[vi] = ex.exitIdx;
        if (ex.open) {
          v.open += 1;
          continue;
        }
        const a = mIdx.get(d);
        const b = mIdx.get(s.d[ex.exitIdx]);
        const ret = netRet(entry, ex.exitPrice, inp.fee, inp.tax);
        v.trades.push({
          code: s.code,
          name: s.name,
          signal: d,
          entryDate: s.d[i + 1],
          entry,
          exitDate: s.d[ex.exitIdx],
          exit: ex.exitPrice,
          ret,
          excess: a && b ? ret - (b / a - 1) * 100 : null,
          days: ex.days,
          reason: ex.reason,
          themes: themes.slice(0, 3),
        });
      }
    }
  }
  inp.onProgress?.(all.length, all.length);

  const label = (on: boolean) => (on ? "대세 테마 관문 켬" : "대세 테마 관문 끔");
  if (cfg.strengthMin !== null || cfg.tapeBuy) notes.push("체결강도·체결 무늬는 과거 값이 없어 빼고 쟀습니다 — 실전에선 이 두 칸이 더 거릅니다.");
  notes.push("신호 난 날 종가로 판정하고 다음 날 시가에 샀다고 칩니다. 손절·익절은 장중 가격, 나머지는 종가로 팝니다. 같은 날 손절가와 익절가를 다 건드리면 손절로 칩니다.");
  notes.push("수수료 0.015%×2 · 거래세 0.18% 를 뺀 값입니다. 시장 대비는 공통주 단순평균과 견줍니다.");
  return {
    from: sig[0],
    to: sig[sig.length - 1],
    signalDays: sig.length,
    universe: all.length,
    variants: variants.map((v) => ({
      key: v.key,
      label: label(v.themeOn),
      summary: summarizeTrades(v.trades, sig.length, v.hits),
      openCount: v.open,
      trades: [...v.trades].sort((a, b) => b.entryDate.localeCompare(a.entryDate)).slice(0, 300),
    })),
    notes,
  };
}
