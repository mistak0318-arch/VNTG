import type { BusinessDay, UTCTimestamp } from "lightweight-charts";
import { api, pickList, type RawRecord } from "../api";
import type { Candle } from "./CandleChart";

/**
 * 봉 응답을 차트용 배열로 바꾸는 자리.
 *
 * ChartPanel 안에 있던 것을 따로 뺐다. 차트 위 판독 줄(`ChartInsights`)도 일봉을 파싱해야 하는데,
 * 그게 ChartPanel 에서 가져오면 **서로를 부르는 고리**가 된다(ChartPanel 은 판독 줄을 그린다).
 * 파싱을 양쪽 밖에 두면 고리가 없어진다.
 */

export type Period =
  | "t1" | "t3" | "t5" | "t10" | "t30"
  | "m1" | "m3" | "m5" | "m10" | "m15" | "m30" | "m60"
  | "day" | "week" | "month" | "year";

const TICK_KEYS = ["stk_tic_chart_qry"];

const MINUTE_KEYS = ["stk_min_pole_chart_qry"];

export const PERIOD_CONFIG: Record<
  Period,
  { label: string; fetch: (code: string) => Promise<RawRecord>; listKeys: string[]; intraday?: boolean; tick?: boolean }
> = {
  t1: { label: "1틱", fetch: (c) => api.tickChart(c, "1"), listKeys: TICK_KEYS, intraday: true, tick: true },
  t3: { label: "3틱", fetch: (c) => api.tickChart(c, "3"), listKeys: TICK_KEYS, intraday: true, tick: true },
  t5: { label: "5틱", fetch: (c) => api.tickChart(c, "5"), listKeys: TICK_KEYS, intraday: true, tick: true },
  t10: { label: "10틱", fetch: (c) => api.tickChart(c, "10"), listKeys: TICK_KEYS, intraday: true, tick: true },
  t30: { label: "30틱", fetch: (c) => api.tickChart(c, "30"), listKeys: TICK_KEYS, intraday: true, tick: true },
  m1: { label: "1분", fetch: (c) => api.minuteChart(c, "1"), listKeys: MINUTE_KEYS, intraday: true },
  m3: { label: "3분", fetch: (c) => api.minuteChart(c, "3"), listKeys: MINUTE_KEYS, intraday: true },
  m5: { label: "5분", fetch: (c) => api.minuteChart(c, "5"), listKeys: MINUTE_KEYS, intraday: true },
  m10: { label: "10분", fetch: (c) => api.minuteChart(c, "10"), listKeys: MINUTE_KEYS, intraday: true },
  m15: { label: "15분", fetch: (c) => api.minuteChart(c, "15"), listKeys: MINUTE_KEYS, intraday: true },
  m30: { label: "30분", fetch: (c) => api.minuteChart(c, "30"), listKeys: MINUTE_KEYS, intraday: true },
  m60: { label: "60분", fetch: (c) => api.minuteChart(c, "60"), listKeys: MINUTE_KEYS, intraday: true },
  day: { label: "일봉", fetch: (code) => api.dailyChart(code), listKeys: ["stk_dt_pole_chart_qry"] },
  week: { label: "주봉", fetch: (code) => api.weeklyChart(code), listKeys: ["stk_stk_pole_chart_qry"] },
  month: { label: "월봉", fetch: (code) => api.monthlyChart(code), listKeys: ["stk_mth_pole_chart_qry"] },
  year: { label: "년봉", fetch: (code) => api.yearlyChart(code), listKeys: ["stk_yr_pole_chart_qry"] },
};

function parseDt(dt: string): BusinessDay | null {
  if (/^\d{4}$/.test(dt)) return { year: Number(dt), month: 1, day: 1 };
  if (!/^\d{8}$/.test(dt)) return null;
  return { year: Number(dt.slice(0, 4)), month: Number(dt.slice(4, 6)), day: Number(dt.slice(6, 8)) };
}

/**
 * 분봉 체결시간(YYYYMMDDHHmmss, 한국시간)을 차트용 타임스탬프로.
 * lightweight-charts는 UTC 기준으로 눈금을 그리므로, 한국시간 값을 그대로
 * UTC로 만들어 넘겨야 화면에 09:00처럼 한국시간이 표시된다.
 */
