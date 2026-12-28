/**
 * **차트 화면의 셈을 서버에서도** (2026-12-28 — 클로드 연결이 앱과 같은 모양으로 차트를 그리게).
 *
 * ⚠️ 화면 부품의 식을 그대로 옮긴 것이다. 화면을 고치면 여기도 같이 고친다:
 *   이동평균·지분 칸  web/src/components/CandleChart.tsx (`sma`, 「지분·공매도 칸 값」)
 *   매물대·판독 줄    web/src/components/ChartInsights.tsx (`compute`)
 *   최근 5·10·20거래일 web/src/components/OwnTrend.tsx (`analyze`)
 */

export interface Bar { d: string; o: number; h: number; l: number; c: number; v: number }
type Row = { d: string; v: number };
export interface Own { shares: number | null; fgn: Row[]; org: Row[]; short: Row[]; loan: Row[] }

export function smaAt(bars: Bar[], period: number, i: number): number | null {
  if (i + 1 < period) return null;
  let s = 0;
  for (let k = i - period + 1; k <= i; k += 1) s += bars[k].c;
  return s / period;
}

/** 차트 아래 칸 — 봉마다 한 줄. bars 는 받은 것 전부(기관 누적이 원장 첫날부터라 자르면 값이 달라진다) */
export function ownSeries(bars: Bar[], own: Own) {
  const by = (r: Row[]) => new Map(r.map((x) => [x.d, x.v]));
  const [fgn, org, short, loan] = [by(own.fgn), by(own.org), by(own.short), by(own.loan)];
  let cum: number | null = null;
  const win: number[] = [];
  return bars.map((b) => {
    const sv = short.get(b.d);
    if (sv !== undefined && Number.isFinite(sv)) {
      win.push(sv);
      if (win.length > 5) win.shift();
    }
    const o = org.get(b.d);
    if (o !== undefined && b.c > 0) cum = (cum ?? 0) + (o * 1_000_000) / b.c;
    const ln = loan.get(b.d);
    return {
      fgn: fgn.get(b.d) ?? null,
      org: cum === null || !own.shares ? null : (cum / own.shares) * 100,
      short: sv === undefined || win.length < 3 ? null : win.reduce((a, x) => a + x, 0) / win.length,
      shortDay: sv ?? null,
      loan: ln === undefined || !own.shares ? null : (ln / own.shares) * 100,
    };
  });
}

const BANDS = 14;
export function volumeProfile(bars: Bar[], days: number) {
  const win = bars.slice(-days);
  if (win.length === 0) return null;
  const price = win[win.length - 1].c;
  const lo = Math.min(...win.map((c) => c.l));
  const hi = Math.max(...win.map((c) => c.h));
  if (!(hi > lo)) return null;
  const step = (hi - lo) / BANDS;
  const vol = new Array<number>(BANDS).fill(0);
  for (const c of win) {
    const from = Math.min(BANDS - 1, Math.max(0, Math.floor((c.l - lo) / step)));
    const to = Math.min(BANDS - 1, Math.max(0, Math.floor((c.h - lo) / step)));
    for (let i = from; i <= to; i += 1) vol[i] += c.v / (to - from + 1);
  }
  const total = vol.reduce((s, v) => s + v, 0);
  const bands = vol.map((v, i) => ({ from: lo + step * i, to: lo + step * (i + 1), volume: v, share: total > 0 ? v / total : 0 }));
  const max = (xs: typeof bands) => (xs.length ? xs.reduce((a, b) => (b.volume > a.volume ? b : a)) : null);
  let over = 0;
  for (const b of bands) {
    if (b.from >= price) over += b.volume;
    else if (b.to > price) over += (b.volume * (b.to - price)) / (b.to - b.from);
  }
  return { price, bands, heaviest: max(bands), wall: max(bands.filter((b) => b.from > price)), overhead: total > 0 ? over / total : null };
}

const pp = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;

