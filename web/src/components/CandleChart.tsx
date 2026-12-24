import {
  createChart,
  ColorType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  TrackingModeExitMode,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { setPref } from "../prefs";
import { chartColors, useAppearance } from "../useAppearance";
import { useChartPrefs } from "../useChartPrefs";
import type { OwnershipSeries } from "../api";
import { getTickStrength, peekTickStrength } from "../tickStrength";

export interface Candle {
  /** 일/주/월봉은 BusinessDay, 분봉은 UTCTimestamp(초) */
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** 거래대금(백만원) — 있으면 말풍선에 억 단위로 (벤티지 2026-09-09 "거래량 밑에 거래대금 정보도") */
  value?: number;
}

/*
 * 이동평균은 이제 **설정에서 정한다**(설정 > 화면 > 차트). 무엇을 볼지는 사람마다 달라
 * 13일선을 쓰는 사람도 있고 볼린저만 보는 사람도 있다 — 코드에 박아 두면 그때마다 나를 불러야 한다.
 * 기본값과 색은 `useChartPrefs` 에 있고 키움 HTS 와 같은 색으로 맞춰 뒀다.
 */

/*
 * 차트 자물쇠 (2026-08-25, PDF #4) — **스크롤하다 차트가 움직이는 것**을 잠근다.
 *
 * 페이지를 내리려고 휠을 굴렸는데 커서가 차트 위에 있으면 차트가 확대된다 —
 * 매번 당한다. 잠그면 이동·확대가 전부 죽고, **십자선·클릭 정보(툴팁)는 그대로**다.
 * 전역으로 기억한다 — 차트마다 따로 잠그게 하면 화면 옮길 때마다 또 잠가야 한다.
 */
const LOCK_KEY = "vntg.chart.lock";

/**
 * 잠금이 **어디까지 미치나** (2026-09-08).
 *
 * 벤티지: "차트카드 3개 띄워놓고 하나에서 자물쇠 거니깐 나머지도 똑같이 그러네."
 * 8/26 에는 반대 요구였다 — "보드 차트가 자꾸 드래그된다" → 한 번 잠그면 모든 창의
 * 모든 차트에. 둘 다 맞다. 화면 옮길 때마다 또 잠그기 싫은 것과, 보드에 셋을 띄워 놓고
 * 하나만 잠그고 싶은 것은 **자리가 다르다.**
 *
 * 그래서 `lockScope` 가 있으면(보드 카드 — 인스턴스 id) 그 차트만의 자물쇠고, 없으면
 * (종목상세·미니창 등) 예전처럼 전역이다. 보드 카드는 처음엔 전역값을 물려받아 시작한다 —
 * 전역이 잠겨 있는데 새 카드가 풀려서 뜨면 8/26 의 그 문제로 돌아간다.
 */
function lockKeyOf(scope?: string): string {
  return scope ? `${LOCK_KEY}:${scope}` : LOCK_KEY;
}

function lockedPref(scope?: string): boolean {
  try {
    if (scope) {
      const own = localStorage.getItem(lockKeyOf(scope));
      if (own !== null) return own === "1";
    }
    return localStorage.getItem(LOCK_KEY) === "1";
  } catch {
    return false;
  }
}

function scrollOptions(locked: boolean) {
  if (locked) {
    return {
      handleScroll: {
        vertTouchDrag: false,
        horzTouchDrag: false,
        pressedMouseMove: false,
        mouseWheel: false,
      },
      handleScale: {
        pinch: false,
        mouseWheel: false,
        axisDoubleClickReset: false,
        axisPressedMouseMove: { time: false, price: false },
      },
    };
  }
  return {
    /*
     * 세로로 움직여서 얻는 건 없다 — 가격 범위는 autoScale 이 알아서 맞춘다.
     * 남기는 건 **가로 이동**과 **확대·축소**뿐이다.
     */
    handleScroll: {
      vertTouchDrag: false, // 손가락 세로 드래그 (이게 오동작의 원인)
      horzTouchDrag: true, // 가로로 넘기기는 남긴다
      pressedMouseMove: true, // 마우스로 끌기 — 가로만 먹는다
      mouseWheel: true,
    },
    handleScale: {
      /*
       * 두 손가락 확대·축소는 **우리가 직접** 한다 (2026-12-04 — 벤티지: "축소 확대할때가 속도가 좀
       * 답답한데"). 라이브러리 것은 손가락 벌린 만큼만(1:1) 줄고 늘어서 한 화면을 석 달 → 1년으로 바꾸려면
       * 서너 번 오므려야 했다. 아래 `PINCH_GAIN` 제곱으로 키운다. 잠그면 우리 것도 쉰다.
       */
      pinch: false,
      mouseWheel: true,
      axisDoubleClickReset: true, // 축을 두 번 누르면 처음 배율로
      // 가격축을 끌어 세로로 늘이는 것도 막는다. 시간축 배율은 남긴다
      axisPressedMouseMove: { time: true, price: false },
    },
  };
}

/*
 * 선 그리기 (2026-08-27 사용자 요청 — "트레이딩뷰처럼 줄 좀 그어서").
 *
 * 도구는 둘이다: **수평선**(한 번 클릭 — 지지·저항 가격)과 **추세선**(두 번 클릭).
 * 수평선은 lightweight-charts 의 priceLine 으로, 추세선은 차트 위에 얹은 캔버스에
 * 좌표 변환(timeToCoordinate·priceToCoordinate)으로 직접 긋는다 — 라이브러리에
 * 그리기 도구가 없어서 이 방법뿐이다.
 *
 * ## 저장은 종목 단위, 전역이다
 *
 * `vntg.chart.draw.<종목코드>` — setPref 라 서버에 올라간다. 같은 종목을 보드에서
 * 열든 폰에서 열든 **그어 둔 선이 따라온다**("저장해둬서 다른데서 열어도").
 * 추세선의 시간은 봉의 time 그대로 저장한다 — 일봉에 그은 선은 분봉에서는
 * 좌표가 안 잡혀 자연히 안 보인다(다른 축이니 맞는 동작이다).
 */
type DrawTool = "none" | "hline" | "trend" | "measure";
type DrawItem =
  | { k: "h"; p: number }
  | { k: "t"; a: { t: Time; p: number }; b: { t: Time; p: number } };

const drawKeyOf = (code: string) => `vntg.chart.draw.${code}`;

function loadDraw(code?: string): DrawItem[] {
  if (!code) return [];
  try {
    const j = JSON.parse(localStorage.getItem(drawKeyOf(code)) ?? "[]") as unknown;
    return Array.isArray(j) ? (j as DrawItem[]) : [];
  } catch {
    return [];
  }
}

/** 그린 선 색 — 캔버스는 CSS 변수를 못 읽어 리터럴로. 엑셀 모드는 회색 */
function drawColor(theme: string): string {
  return theme === "excel" ? "#5a5a5a" : theme === "note" ? "#6b665b" : theme === "reading" ? "#8a6f2e" : "#f5c542";
}

function sma(candles: Candle[], period: number): { time: Time; value: number }[] {
  const closes = candles.map((c) => c.close);
  const out: { time: Time; value: number }[] = [];
  for (let i = period - 1; i < candles.length; i++) {
    const slice = closes.slice(i - period + 1, i + 1);
    const avg = slice.reduce((a, b) => a + b, 0) / period;
    out.push({ time: candles[i].time, value: avg });
  }
  return out;
}

/**
 * 볼린저 밴드 — 이동평균 ± 표준편차×배수.
 *
 * 가운데 선은 이동평균과 같으므로 **그리지 않는다.** 이평선을 이미 켜 두는 사람이 많아
 * 겹쳐 그리면 차트만 지저분해진다. 위·아래 띠만 그린다.
 */
function bollinger(
  rows: Candle[],
  period: number,
  mult: number,
): { upper: { time: Time; value: number }[]; lower: { time: Time; value: number }[] } {
  const upper: { time: Time; value: number }[] = [];
  const lower: { time: Time; value: number }[] = [];
  if (period < 2) return { upper, lower };
  for (let i = period - 1; i < rows.length; i++) {
    let sum = 0;
    for (let k = i - period + 1; k <= i; k++) sum += rows[k].close;
    const mean = sum / period;
    let sq = 0;
    for (let k = i - period + 1; k <= i; k++) sq += (rows[k].close - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    upper.push({ time: rows[i].time, value: mean + sd * mult });
    lower.push({ time: rows[i].time, value: mean - sd * mult });
  }
  return { upper, lower };
}

/**
 * **RSI** (2026-10-07 — 벤티지: "차트에 rsi 옵션 키고 끄게 할 수 있어?").
 *
 * 와일더 방식이다 — 첫 구간만 단순평균으로 띄우고 그 뒤로는 `((n-1)×직전 + 오늘)/n` 로
 * 굴린다. HTS·증권사가 쓰는 것이 이쪽이라, 단순이동평균으로 내면 **같은 종목에서 값이
 * 몇 포인트씩 어긋난다.** 두 화면을 나란히 보는 사람에게는 그게 고장으로 보인다.
 *
 * 변화가 없는 날(상승·하락 둘 다 0)은 `loss` 가 0 이 되어 나눗셈이 깨지므로 100 으로 둔다.
 */
function rsi(rows: Candle[], period: number): { time: Time; value: number }[] {
  const out: { time: Time; value: number }[] = [];
  if (period < 2 || rows.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = rows[i].close - rows[i - 1].close;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const push = (i: number) => {
    const v = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    out.push({ time: rows[i].time, value: Math.round(v * 100) / 100 });
  };
  push(period);
  for (let i = period + 1; i < rows.length; i++) {
    const d = rows[i].close - rows[i - 1].close;
    gain = (gain * (period - 1) + (d > 0 ? d : 0)) / period;
    loss = (loss * (period - 1) + (d < 0 ? -d : 0)) / period;
    push(i);
  }
  return out;
}

/** 값 줄의 단순이동평균 — RSI 시그널선처럼 **이미 만든 선을 다시 평균 낼 때** 쓴다 */
function smaOf(rows: { time: Time; value: number }[], period: number): { time: Time; value: number }[] {
  const out: { time: Time; value: number }[] = [];
  if (period < 2) return rows;
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    sum += rows[i].value;
    if (i >= period) sum -= rows[i - period].value;
    if (i >= period - 1) out.push({ time: rows[i].time, value: sum / period });
  }
  return out;
}

/** 캔들 배열에서 기간 최고/최저를 낸다 (HTS의 최고/최저 표시용) */
function extremes(candles: Candle[]) {
  let hi = candles[0];
  let lo = candles[0];
  for (const c of candles) {
    if (c.high > hi.high) hi = c;
    if (c.low < lo.low) lo = c;
  }
  return { hi, lo };
}

/** 마커 정렬용 — Time을 비교 가능한 숫자로 (BusinessDay는 YYYYMMDD) */
/**
 * 범례의 고·저 **값** 표기 (2026-09-23 — 벤티지: "고가 저가 현재가 시가 이런걸 표현해야지").
 *
 * 퍼센트만 적어 두고 실제 값은 툴팁에 숨겨 뒀었다 — **폰에는 마우스를 올릴 방법이 없다.**
 * 차트 축 꼬리표와 같은 규칙으로 적는다: 1,000 이상은 반올림해 천단위, 그 밑은 소수 두 자리까지.
 * 국내(1,935,000)와 해외(196.48)가 한 함수로 다 읽힌다.
 */
function gapPx(v: number): string {
  return v >= 1000
    ? Math.round(v).toLocaleString("ko-KR")
    : v.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
}

function timeValue(time: Time): number {
  if (typeof time === "object" && "year" in time) {
    return time.year * 10000 + time.month * 100 + time.day;
  }
  return typeof time === "number" ? time : 0;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];


/**
 * 툴팁 머리글 — 일봉은 `2026/06/11(목)`, 분봉은 `06/11 13:45`.
 * 요일까지 넣는 이유는 월요일 갭이나 금요일 마감 같은 패턴이 눈에 들어오기 때문이다.
 */
function tooltipDate(time: Time, intraday: boolean): string {
  if (typeof time === "object" && "year" in time) {
    const d = new Date(Date.UTC(time.year, time.month - 1, time.day));
    return `${time.year}/${String(time.month).padStart(2, "0")}/${String(time.day).padStart(2, "0")}(${WEEKDAY[d.getUTCDay()]})`;
  }
  if (typeof time === "number") {
    const d = new Date(time * 1000);
    const md = `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
    if (!intraday) return md;
    /* 틱봉은 초까지 — 분봉 시각은 늘 60 으로 나눠떨어진다 (2026-12-23) */
    const ss = time % 60 !== 0 ? `:${String(d.getUTCSeconds()).padStart(2, "0")}` : "";
    return `${md} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}${ss}`;
  }
  return String(time);
}

/** BusinessDay 또는 UTCTimestamp를 "05/06" 형태로 */
function labelDate(time: Time): string {
  if (typeof time === "object" && "month" in time) {
    return `${String(time.month).padStart(2, "0")}/${String(time.day).padStart(2, "0")}`;
  }
  if (typeof time === "number") {
    const d = new Date(time * 1000);
    return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  return String(time);
}

/**
 * 캔들 차트.
 *
 * **차트 생성과 데이터 갱신을 분리했다.** 장중에 몇 초마다 시세를 새로 받는데,
 * 그때마다 차트를 통째로 다시 만들면 사용자가 확대해 둔 구간과 스크롤 위치가
 * 매번 초기화된다 — 보고 있던 자리가 사라지므로 갱신이 방해가 된다.
 * 그래서 차트는 한 번만 만들고, 새 데이터는 series 에 setData 로 갈아끼운다.
 */
export interface TradeMark {
  /** ISO */
  at: string;
  side: "buy" | "sell";
  price: number;
  qty: number;
}

/**
 * 체결을 **봉에 붙인다** (2026-09-10 — 「복기」). 일·주·월봉은 그 날이 든 봉(주봉이면 그 주의 봉),
 * 분봉은 그 시각이 든 봉. 같은 봉에 같은 방향이 여럿이면 수량을 합쳐 하나로.
 * 분봉의 time 은 KST 시·분을 UTC 처럼 넣은 초(chartCandles.parseMinuteTime)라 같은 방식으로 맞춘다.
 */
/** 복기 표식 색 — 봉의 빨강·파랑과 겹치지 않게 (B 주황 · S 청록) */
export const TRADE_COLOR = { buy: "#ff9f1c", sell: "#22d3ee" };

export interface TradeAtBar {
  buy: number;
  sell: number;
  buyAmt: number;
  sellAmt: number;
  buyN: number;
  sellN: number;
}

function tradeMarkers(
  candles: Candle[],
  trades: TradeMark[],
  intraday: boolean,
  c: { up: string; down: string },
): { markers: SeriesMarker<Time>[]; byTime: Map<number, TradeAtBar> } {
  const byTime = new Map<number, TradeAtBar>();
  if (candles.length === 0 || trades.length === 0) return { markers: [], byTime };
  const keyOf = (t: Time): number =>
    typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) / 1000 : Date.UTC(t.year, t.month - 1, t.day) / 1000;
  const keys = candles.map((k) => keyOf(k.time));
  /* 틱봉이면 체결 시각도 초까지 견준다 */
  const tick = intraday && keys[0] % 60 !== 0;
  const bucket = new Map<number, { time: Time; buy: number; sell: number; buyAmt: number; sellAmt: number; buyN: number; sellN: number }>();
  for (const tr of trades) {
    const d = new Date(new Date(tr.at).getTime() + 9 * 3600_000); // KST
    const sec = intraday
      ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), tick ? d.getUTCSeconds() + 1 : 0) / 1000
      : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
    /* 그 시각이 든 봉 = time ≤ sec 인 마지막 봉. 첫 봉보다 앞이면 그린 구간 밖 */
    let idx = -1;
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i] <= sec) idx = i;
      else break;
    }
    if (idx < 0) continue;
    /* 봉 하나가 며칠(주·월봉)이거나 몇 분(분봉)인데 다음 봉 전이면 그 봉 */
    const b = bucket.get(idx) ?? { time: candles[idx].time, buy: 0, sell: 0, buyAmt: 0, sellAmt: 0, buyN: 0, sellN: 0 };
    if (tr.side === "buy") {
      b.buy += tr.qty;
      b.buyAmt += tr.qty * tr.price;
      b.buyN += 1;
    } else {
      b.sell += tr.qty;
      b.sellAmt += tr.qty * tr.price;
      b.sellN += 1;
    }
    bucket.set(idx, b);
  }
  /*
   * 키움처럼 **B / S 동그라미**만 (2026-09-10 저녁 — 벤티지: "이렇게 되서 잘 식별이 안 되는데 … 키움은 B S
   * 아이콘으로 하더라"). 글자를 봉 옆에 쓰면 겹쳐서 못 읽는다. 수량·평균가는 그 봉의 말풍선에 넣는다(byTime).
   */
  /*
   * → 같은 날 밤 다시: "뾰족한 아이콘으로 얇게, 양봉 음봉 색깔보다는 다르게, B S 옆에 얼마에 샀고 팔았는지".
   * 얇은 화살표 + 봉 색과 다른 색(B 주황 · S 청록) + 「B 2,461」 평균가만. 건수·수량은 말풍선에.
   */
  void c;
  const out: SeriesMarker<Time>[] = [];
  const avg = (amt: number, q: number) => (q > 0 ? Math.round(amt / q).toLocaleString("ko-KR") : "");
  for (const b of bucket.values()) {
    byTime.set(keyOf(b.time), { buy: b.buy, sell: b.sell, buyAmt: b.buyAmt, sellAmt: b.sellAmt, buyN: b.buyN, sellN: b.sellN });
    if (b.buy > 0) out.push({ time: b.time, position: "belowBar", color: TRADE_COLOR.buy, shape: "arrowUp", text: `B ${avg(b.buyAmt, b.buy)}`, size: 0.8 });
    if (b.sell > 0) out.push({ time: b.time, position: "aboveBar", color: TRADE_COLOR.sell, shape: "arrowDown", text: `S ${avg(b.sellAmt, b.sell)}`, size: 0.8 });
  }
  return { markers: out, byTime };
}
/** 말풍선이 쓰는 키 — tradeMarkers 의 keyOf 와 같은 셈 */
function tradeKey(t: Time): number {
  return typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) / 1000 : Date.UTC(t.year, t.month - 1, t.day) / 1000;
}

/**
 * 아래 칸 높이 — **차트 높이에 비례**하되 바닥과 천장을 둔다 (2026-10-12).
 *
 * 처음엔 84·64px 로 못 박았다. 벤티지: "줄이 안 맞네 RSI" — RSI 는 0~100 을 늘 통째로
 * 보여 주는 지표라 64px 에 넣으면 **눈금 넷(100·70·41·30)이 서로 겹친다.** 거래량은
 * 자동 범위라 좁아도 읽히지만 RSI 는 그렇지 않다. 같은 높이를 줄 값이 아니었다.
 *
 * 비례로 두는 까닭은 이 부품이 **보드의 작은 카드부터 전체화면까지** 쓰이기 때문이다.
 * 고정값은 한쪽에 맞추면 다른 쪽이 깨진다 — 작은 카드에서는 봉이 사라지고 큰 화면에서는
 * 지표가 실처럼 눌린다. 바닥(72·88)은 눈금이 안 겹치는 선이고, 천장은 지표가 봉보다
 * 커지지 않게 막는 선이다.
 */
/**
 * **사이 줄을 끌어 칸 크기를 바꾼다** (2026-10-12 — 벤티지: "각 사이사이 있잖아.
 * 그 선을 마우스로 드래그해서 크기 좀 조정할 수 있게 해줄 수 있어?").
 *
 * 비례 기본값은 내가 짐작한 값이다. 어느 지표를 크게 볼지는 **그날 무엇을 보느냐**에 달렸고
 * 코드가 정해 줄 수 있는 값이 아니다 — 칸 너비를 사람이 정하게 한 것과 같은 까닭이다.
 *
 * 기기마다 다르므로 **로컬에 둔다.** 글자 크기·테마와 같은 층이다 — 폰에서 넓게 둔 RSI 가
 * 모니터에서도 그래야 할 까닭이 없다. (칸 너비는 「무엇을 넓게 보나」라 서버였다.)
 */
/*
 * ⚠️ **px 가 아니라 비율로 저장한다** (2026-10-12 — 벤티지: "오늘 고친 거 때문에 지수
 * 이런 게 표시가 이상해졌네").
 *
 * 처음엔 끈 높이를 px 로 적었다. 그런데 이 값은 **기기 하나에 한 벌**이고, 이 부품은
 * 크기가 제각각인 자리에 쓰인다 — 전체화면에서 거래량을 190px 로 넓혀 두면 그 숫자가
 * 지수 상세 시트의 작은 차트에도 그대로 가서, 작은 그릇에 큰 칸이 들어앉는다.
 * 사람이 뜻한 것은 「190px」이 아니라 **「이만큼의 비중」**이었다.
 *
 * 열쇠 이름을 바꿔 옛 px 값은 그냥 버린다 — 고쳐 읽느니 기본값에서 다시 시작하는 쪽이
 * 낫다. 한 번 더 끌면 그만이다.
 */
const PANE_KEY = "vntg.chartPaneRatio";
type PaneKey = "vol" | "rsi" | "own";

/**
 * **지분·공매도 칸의 선 넷** (2026-12-03 — 벤티지: "외국인 지분율이랑 기관 지분율 … 하단에" ·
 * "공매도랑 대차도 … 내가 켜고 끌 수 있게").
 *
 * 단위가 다 달라서 **선마다 제 눈금**(겹쳐 그리는 숨은 축)이다 — 한 축에 넣으면 지분율 16% 와
 * 공매도 3% 가 한 자로 재여 하나가 바닥에 깔린다. 그래서 **모양(방향·꺾임)을 보는 칸**이고,
 * 값은 왼쪽 위 칩에 적는다. 실제 % 축은 외국인 지분율 하나만 오른쪽에 둔다(공식 값이라).
 *
 * ⚠️ **기관은 지분율이 아니다.** 거래소가 매일 집계하는 건 외국인 보유뿐이다(한도 관리 때문).
 * 기관은 일별 순매수(금액)를 그날 종가로 주식 수로 바꿔 **누적**하고 상장주식수로 나눈다 —
 * 「원장 첫날보다 기관이 몇 %p 더 들고 있나」의 추정이다. 이름도 그렇게 적는다.
 */
type OwnKey = "fgn" | "org" | "short" | "loan";
/*
 * 색·이름 (2026-12-03 2차 — 벤티지 폰 화면: "너무 겹쳐 보이고 선이 두꺼워 … 선 색깔도 비슷한 게 있어서").
 *
 * 처음 색은 대차(청록)가 외국인(초록)과, 공매도(주황)가 오름 빨강과 붙어 있었다. 색상환에서
 * **서로 멀리** 둔다 — 초록 · 보라 · 노랑 · 파랑. 칩 이름도 폰에서 한 줄에 들게 짧게(`short`),
 * 긴 이름은 누르기 전 설명(title)에 둔다.
 */
const OWN_LINES: { key: OwnKey; pref: "ownFgn" | "ownOrg" | "ownShort" | "ownLoan"; label: string; short: string; color: string; hint: string }[] = [
  { key: "fgn", pref: "ownFgn", label: "외국인 지분율", short: "외인", color: "#35c46a", hint: "거래소 공식 값(%) — 오른쪽 축" },
  { key: "org", pref: "ownOrg", label: "기관 누적 순매수", short: "기관", color: "#c084fc", hint: "기관계 순매수를 종가로 주식 수로 바꿔 누적 ÷ 상장주식수(%p). 원장 첫날이 0 — 기관 지분율은 공식 일별 값이 없어 이걸로 그린다" },
  { key: "short", pref: "ownShort", label: "공매도 비중 (5일 평균)", short: "공매도", color: "#f5c542", hint: "거래대금 중 공매도 비중(%)의 5일 평균 — 하루 값은 날마다 크게 튀어 흐름이 안 보인다" },
  { key: "loan", pref: "ownLoan", label: "대차잔고", short: "대차", color: "#60a5fa", hint: "대차잔고 ÷ 상장주식수(%) — 빌려 간 주식. 늘면 공매도 대기 물량이 쌓이는 중" },
];
function savedPanes(): Partial<Record<PaneKey, number>> {
  try {
    return JSON.parse(localStorage.getItem(PANE_KEY) ?? "{}") as Partial<Record<PaneKey, number>>;
  } catch {
    return {};
  }
}
function savePanes(v: Partial<Record<PaneKey, number>>): void {
  try {
    localStorage.setItem(PANE_KEY, JSON.stringify(v));
  } catch {
    /* 사생활 보호 창에서는 못 쓴다 — 이번 화면에만 적용되고 만다 */
  }
}

/** 사이 줄 높이(px) — CSS 의 `.chart-split` 과 **같은 값**이어야 한다. 어긋나면 그만큼 넘친다 */
const SPLIT_H = 6;

const paneHeights = (h: number, rsiOn: boolean, ownOn = false) => {
  const saved = savedPanes();
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));
  /* 저장된 것은 **비중**이다 — 큰 화면에서 정한 비중이 작은 칸에서도 말이 되게 */
  let vol = clamp(h * (saved.vol ?? 0.2), 44, 220);
  let rsi = rsiOn ? clamp(h * (saved.rsi ?? 0.24), 52, 240) : 0;
  /* 지분·공매도 칸 (2026-12-03) — RSI 와 같은 바닥·천장 */
  let own = ownOn ? clamp(h * (saved.own ?? 0.24), 52, 240) : 0;
  /*
   * ⚠️ **지표가 봉을 다 먹으면 안 된다** (2026-10-12 — 벤티지: "모바일 모드에서는 예전
   * 그대로인데 일부러 이렇게 해놓은 건가?").
   *
   * 바닥을 72·88px 로 못 박았더니 **낮은 차트에서 말이 안 됐다.** 폰의 240px 짜리 차트는
   * 거래량 72 + RSI 88 + 사이 줄 12 = 172 를 먼저 떼이고 봉에 68 만 남아, 봉이 최소
   * 120 으로 되밀리면서 전체가 292 로 넘쳤다. 보드의 작은 카드도 같은 꼴이다.
   *
   * 바닥은 눈금이 안 겹치는 선이라 필요하지만, **그 선이 그릇보다 크면 그릇을 따라야 한다.**
   * 아래 칸이 쓸 수 있는 몫을 전체의 절반으로 묶고, 넘치면 둘을 같은 비율로 줄인다 —
   * 하나만 줄이면 그 지표만 못 보게 된다.
   */
  const budget = h * 0.5;
  if (vol + rsi + own > budget && vol + rsi + own > 0) {
    const k = budget / (vol + rsi + own);
    vol = Math.round(vol * k);
    rsi = Math.round(rsi * k);
    own = Math.round(own * k);
  }
  return { vol, rsi, own };
};

export function CandleChart({
  candles,
  intraday = false,
  showExtremes = true,
  name,
  code,
  height = 320,
  sizeTick = 0,
  fitKey = "",
  lockScope,
  bbOn: bbOnProp,
  rsiOn: rsiOnProp,
  ownOn: ownOnProp,
  ownership,
  trades,
  digits = 0,
  prevClose = null,
}: {
  /**
   * **지분·공매도 칸** (2026-12-03). 부르는 쪽이 **켜겠다고 말할 때만** 그린다 — 공통 설정으로
   * 넘어가지 않는다. 지수·해외 차트에는 원장이 없어서 빈 칸만 생긴다.
   */
  ownOn?: boolean;
  ownership?: OwnershipSeries | null;
  candles: Candle[];
  intraday?: boolean;
  /** 띠·말풍선의 소수 자릿수 — 원화 0, 달러·지수 2 (2026-09-24) */
  digits?: number;
  /** 전일 종가 — 있으면 분봉 하루 묶음의 기준이 시가가 아니라 이것(「전일대비」). 해외 시트가 야후 meta 로 준다 */
  prevClose?: number | null;
  /** 내 체결 — 있으면 봉에 매수▲·매도▼ 를 붙인다 (복기) */
  trades?: TradeMark[];
  /** 자물쇠를 이 차트만의 것으로 — 보드 카드가 인스턴스 id 를 준다. 없으면 전역 */
  lockScope?: string;
  /**
   * 지표 켜고 끄기를 **부르는 쪽이 정한다** (2026-10-07). 안 주면 공통 설정을 따른다.
   *
   * 보드에 차트 카드를 여러 장 띄우므로, 한 장에서 켠 것이 전부에 번지면 안 된다
   * (벤티지: "독립적으로 적용되게 해줘"). 기간·색 같은 세부는 그대로 공통이다 —
   * 차트마다 다른 기간을 쓰면 같은 지표를 보면서 서로 다른 숫자를 읽게 된다.
   */
  bbOn?: boolean;
  rsiOn?: boolean;
  /** 차트 높이(px). 전체화면에서 화면 높이만큼 키운다 */
  height?: number;
  /**
   * 크기가 바뀌었다는 **신호**. 값이 달라지면 폭을 다시 잰다.
   *
   * 폭은 `clientWidth` 로 읽으므로 **가로만 바뀐 경우**에는 높이가 그대로라
   * 다시 잴 계기가 없다(창 크기가 바뀐 것도 아니라 resize 도 안 온다).
   * 보드에서 칸을 옆으로만 늘리면 차트가 옛 폭 그대로 남는 자리가 그것이다.
   * 크기를 아는 쪽이 이 숫자를 올려 주면 여기서는 다시 재기만 하면 된다.
   */
  sizeTick?: number;
  /**
   * **무엇을 그리고 있는지**를 알려주는 표. 이 값이 바뀌면 화면을 다시 맞춘다.
   *
   * 갱신 때마다 맞추면 확대해 둔 구간이 풀리고, 한 번만 맞추면 **봉을 바꿔도 시간축이
   * 예전 자리에 남는다** — 일봉(몇 달치)을 보다가 3분봉(하루치)으로 가면 봉이 구석에
   * 뭉쳐서 아무것도 안 보였다. 실제로 그래서 「분봉이 이상하다」가 나왔다.
   *
   * 「같은 것의 갱신」과 「다른 것으로 갈아탐」은 다른 일이라, 부르는 쪽이 알려 준다.
   */
  fitKey?: string;
  /** HTS처럼 기간 최고/최저를 선과 말풍선으로 표시 */
  showExtremes?: boolean;
  /** 툴팁 머리에 표시할 종목명·코드 (없으면 생략) */
  name?: string;
  code?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  /**
   * **좁은 화면의 값 띠** (2026-09-22 — 벤티지: "모바일모드에서 이게 계속 문제인데 … 뒤에 봉이 안보여").
   *
   * 9/21 에 말풍선을 아래로 눕혀 두 칸 격자로 만들었는데도 모자랐다. 폰 차트는 높이가 짧은데
   * 내용이 열세 줄(종목명·날짜·시고저종·거래량·거래대금·이평 넷)이라, 어디에 붙이든 **차트 위에
   * 떠 있는 한** 봉을 덮는다 — 58% 상한을 걸어 둔 것이 곧 「봉의 58% 를 가린다」는 뜻이었다.
   *
   * 그래서 **차트 밖으로 뺀다.** 캔버스 위가 아니라 그 바깥 흐름에 가로 띠로 놓으면 겹칠 일이
   * 원천적으로 없다(HTS·트레이딩뷰가 쓰는 방식). 덤이 둘 있다 —
   *   · 손가락을 떼도 값이 남는다. 예전엔 십자선이 사라지면 말풍선도 같이 사라져 비교를 못 했다.
   *   · 십자선이 없을 때는 **마지막 봉**을 띄워 둔다. 띠가 빈 채로 자리만 먹지 않는다.
   */
  const barRef = useRef<HTMLDivElement>(null);
  /*
   * 범례 줄도 **차트 밖**이다 (2026-10-12).
   *
   * 띠(barRef)는 높이에서 빼면서 범례는 안 뺐다. 예전에는 넘쳐도 봉 차트 축 끝이 살짝
   * 잘릴 뿐이라 아무도 몰랐는데, 아래 칸이 생기자 **맨 아래 칸이 통째로** 잘려 나갔다.
   * 칸 안에 있지만 차트가 아닌 것은 전부 빼야 한다 — 하나라도 빠뜨리면 그만큼 밀린다.
   */
  const legendRef = useRef<HTMLDivElement>(null);
  /** 지금 좁은 화면인가 — 띠를 쓸지, 차트 높이에서 띠 몫을 뺄지 여기 하나로 정한다 */
  const narrowRef = useRef(false);
  /**
   * 띠를 채우는 함수 — 차트 effect 안에서 만들어 여기 걸어 둔다.
   * 리사이저도 이걸 불러야 해서(띠를 막 켰을 때) 클로저 밖으로 꺼낸다.
   */
  const fillBarRef = useRef<((i: number, whole?: boolean) => void) | null>(null);
  /*
   * 말풍선 그리는 함수 자체를 들고 있는다 (2026-10-12).
   *
   * 아래 칸에서 십자선이 올 때 `setCrosshairPosition` 으로 봉 차트에 옮기면 **구독이 안
   * 깨어난다** — 그걸 믿고 「옮기면 알아서 뜨겠지」로 짰다가 선만 긋고 값은 안 떴다.
   * 이벤트에 기대지 말고 **같은 함수를 직접 부른다.** 무엇을 적을지는 시각 하나면 된다.
   */
  const tipMoveRef = useRef<((p: { time?: Time; point?: { x: number; y: number } }) => void) | null>(null);
  /* 자릿수·전일 종가는 렌더마다 갱신되는 ref 로 — 차트 effect 를 다시 만들지 않고 띠가 최신 값을 본다 */
  const digitsRef = useRef(digits);
  digitsRef.current = digits;
  const prevCloseRef = useRef<number | null>(prevClose);
  prevCloseRef.current = prevClose;
  /** 리사이저 — 십자선이 「좁음」 판정이 어긋난 걸 발견하면 여기로 다시 부른다 */
  const resizeRef = useRef<(() => void) | null>(null);
  const { theme } = useAppearance();
  const { prefs: basePrefs, set: setBasePrefs } = useChartPrefs();
  /*
   * 켜고 끄기는 **부르는 쪽이 이기고**, 세부(기간·색·시그널)는 공통 설정 그대로다 (2026-10-07).
   * 아래 코드는 전부 `prefs` 하나만 보므로, 여기서 한 번 겹쳐 두면 나머지는 손댈 것이 없다.
   */
  const prefs = useMemo(
    () => ({
      ...basePrefs,
      bbOn: bbOnProp ?? basePrefs.bbOn,
      rsiOn: rsiOnProp ?? basePrefs.rsiOn,
    }),
    [basePrefs, bbOnProp, rsiOnProp],
  );
  /* 지분 칸 — 일봉에서만(원장이 하루 단위). 부르는 쪽이 켜야만 그린다 */
  const ownShown = ownOnProp === true && !intraday;
  /**
   * 켜 둔 이평선만. 설정이 바뀌면 이 배열이 바뀌고 차트를 다시 만든다.
   *
   * 위장 모드에서는 **색을 덮어쓴다** (2026-09-07). 봉·거래량은 테마 색을 받는데 이평선은
   * 사용자 설정색(형광 빨강·초록·파랑)이라, 메모 모드 종이 위에 그 셋만 앱 색으로 남았다.
   * 엑셀은 회색 농담, 메모는 펜 톤(벽돌·올리브·슬레이트·갈색). 설정값은 안 건드린다 —
   * 다크/라이트로 돌아오면 고른 색 그대로다.
   */
  const maLines = prefs.ma
    .filter((m) => m.on)
    .map((m, i) =>
      theme === "excel"
        ? { ...m, color: ["#3a3a3a", "#6a6a6a", "#8f8f8f", "#adadad", "#c4c4c4", "#d6d6d6", "#e2e2e2"][i % 7] }
        : theme === "note"
          ? { ...m, color: ["#3a3631", "#6b665b", "#8f8a7e", "#a8a399", "#bdb8ad", "#cdc8bd", "#d9d3c5"][i % 7] }
          : theme === "reading"
            ? /* 종이빛 위에서 밝은 선은 묻힌다 — 한 톤 어둡고 따뜻하게 (2026-09-19) */
              { ...m, color: ["#8a6f2e", "#2d5f8f", "#45784a", "#9a5b3a", "#6d6555", "#7a5c86", "#2b6b70"][i % 7] }
            : m,
    );
  /** effect 의존성으로 쓸 지문 — 배열은 매 렌더 새 객체라 그대로는 못 쓴다 */
  const maKey = maLines.map((m) => `${m.period}:${m.color}`).join(",");

  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const maRefs = useRef<ISeriesApi<"Line">[]>([]);
  const bbRefs = useRef<ISeriesApi<"Line">[]>([]);
  /** RSI 띠 (2026-10-07) — 켰을 때만 만든다 */
  const rsiRef = useRef<ISeriesApi<"Line"> | null>(null);
  /** 시그널선 — RSI 를 다시 평균 낸 선. 엇갈림이 화살표가 된다 */
  const rsiSigRef = useRef<ISeriesApi<"Line"> | null>(null);
  /** 크로스헤어 핸들러가 늘 최신 설정을 보게 한다 */
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  /*
   * **지표는 제 칸에 제 눈금으로** (2026-10-12 — 벤티지: "키움차트처럼 나와야지
   * 지금도 숫자 이상하게 표시돼 우리거는").
   *
   * v4 에는 창(pane)이 없어서 여태 **한 차트 안에 여백으로 띠를 나눠** 그렸다. 그러면
   * 축이 가격 축 하나뿐이라 거래량·RSI 의 눈금을 적을 자리가 없고, 적으면 남의 눈금 위에
   * 앉는다 — RSI 23.65 가 수급 눈금 옆에 붙던 것이 그것이다.
   *
   * 키움은 지표마다 칸이고 칸마다 오른쪽에 제 축이 있다. 같은 모양을 내려면 **차트를
   * 나누는 수밖에 없다** — 차트가 셋이면 축도 셋이다. 대신 시간축을 서로 묶어 하나처럼
   * 움직이게 한다.
   *
   * ⚠️ 시간 눈금은 **봉 차트에만** 둔다. 키움도 그렇다(날짜가 봉 밑, 거래량 위).
   * 세 칸에 다 넣으면 같은 날짜를 세 번 읽게 되고 세로를 그만큼 잃는다.
   */
  /*
   * 사이 줄 끌기 — 끈 만큼 그 칸을 키우고, 남는 몫은 봉 차트가 가져간다.
   * 전체 높이는 안 변한다. 손을 떼면 저장한다 — 1px 마다 저장하면 한 번 끌 때 수백 번이다.
   */
  const dragPane = (e: React.PointerEvent, which: PaneKey) => {
    e.preventDefault();
    const startY = e.clientY;
    const cur = savedPanes();
    const elOf = (k: PaneKey) => (k === "vol" ? volElRef.current : k === "rsi" ? rsiElRef.current : ownElRef.current);
    const el0 = elOf(which);
    const base = el0?.clientHeight ?? 0;
    const move = (ev: PointerEvent) => {
      /*
       * ⚠️ 부호를 거꾸로 썼었다 (2026-10-12 — 벤티지: "위로 올리면 아래로 내려가고 반대다").
       * 줄은 그 칸의 **위쪽 모서리**다. 위로 끌면 모서리가 올라가니 칸은 **커진다** —
       * 손이 가는 쪽으로 칸이 자라야 맞다.
       */
      const next = Math.round(base - (ev.clientY - startY));
      /* 봉 차트가 120px 밑으로 내려가지 않게 — 지표를 키우려다 봉을 잃으면 안 된다 */
      const other = (["vol", "rsi", "own"] as PaneKey[])
        .filter((k) => k !== which)
        .reduce((s, k) => s + (elOf(k)?.clientHeight ?? 0), 0);
      const room = heightRef.current - other - 120;
      const v = Math.min(Math.max(56, next), Math.max(56, room));
      /* px 로 끌고 **비중으로 적는다** — 다른 크기의 차트도 같은 뜻으로 읽게 */
      const total = heightRef.current || 1;
      savePanes({ ...cur, [which]: Math.round((v / total) * 1000) / 1000 });
      resizeRef.current?.();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.classList.remove("col-resizing");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    document.body.classList.add("col-resizing");
  };
  /** 두 번 누르면 기본값 — 끌다 망가뜨렸을 때 돌아올 자리가 있어야 한다 */
  const resetPane = (which: PaneKey) => {
    const cur = savedPanes();
    delete cur[which];
    savePanes(cur);
    resizeRef.current?.();
  };
  const volElRef = useRef<HTMLDivElement>(null);
  const rsiElRef = useRef<HTMLDivElement>(null);
  const ownElRef = useRef<HTMLDivElement>(null);
  const volChartRef = useRef<IChartApi | null>(null);
  const rsiChartRef = useRef<IChartApi | null>(null);
  /** 지분·공매도 칸 (2026-12-03) — 선 넷, 켜고 끄기는 `visible` 로만(차트를 다시 안 만든다) */
  const ownChartRef = useRef<IChartApi | null>(null);
  const ownSerRef = useRef<Partial<Record<OwnKey, ISeriesApi<"Line">>>>({});
  /** 최신 캔들 — 크로스헤어 핸들러가 항상 최신 배열을 보게 한다 */
  const dataRef = useRef<Candle[]>(candles);
  /** 봉별 내 매매 — 말풍선용 (복기) */
  const tradeInfoRef = useRef<Map<number, TradeAtBar>>(new Map());
  dataRef.current = candles;
  /**
   * 최신 높이.
   *
   * ⚠️ 아래 리사이저(`resize`)는 **차트를 만든 effect 안에** 있고, 그 effect 의 deps 에
   * `height` 는 없다(테마·봉 종류가 바뀔 때만 차트를 다시 만든다). 그래서 클로저가
   * **만들어질 때의 높이를 영구히 물고 있었다** — 폭이 바뀌어 리사이저가 도는 순간
   * 높이가 옛 값으로 되돌아갔다.
   *
   * 실제로 이 때문에 **전체화면이 반쪽만 찼다** (2026-08-27, 실측: 칸은 902px 인데
   * 캔버스가 320px). 전체화면으로 들어가면 ① 높이 effect 가 902 를 적용하고 ②
   * 곧바로 폭이 넓어져 리사이저가 돌면서 320 으로 덮어썼다. 폭이 안 변하는 경우
   * (같은 폭에서 높이만 커지는 보드 칸)에는 멀쩡해서 더 늦게 드러났다.
   */
  const heightRef = useRef(height);
  heightRef.current = height;
  /** 리사이저가 마지막으로 적용한 폭 — 크게 달라졌는지 판정하는 기준 */
  const lastWidthRef = useRef(0);
  /*
   * **처음 보이는 봉 수를 줄인다** (2026-12-04 — 벤티지: "차트는 여전히 보기 답답한데...").
   * 키움 폰 차트는 일봉을 석 달(60개 남짓)만 보여 봉이 굵다. 우리는 받은 것 전부(반년~1년)를
   * `fitContent` 로 욱여넣어 봉이 실선처럼 가늘었다 — 높이를 키워도 답답함이 안 풀린 까닭.
   * 폭 6px 에 봉 하나(40~160개). 분봉은 하루치를 다 보는 게 맞아 그대로 채운다. 왼쪽으로 끌면 옛 봉이 다 있다.
   */
  const barCountRef = useRef(0);
  barCountRef.current = candles.length;
  const intradayRef = useRef(intraday);
  intradayRef.current = intraday;
  const fitDefault = (ch: IChartApi, w: number) => {
    const n = barCountRef.current;
    const show = Math.max(40, Math.min(160, Math.round((w || 360) / 6)));
    if (intradayRef.current || n <= show) ch.timeScale().fitContent();
    else ch.timeScale().setVisibleLogicalRange({ from: n - show, to: n + 1 });
  };
  /** 첫 데이터에서만 화면을 맞춘다. 갱신 때 fitContent 하면 확대가 풀린다 */
  const fitted = useRef(false);
  /** 마지막으로 화면을 맞췄을 때 무엇을 그리고 있었나 */
  const fittedKey = useRef("");
  /**
   * 최고/최저 가로선.
   *
   * effect 안의 지역변수로 두면 폴링으로 effect 가 다시 돌 때마다 새 클로저가 생겨
   * **이전에 그린 선을 못 지운다.** 그래서 갱신할 때마다 라벨이 하나씩 쌓였다.
   * 컴포넌트 수명 동안 유지되는 ref 에 담아 항상 직전 것을 지우고 다시 그린다.
   */
  const hiLineRef = useRef<IPriceLine | null>(null);
  /** 보이는 구간 최고·최저 글씨 — 봉 옆에 직접 쓴다 (2026-12-04, 점선·축 상자·화살표 대신) */
  const hiLblRef = useRef<HTMLDivElement | null>(null);
  const loLblRef = useRef<HTMLDivElement | null>(null);
  /** 그리기 도구 — 평소엔 ✎ 하나로 접어 둔다 (2026-12-04) */
  const [toolsOpen, setToolsOpen] = useState(false);
  const loLineRef = useRef<IPriceLine | null>(null);
  const placeRef = useRef<(() => void) | null>(null);
  const ownChipsRef = useRef<HTMLDivElement | null>(null);
  /*
   * 축 꼬리표에 「현재가 대비 %」를 붙이려고 들고 있는 값 (2026-08-31).
   * `priceFormatter` 는 차트를 만들 때 한 번 넘기므로 **ref 여야** 최신 값을 본다 —
   * 상태로 넘기면 처음 값이 클로저에 굳는다.
   */

  /* ── 선 그리기 ─────────────────────────────────────────── */
  const [tool, setTool] = useState<DrawTool>("none");
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const [drawings, setDrawings] = useState<DrawItem[]>(() => loadDraw(code));
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  /** 추세선 첫 점 — 두 번째 클릭을 기다리는 중 */
  const pendingRef = useRef<{ t: Time; p: number } | null>(null);
  /** 두 번째 점 미리보기용 커서 좌표 */
  const previewRef = useRef<{ x: number; y: number } | null>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  /** RSI 지금 값 — 범례에 적는다. 축에 적으면 남의 눈금 위에 앉는다 (2026-10-12) */
  const [rsiNow, setRsiNow] = useState<number | null>(null);
  /** 지분 칸 칩에 적을 최신 값 — 선마다 (2026-12-03) */
  const [ownNow, setOwnNow] = useState<Partial<Record<OwnKey, string>>>({});
  /** 그린 수평선 핸들 — 차트가 다시 만들어지면 버려진다 */
  const drawHRef = useRef<IPriceLine[]>([]);
  /**
   * 끌기 상태 (2026-08-27 — "한방에 잘 그어야 한다는 부담이 있네").
   * 도구를 꺼 둔 상태에서 선 근처를 잡으면 끌 수 있다: 수평선은 위아래로,
   * 추세선은 끝점을 따로, 몸통을 잡으면 통째로. 끄는 동안의 작업본은
   * dragDraft 에 두고, 놓는 순간 저장한다.
   */
  const dragStateRef = useRef<{
    idx: number;
    part: "h" | "a" | "b" | "body";
    hIndex: number;
    startX: number;
    startY: number;
    /* body 끌기용 — 잡는 순간의 두 끝점 픽셀 좌표 */
    ax: number;
    ay: number;
    bx: number;
    by: number;
    moved: boolean;
  } | null>(null);
  const dragDraftRef = useRef<DrawItem[] | null>(null);
  /**
   * 측정 (2026-08-27 — "기간 잡고 그동안 등락이 얼마였나").
   * 저장하지 않는 일회용이다 — 트레이딩뷰 측정자와 같다. 첫 클릭이 시작점,
   * 두 번째 클릭에 굳고, 다시 클릭하면 새로 잰다. 도구를 끄면 사라진다.
   */
  const measureRef = useRef<{ a: { t: Time; p: number }; b: { t: Time; p: number } | null } | null>(
    null,
  );
  /** 차트를 새로 만들 때마다 오른다 — 그리기 구독·선 복원이 이걸 보고 다시 돈다 */
  const [chartEpoch, setChartEpoch] = useState(0);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  /** 선택된 선 — 끌기·선택 삭제의 대상. 툴박스가 보므로 state 다 */
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const selectedRef = useRef(selectedIdx);
  selectedRef.current = selectedIdx;

  /** 캔버스(추세선·측정·선택 표시) 다시 그리기 — 전부 ref 만 읽으므로 어디서 불러도 최신이다 */
  const redrawRef = useRef<() => void>(() => undefined);
  redrawRef.current = () => {
    const chart = chartRef.current;
    const series = candleRef.current;
    const cv = overlayRef.current;
    const el = containerRef.current;
    if (!chart || !series || !cv || !el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr;
      cv.height = h * dpr;
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const excel = themeRef.current === "excel";
    const note = themeRef.current === "note";
    const col = drawColor(themeRef.current);
    const upCol = excel ? "#4a4a4a" : note ? "#3a3631" : "#f0555f";
    const downCol = excel ? "#8a8a8a" : note ? "#b0aba0" : "#4a8bf5";
    const ts = chart.timeScale();
    const xyOf = (pt: { t: Time; p: number }): [number, number] | null => {
      const x = ts.timeToCoordinate(pt.t);
      const y = series.priceToCoordinate(pt.p);
      return x === null || y === null ? null : [x, y];
    };
    const dot = (x: number, y: number, r: number) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
    };
    /* 작은 라벨 — 캔버스 글자는 배경이 없으면 봉 위에서 안 읽힌다 */
    const label = (x: number, y: number, text: string, color: string) => {
      ctx.font = "11px sans-serif";
      const tw = ctx.measureText(text).width;
      const lx = Math.min(Math.max(2, x), w - tw - 10);
      const ly = Math.min(Math.max(12, y), h - 4);
      ctx.fillStyle = excel ? "rgba(255,255,255,0.85)" : "rgba(10,14,20,0.75)";
      ctx.fillRect(lx - 3, ly - 11, tw + 6, 15);
      ctx.fillStyle = color;
      ctx.fillText(text, lx, ly);
    };
    const pctText = (a: { p: number }, b: { p: number }): { text: string; color: string } => {
      const r = a.p > 0 ? ((b.p - a.p) / a.p) * 100 : 0;
      return { text: `${r > 0 ? "+" : ""}${r.toFixed(1)}%`, color: r >= 0 ? upCol : downCol };
    };

    const items = dragDraftRef.current ?? drawingsRef.current;
    items.forEach((d, i) => {
      const sel = i === selectedRef.current;
      if (d.k === "h") {
        /* 수평선 자체는 priceLine 이 그린다 — 선택됐을 때만 위에 표시를 얹는다 */
        if (!sel) return;
        const y = series.priceToCoordinate(d.p);
        if (y === null) return;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.4;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        dot(10, y, 4);
        return;
      }
      const a = xyOf(d.a);
      const b = xyOf(d.b);
      if (!a || !b) return;
      ctx.strokeStyle = col;
      ctx.lineWidth = sel ? 2.4 : 1.4;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      /* 끝점 손잡이 — 잡아 끌 수 있다는 표시. 선택되면 커진다 */
      dot(a[0], a[1], sel ? 4.5 : 3);
      dot(b[0], b[1], sel ? 4.5 : 3);
      /* 몇 % 위/아래인가 — 시작점 대비. 라벨은 끝점 옆에 */
      const { text, color } = pctText(d.a, d.b);
      label(b[0] + 6, b[1] - 6, text, color);
    });

    /* 첫 점을 찍고 커서를 움직이는 중 — 점선 미리보기 + 실시간 % */
    const pend = pendingRef.current;
    const prev = previewRef.current;
    if (pend && prev) {
      const a = xyOf(pend);
      if (a) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(prev.x, prev.y);
        ctx.stroke();
        ctx.setLineDash([]);
        const p2 = series.coordinateToPrice(prev.y);
        if (p2 !== null) {
          const { text, color } = pctText(pend, { p: p2 });
          label(prev.x + 6, prev.y - 6, text, color);
        }
      }
    }

    /* 측정 — 구간 상자 + 등락%·가격차·봉수. 저장 안 되는 일회용 */
    const m = measureRef.current;
    if (m) {
      const a = xyOf(m.a);
      const bPt = m.b ? xyOf(m.b) : prev ? ([prev.x, prev.y] as [number, number]) : null;
      const bPrice = m.b ? m.b.p : prev ? series.coordinateToPrice(prev.y) : null;
      if (a && bPt && bPrice !== null) {
        const [x1, y1] = a;
        const [x2, y2] = bPt;
        ctx.fillStyle = excel ? "rgba(90,90,90,0.10)" : "rgba(245,197,66,0.10)";
        ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        ctx.setLineDash([]);
        const pt = pctText(m.a, { p: bPrice });
        /* 봉 수 — 시작·끝이 실제 봉이면 거래일 수로 읽힌다 */
        const rows = dataRef.current;
        const i1 = rows.findIndex((r) => timeValue(r.time) === timeValue(m.a.t));
        const bTime = m.b?.t;
        const i2 = bTime === undefined ? -1 : rows.findIndex((r) => timeValue(r.time) === timeValue(bTime));
        const bars = i1 >= 0 && i2 >= 0 ? `${Math.abs(i2 - i1)}봉` : "";
        const diff = Math.round(bPrice - m.a.p).toLocaleString("ko-KR");
        label(
          (x1 + x2) / 2 - 30,
          Math.min(y1, y2) - 6,
          `${pt.text} · ${bPrice - m.a.p > 0 ? "+" : ""}${diff}${bars ? ` · ${bars}` : ""}`,
          pt.color,
        );
      }
    }
  };

  /** 저장 — 화면·서버·다른 창까지 한 번에 */
  const saveDrawRef = useRef<(items: DrawItem[]) => void>(() => undefined);
  saveDrawRef.current = (items: DrawItem[]) => {
    setDrawings(items);
    if (!code) return;
    setPref(drawKeyOf(code), JSON.stringify(items));
    window.dispatchEvent(new CustomEvent("vntg-chart-draw", { detail: code }));
  };

  /**
   * **그리기 마침** (2026-09-07) — 벤티지: "선 그리다가 마우스 오른쪽 버튼 누르면 그리기
   * 마침으로 하게 해줘. 이게 그리는 게 안 끝나네."
   *
   * 도구를 고르면 끄는 길이 단추 하나뿐이었다 — 클릭할 때마다 선이 하나씩 더 생기고,
   * 찍다 만 점은 어디에도 안 붙은 채 커서를 따라다녔다. 오른쪽 클릭과 Esc 가 이걸
   * 부른다: 찍다 만 점·측정·미리보기를 버리고 도구를 내려놓는다. **이미 그린 선은 그대로다.**
   */
  const finishDraw = () => {
    pendingRef.current = null;
    measureRef.current = null;
    previewRef.current = null;
    setTool("none");
    requestAnimationFrame(() => redrawRef.current());
  };
  const finishDrawRef = useRef(finishDraw);
  finishDrawRef.current = finishDraw;

  /* 종목이 바뀌면 그 종목의 선을 다시 읽는다. 찍다 만 점·선택·측정도 버린다 */
  useEffect(() => {
    setDrawings(loadDraw(code));
    pendingRef.current = null;
    measureRef.current = null;
    setSelectedIdx(null);
    setTool("none");
  }, [code]);

  /* Esc — 마우스를 올려 둔 차트에서만. 도구가 켜져 있거나 찍다 만 게 있을 때만 먹는다 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !hoverRef.current) return;
      if (toolRef.current === "none" && !pendingRef.current && !measureRef.current) return;
      e.preventDefault();
      finishDrawRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* 같은 창의 다른 차트(보드 두 칸)·다른 창(보드 창)과 동기화 */
  useEffect(() => {
    if (!code) return;
    const reload = () => setDrawings(loadDraw(code));
    const onLocal = (e: Event) => {
      if ((e as CustomEvent).detail === code) reload();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === drawKeyOf(code)) reload();
    };
    window.addEventListener("vntg-chart-draw", onLocal);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("vntg-chart-draw", onLocal);
      window.removeEventListener("storage", onStorage);
    };
  }, [code]);

  /**
   * **지금 값이 고점에서 얼마나 내려왔고 저점에서 얼마나 올라왔나.**
   *
   * 고·저 점선과 「고」·「저」 화살표는 이미 그리고 있었다. 그런데 **어느 자리인지만
   * 보여주고 얼마나 떨어졌는지는 안 말해 준다** — 497,500 과 362,000 을 눈으로 보고
   * 머릿속에서 나눠야 −27.2% 가 나온다. 매매에서 쓰는 건 그 퍼센트다.
   *
   * 차트 위에 겹쳐 쓰지 않는다(예전에 말풍선이 캔들을 가려서 뺐다). 범례 옆 한 줄이다.
   * **보이는 구간 기준**이라 확대·이동하면 그 구간의 고·저로 다시 계산된다 — 점선과
   * 화살표가 이미 그 규칙이므로 셋이 늘 같은 말을 한다.
   */
  /* 고·저 괴리는 이제 봉 옆 글씨(`.chart-xlbl`)가 DOM 으로 직접 쓴다 — React 상태로 안 둔다 (2026-12-04, 확대·축소 버벅임) */

  /* 자물쇠 — 전역 기억. ref 는 차트 생성 시점(위 effect)에서 최신값을 읽기 위한 것 */
  const [locked, setLocked] = useState(() => lockedPref(lockScope));
  const lockRef = useRef(locked);
  lockRef.current = locked;
  function toggleLock() {
    const next = !locked;
    setLocked(next);
    try {
      localStorage.setItem(lockKeyOf(lockScope), next ? "1" : "0");
    } catch {
      /* 저장 못 해도 이번 화면에는 적용된다 */
    }
    chartRef.current?.applyOptions(scrollOptions(next));
    // 전역일 때만 다른 차트에 알린다 — 「전역」이라 해 놓고 새로고침해야 먹으면 거짓말이다
    if (!lockScope) window.dispatchEvent(new CustomEvent("vntg-chart-lock", { detail: next }));
  }

  /*
   * 자물쇠 동기화 (2026-08-26 — 「보드 차트가 자꾸 드래그된다」).
   *
   * 저장은 전역(localStorage)이었지만 **이미 떠 있는 다른 차트**는 제 상태를 그대로
   * 들고 있었다 — 특히 보드는 따로 띄운 창이라, 본창에서 잠가도 보드 차트는 계속
   * 끌렸다. 같은 창은 커스텀 이벤트로, 다른 창(보드)은 storage 이벤트로 받아서
   * 잠금이 **모든 창의 모든 차트에 그 자리에서** 걸리게 한다.
   */
  useEffect(() => {
    /* 제 자물쇠를 가진 차트(보드 카드)는 전역 신호를 안 듣는다 — 그게 이 기능의 뜻이다 */
    if (lockScope) return;
    const apply = (v: boolean) => {
      setLocked(v);
      chartRef.current?.applyOptions(scrollOptions(v));
    };
    const onLocal = (e: Event) => apply(Boolean((e as CustomEvent).detail));
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCK_KEY) apply(e.newValue === "1");
    };
    window.addEventListener("vntg-chart-lock", onLocal);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("vntg-chart-lock", onLocal);
      window.removeEventListener("storage", onStorage);
    };
  }, [lockScope]);

  /*
   * 키보드 조작 (2026-08-26 요청) — **+/− 확대·축소, ←/→ 좌우 이동.**
   *
   * 공통 모듈이라 여기 한 번이면 종목상세·보드·해외 시트 전부에 걸린다.
   * 차트가 여럿인 화면(보드)에서는 **마우스를 올려 둔 차트**가 대상이다 —
   * 입력창에 커서가 있으면 건드리지 않는다. 자물쇠가 잠겨 있어도 키는 듣는다:
   * 자물쇠는 「스크롤하다 실수로 움직이는 것」을 막는 것이지 조작 금지가 아니다.
   */
  const hoverRef = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!hoverRef.current) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const ts = chartRef.current?.timeScale();
      const range = ts?.getVisibleLogicalRange();
      if (!ts || !range) return;
      const span = range.to - range.from;
      if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") {
        const zoomIn = e.key === "+" || e.key === "=";
        // 오른쪽(최근 봉)을 붙들고 조인다 — 확대하면 보고 있던 최근이 남아야 한다
        const next = Math.min(Math.max(zoomIn ? span * 0.75 : span * 1.33, 5), 3000);
        ts.setVisibleLogicalRange({ from: range.to - next, to: range.to });
        e.preventDefault();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = span * 0.15 * (e.key === "ArrowLeft" ? -1 : 1);
        ts.setVisibleLogicalRange({ from: range.from + step, to: range.to + step });
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── 차트 생성 (테마·분봉 여부가 바뀔 때만) ────────────────────────────
  useEffect(() => {
    const c = chartColors(theme);
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      /*
       * 엑셀 모드만 **흰 도화지** (2026-08-27) — 투명이면 뒤의 시트 격자가 그대로
       * 비쳐서 봉과 겹친다(무채색 봉이라 더 안 갈린다). 엑셀에서도 차트는 흰 판
       * 위에 그리는 물건이라 모양도 이쪽이 맞다. 다크·라이트는 그대로 투명.
       */
      layout: {
        background: { type: ColorType.Solid, color: theme === "excel" ? "#ffffff" : "transparent" }, // reading 은 투명 — 카드의 종이색이 비친다
        textColor: c.text,
        /* 「17」 로고 뺌 (2026-12-04 — 증권플러스와 견줘 차트 위 잡동사니 정리). 출처는 정보 탭에 적는다 */
        attributionLogo: false,
      },
      /*
       * 축 가격 표기 (2026-08-26) — 기본값은 「3002000.00」처럼 콤마 없이 소수점까지
       * 붙는다. 원화 종목엔 소수점이 뜻이 없고 축만 넓어져 폰에서 차트를 밀어냈다.
       * 1,000 이상은 콤마 정수로, 그 밑(미국 주식·저가)은 소수점 둘째 자리까지.
       */
      localization: {
        priceFormatter: (p: number) => {
          const num =
            Math.abs(p) >= 1000
              ? Math.round(p).toLocaleString("ko-KR")
              : p.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
          /*
           * ⚠️ **꼬리표에 % 를 붙이지 않는다.** 한 번 붙였다가 뺐다(2026-08-31).
           *
           * 고·저 가격선의 꼬리표에 「139,200 (+68.9%)」처럼 현재가 대비를 달았는데,
           * 오른쪽 축의 폭은 눈금 글자(「120,000」)에 맞춰 잡히고 꼬리표는 그 폭을
           * 넓히지 못한다. 110px 짜리 글이 70px 칸에 들어가니 **왼쪽으로 넘쳐
           * 가격 눈금과 봉을 덮었다** — 폰에서 눈금이 통째로 가렸다.
           *
           * 괴리율은 범례 줄의 「고점 대비 -40.8% · 저점 대비 +44.6%」에 이미 있다. 같은 것을
           * 축에 또 적자고 차트를 가릴 이유가 없다.
           */
          return num;
        },
      },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      // autoScale 을 켜 두면 보이는 구간에 맞춰 세로 범위가 늘 스스로 맞는다.
      // 세로 조작을 막았으므로 이게 없으면 봉이 화면 밖으로 나가도 되돌릴 방법이 없다
      rightPriceScale: { borderColor: c.border, autoScale: true },
      // 분봉은 시:분까지 보여야 한다
      /*
       * **칸 밖으로 못 나가게** (2026-12-04 — 벤티지: "자꾸 이렇게 칸을 나가버리네"). 오른쪽은 마지막 봉,
       * 왼쪽은 첫 봉에서 멈춘다. 둘 다 묶으면 「다 보이는 것보다 더 축소」도 막혀 봉이 왼쪽 반에 쪼그라들지 않는다.
       */
      timeScale: { borderColor: c.border, timeVisible: intraday, secondsVisible: intraday, fixLeftEdge: true, fixRightEdge: true },
      /*
       * **세로 조작을 잠근다.**
       *
       * 손가락으로 훑으면 가로로 넘길 생각이었는데 조금만 비스듬해도 차트가 위아래로
       * 끌려갔다. 터치는 정확히 수평으로 긋기가 어려워서 만질 때마다 어긋난다.
       *
       * 세로로 움직여서 얻는 건 없다 — 가격 범위는 autoScale 이 알아서 맞춘다.
       * 남기는 건 **가로 이동**과 **확대·축소**뿐이다.
       */
      ...scrollOptions(lockRef.current),
    });
    chartRef.current = chart;

    const candleSeries = chart.addCandlestickSeries({
      // 봉 색은 테마가 준다 — 엑셀 모드에서는 회색조라야 시트 위 차트로 보인다
      upColor: c.up,
      downColor: c.down,
      borderVisible: false,
      wickUpColor: c.up,
      wickDownColor: c.down,
    });
    /*
     * **아래를 몇 칸으로 나눌까** — lightweight-charts v4 에는 창(pane) 이 없어서,
     * 거래량처럼 **가격축을 따로 파고 여백으로 띠를 만든다.**
     *
     * RSI 를 켜면 띠가 하나 더 생기므로 봉과 거래량을 그만큼 위로 민다. 안 그러면
     * 셋이 같은 자리에 겹쳐 그려진다. 숫자는 한 벌로 묶어 둔다 — 세 군데에 흩어 두면
     * 하나만 고쳤을 때 띠가 어긋난다.
     */
    /*
     * 아래 칸 높이. 띠로 나누던 때의 비율(0.26·0.2)을 320px 기준으로 옮긴 값이다 —
     * 눈에 익은 크기를 그대로 두려는 것이다. 칸은 차트 밖이라 **봉 차트에서 그만큼 뺀다**,
     * 안 그러면 전체 높이를 정해 준 곳(전체화면·보드)에서 넘쳐 스크롤이 생긴다.
     */
    /*
     * 봉 아래 여백. 거래량·RSI 가 **차트 밖으로 나가면서** 띠를 비워 둘 까닭이 없어졌다 —
     * 예전엔 0.46·0.3 을 비워 그 자리에 두 지표를 겹쳐 그렸다(2026-10-12 고침).
     * 그래도 바닥을 조금 남긴다. 봉이 축 선에 딱 붙으면 마지막 봉의 꼬리가 잘려 보인다.
     */
    const band = { candle: 0.06 };
    /*
     * 위 여백 12→7% (2026-12-04 — 벤티지: 증권플러스는 "시원시원하게 눈에 딱 들어오거든").
     * 12% 는 「고」 화살표 + S 마커 두 단 자리였다. 고·저는 이제 화살표가 아니라 글씨 한 줄(`.chart-xlbl`)이라
     * 그만큼 봉이 위아래를 채운다. 내 매매(S/B 마커)가 있을 때만 아래 effect 가 12% 로 되돌린다.
     */
    candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.07, bottom: band.candle } });
    candleRef.current = candleSeries;

    maRefs.current = maLines.map(({ color }) =>
      chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }),
    );

    /*
     * 볼린저는 위·아래 두 줄. 점선으로 둬야 이평선과 구분된다.
     * 색은 **테두리(`c.border`)에서 전용 색(`c.bb`)으로** 바꿨다 (2026-10-07) — 테두리는
     * 격자와 같은 톤이라 다크에서 켜도 안 보였다.
     */
    bbRefs.current = prefs.bbOn
      ? /* [위, 아래, 중심] — 중심은 꺼져 있으면 안 만든다 */
        [prefs.bbUpperColor, prefs.bbLowerColor, ...(prefs.bbMidOn ? [prefs.bbMidColor] : [])].map(
          (color) =>
            chart.addLineSeries({
              color: color || c.bb,
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              priceLineVisible: false,
              lastValueVisible: false,
            }),
        )
      : [];

    /*
     * ── 아래 칸들 ──
     *
     * 봉 차트와 **같은 모양**으로 만들되 시간 눈금은 끄고 가격 눈금은 켠다.
     * 축 폭(`minimumWidth`)을 셋 다 같게 박아 둬야 세 칸의 그림이 세로로 줄이 맞는다 —
     * 안 맞추면 거래량 축이 「92,879K」로 넓어지는 날 봉만 왼쪽으로 밀린다.
     */
    const PANE_SCALE_W = 68;
    chart.priceScale("right").applyOptions({ minimumWidth: PANE_SCALE_W });
    const paneChart = (el2: HTMLDivElement, h: number): IChartApi => {
      const ch = createChart(el2, {
        width: el2.clientWidth || el.clientWidth,
        height: h,
        layout: {
          background: { type: ColorType.Solid, color: theme === "excel" ? "#ffffff" : "transparent" },
          textColor: c.text,
          /* 「17」 로고 뺌 (2026-12-04 — 증권플러스와 견줘 차트 위 잡동사니 정리). 출처는 정보 탭에 적는다 */
          attributionLogo: false,
        },
        grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
        rightPriceScale: { borderColor: c.border, autoScale: true, minimumWidth: PANE_SCALE_W },
        /* 날짜는 봉 차트 밑에 한 번만 — 키움도 그렇다 */
        timeScale: { borderColor: c.border, visible: false },
        handleScroll: false,
        handleScale: false,
        crosshair: { horzLine: { visible: false, labelVisible: false } },
      });
      return ch;
    };

    const ph = paneHeights(heightRef.current, prefs.rsiOn, ownShown);
    const volChart = paneChart(volElRef.current!, ph.vol);
    volChartRef.current = volChart;
    const volumeSeries = volChart.addHistogramSeries({
      priceFormat: { type: "volume" },
      color: c.volume,
      priceLineVisible: false,
      /* 제 칸 제 축이라 이제 **값표를 켜도 된다** — 키움의 23,392K 자리다 */
      lastValueVisible: true,
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0 } });
    volRef.current = volumeSeries;

    /*
     * **RSI 띠** (2026-10-07). 0~100 으로 눈금을 고정한다 — 자동이면 값이 60~65 에만 머문 날
     * 띠가 그 좁은 폭으로 확대돼 **잔물결이 큰 파도처럼 보인다.** 과매수·과매도를 보는
     * 지표인데 30·70 의 자리가 날마다 달라지면 볼 수가 없다.
     */
    if (prefs.rsiOn) {
      const rsiChart = paneChart(rsiElRef.current!, ph.rsi);
      rsiChartRef.current = rsiChart;
      const rsiSeries = rsiChart.addLineSeries({
        color: prefs.rsiColor,
        lineWidth: 1,
        priceLineVisible: false,
        /*
         * ⚠️ **값표도 끈다** (2026-10-12 — 벤티지: "RSI 오른쪽에 점수 표시가 이상한데?").
         *
         * 바로 아래 70·30 선은 「숨겨진 축이라 가격 축에 엉뚱하게 찍힌다」며 라벨을 껐는데
         * 현재값만 켜 둬서 **똑같은 일이 한 줄 건너 일어났다** — RSI 23.65 가 수급 눈금
         * (…·0·-40,000·-80,000) 옆에 붙어, 그 축의 값인 것처럼 보였다.
         * 숨긴 축의 라벨은 어디에 찍히든 거짓말이 된다. 값은 아래 범례로 옮긴다.
         */
        /* 제 칸 제 축이 생겼으니 되살린다 — 키움의 41.69 자리다 */
        lastValueVisible: true,
        autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
      });
      /* 0 과 100 이 축 끝에 붙으면 눈금 글자가 잘린다. 너무 밀면 선이 가늘어져 흐름이 안 보인다 */
      rsiSeries.priceScale().applyOptions({ scaleMargins: { top: 0.14, bottom: 0.14 } });
      /*
       * 과매수·과매도 선 — 이 지표를 보는 이유 자체다.
       *
       * ⚠️ 테두리 색(`c.border`)으로 그렸더니 **격자에 묻혀 안 보였다** (2026-10-07,
       * 볼린저와 똑같은 실수를 같은 날 두 번 했다 — 테두리는 격자와 같은 톤이다).
       *
       * 색을 **뜻으로** 준다: 과매수는 오름색, 과매도는 내림색. 봉 색과 같은 말이라
       * 범례를 안 읽어도 어느 쪽 선인지 알 수 있다. 점선·가늘기는 그대로 둔다 —
       * 보이되 RSI 선보다 뒤에 있어야 한다.
       */
      for (const [v, color] of [
        [prefs.rsiLow, c.down],
        [prefs.rsiHigh, c.up],
      ] as const)
        rsiSeries.createPriceLine({
          price: v,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          /* 이제 제 축이라 70·30 을 거기 적어도 된다 — 문턱이 어디인지가 이 지표의 전부다 */
          axisLabelVisible: true,
          title: "",
        });
      rsiRef.current = rsiSeries;
      /* 시그널선 — RSI 와 **같은 축**이라야 엇갈림이 눈에 맞는다 */
      rsiSigRef.current = prefs.rsiSignalOn
        ? rsiChart.addLineSeries({
            color: prefs.rsiSignalColor,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
          })
        : null;
    } else {
      rsiRef.current = null;
      rsiSigRef.current = null;
    }

    /*
     * **지분·공매도 칸** (2026-12-03). 선 넷을 다 만들어 두고 켜고 끄기는 `visible` 로만 한다 —
     * 칩 하나 누를 때마다 차트를 통째로 다시 만들면 확대해 둔 구간이 풀린다.
     */
    ownSerRef.current = {};
    if (ownShown && ownElRef.current) {
      const ownChart = paneChart(ownElRef.current, ph.own);
      ownChartRef.current = ownChart;
      for (const ln of OWN_LINES) {
        const onAxis = ln.key === "fgn";
        const s = ownChart.addLineSeries({
          color: ln.color,
          /* 1px — 2px 는 폰에서 넷이 뭉쳐 한 덩어리로 보였다 (2026-12-03 2차) */
          lineWidth: 1,
          priceLineVisible: false,
          /* 오른쪽 축은 외국인 지분율(공식 %)만 — 나머지는 숨은 제 눈금이라 값표를 달면 남의 축 위에 앉는다 */
          lastValueVisible: onAxis,
          priceScaleId: onAxis ? "right" : `own-${ln.key}`,
          priceFormat: { type: "price", precision: 2, minMove: 0.01 },
          visible: prefsRef.current[ln.pref],
        });
        /*
         * **위·아래로 나눈다** (2026-12-03 2차 — "너무 겹쳐 보이고"). 넷이 저마다 칸 전체로 늘어나니
         * 계속 엉켰다. 외인·기관(누가 들고 있나)은 위쪽, 공매도·대차(누가 빌려 파나)는 아래쪽 —
         * 뜻으로도 묶이고 덜 엉킨다. 위는 칩 한 줄 자리를 비운다.
         */
        const upper = ln.key === "fgn" || ln.key === "org";
        s.priceScale().applyOptions({ scaleMargins: upper ? { top: 0.2, bottom: 0.46 } : { top: 0.58, bottom: 0.06 } });
        ownSerRef.current[ln.key] = s;
      }
    } else {
      ownChartRef.current = null;
    }

    /**
     * 봉 위에 올렸을 때 그 봉의 정보를 띄운다 (키움 차트와 같은 방식).
     *
     * 등락률은 전부 **직전 봉 종가 대비**다 — 키움 툴팁의 수치를 역산해 맞췄다.
     * 이동평균은 값과 함께 `(MA − 종가) / 종가` 이격을 보여준다. 종가가 이평선에서
     * 얼마나 떨어져 있는지가 이평선 값 자체보다 판단에 쓰인다.
     */
    /* 소수 자릿수는 부르는 쪽이 정한다 — 원화 0, 달러·지수 2 (2026-09-24: 해외 띠가 185.34 를 「185」로 적었다) */
    const won = (v: number) => {
      const d = digitsRef.current;
      return d > 0 ? v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : Math.round(v).toLocaleString("ko-KR");
    };
    const rate = (v: number, base: number) => {
      if (!base) return "";
      const r = ((v - base) / base) * 100;
      return `${r > 0 ? "+" : ""}${r.toFixed(2)}%`;
    };
    const rateCls = (v: number, base: number) => (v > base ? "up" : v < base ? "down" : "");

    /**
     * 띠를 채운다 — **좁은 화면 전용**. 두 줄이다.
     *
     *   ① 날짜 · 현재(종)+등락률 · 시 · 고 · 저
     *   ② 대금 (전일比) · 체결강도(지금) · B/S
     *
     * **무엇을 넣을지는 벤티지가 골랐다** (2026-09-22 — "하이닉스 띄워봤더니 가격이 너무 길어서
     * 정보가 쓸만하지 않네. 등락률 고가 저가 현재가 시가 거래대금 거래대금 전일대비 이정도만
     * 보여주면 안될까? 체결강도랑"). 처음엔 말풍선의 설정(pf.tip)을 그대로 따라 거래량·이평 넷까지
     * 넣었는데, 일곱 자리 가격이 여섯 칸 들어가니 폰 폭에서 넘쳐 **가로 스크롤 밖으로 숨었다** —
     * 보이지 않는 정보는 없는 정보다. 그래서 띠는 설정과 무관하게 이 목록으로 고정한다.
     *
     * 체결강도는 **봉마다 있는 값이 아니라 지금 값**이라, 마지막 봉(오늘)을 짚었을 때만 붙인다.
     * 지난 봉에 오늘 체결강도를 달면 거짓말이다. 값이 캐시에 없으면 받아 온 뒤 같은 봉이면 다시 그린다.
     */
    /** 체결강도를 받아 온 뒤 「아직 그 봉인가」를 확인하려고 마지막으로 그린 봉 번호를 기억한다 */
    let barShownIdx = -1;
    /**
     * @param whole **한 봉이 아니라 구간 전체**를 묶어 보여 줄까 (2026-09-23).
     *
     * 분봉 차트에서 십자선을 안 짚고 있으면 여태 **마지막 1분 봉**을 보여 줬다. 1분 안에는
     * 값이 거의 안 움직이니 「시 193 · 고 193 · 저 193 · 현재 193」처럼 같은 숫자 넷이 떴다 —
     * 벤티지: "고가 저가 현재가 시가 이런걸 표현해야지". 일봉에서는 마지막 봉이 곧 그날이라
     * 멀쩡했는데(국내 화면은 잘 나왔다), 분봉에서만 무의미했던 것이다.
     *
     * 그래서 분봉이면 **받아 온 구간 전체**를 하나로 묶는다 — 시가는 첫 봉의 시가, 고·저는
     * 구간의 최고·최저, 현재는 마지막 종가. 「1일·분봉」이면 그게 곧 그날의 시고저현이다.
     *
     * ⚠️ 이때 등락률의 기준은 **첫 봉의 시가**다. 분봉 시리즈에는 전일 종가가 없어서 전일 대비를
     * 낼 수가 없다 — 없는 값을 지어내느니 기준을 바꾸고 그렇게 적는다(줄 머리에 「시가대비」).
     */
    const fillBar = (i: number, whole = false): void => {
      const bar = barRef.current;
      if (!bar) return;
      const rows = dataRef.current;
      const one = rows[i];
      if (!one) {
        bar.innerHTML = "";
        return;
      }
      barShownIdx = i;
      /* 묶을 때는 첫 봉의 시가·구간 최고·구간 최저·마지막 종가 */
      const cur = whole
        ? {
            ...one,
            open: rows[0].open,
            high: rows.reduce((m, r) => Math.max(m, r.high), rows[0].high),
            low: rows.reduce((m, r) => Math.min(m, r.low), rows[0].low),
            close: rows[rows.length - 1].close,
          }
        : one;
      const prev = whole ? undefined : rows[i - 1];
      /*
       * 기준: 봉 하나면 앞 봉 종가. 하루를 묶을 때는 **전일 종가가 있으면 그것**(해외 시트가 야후 meta 로 준다 —
       * 2026-09-24 SKHY 캡처: 큰 숫자는 −2.08% 전일 대비인데 띠는 −0.09% 시가대비라 "하나도 안 맞는" 것으로 보였다),
       * 없으면 첫 봉 시가(국내 분봉 — 전일 종가를 이 자리에서 모른다).
       */
      const pc = prevCloseRef.current;
      const base = prev ? prev.close : whole && pc != null && pc > 0 ? pc : cur.open;
      /*
       * 시·고·저에도 **전일 종가 대비 등락률**을 붙인다 (2026-09-22 — 벤티지: "시고저에도 등락률 표시
       * 해줘야지"). 고가 +5%·현재 +1% 면 「떴다가 밀렸다」가 숫자 둘로 바로 읽힌다 — 말풍선이
       * 늘 그렇게 보여 주던 것이고, 띠라고 뺄 이유가 없었다.
       */
      const cell = (label: string, v: number) =>
        `<span class="cb-c"><i>${label}</i><b class="${rateCls(v, base)}">${won(v)}</b>` +
        `<em class="cb-r ${rateCls(v, base)}">${rate(v, base)}</em></span>`;
      /*
       * 날짜는 연도를 뗀다 — 「2026/」 다섯 글자가 일곱 자리 가격 하나 자리를 먹는다.
       * 묶어서 볼 때는 **시각이 아니라 날짜**를 적고, 기준이 시가라는 것을 밝힌다.
       */
      const dateShort = whole
        ? `${tooltipDate(rows[rows.length - 1].time, false).replace(/^\d{4}\//, "")} ${pc != null && pc > 0 ? "전일대비" : "시가대비"}`
        : tooltipDate(cur.time, intraday).replace(/^\d{4}\//, "");
      /*
       * **지난 봉은 「현재」가 아니라 「종가」다** (2026-10-14 — 벤티지: "차트에서 지난날 봉
       * 클릭했을 때 현재가 아니라 종가라고 표현해 줘야지. 그리고 조회하는 당일 대비 몇 % 빠지거나
       * 오른 값인지도 표시해 주면 좋을 듯").
       *
       * 9/22 에 끝난 봉도 「현재」로 적고 있었다. 마지막 봉에서는 맞는 말이지만 지난 봉에서는
       * **틀린 말**이다 — 그날 장이 끝나며 정해진 값이니 종가다. 말이 틀리면 숫자도 못 믿는다.
       *
       * 그리고 지난 봉에는 **오늘 대비**를 한 줄 더 붙인다. 지난 봉의 등락률(앞 봉 대비)은
       * 「그날 얼마나 올랐나」인데, 차트를 뒤로 짚는 까닭은 대개 「그때 샀으면 지금 얼마인가」다.
       * 그 답이 없으면 머릿속으로 나눗셈을 해야 한다.
       */
      const last = rows[rows.length - 1];
      const isLast = i === rows.length - 1;
      const vsToday =
        !isLast && !whole && last && last.close > 0 && cur.close > 0
          ? ((last.close - cur.close) / cur.close) * 100
          : null;
      const head =
        `<span class="cb-d">${dateShort}</span>` +
        `<span class="cb-c cb-now"><i>${whole || isLast ? "현재" : "종가"}</i><b class="${rateCls(cur.close, base)}">${won(cur.close)}</b>` +
        `<em class="cb-r ${rateCls(cur.close, base)}">${rate(cur.close, base)}</em></span>` +
        (vsToday === null
          ? ""
          : `<span class="cb-c"><i>오늘대비</i><b class="${vsToday > 0 ? "up" : vsToday < 0 ? "down" : ""}">${vsToday > 0 ? "+" : ""}${vsToday.toFixed(2)}%</b></span>`) +
        cell("시", cur.open) +
        cell("고", cur.high) +
        cell("저", cur.low);

      const sub: string[] = [];
      if (cur.value !== undefined && cur.value > 0) {
        const eok = cur.value / 100;
        const amt = eok >= 10000 ? `${(eok / 10000).toFixed(1)}조` : `${Math.round(eok).toLocaleString("ko-KR")}억`;
        /* 전일 대비 — 앞 봉 거래대금과 견준다. 첫 봉이거나 앞 봉이 0 이면 못 낸다 */
        const pv = prev?.value;
        const vr = pv && pv > 0 ? ((cur.value - pv) / pv) * 100 : null;
        sub.push(
          `<span class="cb-c"><i>대금</i><b>${amt}</b>` +
            (vr === null ? "" : `<em class="cb-r ${vr > 0 ? "up" : vr < 0 ? "down" : ""}">${vr > 0 ? "+" : ""}${vr.toFixed(1)}%</em>`) +
            `</span>`,
        );
      }
      /* 체결강도(지금) — 마지막 봉일 때만. 캐시에 있으면 바로, 없으면 받아서 다시 그린다 */
      if (code && i === rows.length - 1) {
        const s = peekTickStrength(code);
        if (s === undefined) {
          /* `whole` 을 그대로 — 여기서 빠뜨려서 하루 묶음이 마지막 봉 하나로 바뀌었다 (2026-09-24 SKHY 캡처) */
          void getTickStrength(code).then(() => {
            if (barShownIdx === i) fillBar(i, whole);
          });
        } else if (s !== null) {
          sub.push(`<span class="cb-c"><i>체결강도</i><b class="${s > 100 ? "up" : s < 100 ? "down" : ""}">${s.toFixed(1)}</b></span>`);
        }
      }
      /* 내 매매가 있으면 그 봉에서만 덧붙인다 — 복기할 때 가장 먼저 보는 값이다 */
      const t = tradeInfoRef.current.get(tradeKey(cur.time));
      if (t?.buy) sub.push(`<span class="cb-c" style="color:${TRADE_COLOR.buy}"><i>B</i><b>${t.buy.toLocaleString("ko-KR")}주</b></span>`);
      if (t?.sell) sub.push(`<span class="cb-c" style="color:${TRADE_COLOR.sell}"><i>S</i><b>${t.sell.toLocaleString("ko-KR")}주</b></span>`);

      bar.innerHTML = `<div class="cb-line">${head}</div>` + (sub.length > 0 ? `<div class="cb-line cb-sub">${sub.join("")}</div>` : "");
    };
    fillBarRef.current = fillBar;

    const onMoveNow = (param: { time?: Time; point?: { x: number; y: number } }) => {
      const tip = tipRef.current;
      if (!tip) return;
      /*
       * **좁은지는 여기서 다시 잰다** (2026-09-22).
       *
       * 리사이저에서만 정하게 했더니 「창은 넓은데 차트 칸만 좁은」 경우(보드 카드)를 놓쳤다 —
       * 실측: 칸을 697→420 으로 줄여도 띠가 안 켜졌다. ResizeObserver 가 도는지에 판정을 맡긴 탓이다.
       *
       * 2026-09-21 까지의 코드는 이 값을 **십자선이 움직일 때마다** 셌기 때문에 늘 최신이었다.
       * 그 성질을 되살린다 — 두 번 읽을 뿐이라 값이 싸고, 어긋나면 그 자리에서 리사이저를 불러
       * 띠와 차트 높이까지 맞춘다(자가 치유).
       */
      const nowNarrow = window.innerWidth <= 720 || el.clientWidth < 520;
      if (nowNarrow !== narrowRef.current) resizeRef.current?.();
      const rows = dataRef.current;
      /*
       * **좌표가 없어도 정보는 띄운다** (2026-10-12 — 벤티지: "거래량이나 rsi 에서는
       * 안 나오네 선만 띄우고").
       *
       * 아래 칸에서 십자선이 오면 우리가 `setCrosshairPosition` 으로 옮긴 것이라
       * `param.point`(마우스 좌표)가 없다. 여기서 좌표가 없다고 통째로 돌아가 버리니
       * 선만 그어지고 값은 안 떴다. **좌표는 말풍선을 어디에 놓을지에만 필요하다** —
       * 무엇을 적을지는 `time` 하나로 정해진다. 좌표가 없으면 왼쪽 구석에 둔다.
       */
      if (!param.time || rows.length === 0) {
        tip.style.display = "none";
        barRef.current?.classList.remove("show");
        /* 십자선이 없으면 띠는 **마지막 봉**으로 — 자리만 먹는 빈 띠를 만들지 않는다 */
        if (narrowRef.current) fillBar(rows.length - 1, intraday);
        return;
      }
      const i = rows.findIndex((r) => timeValue(r.time) === timeValue(param.time as Time));
      if (i < 0) {
        tip.style.display = "none";
        if (narrowRef.current) fillBar(rows.length - 1, intraday);
        return;
      }
      /*
       * **좁으면 띠만 쓴다.** 말풍선은 아예 안 띄운다 — 둘 다 띄우면 봉을 가리는 문제가 그대로다.
       * 넓은 화면은 예전 그대로 구석 말풍선이다(거기서는 가릴 일이 없고, 이미 쓰던 방식이다).
       */
      if (narrowRef.current) {
        tip.style.display = "none";
        fillBar(i);
        const b = barRef.current;
        if (b) {
          const top = param.point ? param.point.y > el.clientHeight * 0.45 : true;
          b.classList.toggle("at-bottom", !top);
          b.classList.add("show");
        }
        return;
      }
      const cur = rows[i];
      const prev = rows[i - 1];
      // 첫 봉은 비교 대상이 없다 — 시가를 기준으로 삼는다 (0으로 나누는 것보다 낫다)
      const base = prev ? prev.close : cur.open;

      const row = (label: string, value: number) =>
        `<div class="ct-row"><span>${label}</span><b class="${rateCls(value, base)}">${won(value)}</b>` +
        `<i class="${rateCls(value, base)}">${rate(value, base)}</i></div>`;

      /* 백만원 → 억 (1조 넘으면 조). 전일 대비 %는 거래량과 같은 문법 */
      const valueEok = (mw: number): string => {
        const eok = mw / 100;
        return eok >= 10000 ? `${(eok / 10000).toFixed(1)}조` : `${Math.round(eok).toLocaleString("ko-KR")}억`;
      };
      const valueRate = (): string => {
        const pv = prev?.value;
        if (!pv || cur.value === undefined) return "";
        const r = ((cur.value - pv) / pv) * 100;
        return `${r > 0 ? "+" : ""}${r.toFixed(2)}%`;
      };
      const volRate =
        prev && prev.volume > 0
          ? `${cur.volume >= prev.volume ? "+" : ""}${(((cur.volume - prev.volume) / prev.volume) * 100).toFixed(2)}%`
          : "";

      const pf = prefsRef.current;
      const maRows = (pf.tip.includes("ma") ? pf.ma.filter((m) => m.on) : []).map((m) => {
        const series = sma(rows, m.period);
        const hit = series.find((p) => timeValue(p.time) === timeValue(cur.time));
        if (!hit) return "";
        const gap = ((hit.value - cur.close) / cur.close) * 100;
        return (
          `<div class="ct-row"><span><i class="ct-dot" style="background:${m.color}"></i>${m.period}</span>` +
          `<b>${won(hit.value)}</b>` +
          // 이격도는 따로 끌 수 있다 — 값만 보고 싶은 사람이 있다
          (pf.tip.includes("gap") ? `<i>${gap > 0 ? "+" : ""}${gap.toFixed(2)}%</i>` : "") +
          `</div>`
        );
      }).join("");

      /*
       * 말풍선에 무엇을 넣을지는 설정에서 고른다.
       * 다 켜면 열 줄이 넘어 봉을 가린다 — 필요한 것만 남기는 게 낫다.
       */
      tip.innerHTML =
        (name ? `<div class="ct-name">${name}${code ? `(${code})` : ""}</div>` : "") +
        `<div class="ct-date">${tooltipDate(cur.time, intraday)}</div>` +
        (pf.tip.includes("ohlc")
          ? row("시가", cur.open) + row("고가", cur.high) + row("저가", cur.low)
          : "") +
        // 종가는 늘 보인다. 이것까지 끄면 말풍선을 띄울 이유가 없다
        row("종가", cur.close) +
        /* 복기 — 이 봉에서 내가 산 것·판 것 (B/S 동그라미의 속뜻) */
        (() => {
          const t = tradeInfoRef.current.get(tradeKey(cur.time));
          if (!t) return "";
          const avg = (amt: number, q: number) => (q > 0 ? Math.round(amt / q).toLocaleString("ko-KR") : "");
          return (
            `<div class="ct-sub">내 매매</div>` +
            (t.buy > 0 ? `<div class="ct-row"><span style="color:${TRADE_COLOR.buy}">B 매수</span><b style="color:${TRADE_COLOR.buy}">${t.buy.toLocaleString("ko-KR")}주</b><i>@${avg(t.buyAmt, t.buy)}${t.buyN > 1 ? ` · ${t.buyN}건` : ""}</i></div>` : "") +
            (t.sell > 0 ? `<div class="ct-row"><span style="color:${TRADE_COLOR.sell}">S 매도</span><b style="color:${TRADE_COLOR.sell}">${t.sell.toLocaleString("ko-KR")}주</b><i>@${avg(t.sellAmt, t.sell)}${t.sellN > 1 ? ` · ${t.sellN}건` : ""}</i></div>` : "")
          );
        })() +
        (pf.tip.includes("volume")
          ? /* `ct-wide` — 숫자가 길어 좁은 화면 두 칸 격자에선 한 줄을 다 쓴다 (2026-09-21) */
            `<div class="ct-row ct-wide"><span>거래량</span><b>${won(cur.volume)}</b><i>${volRate}</i></div>` +
            (cur.value !== undefined && cur.value > 0
              ? `<div class="ct-row ct-wide"><span>거래대금</span><b>${valueEok(cur.value)}</b><i>${valueRate()}</i></div>`
              : "")
          : "") +
        (maRows ? `<div class="ct-sub">가격 이동평균</div>${maRows}` : "");

      /*
       * 여기 오는 것은 **넓은 화면뿐이다** (2026-09-22). 좁을 때는 위에서 띠로 보내고 돌아갔다.
       *
       * 2026-09-21 에는 좁은 화면도 이 상자를 두 칸 격자로 눕혀 바닥에 붙였는데, 상자가 차트 **위에**
       * 있는 한 가리는 것은 그대로였다(58% 상한 = 봉의 58% 를 가린다는 뜻). 이제 차트 밖 띠가 맡는다.
       */
      tip.classList.remove("is-narrow");
      tip.style.display = "block";
      /*
       * ⚠️ **커서를 따라다니지 않는다.**
       *
       * 예전엔 커서 오른쪽 16px 에 붙였다. 그런데 말풍선을 띄우는 이유가 **그 봉을
       * 보려고** 인데, 바로 그 자리에 상자가 뜨니 봉과 그 옆 몇 개가 통째로 가려졌다.
       * 이동평균까지 켜면 열 줄이 넘어 차트 절반을 덮었다.
       *
       * 커서가 있는 **반대쪽 구석**에 붙박이로 둔다. 왼쪽 봉을 보면 오른쪽에, 오른쪽
       * 봉을 보면 왼쪽에 뜨므로 보려는 자리는 언제나 비어 있다. 상자가 안 움직이니
       * 눈이 따라다니지 않아도 되는 것도 덤이다.
       */
      tip.style.right = "auto";
      tip.style.bottom = "auto";
      const w = tip.offsetWidth;
      const px = param.point?.x;
      const left = px === undefined ? 8 : px < el.clientWidth / 2 ? el.clientWidth - w - 8 : 8;
      tip.style.left = `${Math.max(4, left)}px`;
      tip.style.top = "8px";
    };
    /*
     * **확대·이동 중엔 말풍선을 쉰다 · 그려도 한 프레임에 한 번** (2026-12-21 — 벤티지: "차트에서 스크롤
     * 하니깐 차트 확대 축소 옆으로 옮기기가 좀 딜레이 생기는데").
     *
     * 십자선은 휠을 굴리거나 끄는 동안에도 매 이벤트 움직인다. 그때마다 말풍선 innerHTML 을 새로 짓고
     * `offsetWidth`·`clientWidth` 를 읽었다 — 읽는 순간 브라우저가 **페이지 전체 배치를 다시 계산**한다.
     * 한 칸짜리 화면에선 안 보이지만 보드(표·차트 수십 개)에선 그게 매번 무거워 확대가 끌렸다.
     *  · 휠·끌기 중(마지막 움직임 + 180ms)엔 말풍선을 숨기고 아무것도 안 잰다
     *  · 그 밖에도 여러 번 와도 **다음 프레임에 마지막 것 하나만** 그린다
     */
    let movePending: { time?: Time; point?: { x: number; y: number } } | null = null;
    let moveRaf = 0;
    let busyUntil = 0;
    const onMove = (param: { time?: Time; point?: { x: number; y: number } }) => {
      movePending = param;
      if (moveRaf) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        const p = movePending;
        movePending = null;
        /*
         * **「없애라」는 쉬는 중에도 버리지 않는다** (2026-12-24 — 벤티지: "선택해제해도 저 박스가 안 없어지네").
         * 폰에서 탭할 때 손가락이 1~2px 만 흔들려도 위 `markBusy` 가 걸리고, 그 180ms 안에 온 해제 신호를
         * 버려서 값 띠만 남았다. 해제는 다시 오지 않으므로 한 번 버리면 끝까지 떠 있는다.
         */
        if (!p || (p.time && performance.now() < busyUntil)) return;
        onMoveNow(p);
      });
    };
    const markBusy = () => {
      busyUntil = performance.now() + 180;
      const tip = tipRef.current;
      if (tip && tip.style.display !== "none") tip.style.display = "none";
    };
    const onPtrMove = (e: PointerEvent) => {
      /* 길게 눌러 값을 짚는 중(띠가 떠 있음)이면 끌기가 아니라 **훑기**다 — 쉬면 띠가 옛 봉 값에 멈춘다 */
      if (e.pointerType === "touch" && barRef.current?.classList.contains("show")) return;
      if (e.buttons & 1) markBusy();
    };
    el.addEventListener("wheel", markBusy, { passive: true });
    el.addEventListener("pointermove", onPtrMove, { passive: true });
    tipMoveRef.current = onMove;
    chart.subscribeCrosshairMove(onMove);

    /*
     * 높이는 **ref 에서 읽는다** — 이 클로저는 차트가 살아 있는 동안 그대로라
     * `height` 를 직접 읽으면 만들 때의 값에 갇힌다(위 heightRef 주석 참고).
     */
    const resize = () => {
      const w = el.clientWidth;
      /*
       * **좁은지 여기서 한 번만 판정한다** (2026-09-22). 문턱은 9/21 것 그대로다 —
       * 창이 넓어도 차트 칸이 좁을 수 있어(보드 카드) 창 폭과 칸 폭을 둘 다 본다.
       *
       * 띠는 차트 **밖**에 있으므로 그만큼 캔버스를 줄여야 전체 높이가 그대로다. 안 빼면
       * 전체화면처럼 높이를 화면에 맞춰 준 곳에서 띠 높이만큼 넘쳐 스크롤이 생긴다.
       */
      const narrow = window.innerWidth <= 720 || el.clientWidth < 520;
      narrowRef.current = narrow;
      const bar = barRef.current;
      if (bar) {
        bar.classList.toggle("on", narrow);
        /* 띠를 막 켰는데 비어 있으면 마지막 봉으로 채운다 — 빈 띠가 자리만 먹지 않게 */
        if (narrow && !bar.innerHTML) fillBarRef.current?.(dataRef.current.length - 1, intraday);
        if (!narrow) bar.innerHTML = "";
      }
      /* 띠는 이제 차트 **위에** 뜬다(짚을 때만) — 높이를 안 먹는다 (2026-12-04) */
      const barH = 0;
      /* 아래 칸 몫을 빼고 남는 것이 봉 차트 — 전체 높이는 예전 그대로다 */
      const p = paneHeights(heightRef.current, prefs.rsiOn, ownShown);
      /*
       * **사이 줄도 자리를 먹는다** (2026-10-12 — 벤티지: "크게 했을 때 밑에가 잘려버리네").
       *
       * 칸 높이만 빼고 그 사이의 줄은 안 뺐다. 줄 둘이 12px 인데, 전체화면처럼 **높이를
       * 정확히 맞춰 준 자리**에서는 그 12px 이 그대로 넘쳐 맨 아래 칸(RSI)이 잘렸다.
       * 차트 밖에 있는 것은 전부 빼야 한다 — 띠(barH)를 뺐던 것과 같은 까닭이다.
       */
      const splitH = SPLIT_H * (1 + (prefs.rsiOn ? 1 : 0) + (ownShown ? 1 : 0));
      /* 범례 줄 — 이평·RSI 를 켜면 두 줄이 되기도 한다. 재서 뺀다 */
      const legH = legendRef.current?.offsetHeight ?? 0;
      /* 지분 칸 이름표 줄 — 선 위에 얹지 않고 칸 위 한 줄로 뺐다(2026-12-04). 그만큼 봉 차트에서 뺀다 */
      const chipsH = ownChipsRef.current?.offsetHeight ?? 0;
      chart.applyOptions({
        width: w,
        height: Math.max(120, heightRef.current - barH - legH - p.vol - p.rsi - p.own - splitH - chipsH),
      });
      volChartRef.current?.applyOptions({ width: w, height: p.vol });
      rsiChartRef.current?.applyOptions({ width: w, height: p.rsi });
      ownChartRef.current?.applyOptions({ width: w, height: p.own });
      /*
       * **폭이 크게 달라지면 봉을 다시 채운다** (2026-08-27).
       *
       * 봉 간격(barSpacing)은 폭이 변해도 그대로라, 좁은 칸에서 보던 차트를
       * 전체화면으로 키우면 **봉이 오른쪽 끝에만 몰리고 왼쪽이 텅 빈다.**
       * 세로로 긴 모니터에서 특히 심했다 — 폭이 세 배 가까이 뛰니 그림의 3분의 2가
       * 빈 공간이었다.
       *
       * 문턱을 둔다: 조금씩 흔들리는 폭(스크롤바 유무, 창 미세 조정)에까지 맞추면
       * 사람이 확대해 둔 구간이 자꾸 풀린다. 1.25배 이상 벌어질 때만 맞춘다.
       */
      const prev = lastWidthRef.current;
      if (w > 0) {
        if (prev > 0 && (w / prev > 1.25 || prev / w > 1.25)) fitDefault(chart, w);
        lastWidthRef.current = w;
      }
    };
    /*
     * **시간축을 하나처럼 묶는다** (2026-10-12).
     *
     * 차트를 셋으로 나눈 값은 축이 셋이라는 것인데, 시간축까지 셋이면 확대·이동이 따로 놀아
     * 세 칸이 다른 날을 보여 준다. 봉 차트에서 보이는 구간이 바뀌면 아래 칸들을 같은 구간으로
     * 맞춘다. 아래 칸은 손으로 못 움직이게 해 뒀으므로(`handleScroll/Scale: false`)
     * 한쪽 방향만 묶으면 되고, 그래서 되먹임 고리가 아예 안 생긴다 — 깃발로 막을 일이 없다.
     */
    const panes = () => [volChartRef.current, rsiChartRef.current, ownChartRef.current].filter(Boolean) as IChartApi[];
    const syncRange = () => {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (!r) return;
      for (const ch of panes()) ch.timeScale().setVisibleLogicalRange(r);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(syncRange);
    /*
     * 십자선도 따라간다 — 봉 위에서 어느 날을 짚었는지 아래 칸에서도 보여야
     * 「그날 거래량이 얼마였나」를 눈으로 잇는다. 세로선만 쓰므로 가격은 아무 값이나 된다.
     */
    /*
     * **어느 칸에 올려도 세 칸이 같이 움직인다** (2026-10-12 고침 — 벤티지: "거래량이나
     * RSI 에서는 그게 안 먹네").
     *
     * 처음엔 봉 차트에서만 구독해 아래로 내려보냈다. 그런데 거래량 막대를 짚어 보는 일이
     * 그만큼 잦고, 그때 **봉이 어디였는지**가 같이 보여야 뜻이 산다. 세 칸 다 구독해서
     * 어느 쪽에서 움직이든 나머지 둘에 옮긴다.
     *
     * ⚠️ `setCrosshairPosition` 은 **구독을 다시 깨운다.** 그대로 두면 셋이 서로를 끝없이
     * 깨운다 — 깃발을 들고 옮기는 동안의 호출은 무시한다.
     */
    let syncing = false;
    const allCharts = (): { ch: IChartApi; ser: () => ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Histogram"> | null }[] => [
      { ch: chart, ser: () => candleRef.current },
      ...(volChartRef.current ? [{ ch: volChartRef.current, ser: () => volRef.current }] : []),
      ...(rsiChartRef.current ? [{ ch: rsiChartRef.current, ser: () => rsiRef.current }] : []),
      /* 지분 칸 — 십자선은 켜져 있는 첫 선에 건다(꺼진 선에 걸면 안 보인다) */
      ...(ownChartRef.current
        ? [{
            ch: ownChartRef.current,
            ser: () => {
              const on = OWN_LINES.find((l) => prefsRef.current[l.pref] && ownSerRef.current[l.key]);
              return on ? ownSerRef.current[on.key] ?? null : null;
            },
          }]
        : []),
    ];
    const wireCrosshair = () => {
      for (const { ch } of allCharts()) {
        ch.subscribeCrosshairMove((param) => {
          if (syncing) return;
          syncing = true;
          try {
            for (const other of allCharts()) {
              if (other.ch === ch) continue;
              if (!param.time) other.ch.clearCrosshairPosition();
              else {
                const ser = other.ser();
                /*
                 * 라이브러리가 「Value is null」을 던진다 (2026-12-10 — 벤티지: 확대·축소하다 종목 상세가 멈춤).
                 * 그 칸 시간축에 이 날이 없거나, 보이는 구간에 그 선 값이 하나도 없으면(지분 선이 빈 구간)
                 * 안에서 ensureNotNull 이 터진다. 데이터 갱신 중에 불리면 React 가 받아 화면이 통째로 멈춘다.
                 * 십자선 하나 못 옮긴다고 화면을 죽일 일은 아니다 — 그 칸만 지운다.
                 */
                if (ser) {
                  try {
                    other.ch.setCrosshairPosition(0, param.time, ser);
                  } catch {
                    other.ch.clearCrosshairPosition();
                  }
                }
              }
            }
            /*
             * 말풍선·띠는 **손으로 부른다.** 봉 차트에 십자선을 옮겨 놓으면 그쪽 구독이
             * 알아서 깨어날 줄 알았는데 안 깨어난다 — 그래서 선만 긋고 값은 안 떴다.
             * 봉 차트에서 온 움직임은 제 구독이 이미 처리하므로 그때는 건드리지 않는다.
             */
            if (ch !== chart) tipMoveRef.current?.({ time: param.time });
          } finally {
            syncing = false;
          }
        });
      }
    };

    wireCrosshair();

    /*
     * **박스가 떠 있을 때 어디든 톡 치면 닫힌다** (2026-12-24). 라이브러리는 「길게 누른 그 칸」을 다시 쳤을
     * 때만, 그것도 손가락이 안 미끄러졌을 때만 풀어 준다 — 거래량 칸이나 차트 바깥을 치면 남았다.
     * 손을 떼는 순간 풀리게 잠깐 바꿨다가 되돌린다(훑는 동안엔 그대로 남아야 해서 늘 켜 두지는 않는다).
     */
    let tapFrom: { x: number; y: number; at: number } | null = null;
    let tapTimer: ReturnType<typeof setTimeout> | undefined;
    const showing = () => Boolean(barRef.current?.classList.contains("show")) || (tipRef.current?.style.display ?? "none") !== "none";
    const setExit = (exitMode: TrackingModeExitMode) => {
      for (const { ch } of allCharts()) ch.applyOptions({ trackingMode: { exitMode } });
    };
    /**
     * 짚던 칸이 아닌 곳을 쳤으면 그 칸은 손 뗀 걸 모른다 — 다음 길게 누르기가 한 번 헛돈다. 풀어 주는
     * 공개 함수가 없어서 그 칸에 짧은 터치를 한 번 흘려 준다. 그리기 도구가 켜져 있으면 점이 찍히므로 안 한다.
     */
    /** 손가락이 닿았던 칸들. 십자선 신호로 세면 안 된다 — 실시간 갱신이 옮겨 받은 칸에서도 신호를 낸다 */
    const touched = new Set<HTMLElement>();
    const releaseTracking = (hit: EventTarget | null) => {
      if (toolRef.current === "none") {
        for (const box of touched) if (!(hit instanceof Node && box.contains(hit))) releaseOne(box);
      }
      touched.clear();
    };
    const releaseOne = (box: HTMLElement) => {
      if (!box.isConnected) return;
      const cv = [...box.querySelectorAll("canvas")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
      const top = cv?.parentElement ? [...cv.parentElement.querySelectorAll("canvas")].pop() : cv;
      if (!top) return;
      try {
        const q = top.getBoundingClientRect();
        const touch = new Touch({ identifier: 987_654, target: top, clientX: q.left + q.width / 2, clientY: q.top + q.height / 2 });
        top.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
        top.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch] }));
      } catch {
        /* Touch 를 못 만드는 브라우저 — 다음 길게 누르기가 한 번 헛돌 뿐이다 */
      }
    };
    const onTapDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        const box = allCharts().map(({ ch }) => ch.chartElement()).find((b) => e.target instanceof Node && b.contains(e.target));
        if (box) touched.add(box);
      }
      tapFrom = e.pointerType === "touch" && e.isPrimary && showing() ? { x: e.clientX, y: e.clientY, at: performance.now() } : null;
    };
    const onTapUp = (e: PointerEvent) => {
      const from = tapFrom;
      tapFrom = null;
      if (!from || performance.now() - from.at > 300 || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 12) return;
      setExit(TrackingModeExitMode.OnTouchEnd);
      clearTimeout(tapTimer);
      const hit = e.target;
      tapTimer = setTimeout(() => {
        releaseTracking(hit);
        setExit(TrackingModeExitMode.OnNextTap);
        for (const { ch } of allCharts()) ch.clearCrosshairPosition();
        onMove({});
      }, 60);
    };
    document.addEventListener("pointerdown", onTapDown, true);
    document.addEventListener("pointerup", onTapUp, true);

    resizeRef.current = resize;
    lastWidthRef.current = el.clientWidth;
    window.addEventListener("resize", resize);
    /*
     * **칸이 자리를 잡으면 다시 잰다** (2026-08-27).
     *
     * 폭은 `createChart` 때의 `clientWidth` 로 굳고, 그 뒤엔 창 크기 변화(resize)나
     * `sizeTick` 이 와야만 다시 쟀다. 그런데 화면이 **뜬 뒤에 자리를 잡는** 경우가
     * 있다 — 엑셀 모드의 데일리 리포트가 그랬다: 처음 렌더에 폭이 0이라 캔버스가
     * 기본값(300×150)으로 굳고 **차트가 통째로 안 보였다**(일반 모드는 우연히
     * 처음부터 폭이 있어서 멀쩡했다). 컨테이너를 직접 지켜보면 그 창이 닫힌다.
     */
    /*
     * **숨겨졌다 돌아오면 다시 맞춘다** (2026-09-08 — 벤티지 "보드에 차트 띄워놓고 다른탭
     * 다녀오면 차트가 이렇게 좁아지거든").
     *
     * 탭을 떠나면 칸이 display:none 이 되어 폭이 0 이다. 그동안 실시간 봉이 계속
     * 들어오는데, 폭 0 인 차트에 봉을 밀어 넣으면 보이는 구간이 오른쪽 끝으로 쏠린다.
     * 돌아오면 폭은 **떠나기 전과 같아서** 위의 1.25배 문턱에 안 걸리고, 그대로
     * 왼쪽이 텅 빈 채 남았다. 0 을 거쳐 왔는지를 따로 기억해 두고, 그때는 문턱과 무관하게
     * 다시 채운다.
     */
    let wasHidden = false;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w === 0) {
        wasHidden = true;
        return;
      }
      resize();
      if (wasHidden) {
        wasHidden = false;
        fitDefault(chart, w);
      }
    });
    ro.observe(el);
    /*
     * **띠도 지켜본다** (2026-09-22).
     *
     * 띠는 차트 밖이라 그 높이만큼 캔버스를 줄여야 하는데, 띠 높이는 **나중에 정해진다** —
     * 차트가 만들어지는 순간에는 봉 데이터가 아직 없어서 띠가 빈 채 0px 이고, 데이터가 들어온
     * 뒤에야 두 줄이 된다. 그 순간 컨테이너(`el`) 크기는 안 바뀌니 위 RO 는 안 깨어난다.
     * 실측: 첫 화면에서 띠는 떴는데 차트가 안 줄어 전체가 39px 길어졌다.
     *
     * 띠를 같이 관찰하면 채워지는 순간·이평을 켜고 끄는 순간에 알아서 다시 맞는다.
     * (띠 높이 변화 → 캔버스 높이 변화 → `el` RO → 같은 값이라 한 번에 멎는다.)
     */
    if (barRef.current) ro.observe(barRef.current);
    /* 범례도 같은 까닭으로 — 이평을 켜고 끄면 줄 수가 바뀐다 */
    if (legendRef.current) ro.observe(legendRef.current);
    /*
     * **한 번은 손으로 부른다** (2026-09-22).
     *
     * 리사이저가 띠를 켜고 차트 높이에서 띠 몫을 빼는데, 그때까지는 `createChart` 때의 높이 그대로다.
     * 실측: 폰 폭으로 새로 열면 **띠가 꺼진 채로 떠 있다가** 창을 한 번 흔들어야 켜졌다 —
     * ResizeObserver 첫 콜백이 폭 0 일 때는 `wasHidden` 만 세우고 돌아가기 때문이다(그 윗줄).
     * 관찰만 걸어 두고 첫 상태를 안 맞춘 것이 화근이라, 걸자마자 한 번 맞춘다.
     * 폭이 아직 0 이면 아무 일도 안 하고, 자리를 잡는 순간 RO 가 다시 부른다.
     */
    resize();

    fitted.current = false;
    hiLineRef.current = null;
    loLineRef.current = null;
    // 그리기 계층 — 옛 차트의 수평선 핸들은 chart.remove 로 같이 죽었다. 다시 건다
    drawHRef.current = [];
    setChartEpoch((e) => e + 1);
    return () => {
      if (moveRaf) cancelAnimationFrame(moveRaf);
      clearTimeout(tapTimer);
      document.removeEventListener("pointerdown", onTapDown, true);
      document.removeEventListener("pointerup", onTapUp, true);
      el.removeEventListener("wheel", markBusy);
      el.removeEventListener("pointermove", onPtrMove);
      window.removeEventListener("resize", resize);
      ro.disconnect();
      chart.remove();
      volChartRef.current?.remove();
      rsiChartRef.current?.remove();
      ownChartRef.current?.remove();
      chartRef.current = null;
      volChartRef.current = null;
      rsiChartRef.current = null;
      ownChartRef.current = null;
      ownSerRef.current = {};
      candleRef.current = null;
      maRefs.current = [];
      volRef.current = null;
    };
    // maKey·볼린저·RSI 설정이 바뀌면 시리즈 구성과 띠 나눔이 달라지므로 차트를 다시 만든다
  }, [intraday, theme, name, code, maKey, prefs.bbOn, prefs.rsiOn, ownShown, prefs.bbMidOn, prefs.bbUpperColor, prefs.bbLowerColor, prefs.bbMidColor, prefs.rsiSignalOn, prefs.rsiColor, prefs.rsiSignalColor, prefs.rsiHigh, prefs.rsiLow]);

  /*
   * ── 그리기: 클릭·미리보기·화면 이동 구독 (차트가 새로 태어날 때마다) ──
   */
  useEffect(() => {
    const chart = chartRef.current;
    const series = candleRef.current;
    const el = containerRef.current;
    if (!chart || !series || !el) return;
    const ts = chart.timeScale();

    /* x 좌표 → 가장 가까운 봉의 time. coordinateToTime 은 봉 밖에서 null 이라 논리축으로 잰다 */
    const timeAt = (x: number): Time | null => {
      const l = ts.coordinateToLogical(x);
      if (l === null) return null;
      const rows = dataRef.current;
      if (rows.length === 0) return null;
      const i = Math.min(rows.length - 1, Math.max(0, Math.round(l)));
      return rows[i]?.time ?? null;
    };

    const onClick = (param: MouseEventParams) => {
      const t = toolRef.current;
      if (t === "none" || !param.point || !code) return;
      const price = series.coordinateToPrice(param.point.y);
      if (price === null) return;
      if (t === "hline") {
        saveDrawRef.current([...drawingsRef.current, { k: "h", p: price }]);
        return;
      }
      if (t === "measure") {
        const time = timeAt(param.point.x);
        if (time === null) return;
        const m = measureRef.current;
        if (!m || m.b) measureRef.current = { a: { t: time, p: price }, b: null };
        else m.b = { t: time, p: price };
        redrawRef.current();
        return;
      }
      // 추세선 — 첫 클릭은 점만 찍고, 두 번째 클릭에 선이 된다
      if (!param.time) return;
      if (!pendingRef.current) {
        pendingRef.current = { t: param.time, p: price };
        redrawRef.current();
      } else {
        const a = pendingRef.current;
        pendingRef.current = null;
        previewRef.current = null;
        saveDrawRef.current([
          ...drawingsRef.current,
          { k: "t", a, b: { t: param.time, p: price } },
        ]);
      }
    };
    const onMove = (param: MouseEventParams) => {
      const m = measureRef.current;
      const measuring = toolRef.current === "measure" && m && !m.b;
      if (!pendingRef.current && !measuring) return;
      previewRef.current = param.point ? { x: param.point.x, y: param.point.y } : null;
      redrawRef.current();
    };
    const onRange = () => redrawRef.current();

    chart.subscribeClick(onClick);
    chart.subscribeCrosshairMove(onMove);
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    /* ── 선택·끌기 — 도구를 꺼 둔 상태에서 선을 잡는다 ── */
    const dist = (x: number, y: number, x2: number, y2: number) => Math.hypot(x - x2, y - y2);
    const distToSeg = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
      return dist(px, py, x1 + u * dx, y1 + u * dy);
    };
    const hitTest = (x: number, y: number): { idx: number; part: "h" | "a" | "b" | "body" } | null => {
      const items = drawingsRef.current;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const d = items[i];
        if (d.k === "h") {
          const y0 = series.priceToCoordinate(d.p);
          if (y0 !== null && Math.abs(y - y0) <= 6) return { idx: i, part: "h" };
          continue;
        }
        const x1 = ts.timeToCoordinate(d.a.t);
        const y1 = series.priceToCoordinate(d.a.p);
        const x2 = ts.timeToCoordinate(d.b.t);
        const y2 = series.priceToCoordinate(d.b.p);
        if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
        if (dist(x, y, x1, y1) <= 8) return { idx: i, part: "a" };
        if (dist(x, y, x2, y2) <= 8) return { idx: i, part: "b" };
        if (distToSeg(x, y, x1, y1, x2, y2) <= 5) return { idx: i, part: "body" };
      }
      return null;
    };

    const onDragMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      const items = dragDraftRef.current;
      if (!st || !items) return;
      const rect = el.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      if (!st.moved && Math.abs(x - st.startX) + Math.abs(y - st.startY) < 3) return;
      st.moved = true;
      const d = items[st.idx];
      if (d.k === "h") {
        const p = series.coordinateToPrice(y);
        if (p !== null) {
          items[st.idx] = { k: "h", p };
          drawHRef.current[st.hIndex]?.applyOptions({ price: p });
          redrawRef.current();
        }
        return;
      }
      const moveTo = (pt: { t: Time; p: number }, nx: number, ny: number) => {
        const t = timeAt(nx);
        const p = series.coordinateToPrice(ny);
        return { t: t ?? pt.t, p: p ?? pt.p };
      };
      if (st.part === "a") d.a = moveTo(d.a, x, y);
      else if (st.part === "b") d.b = moveTo(d.b, x, y);
      else {
        const dx = x - st.startX;
        const dy = y - st.startY;
        d.a = moveTo(d.a, st.ax + dx, st.ay + dy);
        d.b = moveTo(d.b, st.bx + dx, st.by + dy);
      }
      redrawRef.current();
    };
    const onDragUp = () => {
      const st = dragStateRef.current;
      const items = dragDraftRef.current;
      window.removeEventListener("pointermove", onDragMove);
      window.removeEventListener("pointerup", onDragUp);
      chart.applyOptions(scrollOptions(lockRef.current));
      dragStateRef.current = null;
      if (st?.moved && items) saveDrawRef.current(items);
      dragDraftRef.current = null;
      redrawRef.current();
    };
    const onDown = (ev: PointerEvent) => {
      if (!code || toolRef.current !== "none") return;
      const rect = el.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      const hit = hitTest(x, y);
      if (!hit) {
        if (selectedRef.current !== null) {
          setSelectedIdx(null);
          // 다음 프레임에 지운다 — state 반영 전이라 ref 로 즉시 그리면 옛 선택이 남는다
          requestAnimationFrame(() => redrawRef.current());
        }
        return;
      }
      /* 차트 이동을 뺏는다 — 선을 끄는 동안 차트가 같이 끌리면 안 된다 */
      ev.preventDefault();
      ev.stopPropagation();
      setSelectedIdx(hit.idx);
      selectedRef.current = hit.idx;
      const items = drawingsRef.current.map((d) =>
        d.k === "t" ? { k: "t" as const, a: { ...d.a }, b: { ...d.b } } : { ...d },
      ) as DrawItem[];
      dragDraftRef.current = items;
      const d = items[hit.idx];
      let ax = 0;
      let ay = 0;
      let bx = 0;
      let by = 0;
      if (d.k === "t") {
        ax = ts.timeToCoordinate(d.a.t) ?? 0;
        ay = series.priceToCoordinate(d.a.p) ?? 0;
        bx = ts.timeToCoordinate(d.b.t) ?? 0;
        by = series.priceToCoordinate(d.b.p) ?? 0;
      }
      dragStateRef.current = {
        idx: hit.idx,
        part: hit.part,
        hIndex: items.slice(0, hit.idx).filter((q) => q.k === "h").length,
        startX: x,
        startY: y,
        ax,
        ay,
        bx,
        by,
        moved: false,
      };
      chart.applyOptions({
        handleScroll: { vertTouchDrag: false, horzTouchDrag: false, pressedMouseMove: false, mouseWheel: false },
      });
      window.addEventListener("pointermove", onDragMove);
      window.addEventListener("pointerup", onDragUp);
      redrawRef.current();
    };
    el.addEventListener("pointerdown", onDown, true);

    /*
     * 오른쪽 클릭 = 그리기 마침. 도구가 꺼져 있고 찍다 만 것도 없으면 브라우저 메뉴를
     * 그대로 둔다 — 아무것도 안 하는데 메뉴까지 막으면 「오른쪽 클릭이 고장났다」로 읽힌다.
     */
    const onCtx = (ev: MouseEvent) => {
      if (toolRef.current === "none" && !pendingRef.current && !measureRef.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      finishDrawRef.current();
    };
    el.addEventListener("contextmenu", onCtx);

    return () => {
      chart.unsubscribeClick(onClick);
      chart.unsubscribeCrosshairMove(onMove);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("pointermove", onDragMove);
      window.removeEventListener("pointerup", onDragUp);
    };
  }, [chartEpoch, code]);

  /*
   * ── 그리기: 저장된 선을 실제로 얹는다 (선이 바뀌거나 차트가 새로 태어나면) ──
   * 수평선은 priceLine 으로(축에 값도 뜬다), 추세선은 캔버스로.
   */
  useEffect(() => {
    const series = candleRef.current;
    if (!series) return;
    for (const h of drawHRef.current) series.removePriceLine(h);
    drawHRef.current = drawings
      .filter((d): d is Extract<DrawItem, { k: "h" }> => d.k === "h")
      .map((d) =>
        series.createPriceLine({
          price: d.p,
          color: drawColor(theme),
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: "",
        }),
      );
    redrawRef.current();
    return () => {
      // 차트가 통째로 사라질 때는 핸들도 같이 죽는다 — removePriceLine 을 부를 필요도,
      // 부를 수도 없다(이미 없는 차트다). 다음 effect 실행이 새로 그린다.
    };
  }, [drawings, chartEpoch, theme, candles, selectedIdx]);

  /*
   * 높이만 바뀌었을 때.
   *
   * 차트를 다시 만들면 확대해 둔 구간과 스크롤 자리가 풀린다 — 전체화면으로 들어갔다
   * 나올 때마다 보던 자리를 잃으면 전체화면이 방해가 된다. 옵션만 갈아끼운다.
   */
  useEffect(() => {
    const el = containerRef.current;
    if (!chartRef.current || !el) return;
    /*
     * ⚠️ **여기서 봉 차트에 전체 높이를 주면 안 된다** (2026-10-12 — 벤티지: "폰에서
     * 크게 보기 할 때 이렇게 된다 밑에가 잘려").
     *
     * 예전엔 차트가 하나뿐이라 「전체 높이 = 봉 차트 높이」였고 이 줄이 맞았다. 칸이
     * 생기면서 그 둘이 달라졌는데 이 길만 옛 셈으로 남아, 봉 차트가 전체 높이를 다
     * 가져가고 아래 칸이 밖으로 밀렸다. **높이가 바뀔 때만 지나는 길**이라 전체화면을
     * 켜고 끄는 자리에서만 드러났다 — 평소 화면에서는 안 보였다.
     *
     * 높이를 나누는 셈은 `resize` 한 곳에만 둔다. 같은 셈을 두 군데 적으면 오늘처럼
     * 한쪽만 고쳐지는 날이 온다 — 이미 그 날이었다.
     */
    resizeRef.current?.();

    /*
     * 폭이 0 이면 아무것도 안 그려진다 — **까만 화면이 된다.**
     *
     * 전체화면으로 들어가는 순간처럼 자리가 아직 안 잡힌 때가 있다. 그때 한 번 더 잰다.
     * 타이머를 쓴다 — ResizeObserver 나 rAF 는 그리지 않는 탭에서 굶는다(겪었다).
     */
    const t = window.setTimeout(() => {
      if ((containerRef.current?.clientWidth ?? 0) > 0) resizeRef.current?.();
    }, 80);
    return () => clearTimeout(t);
  }, [height, sizeTick]);

  /*
   * ── 지분·공매도 칸 값 (2026-12-03) ──
   *
   * **봉 시간에 붙인다.** 원장 날짜(YYYYMMDD)를 봉의 날짜와 맞대 그 봉의 `time` 을 쓰고, 값이
   * 없는 봉은 `{ time }` 빈 점으로 채운다 — RSI 와 같은 까닭이다(칸끼리 논리 인덱스로 구간을
   * 맞추므로 배열 길이가 봉과 다르면 칸이 통째로 밀린다).
   */
  useEffect(() => {
    if (!ownShown) return;
    const sers = ownSerRef.current;
    if (!sers.fgn || candles.length === 0) return;
    const byDay = (rows?: { d: string; v: number }[]) => new Map((rows ?? []).map((r) => [Number(r.d), r.v]));
    const fgn = byDay(ownership?.fgn);
    const org = byDay(ownership?.org);
    const short = byDay(ownership?.short);
    const loan = byDay(ownership?.loan);
    const shares = ownership?.shares ?? null;
    const out: Record<OwnKey, ({ time: Time; value: number } | { time: Time })[]> = { fgn: [], org: [], short: [], loan: [] };
    let cum: number | null = null; // 기관 누적 주식 수 — 원장 첫날부터
    /* 공매도는 5일 평균 — 하루 값은 톱니처럼 튀어 다른 선을 다 덮었다 (2026-12-03 2차) */
    const shortWin: number[] = [];
    for (const b of candles) {
      const day = timeValue(b.time);
      const push = (k: OwnKey, v: number | null | undefined) =>
        out[k].push(v === null || v === undefined || !Number.isFinite(v) ? { time: b.time } : { time: b.time, value: Math.round(v * 1000) / 1000 });
      push("fgn", fgn.get(day));
      const sv = short.get(day);
      if (sv !== undefined && Number.isFinite(sv)) {
        shortWin.push(sv);
        if (shortWin.length > 5) shortWin.shift();
      }
      push("short", sv === undefined || shortWin.length < 3 ? null : shortWin.reduce((a, x) => a + x, 0) / shortWin.length);
      const ln = loan.get(day);
      push("loan", ln === undefined ? null : shares ? (ln / shares) * 100 : ln);
      const o = org.get(day);
      if (o !== undefined && b.close > 0) {
        /* 백만원 → 주식 수. 그날 평균 체결가 대신 종가로 — 근사다 */
        cum = (cum ?? 0) + (o * 1_000_000) / b.close;
      }
      push("org", cum === null ? null : shares ? (cum / shares) * 100 : cum);
    }
    for (const ln of OWN_LINES) sers[ln.key]?.setData(out[ln.key]);
    /* 칩에 적을 최신 값 */
    const last = (k: OwnKey) => {
      for (let i = out[k].length - 1; i >= 0; i--) {
        const p = out[k][i];
        if ("value" in p) return p.value;
      }
      return null;
    };
    const f = (v: number | null, unit: string, sign = false) =>
      v === null ? "—" : `${sign && v > 0 ? "+" : ""}${v.toFixed(2)}${unit}`;
    setOwnNow({
      fgn: f(last("fgn"), "%"),
      org: shares ? f(last("org"), "%p", true) : f(last("org") === null ? null : (last("org") as number) / 10_000, "만주", true),
      short: f(last("short"), "%"),
      loan: shares ? f(last("loan"), "%") : f(last("loan") === null ? null : (last("loan") as number) / 10_000, "만주"),
    });
  }, [ownership, candles, chartEpoch, ownShown]);

  /* 칩으로 켜고 끈 선 — 차트는 그대로 두고 보이기만 바꾼다 */
  useEffect(() => {
    for (const ln of OWN_LINES) ownSerRef.current[ln.key]?.applyOptions({ visible: prefs[ln.pref] });
  }, [prefs.ownFgn, prefs.ownOrg, prefs.ownShort, prefs.ownLoan, chartEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 데이터 갱신 (차트는 그대로 두고 값만) ─────────────────────────────
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleRef.current;
    if (!chart || !candleSeries || candles.length === 0) return;

    candleSeries.setData(
      candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })),
    );
    maRefs.current.forEach((line, i) => {
      const m = maLines[i];
      if (m) line.setData(sma(candles, m.period));
    });
    if (prefs.bbOn && bbRefs.current.length >= 2) {
      const bb = bollinger(candles, prefs.bbPeriod, prefs.bbStdDev);
      bbRefs.current[0].setData(bb.upper);
      bbRefs.current[1].setData(bb.lower);
      /* 중심선은 `bbPeriod` 이동평균과 같은 값이다 — 따로 세지 않고 그대로 쓴다 */
      if (bbRefs.current[2]) bbRefs.current[2].setData(sma(candles, prefs.bbPeriod));
    }
    if (prefs.rsiOn && rsiRef.current) {
      const r = rsi(candles, prefs.rsiPeriod);
      /*
       * **앞머리를 빈 자리로 채운다** (2026-10-12 — 벤티지: "RSI 는 여전히 세로선이 안 맞고").
       *
       * RSI 는 앞의 기간(기본 14봉)만큼 값이 없어서 배열이 그만큼 짧다. 그런데 칸끼리
       * 구간을 맞출 때 쓰는 것은 **논리 인덱스**(몇 번째 점인가)다. 배열이 짧으면 같은
       * 인덱스가 다른 날을 가리켜, RSI 칸만 통째로 열네 칸 밀린 채 그려졌다.
       * 값 없는 날을 `{ time }` 만 있는 **빈 점**으로 채우면 두 칸의 인덱스가 같아진다 —
       * 빈 점은 그려지지 않으므로 그림은 그대로다.
       */
      const pad = candles
        .slice(0, Math.max(0, candles.length - r.length))
        .map((b) => ({ time: b.time }));
      rsiRef.current.setData([...pad, ...r]);
      /* 범례에 적을 지금 값 — 축에서 뺀 것을 여기서 되돌려 준다 */
      setRsiNow(r.length > 0 ? r[r.length - 1].value : null);
      /*
       * 시그널선은 **RSI 를 다시 평균 낸 것**이다 — 종가가 아니라 RSI 값을 평균 낸다.
       * 여기서 종가를 평균 내면 그냥 이평선이 하나 더 생길 뿐이다.
       */
      const sig = r.length > prefs.rsiSignal ? smaOf(r, prefs.rsiSignal) : [];
      if (rsiSigRef.current)
        rsiSigRef.current.setData([
          ...candles.slice(0, Math.max(0, candles.length - sig.length)).map((b) => ({ time: b.time })),
          ...sig,
        ]);
      /*
       * **엇갈림 화살표** — 키움 차트의 그 화살표다. RSI 가 시그널선을 **뚫은 봉**에 찍는다.
       * 둘 다 있는 구간에서만 센다(시그널은 RSI 보다 늦게 시작한다).
       */
      if (prefs.rsiMarkOn && prefs.rsiSignalOn && sig.length > 1) {
        /* 위로 뚫음=오름색, 아래로 뚫음=내림색. 봉 색과 같은 규칙이라 따로 안 읽어도 뜻이 통한다 */
        const mc = chartColors(theme);
        const sigAt = new Map(sig.map((p) => [timeValue(p.time), p.value]));
        const marks: SeriesMarker<Time>[] = [];
        let prevDiff: number | null = null;
        for (const p of r) {
          const s = sigAt.get(timeValue(p.time));
          if (s === undefined) continue;
          const diff = p.value - s;
          if (prevDiff !== null && prevDiff <= 0 && diff > 0)
            marks.push({ time: p.time, position: "belowBar", color: mc.up, shape: "arrowUp", text: "" });
          else if (prevDiff !== null && prevDiff >= 0 && diff < 0)
            marks.push({ time: p.time, position: "aboveBar", color: mc.down, shape: "arrowDown", text: "" });
          prevDiff = diff;
        }
        rsiRef.current.setMarkers(marks);
      } else rsiRef.current.setMarkers([]);
    }
    /* 거래량 봉도 테마 색으로 (2026-08-27) — 여기만 빨강·파랑이 박혀 있어서
       엑셀 모드에서 봉은 무채색인데 거래량만 주식 색으로 남았다 */
    const vc = chartColors(theme);
    volRef.current?.setData(
      candles.map((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? `${vc.up}80` : `${vc.down}80`,
      })),
    );

    /*
     * **봉이 바뀌면 띠도 다시 그린다** (2026-09-23 — 벤티지: "얘도 이상해!!" → "봉을 클릭하면
     * 잘 나오네").
     *
     * 리사이저는 `if (narrow && !bar.innerHTML)` 일 때만 띠를 채운다 — 십자선이 읽고 있는 값을
     * 덮지 않으려던 조건인데, **탭을 옮겨 봉이 통째로 바뀌어도 안 채우게** 만들고 있었다.
     * 그래서 1분봉에서 보던 「09/23 01:32 · 193 193 193 193」이 일봉으로 옮긴 뒤에도 그대로
     * 남았다. 봉을 누르면 `onMove` 가 새로 그리니 그때만 맞았던 것이다 — 벤티지가 짚은 그대로다.
     *
     * 여기는 **데이터가 실제로 바뀐 자리**라 덮어도 안전하다. 십자선이 올라가 있으면 다음
     * 움직임에 곧바로 제 값으로 다시 그려진다.
     */
    if (narrowRef.current) fillBarRef.current?.(candles.length - 1, intraday);

    /*
     * 처음 한 번과 **그리는 대상이 바뀐 때** 화면을 맞춘다.
     * 갱신 때마다 하면 확대해 둔 구간이 풀리고, 안 하면 봉을 바꿔도 시간축이 안 따라온다.
     */
    if (!fitted.current || fittedKey.current !== fitKey) {
      fitDefault(chart, chart.timeScale().width());
      fitted.current = true;
      fittedKey.current = fitKey;
    }

    /**
     * HTS처럼 최고/최저를 가로선 + 마커로 표시.
     * 전체 기간이 아니라 "지금 화면에 보이는 구간" 기준이라, 확대·이동하면 그 구간의
     * 고점/저점으로 다시 계산된다.
     */
    /*
     * **확대·축소가 답답하다** (2026-12-04 — 벤티지: "축소 확대할때가 속도가 좀 답답한데").
     *
     * 범위가 바뀔 때마다(손가락이 움직이는 매 프레임) 여기서 ① 내 매매 마커를 다시 만들어 `setMarkers`
     * ② 눈금 여백 `applyOptions` ③ React 상태(`setGap`)까지 바꿨다 — ③은 이 큰 컴포넌트를 통째로
     * 다시 그리게 했다. 마커·여백은 범위와 무관하니 **한 번만**, 상태는 없앴고, 고·저 계산은
     * **한 프레임에 한 번**으로 묶는다.
     */
    {
      const c0 = chartColors(theme);
      const tm = trades && trades.length > 0 ? tradeMarkers(candles, trades, intraday, c0) : { markers: [], byTime: new Map<number, TradeAtBar>() };
      tradeInfoRef.current = tm.byTime;
      candleSeries.setMarkers([...tm.markers].sort((a, b) => timeValue(a.time) - timeValue(b.time)));
      /* 내 매매 마커(S/B)가 있으면 위 여백을 예전 12% 로 — 마커가 잘리지 않게 */
      candleSeries.priceScale().applyOptions({ scaleMargins: { top: tm.markers.length > 0 ? 0.12 : 0.07, bottom: 0.06 } });
    }

    if (hiLblRef.current) hiLblRef.current.style.display = "none";
    if (loLblRef.current) loLblRef.current.style.display = "none";
    if (!showExtremes || candles.length < 2) {
      return;
    }

    /* 괴리의 기준은 **지금 값**이다 — 보이는 구간이 어디든 「현재가가 얼마나 왔나」다 */
    const last = candles[candles.length - 1].close;

    let rafId = 0;
    const refresh = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        refreshNow();
      });
    };
    const refreshNow = () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      // 논리 범위는 소수·범위 밖 값이 올 수 있어 배열 인덱스로 잘라 쓴다
      const from = Math.max(0, Math.ceil(range.from));
      const to = Math.min(candles.length - 1, Math.floor(range.to));
      if (to <= from) return;

      const { hi, lo } = extremes(candles.slice(from, to + 1));
      const c = chartColors(theme);
      if (hiLineRef.current) candleSeries.removePriceLine(hiLineRef.current);
      if (loLineRef.current) candleSeries.removePriceLine(loLineRef.current);
      hiLineRef.current = null;
      loLineRef.current = null;

      /*
       * **고·저는 봉 옆 글씨 한 줄** (2026-12-04 — 벤티지가 증권플러스·키움과 나란히 보여 줌:
       * "증권플러스 쪽이 시원시원하게 눈에 딱 들어오거든?").
       *
       * 예전엔 점선 두 줄 + 축 상자 둘 + 「고」「저」 화살표였다. 화살표는 그 자리만큼 **눈금을 위아래로
       * 늘려서** 봉이 가격 칸 가운데 절반에만 그려졌다(하이닉스 실측: 눈금 2,000,000 까지, 봉은 57%).
       * 키움처럼 「최고 1,759,000 (−28.4%)」를 그 봉 옆에 적으면 눈금은 봉에 딱 맞고, 괄호의 「현재가가
       * 거기서 얼마나 왔나」도 범례 줄 대신 여기에 붙는다 — 범례가 한 줄로 줄어든다.
       * 화면 오른쪽 반에 있는 봉이면 글씨를 왼쪽으로 뻗는다(잘리지 않게).
       */
      const pctTxt = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
      const hiPct = hi.high > 0 ? ((last - hi.high) / hi.high) * 100 : 0;
      const loPct = lo.low > 0 ? ((last - lo.low) / lo.low) * 100 : 0;
      const put = (el: HTMLDivElement | null, time: Time, price: number, above: boolean, text: string, color: string) => {
        if (!el) return;
        const x = chart.timeScale().timeToCoordinate(time);
        const y = candleSeries.priceToCoordinate(price);
        if (x === null || y === null) {
          el.style.display = "none";
          return;
        }
        const w = chart.timeScale().width();
        el.textContent = text;
        el.style.color = color;
        el.style.display = "block";
        /* 가격 칸 밖(시간축 글씨 위)으로 내려가지 않게 — 봉에 살짝 겹치더라도 칸 안에 둔다 */
        const paneH = (containerRef.current?.clientHeight ?? 0) - chart.timeScale().height();
        const ty = above ? Math.max(y - 3, 16) : paneH > 0 ? Math.min(y + 3, paneH - 17) : y + 3;
        el.style.left = `${Math.round(x)}px`;
        el.style.top = `${Math.round(ty)}px`;
        el.style.transform = `translate(${x > w / 2 ? "-100%" : "0"}, ${above ? "-100%" : "0"})`;
      };
      const place = () => {
        put(hiLblRef.current, hi.time, hi.high, true, `최고 ${gapPx(hi.high)} (${pctTxt(hiPct)})`, c.up);
        put(loLblRef.current, lo.time, lo.low, false, `최저 ${gapPx(lo.low)} (${pctTxt(loPct)})`, c.down);
      };
      /* 이미 한 프레임 뒤(rAF)라 눈금이 맞춰진 다음이다 — 바로 읽는다 */
      place();
      placeRef.current = place;

    };

    /* 폭·높이가 바뀌면 좌표도 바뀐다 — 범위는 그대로여도 글씨를 옮긴다 */
    const onSize = () => requestAnimationFrame(() => placeRef.current?.());
    chart.timeScale().subscribeVisibleLogicalRangeChange(refresh);
    chart.timeScale().subscribeSizeChange(onSize);
    refresh();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(refresh);
      chart.timeScale().unsubscribeSizeChange(onSize);
    };
    /*
     * 설정이 바뀌면 위 effect 가 차트를 **새로 만든다.** 그때 이 effect 가 다시 돌지 않으면
     * 새로 만든 이평선·볼린저 시리즈가 빈 채로 남아 선이 사라진 것처럼 보인다.
     * 그래서 차트를 다시 만드는 조건을 여기에도 그대로 적는다.
     */
  }, [candles, fitKey, showExtremes, maKey, prefs.bbOn, prefs.bbPeriod, prefs.bbStdDev, trades, intraday]);

  /*
   * **두 손가락 확대·축소 — 더 빠르게** (2026-12-04).
   * 손가락 사이 거리 비율의 `PINCH_GAIN` 제곱만큼 보이는 봉 수를 바꾼다(1.8 → 두 배 벌리면 3.5배 확대).
   * 기준점은 두 손가락 가운데 — 짚은 자리가 그대로 손가락 밑에 남는다. 그리기는 한 프레임에 한 번.
   * 캡처 단계에서 가로채 라이브러리의 한 손가락 끌기와 다투지 않게 한다.
   */
  useEffect(() => {
    const chart = chartRef.current;
    const el = containerRef.current;
    if (!chart || !el) return;
    const PINCH_GAIN = 1.8;
    let pinch: { d0: number; from: number; to: number; ax: number } | null = null;
    let raf = 0;
    let next: { from: number; to: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onStart = (e: TouchEvent) => {
      if (lockRef.current || e.touches.length !== 2) return;
      const r = chart.timeScale().getVisibleLogicalRange();
      const d0 = dist(e.touches);
      if (!r || d0 < 10) return;
      const rect = el.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const w = chart.timeScale().width() || rect.width;
      pinch = { d0, from: r.from, to: r.to, ax: Math.min(1, Math.max(0, cx / w)) };
      e.stopPropagation();
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      const ratio = dist(e.touches) / pinch.d0;
      if (!(ratio > 0)) return;
      const span0 = pinch.to - pinch.from;
      const n = dataRef.current.length;
      const span = Math.min(Math.max(span0 / Math.pow(ratio, PINCH_GAIN), 8), n);
      const anchor = pinch.from + span0 * pinch.ax;
      let from = anchor - span * pinch.ax;
      let to = anchor + span * (1 - pinch.ax);
      /* 마지막 봉이 보이던 채로 시작했으면 오른쪽 끝을 마지막 봉에 붙여 둔다(키움처럼). 아니면 칸 안으로 밀어 넣는다 */
      const maxTo = n - 0.5;
      if (pinch.to >= n - 2 || to > maxTo) {
        to = maxTo;
        from = to - span;
      }
      if (from < -0.5) {
        from = -0.5;
        to = Math.min(maxTo, from + span);
      }
      next = { from, to };
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          if (next) chart.timeScale().setVisibleLogicalRange(next);
        });
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener("touchstart", onStart, { capture: true, passive: true });
    el.addEventListener("touchmove", onMove, { capture: true, passive: false });
    el.addEventListener("touchend", onEnd, { capture: true });
    el.addEventListener("touchcancel", onEnd, { capture: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener("touchstart", onStart, { capture: true });
      el.removeEventListener("touchmove", onMove, { capture: true });
      el.removeEventListener("touchend", onEnd, { capture: true });
      el.removeEventListener("touchcancel", onEnd, { capture: true });
    };
  }, [chartEpoch]);

  /* 전일 종가·자릿수가 봉보다 늦게 오면 띠만 다시 그린다 (2026-09-24) */
  useEffect(() => {
    if (narrowRef.current) fillBarRef.current?.(dataRef.current.length - 1, intraday);
  }, [prevClose, digits, intraday]);

  if (candles.length === 0) {
    return <div className="empty">차트 데이터 없음</div>;
  }

  return (
    <div
      onMouseEnter={() => {
        hoverRef.current = true;
      }}
      onMouseLeave={() => {
        hoverRef.current = false;
      }}
    >
      <div className="chart-legend" ref={legendRef}>
        {/*
          고·저 괴리 — 범례 **맨 앞**이다 (2026-08-25).
          오른쪽 끝에 뒀더니 그 위에 붙박이인 「⤢ 크게」 버튼(absolute, 우상단)과
          겹쳐 가려졌다. 왼쪽 맨 앞이면 겹칠 게 없고, MA 이름표보다 매매에 먼저
          쓰는 값이라 앞에 오는 게 순서로도 맞다.
        */}
        {/*
          **「대비」를 적는다** (2026-09-23 — 벤티지: "고점 저점 표시가 이게 맞아,").
          값은 맞았다(실측 SKHY: 고 196.48·저 186.37·현재 193.64 → −1.45%·+3.90%). 그런데
          「고점 −1.5%」는 **「고점이 −1.5%」로 읽힌다.** 실제 뜻은 「현재가가 고점 대비 −1.5%」다.
          읽는 사람이 머릿속에서 주어를 뒤집어야 하는 표기는 틀린 표기다.

          ⚠️ 그리고 **색·부호를 값에서 낸다.** 예전엔 고점은 늘 `negative`(파랑), 저점은 늘
          `positive`(빨강)에 `+` 를 손으로 붙여 놨다. 현재가가 고·저 사이일 때만 맞는 가정이다 —
          화면을 옮겨 **마지막 봉이 보이는 구간 밖으로 나가면** 현재가가 그 구간 고점보다 위일 수
          있고, 그때 양수가 `+` 없이 파란 글씨로 떴다. 기준(`last`)은 보이는 구간과 무관하게 늘
          마지막 봉 종가라 실제로 일어난다.
        */}
        {maLines.map((m) => (
          <span className="legend-item" key={m.period}>
            <i style={{ background: m.color }} />
            MA{m.period}
          </span>
        ))}
        {prefs.rsiOn && rsiNow !== null && (
          <span
            className="legend-item"
            title={`RSI(${prefs.rsiPeriod}) — ${prefs.rsiHigh} 위는 과매수, ${prefs.rsiLow} 아래는 과매도`}
          >
            <i style={{ background: prefs.rsiColor }} />
            RSI{" "}
            <b className={rsiNow >= prefs.rsiHigh ? "positive" : rsiNow <= prefs.rsiLow ? "negative" : ""}>
              {rsiNow.toFixed(1)}
            </b>
          </span>
        )}
        {/* 자물쇠 — 잠그면 휠·드래그에 차트가 안 움직인다. 십자선·클릭 정보는 그대로 */}
        <button
          className={`chart-lock${locked ? " on" : ""}`}
          onClick={toggleLock}
          title={
            locked
              ? "차트 잠김 — 휠·드래그가 차트를 안 움직입니다 (십자선·키보드 +/−·←/→ 는 그대로). 눌러서 풀기"
              : "차트 잠그기 — 페이지 스크롤에 차트가 움직이는 걸 막습니다. 마우스를 올리고 +/− 확대·축소, ←/→ 이동"
          }
        >
          {locked ? "🔒" : "🔓"}
        </button>
      </div>
      {/*
        **값 띠** — 좁은 화면에서만 켜진다(`on` 클래스는 리사이저가 붙인다).
        차트 **밖**이라 봉을 덮을 수가 없다. 2026-09-22 벤티지: "뒤에 봉이 안보여".
      */}
      <div className="candle-host">
        {/*
          **값 띠는 짚을 때만, 차트 위에** (2026-12-04 — 증권플러스와 견줌). 예전엔 차트 밖에 늘 떠서
          두세 줄(100px 남짓)을 먹었다. 이제 손가락이 봉을 짚을 때만 뜨고, 손가락이 위쪽이면 아래에,
          아래쪽이면 위에 붙어 짚은 봉을 안 가린다(2026-09-22 「뒤에 봉이 안보여」의 답을 지킨다).
        */}
        <div ref={barRef} className="candle-bar" />
        <div ref={hiLblRef} className="chart-xlbl" />
        <div ref={loLblRef} className="chart-xlbl" />
        <div ref={containerRef} style={{ width: "100%" }} />
        {/* 지표 칸 — 차트 밖의 형제라야 제 축을 갖는다 (2026-10-12) */}
        <div className="chart-split" onPointerDown={(e) => dragPane(e, "vol")} title="끌어서 거래량 칸 높이 조절 · 두 번 누르면 기본값" onDoubleClick={() => resetPane("vol")} />
        <div ref={volElRef} style={{ width: "100%" }} />
        {prefs.rsiOn && (
          <>
            <div className="chart-split" onPointerDown={(e) => dragPane(e, "rsi")} title="끌어서 RSI 칸 높이 조절 · 두 번 누르면 기본값" onDoubleClick={() => resetPane("rsi")} />
            <div ref={rsiElRef} style={{ width: "100%" }} />
          </>
        )}
        {ownShown && (
          <>
            <div className="chart-split" onPointerDown={(e) => dragPane(e, "own")} title="끌어서 지분·공매도 칸 높이 조절 · 두 번 누르면 기본값" onDoubleClick={() => resetPane("own")} />
            <div className="own-pane">
              {/* 칩 = 범례 + 켜고 끄기. **칸 위 한 줄** (2026-12-04 — 벤티지: "글자들 때문에 그래프 추이가 안보인다"). 예전엔 선 위에 떠서 위쪽 선을 덮었다 */}
              <div className="own-chips" ref={ownChipsRef}>
                {OWN_LINES.map((ln) => {
                  const on = prefs[ln.pref];
                  return (
                    <button
                      key={ln.key}
                      type="button"
                      className={`own-chip${on ? "" : " off"}`}
                      title={`${ln.label} — ${ln.hint}\n누르면 ${on ? "끕니다" : "켭니다"}`}
                      onClick={() => setBasePrefs({ ...basePrefs, [ln.pref]: !on })}
                    >
                      <i style={{ background: ln.color }} />
                      {ln.short} <b>{on ? ownNow[ln.key] ?? "…" : ""}</b>
                    </button>
                  );
                })}
                {!ownership && <span className="own-wait">받는 중…</span>}
              </div>
              <div ref={ownElRef} style={{ width: "100%" }} />
            </div>
          </>
        )}
        {/* 추세선 캔버스 — 차트 위에 얹되 마우스는 통과시킨다(십자선·클릭은 차트 몫) */}
        <canvas ref={overlayRef} className="chart-draw-overlay" />
        {/*
          그리기 툴박스 (2026-08-27) — 트레이딩뷰처럼 왼쪽 위.
          종목 코드가 있어야 저장할 곳이 있다 — 지수 차트에는 안 띄운다.
        */}
        {code && (
          <div className="chart-tools">
            {/* 평소엔 ✎ 하나 (2026-12-04 — 세 개가 늘 봉을 가렸다). 그리는 중이면 펼친 채로 둔다 */}
            <button
              className={`ct-tool${toolsOpen || tool !== "none" ? " on" : ""}`}
              onClick={() => {
                if (toolsOpen) {
                  pendingRef.current = null;
                  setTool("none");
                }
                setToolsOpen(!toolsOpen);
              }}
              title="그리기 도구 — 수평선·추세선·측정"
            >
              ✎
            </button>
            {(toolsOpen || tool !== "none" || selectedIdx !== null) && (
            <>
            <button
              className={`ct-tool${tool === "hline" ? " on" : ""}`}
              onClick={() => {
                pendingRef.current = null;
                setTool(tool === "hline" ? "none" : "hline");
              }}
              title="수평선 — 클릭한 가격에 긋습니다 (지지·저항)"
            >
              ─
            </button>
            <button
              className={`ct-tool${tool === "trend" ? " on" : ""}`}
              onClick={() => {
                pendingRef.current = null;
                redrawRef.current();
                setTool(tool === "trend" ? "none" : "trend");
              }}
              title="추세선 — 두 점을 차례로 클릭합니다. 시작점 대비 % 가 같이 붙습니다"
            >
              ╱
            </button>
            <button
              className={`ct-tool${tool === "measure" ? " on" : ""}`}
              onClick={() => {
                measureRef.current = null;
                previewRef.current = null;
                redrawRef.current();
                setTool(tool === "measure" ? "none" : "measure");
              }}
              title="측정 — 두 점을 클릭하면 그 구간의 등락%·가격차·봉수를 잽니다 (저장 안 됨)"
            >
              ⤡
            </button>
            {selectedIdx !== null && (
              <button
                className="ct-tool ct-del"
                onClick={() => {
                  const items = drawingsRef.current.filter((_, i) => i !== selectedIdx);
                  setSelectedIdx(null);
                  saveDrawRef.current(items);
                }}
                title="선택한 선 삭제 (도구를 끄고 선을 누르면 선택됩니다)"
              >
                ✕
              </button>
            )}
            {drawings.length > 0 && (
              <>
                <button
                  className="ct-tool"
                  onClick={() => {
                    setSelectedIdx(null);
                    saveDrawRef.current(drawingsRef.current.slice(0, -1));
                  }}
                  title="마지막에 그린 선 지우기"
                >
                  ↩
                </button>
                <button
                  className="ct-tool"
                  onClick={() => {
                    if (window.confirm("이 종목에 그린 선을 전부 지웁니다.")) {
                      setSelectedIdx(null);
                      saveDrawRef.current([]);
                    }
                  }}
                  title="이 종목의 선 전부 지우기"
                >
                  🗑
                </button>
              </>
            )}
            </>
            )}
          </div>
        )}
        <div ref={tipRef} className="candle-tip" />
      </div>
    </div>
  );
}
