import type { TapeTick } from "./realtimeStore.js";

/**
 * **같은 수량 반복 체결** (2026-12-20 — 벤티지가 보여준 책 「HB테크놀러지-5」).
 *
 * 개인 주문은 수량이 들쭉날쭉하고 대개 동그랗다(100·50·300). 기관·외국인은 큰 물량을 증권사 알고리즘
 * (TWAP·VWAP)에 맡기고, 알고리즘은 **같은 크기로 계속** 내보낸다. 그래서 589주·1,354주처럼 애매한 수량이
 * 같은 방향으로 되풀이되면 프로그램이 쪼개서 넣고 있다고 본다.
 *
 * 문턱:
 *   - 1주짜리·소액(한 건 50만원 미만)은 뺀다 — 잔챙이가 우연히 겹친다.
 *   - 단주(100의 배수가 아닌 수량 — 260·1,210 포함)는 **4번**, 동그란 수량은 **8번** 넘게 나와야 한다. 동그란 수량은 개인도
 *     흔히 쓰니 더 많이 겹쳐야 믿는다.
 *   - **약한 신호**: 200주 이상 단주가 2~3번 (2026-12-20 책 「한국토지신탁-6」 — 1,214주 매도가 두 번 찍힌 것을
 *     연기금 매도로 읽었다). 네 자리 애매한 수량이 30분 안에 우연히 두 번 겹칠 일은 드물다. 화면은 흐리게 보인다.
 *   - **연타**: 같은 수량·같은 방향이 **연달아** 3번(동그란 수량 4번) — 책의 「89, 89, 89, 12, 12, 12, 33, 33, 33,
 *     33」「파파파팍」. 금액 문턱 없이 잡는다(12주짜리도). 붙어 나오는 건 우연이 아니다.
 *   - 「간격이 일정한가」는 따로 표시만 한다 — 시간 분할(TWAP)이면 일정하고, 몰아치기면 1초씩 붙는다.
 *
 * **큰 덩어리** (같은 초·같은 방향 체결은 한 주문으로 묶어 잰다 — 아래 「걸어가기」) (같은 날 책 「셀트리온-4」 — 돌파 실패에 12,297주·13억이 한 방에 매도): 한 건이 창의 보통
 * 체결(금액 중앙값)의 30배를 넘고 3천만원 이상이면 따로 뽑는다(책 「웰비스」 걸어가기가 약 4,300만원). 쪼개기와 반대로 「급해서 몰아 던진」 무늬다.
 *
 * **몰아치기** (같은 날 책 「보해양조-3·4」 — 2초 안에 15,251·15,044·29,705·10,000주 시장가 매도가 호가를
 * 긁어내리고, 2,000원 지지선에 20,000·17,000주가 계속 꽂힌 투매): 10초 창에서 한쪽이 8할 넘고 금액이 보통
 * 체결의 60배·1억 이상이면 잡는다. 이어지는 창은 한 덩어리로 합친다. 「이럴 땐 공략하지 마라」의 자리다.
 *
 * ⚠️ 누가 샀는지는 체결에 없다. 개인의 분할매수 자동주문도 같은 무늬다 — 장 뒤 투자자별 수급으로 맞춰 본다.
 */

export interface RepeatGroup {
  qty: number;
  /** 1 매수 체결 · -1 매도 체결 */
  side: 1 | -1;
  count: number;
  shares: number;
  /** 원 */
  value: number;
  first: string;
  last: string;
  /** 같은 무늬끼리 사이 간격의 중앙값(초) */
  gapSec: number | null;
  /** 간격의 절반 이상이 중앙값 ±50% 안 — 시간을 나눠 넣는 무늬 */
  regular: boolean;
  /** 100의 배수(또는 10·20·50)인가 — 개인도 흔히 쓰는 수량이라 덜 믿는다 */
  round: boolean;
  /** 가장 길게 연달아 찍힌 횟수 */
  run: number;
  /** 강한 신호(단주 4번·동그란 수량 8번 이상, 또는 연타). false 면 200주+ 단주 2~3번짜리 약한 신호 */
  strong: boolean;
}

export interface TapeView {
  /** 지금 창에서 본 틱 수 */
  ticks: number;
  /** 창의 첫·끝 시각 */
  from: string | null;
  to: string | null;
  groups: RepeatGroup[];
  /** 강한 무늬 개수 — 「매수 패턴이 상대적으로 많으면 외인·기관 매수」(책) */
  buyPatterns: number;
  sellPatterns: number;
  /** 반복 무늬로 잡힌 매수·매도 체결 금액 합(원) — 강한 신호만 */
  buyValue: number;
  sellValue: number;
  /** 창 안 전체 체결 금액(원) — 반복 몫이 얼마나 되나 */
  totalValue: number;
  /** 큰 덩어리 체결 — 최근 것부터 */
  /** fills = 묶인 체결 수, levels = 먹은 호가 칸 수, pFrom → p 로 밀었다 */
  blocks: { t: string; p: number; q: number; value: number; times: number; fills: number; levels: number; pFrom: number }[];
  /** 몰아치기 — 최근 것부터 */
  bursts: { from: string; to: string; side: 1 | -1; value: number; count: number; pFrom: number; pTo: number }[];
  /** 창의 체결 한 건 금액 중앙값(원) — 덩어리 기준 */
  medianValue: number;
  /** 최근 체결 — 화면 목록용. `g` 는 groups 의 몇 번째 무늬인지 */
  recent: { t: string; p: number; q: number; x?: string; g?: number; big?: boolean }[];
}

