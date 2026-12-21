import type { OwnershipSeries } from "../api";
import type { Candle } from "./CandleChart";

/**
 * **지분·공매도 동향을 글로** (2026-12-03 — 벤티지: "최근 20일이나 최근 10일 동향을 글로 좀 적어줬으면").
 *
 * 차트 칸은 단위가 넷이라 모양만 본다. 「그래서 요즘 누가 사고 누가 파나」는 글로 적는 게 빠르다.
 * **규칙으로 쓴다** — 숫자에서 바로 나오는 말만 하고 해석은 한 줄 요약에 아껴 둔다. AI 를 부르지 않는다.
 *
 * ⚠️ 매수·매도 판단을 적지 않는다. 「누가 무엇을 했나」까지만이다.
 */

type Row = { d: string; v: number };
const dd = (d: string) => `${d.slice(4, 6)}/${d.slice(6, 8)}`;
const pp = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
const eok = (millionWon: number) => {
  const v = Math.round(millionWon / 100);
  return `${v > 0 ? "+" : ""}${v.toLocaleString("ko-KR")}억`;
};
const sorted = (rows: Row[]) => [...rows].sort((a, b) => a.d.localeCompare(b.d));
const ymdOf = (c: Candle): string | null => {
  const t = c.time as unknown;
  if (t && typeof t === "object" && "year" in (t as Record<string, unknown>)) {
    const b = t as { year: number; month: number; day: number };
    return `${b.year}${String(b.month).padStart(2, "0")}${String(b.day).padStart(2, "0")}`;
  }
  return null;
};

interface Part {
  label: string;
  value: string;
  verdict: string;
  /** 위(+)·아래(−)·그대로(0) — 색 */
  dir: 1 | -1 | 0;
}

function analyze(n: number, own: OwnershipSeries, closeOf: Map<string, number>, candles: Candle[]) {
  const parts: Part[] = [];
  const fgn = sorted(own.fgn);
  const org = sorted(own.org);
  const short = sorted(own.short);
  const loan = sorted(own.loan);
  let fgnDir = 0;
  let orgDir = 0;
  let loanDir = 0;
  let shortDir = 0;

  if (fgn.length > n) {
    const a = fgn[fgn.length - 1 - n].v;
    const b = fgn[fgn.length - 1].v;
    const d = b - a;
    fgnDir = Math.abs(d) < 0.05 ? 0 : d > 0 ? 1 : -1;
    parts.push({
      label: "외국인",
      value: `${a.toFixed(2)}% → ${b.toFixed(2)}% (${pp(d)}%p)`,
      verdict: fgnDir > 0 ? "늘리는 중" : fgnDir < 0 ? "줄이는 중" : "그대로",
      dir: fgnDir as Part["dir"],
    });
  }
  if (org.length >= n) {
    const last = org.slice(-n);
    const sum = last.reduce((s, r) => s + r.v, 0);
    let shares = 0;
    for (const r of last) {
      const c = closeOf.get(r.d);
      if (c && c > 0) shares += (r.v * 1_000_000) / c;
    }
    const pct = own.shares ? (shares / own.shares) * 100 : null;
    const small = pct !== null ? Math.abs(pct) < 0.05 : Math.abs(sum) < 1000;
    orgDir = small ? 0 : sum > 0 ? 1 : -1;
    parts.push({
      label: "기관",
      value: `${sum >= 0 ? "순매수" : "순매도"} ${eok(sum)}${pct !== null ? ` (${pp(pct)}%p)` : ""}`,
      verdict: orgDir > 0 ? "사 모으는 중" : orgDir < 0 ? "덜어내는 중" : "큰 움직임 없음",
      dir: orgDir as Part["dir"],
    });
  }
  if (short.length >= n * 2) {
    const avg = (rs: Row[]) => rs.reduce((s, r) => s + r.v, 0) / rs.length;
    const now = avg(short.slice(-n));
    const before = avg(short.slice(-2 * n, -n));
    const rel = before > 0 ? now / before - 1 : 0;
    shortDir = Math.abs(rel) < 0.1 ? 0 : rel > 0 ? 1 : -1;
    parts.push({
      label: "공매도",
      value: `비중 평균 ${now.toFixed(1)}% (직전 ${n}일 ${before.toFixed(1)}%)`,
      verdict: shortDir > 0 ? "늘어남" : shortDir < 0 ? "줄어듦" : "비슷",
      dir: shortDir as Part["dir"],
    });
  }
  if (loan.length > n) {
    const a = loan[loan.length - 1 - n].v;
    const b = loan[loan.length - 1].v;
    const rel = a > 0 ? (b / a - 1) * 100 : 0;
    loanDir = Math.abs(rel) < 3 ? 0 : rel > 0 ? 1 : -1;
    const ratio = own.shares ? ` · 상장주식의 ${((b / own.shares) * 100).toFixed(2)}%` : "";
    parts.push({
      label: "대차",
      value: `잔고 ${pp(rel, 1)}%${ratio}`,
      verdict: loanDir > 0 ? "쌓이는 중 (공매도 대기 물량↑)" : loanDir < 0 ? "갚는 중 (숏커버 가능성)" : "비슷",
      dir: loanDir as Part["dir"],
    });
  }

  /* 기간과 주가 — 같은 n 거래일 */
  const cs = candles.filter((c) => ymdOf(c));
  const from = fgn.length > n ? fgn[fgn.length - 1 - n].d : org.length >= n ? org[org.length - n].d : null;
  const to = fgn.length ? fgn[fgn.length - 1].d : org.length ? org[org.length - 1].d : null;
  let priceChg: number | null = null;
  if (cs.length > n) {
    const a = cs[cs.length - 1 - n].close;
    const b = cs[cs.length - 1].close;
    if (a > 0) priceChg = (b / a - 1) * 100;
  }

  /* 한 줄 요약 — 숫자에서 바로 나오는 말만 */
  const who: string[] = [];
  if (fgnDir > 0 && orgDir > 0) who.push("외국인·기관이 함께 사 모으는 중");
  else if (fgnDir < 0 && orgDir < 0) who.push("외국인·기관이 함께 덜어내는 중");
  else {
    if (fgnDir > 0) who.push("외국인은 늘리고");
    if (fgnDir < 0) who.push("외국인은 줄이고");
    if (orgDir > 0) who.push("기관은 사 모으는 중");
    if (orgDir < 0) who.push("기관은 덜어내는 중");
  }
  const shortSide =
    loanDir < 0 && shortDir <= 0
      ? "대차가 줄어 공매도 압력은 약해지는 쪽"
      : loanDir > 0 && shortDir >= 0
        ? "대차가 쌓이고 공매도도 늘어 하방 압력이 커지는 쪽"
        : loanDir > 0
          ? "대차가 쌓이는 중"
          : shortDir > 0
            ? "공매도가 늘어나는 중"
            : "";
  const summary = [who.join(", "), shortSide].filter(Boolean).join(" · ");
  return { parts, from, to, priceChg, summary };
}