function parseMinuteTime(cntrTm: string): UTCTimestamp | null {
  if (!/^\d{12,14}$/.test(cntrTm)) return null;
  const y = Number(cntrTm.slice(0, 4));
  const mo = Number(cntrTm.slice(4, 6));
  const d = Number(cntrTm.slice(6, 8));
  const h = Number(cntrTm.slice(8, 10));
  const mi = Number(cntrTm.slice(10, 12));
  return (Date.UTC(y, mo - 1, d, h, mi) / 1000) as UTCTimestamp;
}

/** 응답 원본에서 차트에 그릴 캔들 배열을 만든다 */
export function toCandles(chart: RawRecord | null, period: Period): Candle[] {
  const cfg = PERIOD_CONFIG[period];
  const isIntraday = cfg.intraday === true;
  /*
   * 주기를 막 바꾼 순간에는 **앞 주기의 응답**이 한 번 더 들어온다. 틱 응답을 분봉으로 읽으면 같은 시각이
   * 수백 개라 차트가 「시각 순서」 오류로 화면째 죽는다(2026-12-23 실측) — 제 응답이 아니면 비운다.
   */
  if (chart && !cfg.listKeys.some((k) => k in chart)) return [];

  const out: Candle[] = [];
  for (const c of pickList(chart ?? undefined, cfg.listKeys)) {
    // 분봉은 cntr_tm(체결시간), 일/주/월봉은 dt(일자)를 쓴다
    const time = isIntraday ? parseMinuteTime(String(c.cntr_tm ?? "")) : parseDt(String(c.dt ?? ""));
    if (!time) continue;
    /*
     * ⚠️ **부호를 떼야 한다.**
     *
     * 키움은 값에 방향을 부호로 실어 준다 — 하락한 봉은 `-1396000` 처럼 온다.
     * 그대로 쓰면 **가격이 음수인 봉**이 생겨서 차트가 0 아래로 뻗고, 눈금이
     * -3,000,000 까지 벌어져 캔들이 납작한 선으로 뭉갠다. 「분봉이 이상하다」의 정체가 이것이다.
     *
     * 일봉 쪽은 이미 절댓값을 쓰고 있었는데 분봉만 빠져 있었다. 거래소를 NXT·통합으로
     * 바꾸면 더 심해 보이는 이유도 같다 — 하락 봉이 섞이는 만큼 아래로 벌어진다.
     */
    const candle: Candle = {
      time,
      open: Math.abs(Number(c.open_pric)),
      high: Math.abs(Number(c.high_pric)),
      low: Math.abs(Number(c.low_pric)),
      close: Math.abs(Number(c.cur_prc)),
      volume: Math.abs(Number(c.trde_qty)),
      /* 거래대금(백만원) — 일·주·월봉만 준다. 분봉은 없어 undefined (2026-09-09) */
      value: Number.isFinite(Number(c.trde_prica)) && c.trde_prica !== undefined ? Math.abs(Number(c.trde_prica)) : undefined,
    };
    /*
     * 년봉의 거래대금만 **원** 단위다(2026-12-23 실측: 2025년 341조 ÷ 46.7억주 = 73,272원, 그해 값폭 안).
     * 오래된 해는 액면분할이 거래량에만 반영돼 안 맞으므로, 평균단가가 그해 고저 안일 때만 쓴다.
     */
    if (period === "year" && candle.value !== undefined) {
      const avg = candle.value / (candle.volume || 1);
      candle.value = avg >= candle.low && avg <= candle.high ? candle.value / 1e6 : undefined;
    }
    if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) continue;
    out.push(candle);
  }
  // API는 최신순으로 내려오므로 시간순(오름차순)으로 뒤집기
  out.reverse();
  /*
   * **틱은 1초에 여러 봉**인데 차트는 시각이 꼭 커져야 그린다. 초까지 살리고, 같은 초 안에서는
   * 천분의 일씩 뒤로 민다 — 1초씩 밀면 체결이 몰린 종목에서 시각이 몇 분씩 어긋난다.
   */
  if (cfg.tick) {
    const secs = pickList(chart ?? undefined, cfg.listKeys)
      .filter((c) => parseMinuteTime(String(c.cntr_tm ?? "")))
      .map((c) => Number(String(c.cntr_tm).slice(12, 14)) || 0)
      .reverse();
    let prev = 0;
    out.forEach((c, i) => {
      const t = (c.time as number) + (secs.length === out.length ? secs[i] : 0) + 0.001;
      prev = t > prev ? t : prev + 0.001;
      c.time = (Math.round(prev * 1000) / 1000) as UTCTimestamp;
      /* 1틱봉은 체결 하나라 시=고=저=종 — 점으로 찍혀 안 보인다. 직전 체결가에서 이어 그려 오르내림이 보이게 한다 */
      if (period === "t1" && i > 0) {
        c.open = out[i - 1].close;
        c.high = Math.max(c.high, c.open);
        c.low = Math.min(c.low, c.open);
      }
    });
  }
  /*
   * **아직 안 열린 오늘은 봉이 아니다** (2026-09-11 — 벤티지: "차트에 NXT 시세가 안 나오네요").
   *
   * 키움은 장이 열리기 전에도 오늘 자리를 채워서 준다 — 시=고=저=종이 전부 **어제 종가**이고
   * 거래량만 0 이다. 실측 09-11 08:07 SK하이닉스 KRX: `20260911 · 1,853,000 × 4 · 거래량 0`.
   * 그대로 그리면 값이 안 움직이는 납작한 봉이 오늘 자리에 붙고, 말풍선은 「종가 1,853,000 ·
   * 거래량 0 (-100%)」이라고 **어제 값을 오늘 것처럼** 말한다.
   *
   * 거래가 한 건이라도 있으면 거래량이 0 이 아니므로, 맨 뒤 한 개만 이 모양일 때 덜어낸다.
   * (거래정지 종목도 같은 모양인데, 그 경우에도 「오늘 거래 없음」이 맞다.)
   */
  const last = out[out.length - 1];
  if (last && last.volume === 0 && last.open === last.high && last.high === last.low && last.low === last.close) {
    out.pop();
  }
  /* 같은 시각이 겹치면 뒤엣것만 — 차트는 시각이 꼭 커져야 그린다 */
  const keyOf = (t: Candle["time"]) => (typeof t === "object" ? t.year * 10000 + t.month * 100 + t.day : Number(t));
  return out.filter((c, i) => i === out.length - 1 || keyOf(out[i + 1].time) > keyOf(c.time));
}