const sec = (t: string): number => {
  const h = Number(t.slice(0, 2));
  const m = Number(t.slice(2, 4));
  const s = Number(t.slice(4, 6));
  return h * 3600 + m * 60 + s;
};

const MIN_VALUE = 500_000;
const BLOCK_MIN = 30_000_000;
const BLOCK_X = 30;

export function analyzeTape(all: TapeTick[], windowMin: number | null, recentN = 120): TapeView {
  if (all.length === 0) {
    return { ticks: 0, from: null, to: null, groups: [], buyPatterns: 0, sellPatterns: 0, buyValue: 0, sellValue: 0, totalValue: 0, blocks: [], bursts: [], medianValue: 0, recent: [] };
  }
  const endS = sec(all[all.length - 1].t);
  const ticks = windowMin == null ? all : all.filter((x) => endS - sec(x.t) <= windowMin * 60);

  const by = new Map<string, TapeTick[]>();
  const runs = new Map<string, number>();
  let totalValue = 0;
  let prevK = "";
  let runLen = 0;
  for (const x of ticks) {
    const abs = Math.abs(x.q);
    totalValue += abs * x.p;
    const k0 = `${x.q > 0 ? 1 : -1}:${abs}`;
    runLen = k0 === prevK ? runLen + 1 : 1;
    prevK = k0;
    if (abs >= 2 && runLen > (runs.get(k0) ?? 0)) runs.set(k0, runLen);
    if (abs < 2) continue;
    const k = `${x.q > 0 ? 1 : -1}:${abs}`;
    const arr = by.get(k);
    if (arr) arr.push(x);
    else by.set(k, [x]);
  }

  const groups: RepeatGroup[] = [];
  for (const [k, arr] of by) {
    const [sideS, qtyS] = k.split(":");
    const qty = Number(qtyS);
    /* 동그란 수량 = 100의 배수, 또는 10·20·50 같은 두 자리 동그란 수. 260·1,210 은 기관 무늬로 친다(책 「기관의 매매 패턴」) */
    const round = qty % 100 === 0 || (qty < 100 && qty % 10 === 0);
    const run = runs.get(k) ?? 1;
    const bigEnough = qty * arr[0].p >= MIN_VALUE;
    const strong = (bigEnough && arr.length >= (round ? 8 : 4)) || run >= (round ? 4 : 3);
    const weak = !round && qty >= 200 && arr.length >= 2;
    if (!strong && !weak) continue;
    const gaps: number[] = [];
    for (let i = 1; i < arr.length; i++) gaps.push(sec(arr[i].t) - sec(arr[i - 1].t));
    const sorted = [...gaps].sort((a, b) => a - b);
    const med = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : null;
    const regular =
      med != null && med > 0 && gaps.filter((g) => Math.abs(g - med) <= med * 0.5).length >= gaps.length / 2;
    groups.push({
      qty,
      side: sideS === "1" ? 1 : -1,
      count: arr.length,
      shares: qty * arr.length,
      value: arr.reduce((s, x) => s + qty * x.p, 0),
      first: arr[0].t,
      last: arr[arr.length - 1].t,
      gapSec: med,
      regular,
      round,
      run,
      strong,
    });
  }
  groups.sort((a, b) => Number(b.strong) - Number(a.strong) || b.value - a.value);
  const top = groups.slice(0, 16);

  const vals = ticks.map((x) => Math.abs(x.q) * x.p).sort((a, b) => a - b);
  const medianValue = vals.length > 0 ? vals[Math.floor(vals.length / 2)] : 0;
  const bigLine = Math.max(BLOCK_MIN, medianValue * BLOCK_X);
  /*
   * **걸어가기** (같은 날 책 「웰비스」 — 14:06:32 에 16,779·2,401주가 같은 초·같은 값으로 붙어 찍힘). 주문 하나가
   * 호가 한 칸(또는 여러 칸)을 통째로 먹으면 체결이 여럿으로 쪼개져 보인다. **같은 초·같은 방향으로 이어진 틱은
   * 한 주문으로 묶어** 덩어리를 잰다. 같은 초 10건 이상이면 「파바박」(책 「서울반도체-3」)으로 금액이 작아도 뽑는다. 칸 수(서로 다른 가격 수)가 2 이상이면 호가를 밀고 올라간(내려간) 것이다.
   */
  const clusters: { i0: number; i1: number; qty: number; value: number; levels: number }[] = [];
  for (let i = 0; i < ticks.length; i++) {
    const x = ticks[i];
    const c = clusters[clusters.length - 1];
    const prev = i > 0 ? ticks[i - 1] : null;
    if (c && prev && prev.t === x.t && prev.q > 0 === x.q > 0 && c.i1 === i - 1) {
      c.i1 = i;
      c.qty += Math.abs(x.q);
      c.value += Math.abs(x.q) * x.p;
      if (x.p !== prev.p) c.levels += 1;
    } else clusters.push({ i0: i, i1: i, qty: Math.abs(x.q), value: Math.abs(x.q) * x.p, levels: 1 });
  }
  const bigIdx = new Set<number>();
  const blocks = clusters
    /* 파바박 (책 「서울반도체-3」) — 같은 초에 같은 방향 10건 넘게 쏟아지면 금액이 덩어리에 못 미쳐도 잡는다 */
    .filter((c) => c.value >= bigLine || (c.i1 - c.i0 + 1 >= 10 && c.value >= 10_000_000))
    .map((c) => {
      for (let i = c.i0; i <= c.i1; i++) bigIdx.add(i);
      const a = ticks[c.i0];
      const b = ticks[c.i1];
      return {
        t: a.t,
        p: b.p,
        q: a.q > 0 ? c.qty : -c.qty,
        value: c.value,
        times: medianValue > 0 ? Math.round(c.value / medianValue) : 0,
        fills: c.i1 - c.i0 + 1,
        levels: c.levels,
        pFrom: a.p,
      };
    })
    .reverse()
    .slice(0, 12);
  const startIdx = ticks.length - Math.min(ticks.length, recentN);
  const isBig = (i: number) => bigIdx.has(i);

  /* 몰아치기 — 10초 창을 밀며 한쪽 쏠림을 찾고, 겹치거나 붙은 창은 합친다 */
  const burstLine = Math.max(100_000_000, medianValue * 60);
  type B = { i0: number; i1: number; side: 1 | -1 };
  const raw: B[] = [];
  {
    let lo = 0;
    let buy = 0;
    let sell = 0;
    for (let hi = 0; hi < ticks.length; hi++) {
      const v = Math.abs(ticks[hi].q) * ticks[hi].p;
      if (ticks[hi].q > 0) buy += v;
      else sell += v;
      while (sec(ticks[hi].t) - sec(ticks[lo].t) > 10) {
        const w = Math.abs(ticks[lo].q) * ticks[lo].p;
        if (ticks[lo].q > 0) buy -= w;
        else sell -= w;
        lo++;
      }
      const tot = buy + sell;
      if (hi - lo + 1 < 3 || tot <= 0) continue;
      const side: 1 | -1 | 0 = buy >= burstLine && buy >= tot * 0.8 ? 1 : sell >= burstLine && sell >= tot * 0.8 ? -1 : 0;
      if (side === 0) continue;
      const last = raw[raw.length - 1];
      if (last && last.side === side && lo <= last.i1 + 1) last.i1 = hi;
      else raw.push({ i0: lo, i1: hi, side });
    }
  }
  const bursts = raw
    .map((b) => {
      const seg = ticks.slice(b.i0, b.i1 + 1);
      return {
        from: seg[0].t,
        to: seg[seg.length - 1].t,
        side: b.side,
        value: seg.filter((x) => (x.q > 0 ? 1 : -1) === b.side).reduce((s2, x) => s2 + Math.abs(x.q) * x.p, 0),
        count: seg.length,
        pFrom: seg[0].p,
        pTo: seg[seg.length - 1].p,
      };
    })
    .reverse()
    .slice(0, 10);

  const idx = new Map(top.map((g, i) => [`${g.side}:${g.qty}`, i]));
  const recent = ticks
    .slice(-recentN)
    .map((x, j) => ({ x, i: startIdx + j }))
    .reverse()
    .map(({ x, i }) => {
      const g = idx.get(`${x.q > 0 ? 1 : -1}:${Math.abs(x.q)}`);
      return {
        t: x.t,
        p: x.p,
        q: x.q,
        ...(x.x ? { x: x.x } : {}),
        ...(g !== undefined ? { g } : {}),
        ...(isBig(i) ? { big: true } : {}),
      };
    });

  return {
    ticks: ticks.length,
    from: ticks[0]?.t ?? null,
    to: ticks[ticks.length - 1]?.t ?? null,
    groups: top,
    buyPatterns: groups.filter((g) => g.strong && g.side === 1).length,
    sellPatterns: groups.filter((g) => g.strong && g.side === -1).length,
    buyValue: groups.filter((g) => g.strong && g.side === 1).reduce((s, g) => s + g.value, 0),
    sellValue: groups.filter((g) => g.strong && g.side === -1).reduce((s, g) => s + g.value, 0),
    totalValue,
    blocks,
    bursts,
    medianValue,
    recent,
  };
}