export function OwnTrend({ ownership, candles }: { ownership: OwnershipSeries | null; candles: Candle[] }) {
  if (!ownership) return null;
  const closeOf = new Map<string, number>();
  for (const c of candles) {
    const k = ymdOf(c);
    if (k) closeOf.set(k, c.close);
  }
  /* 5·10·20일 세 칸 (2026-12-21 — 벤티지: "5일 10일 20일 3개 섹션으로 해줘") */
  const blocks = [5, 10, 20].map((n) => ({ n, ...analyze(n, ownership, closeOf, candles) })).filter((b) => b.parts.length > 0);
  if (blocks.length === 0) return <div className="own-trend empty">지분·공매도 원장이 아직 짧아 동향을 못 적습니다.</div>;
  return (
    <div className="own-trend">
      {blocks.map((b) => (
        <div key={b.n} className="ot-block">
          <div className="ot-head">
            <b>최근 {b.n}거래일</b>
            {b.from && b.to && <span className="ot-span">{dd(b.from)}~{dd(b.to)}</span>}
            {b.priceChg !== null && (
              <span className={b.priceChg > 0 ? "positive" : b.priceChg < 0 ? "negative" : ""}>주가 {pp(b.priceChg, 1)}%</span>
            )}
          </div>
          {b.summary && <div className="ot-sum">{b.summary}</div>}
          <ul className="ot-list">
            {b.parts.map((p) => (
              <li key={p.label}>
                <span className="ot-k">{p.label}</span>
                <span className="ot-v">
                  {p.value}{" "}
                  {/* 색을 안 쓴다 — 외국인이 느는 것과 대차가 느는 것은 뜻이 반대라 같은 빨강이면 거짓말이 된다 */}
                  <span className="ot-d">
                    {p.dir > 0 ? "▲" : p.dir < 0 ? "▼" : "·"} {p.verdict}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="ot-note">원장(밤마다 쌓는 일별 값) 기준 · 기관은 순매수를 종가로 주식 수로 바꾼 추정 · 매매 판단이 아닙니다</div>
    </div>
  );
}