/** 「최근 n거래일」 칸 — 화면에 적히는 글 그대로 */
export function ownTrend(k: number, own: Own, bars: Bar[]) {
  const parts: { 항목: string; 값: string; 판정: string }[] = [];
  const sorted = (rows: Row[]) => [...rows].sort((a, b) => a.d.localeCompare(b.d));
  const [fgn, org, short, loan] = [sorted(own.fgn), sorted(own.org), sorted(own.short), sorted(own.loan)];
  const closeOf = new Map(bars.map((b) => [b.d, b.c]));
  const mark = (d: number, t: string) => `${d > 0 ? "▲" : d < 0 ? "▼" : "·"} ${t}`;
  let [fgnDir, orgDir, loanDir, shortDir] = [0, 0, 0, 0];
  if (fgn.length > k) {
    const a = fgn[fgn.length - 1 - k].v;
    const b = fgn[fgn.length - 1].v;
    const d = b - a;
    fgnDir = Math.abs(d) < 0.05 ? 0 : d > 0 ? 1 : -1;
    parts.push({ 항목: "외국인", 값: `${a.toFixed(2)}% → ${b.toFixed(2)}% (${pp(d)}%p)`, 판정: mark(fgnDir, fgnDir > 0 ? "늘리는 중" : fgnDir < 0 ? "줄이는 중" : "그대로") });
  }
  if (org.length >= k) {
    const last = org.slice(-k);
    const sum = last.reduce((s, r) => s + r.v, 0);
    let shares = 0;
    for (const r of last) {
      const c = closeOf.get(r.d);
      if (c && c > 0) shares += (r.v * 1_000_000) / c;
    }
    const pct = own.shares ? (shares / own.shares) * 100 : null;
    const small = pct !== null ? Math.abs(pct) < 0.05 : Math.abs(sum) < 1000;
    orgDir = small ? 0 : sum > 0 ? 1 : -1;
    const e = Math.round(sum / 100);
    parts.push({ 항목: "기관", 값: `${sum >= 0 ? "순매수" : "순매도"} ${e > 0 ? "+" : ""}${e.toLocaleString("ko-KR")}억${pct !== null ? ` (${pp(pct)}%p)` : ""}`, 판정: mark(orgDir, orgDir > 0 ? "사 모으는 중" : orgDir < 0 ? "덜어내는 중" : "큰 움직임 없음") });
  }
  if (short.length >= k * 2) {
    const avg = (rs: Row[]) => rs.reduce((s, r) => s + r.v, 0) / rs.length;
    const now = avg(short.slice(-k));
    const before = avg(short.slice(-2 * k, -k));
    const rel = before > 0 ? now / before - 1 : 0;
    shortDir = Math.abs(rel) < 0.1 ? 0 : rel > 0 ? 1 : -1;
    parts.push({ 항목: "공매도", 값: `비중 평균 ${now.toFixed(1)}% (직전 ${k}일 ${before.toFixed(1)}%)`, 판정: mark(shortDir, shortDir > 0 ? "늘어남" : shortDir < 0 ? "줄어듦" : "비슷") });
  }
  if (loan.length > k) {
    const a = loan[loan.length - 1 - k].v;
    const b = loan[loan.length - 1].v;
    const rel = a > 0 ? (b / a - 1) * 100 : 0;
    loanDir = Math.abs(rel) < 3 ? 0 : rel > 0 ? 1 : -1;
    parts.push({ 항목: "대차", 값: `잔고 ${pp(rel, 1)}%${own.shares ? ` · 상장주식의 ${((b / own.shares) * 100).toFixed(2)}%` : ""}`, 판정: mark(loanDir, loanDir > 0 ? "쌓이는 중 (공매도 대기 물량↑)" : loanDir < 0 ? "갚는 중 (숏커버 가능성)" : "비슷") });
  }
  if (parts.length === 0) return null;
  const from = fgn.length > k ? fgn[fgn.length - 1 - k].d : org.length >= k ? org[org.length - k].d : null;
  const to = fgn.length ? fgn[fgn.length - 1].d : org.length ? org[org.length - 1].d : null;
  const a = bars[bars.length - 1 - k]?.c;
  const chg = a > 0 ? (bars[bars.length - 1].c / a - 1) * 100 : null;
  const who: string[] = [];
  if (fgnDir > 0 && orgDir > 0) who.push("외국인·기관이 함께 사 모으는 중");
  else if (fgnDir < 0 && orgDir < 0) who.push("외국인·기관이 함께 덜어내는 중");
  else {
    if (fgnDir > 0) who.push("외국인은 늘리고");
    if (fgnDir < 0) who.push("외국인은 줄이고");
    if (orgDir > 0) who.push("기관은 사 모으는 중");
    if (orgDir < 0) who.push("기관은 덜어내는 중");
  }
  const s =
    loanDir < 0 && shortDir <= 0 ? "대차가 줄어 공매도 압력은 약해지는 쪽"
      : loanDir > 0 && shortDir >= 0 ? "대차가 쌓이고 공매도도 늘어 하방 압력이 커지는 쪽"
        : loanDir > 0 ? "대차가 쌓이는 중"
          : shortDir > 0 ? "공매도가 늘어나는 중" : "";
  return { 기간: from && to ? `${from}~${to}` : null, 주가등락퍼센트: chg === null ? null : Number(chg.toFixed(1)), 요약: [who.join(", "), s].filter(Boolean).join(" · "), 항목: parts };
}