/**
 * 분봉을 **최근 며칠치**로 자른다.
 *
 * ## 왜 필요한가
 *
 * 키움 분봉은 며칠치를 한꺼번에 준다. 그걸 통째로 그리면 **하루가 손톱만 해져서
 * 분봉의 흐름이 안 보인다** — 분봉을 켜는 이유가 오늘 어떻게 흘렀나를 보는 것인데
 * 정작 그게 안 보이면 켠 뜻이 없다. 일봉·주봉은 원래 길게 보는 것이라 그대로 둔다.
 *
 * 「최근 N개 봉」이 아니라 **「최근 N일」**로 자른다. 3분봉과 60분봉은 하루에 담기는
 * 봉 개수가 스무 배 차이 나서, 개수로 자르면 60분봉은 며칠치가 남고 3분봉은 반나절만 남는다.
 *
 * 날짜는 타임스탬프를 그대로 나눠 센다 — 분봉 시각을 만들 때 **한국시간을 UTC 인 척**
 * 넣어 두었으므로(`parseMinuteTime`) 86400 으로 나누면 그게 곧 한국 날짜다.
 */
export function lastDays(candles: Candle[], days: number): Candle[] {
  if (days <= 0 || candles.length === 0) return candles;
  /*
   * ⚠️ **시각의 모양이 봉마다 다르다.**
   *
   * 분봉은 초 단위 숫자(`UTCTimestamp`)지만 **일·주·월봉은 `{year, month, day}` 객체**다.
   * 객체를 `Number()` 로 나눴더니 전부 `NaN` 이 되어 **캔들이 통째로 사라졌다** —
   * 일봉이 백스무 개를 넘는 순간 차트가 빈 채로 떴다.
   *
   * 둘 다 「같은 날이면 같은 값」만 나오면 되므로 모양에 맞춰 센다.
   */
  const dayOf = (t: Candle["time"]): number => {
    if (typeof t === "number") return Math.floor(t / 86400);
    if (typeof t === "object" && t && "year" in t) {
      return t.year * 10000 + t.month * 100 + t.day;
    }
    return Number(t);
  };
  const keys: number[] = [];
  for (let i = candles.length - 1; i >= 0; i--) {
    const k = dayOf(candles[i].time);
    if (keys[keys.length - 1] !== k) keys.push(k);
    if (keys.length >= days) {
      // 이 날짜부터 끝까지가 우리가 볼 구간이다
      const from = keys[keys.length - 1];
      return candles.filter((c) => dayOf(c.time) >= from);
    }
  }
  return candles;
}
