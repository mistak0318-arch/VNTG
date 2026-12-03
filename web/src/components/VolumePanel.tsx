import { useEffect, useState } from "react";
import { api, type OwnershipSeries, type RawRecord } from "../api";
import { toBusinessDay, TrendLineChart, type TrendSeries } from "./TrendLineChart";
import { VolumeFlowChart } from "./SupplyDetailPanel";

/**
 * **거래량 탭** (2026-12-03 — 벤티지: "거래량 추이로 해당 항목의 관심도 변화나 수급변화를 읽을수
 * 잇잖아 … 종합에 있는거랑 니가 붙이면 더 좋겠다 싶은거").
 *
 * 종합의 「거래량 흐름」은 막대와 평균선 하나 — **많아지나 줄어드나** 까지다. 여기는 거기에 넷을 붙인다:
 *
 *   ① **관심의 계단** — 5일·20일·60일 평균 거래대금. 셋이 위로 쌓이면 관심이 붙는 중, 아래로 쌓이면
 *      식는 중. 거래량이 아니라 **대금**으로 재는 건 주가가 두 배가 되면 같은 관심도 주식 수는 반이라서다.
 *   ② **오른 날 거래 vs 내린 날 거래** — 20일 동안 오른 날 거래량 합 ÷ 내린 날 합. 같은 주가라도
 *      오를 때 거래가 몰렸는지 내릴 때 몰렸는지가 다르다. 그리고 그걸 누적한 **OBV** 를 주가 옆에.
 *   ③ **급증한 날 표** — 직전 20일 평균의 2배 넘게 터진 날. 그날 누가 샀나(외국인·기관·개인,
 *      우리 원장이라 TR 0), 어디서 마감했나(윗꼬리), 그날 종가에서 지금 얼마나 왔나.
 *   ④ **글** — 위 숫자에서 바로 나오는 말만. 매수·매도 판단은 적지 않는다(OwnTrend 와 같은 규칙).
 *
 * 체결금액대(누가 얼마짜리로 사나)·차트 매물대(어느 가격에 쌓였나)와는 겹치지 않게 했다 —
 * 이 탭은 **날짜 축**의 이야기만 한다.
 */

interface Day {
  d: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  /** 거래대금(백만원) — 없으면 거래량×종가로 어림 */
  amt: number;
}

type FlowRow = NonNullable<OwnershipSeries["flow"]>[number];

const n = (x: unknown) => {
  const v = Math.abs(Number(x));
  return Number.isFinite(v) ? v : 0;
};
const dd = (d: string) => `${d.slice(4, 6)}/${d.slice(6, 8)}`;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (v: number, digits = 1) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
/** 백만원 → 억 */
const eok = (m: number, signed = false) => {
  const v = m / 100;
  const s = Math.abs(v) >= 100 ? Math.round(v).toLocaleString("ko-KR") : v.toFixed(Math.abs(v) >= 10 ? 0 : 1);
  return `${signed && v > 0 ? "+" : ""}${s}억`;
};
const qty = (v: number) =>
  v >= 1e8 ? `${(v / 1e8).toFixed(1)}억주` : v >= 1e4 ? `${Math.round(v / 1e4).toLocaleString("ko-KR")}만주` : `${Math.round(v).toLocaleString("ko-KR")}주`;
const sgn = (v: number) => (v > 0 ? "positive" : v < 0 ? "negative" : "");

function toDays(rows: RawRecord[]): Day[] {
  const out: Day[] = [];
  for (const r of rows) {
    const d = String(r.dt ?? "");
    if (!/^\d{8}$/.test(d)) continue;
    const c = n(r.cur_prc);
    const v = n(r.trde_qty);
    const pr = r.trde_prica === undefined || r.trde_prica === "" ? NaN : n(r.trde_prica);
    out.push({ d, o: n(r.open_pric) || c, h: n(r.high_pric) || c, l: n(r.low_pric) || c, c, v, amt: Number.isFinite(pr) && pr > 0 ? pr : (v * c) / 1e6 });
  }
  out.sort((a, b) => a.d.localeCompare(b.d));
  /* 장 전 오늘 자리(거래량 0)는 봉이 아니다 — 지난 장까지로 잰다 (VolumeFlowChart 와 같은 규칙) */
  while (out.length > 1 && out[out.length - 1].v === 0) out.pop();
  return out;
}

interface Spike {
  i: number;
  day: Day;
  mult: number;
  chg: number;
  /** 고저 안에서 종가 자리 0~1 */
  pos: number;
  flow: FlowRow | null;
  since: number;
  heldLow: boolean;
}

function analyze(days: Day[], flowBy: Map<string, FlowRow>, shares: number | null) {
  const L = days.length;
  const last = days[L - 1];
  const prev = days[L - 2];
  const vols = days.map((x) => x.v);
  const amts = days.map((x) => x.amt);
  const tail = (xs: number[], k: number, end = L) => xs.slice(Math.max(0, end - k), end);

  const v20 = avg(tail(vols, 20, L - 1));
  const mult = v20 > 0 ? last.v / v20 : null;
  /* 60일 중 몇 번째로 큰 거래량인가 */
  const win60 = tail(vols, 60);
  const rank = win60.filter((v) => v > last.v).length + 1;
  const turnover = shares ? (last.v / shares) * 100 : null;
  const turnover20 = shares ? (v20 / shares) * 100 : null;

  const a5 = avg(tail(amts, 5));
  const a20 = avg(tail(amts, 20));
  const a60 = avg(tail(amts, 60));

  /* 오른 날 거래 vs 내린 날 거래 — 20일 */
  let up = 0;
  let down = 0;
  let upN = 0;
  let downN = 0;
  for (let i = Math.max(1, L - 20); i < L; i += 1) {
    if (days[i].c > days[i - 1].c) {
      up += days[i].v;
      upN += 1;
    } else if (days[i].c < days[i - 1].c) {
      down += days[i].v;
      downN += 1;
    }
  }
  const udRatio = down > 0 ? up / down : null;

  /* OBV — 화면 창(120일) 시작을 0 으로 */
  const from = Math.max(1, L - 120);
  const obv: { d: string; v: number }[] = [];
  let acc = 0;
  for (let i = from; i < L; i += 1) {
    if (days[i].c > days[i - 1].c) acc += days[i].v;
    else if (days[i].c < days[i - 1].c) acc -= days[i].v;
    obv.push({ d: days[i].d, v: acc });
  }
  const obvAt = (back: number) => obv[Math.max(0, obv.length - 1 - back)]?.v ?? 0;
  const obv20 = obvAt(0) - obvAt(20);
  const px20 = L > 20 ? (last.c / days[L - 21].c - 1) * 100 : 0;

  /* 급증한 날 — 직전 20일 평균의 2배 이상, 최근 60일 */
  const spikes: Spike[] = [];
  for (let i = Math.max(20, L - 60); i < L; i += 1) {
    const base = avg(vols.slice(i - 20, i));
    if (base <= 0) continue;
    const m = days[i].v / base;
    if (m < 2) continue;
    const x = days[i];
    const after = days.slice(i + 1);
    spikes.push({
      i,
      day: x,
      mult: m,
      chg: (x.c / days[i - 1].c - 1) * 100,
      pos: x.h > x.l ? (x.c - x.l) / (x.h - x.l) : 0.5,
      flow: flowBy.get(x.d) ?? null,
      since: (last.c / x.c - 1) * 100,
      heldLow: after.every((a) => a.c >= x.l),
    });
  }
  spikes.reverse();

  return { L, last, prev, v20, mult, rank, win60: win60.length, turnover, turnover20, a5, a20, a60, up, down, upN, downN, udRatio, obv, obv20, px20, spikes };
}

type A = ReturnType<typeof analyze>;

/** 숫자에서 바로 나오는 말만 */
function sentences(a: A): { text: string; dir: 1 | -1 | 0 }[] {
  const out: { text: string; dir: 1 | -1 | 0 }[] = [];
  const r5 = a.a20 > 0 ? a.a5 / a.a20 : 1;
  const r20 = a.a60 > 0 ? a.a20 / a.a60 : 1;
  if (r5 >= 1.3)
    out.push({ text: `최근 5일 거래대금이 20일 평균의 ${r5.toFixed(1)}배 — 관심이 붙는 중`, dir: 1 });
  else if (r5 <= 0.75) out.push({ text: `최근 5일 거래대금이 20일 평균의 ${r5.toFixed(1)}배 — 관심이 식는 중`, dir: -1 });
  else out.push({ text: `최근 5일 거래대금은 20일 평균과 비슷하다 (${r5.toFixed(1)}배)`, dir: 0 });
  if (r20 >= 1.3) out.push({ text: `20일 평균도 60일 평균의 ${r20.toFixed(1)}배 — 한 달째 거래가 늘어 있다`, dir: 1 });
  else if (r20 <= 0.75) out.push({ text: `20일 평균이 60일 평균의 ${r20.toFixed(1)}배 — 한 달 내내 거래가 말라 있다`, dir: -1 });

  if (a.udRatio !== null) {
    if (a.udRatio >= 1.5)
      out.push({ text: `20일 동안 오른 날 거래가 내린 날의 ${a.udRatio.toFixed(1)}배 (${a.upN}일 vs ${a.downN}일) — 오를 때 거래가 몰렸다`, dir: 1 });
    else if (a.udRatio <= 0.67)
      out.push({ text: `20일 동안 내린 날 거래가 오른 날의 ${(1 / a.udRatio).toFixed(1)}배 (${a.downN}일 vs ${a.upN}일) — 내릴 때 거래가 몰렸다`, dir: -1 });
    else out.push({ text: `오른 날·내린 날 거래가 엇비슷하다 (${a.udRatio.toFixed(2)}배)`, dir: 0 });
  }
  if (a.px20 < -2 && a.obv20 > 0) out.push({ text: `주가는 20일 ${pct(a.px20)}인데 OBV 는 올랐다 — 내린 날 거래가 적었다`, dir: 1 });
  else if (a.px20 > 2 && a.obv20 < 0) out.push({ text: `주가는 20일 ${pct(a.px20)}인데 OBV 는 내렸다 — 오른 날 거래가 약했다`, dir: -1 });

  const recent = a.spikes[0];
  const in20 = a.spikes.filter((s) => s.i >= a.L - 20).length;
  if (recent) {
    const who: string[] = [];
    const f = recent.flow;
    if (f) {
      const parts: [string, number | null][] = [["외국인", f.fgn], ["기관", f.org], ["개인", f.ind]];
      const buyers = parts.filter(([, v]) => v !== null && v > 0).sort((x, y) => (y[1] as number) - (x[1] as number));
      if (buyers.length) who.push(`${buyers[0][0]} ${eok(buyers[0][1] as number, true)}`);
    }
    out.push({
      text:
        `최근 급증은 ${dd(recent.day.d)} (평균의 ${recent.mult.toFixed(1)}배, ${pct(recent.chg)})` +
        (who.length ? ` · 그날 가장 많이 산 쪽 ${who[0]}` : "") +
        ` · 그날 종가에서 지금 ${pct(recent.since)}` +
        (recent.heldLow ? " · 그날 저가는 아직 지킨다" : " · 그날 저가를 깼다") +
        (in20 > 1 ? ` (20일 안에 ${in20}번)` : ""),
      dir: !recent.heldLow ? -1 : recent.since > 0 ? 1 : 0,
    });
  } else out.push({ text: "최근 60일 동안 평균의 2배 넘게 터진 날이 없다", dir: 0 });
  return out;
}

export function VolumePanel({ code }: { code: string }) {
  const [days, setDays] = useState<Day[] | null>(null);
  const [own, setOwn] = useState<OwnershipSeries | null>(null);
  useEffect(() => {
    let alive = true;
    setDays(null);
    setOwn(null);
    api
      .dailyChart(code)
      .then((d) => alive && setDays(toDays(((d as RawRecord).stk_dt_pole_chart_qry as RawRecord[] | undefined) ?? [])))
      .catch(() => alive && setDays([]));
    api
      .ownership(code)
      .then((o) => alive && setOwn(o))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [code]);

  if (days === null) return <div className="empty">거래량 불러오는 중...</div>;
  if (days.length < 25) return <div className="empty">일봉이 모자라 거래량을 잴 수 없습니다</div>;

  const flowBy = new Map<string, FlowRow>((own?.flow ?? []).map((f) => [f.d, f]));
  const a = analyze(days, flowBy, own?.shares ?? null);
  const lines = sentences(a);
  const hasFlow = (own?.flow?.length ?? 0) > 0;

  const obvSeries: TrendSeries[] = [
    {
      label: "주가",
      color: "#8b96a5",
      axis: "left",
      data: a.obv.map((x) => ({ time: toBusinessDay(x.d)!, value: days.find((y) => y.d === x.d)?.c ?? 0 })).filter((x) => x.time),
    },
    { label: "OBV", color: "#22c55e", axis: "right", data: a.obv.map((x) => ({ time: toBusinessDay(x.d)!, value: x.v })).filter((x) => x.time) },
  ];
  const stairMax = Math.max(a.a5, a.a20, a.a60, 1);

  return (
    <div className="vol-panel">
      <div className="vol-tiles">
        <div className="vol-tile">
          <div className="vt-k">거래량 · {dd(a.last.d)}</div>
          <div className="vt-v">{qty(a.last.v)}</div>
          {a.mult !== null && (
            <div className={`vt-s ${a.mult >= 1.5 ? "positive" : a.mult < 0.7 ? "negative" : ""}`}>20일 평균의 {a.mult.toFixed(1)}배</div>
          )}
        </div>
        <div className="vol-tile">
          <div className="vt-k">거래대금</div>
          <div className="vt-v">{eok(a.last.amt)}</div>
          <div className="vt-s">20일 평균 {eok(a.a20)}</div>
        </div>
        {a.turnover !== null && (
          <div className="vol-tile">
            <div className="vt-k">회전율</div>
            <div className="vt-v">{a.turnover.toFixed(2)}%</div>
            <div className="vt-s">20일 평균 {a.turnover20!.toFixed(2)}%</div>
          </div>
        )}
        <div className="vol-tile">
          <div className="vt-k">{a.win60}일 중</div>
          <div className="vt-v">{a.rank}번째</div>
          <div className="vt-s">{a.rank <= 3 ? "손꼽히게 많은 날" : a.rank >= a.win60 - 5 ? "가장 한산한 축" : "중간"}</div>
        </div>
      </div>

      <div className="own-trend vol-text">
        <ul className="vol-lines">
          {lines.map((l, i) => (
            <li key={i}>
              <span className={`vl-dot ${l.dir > 0 ? "up" : l.dir < 0 ? "down" : ""}`}>{l.dir > 0 ? "▲" : l.dir < 0 ? "▼" : "·"}</span>
              {l.text}
            </li>
          ))}
        </ul>
        <div className="ot-note">숫자에서 바로 나오는 말만 적었습니다 — 사고팔 판단이 아닙니다.</div>
      </div>

      <VolumeFlowChart code={code} />

      <h3 className="section-heading">관심의 계단 <span className="ot-span">평균 거래대금</span></h3>
      <div className="vol-stairs">
        {(
          [
            ["5일", a.a5],
            ["20일", a.a20],
            ["60일", a.a60],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="vs-row">
            <span className="vs-k">{k}</span>
            <span className="vs-bar">
              <i style={{ width: `${Math.max(2, (v / stairMax) * 100)}%` }} />
            </span>
            <span className="vs-v">{eok(v)}</span>
          </div>
        ))}
      </div>
      <div className="table-note">위(짧은 기간)가 길면 최근에 관심이 붙은 것, 짧으면 식은 것입니다.</div>

      <h3 className="section-heading">
        오른 날 거래 vs 내린 날 거래 <span className="ot-span">20일</span>
      </h3>
      <div className="vol-ud">
        <div className="vu-bar">
          <i className="up" style={{ flex: a.up || 0.0001 }} />
          <i className="down" style={{ flex: a.down || 0.0001 }} />
        </div>
        <div className="vu-legend">
          <span className="positive">오른 날 {a.upN}일 · {qty(a.up)}</span>
          <span className="negative">내린 날 {a.downN}일 · {qty(a.down)}</span>
        </div>
      </div>
      <h3 className="section-heading">
        OBV <span className="ot-span">오른 날 거래량은 더하고 내린 날은 빼서 쌓은 선 · 최근 {a.obv.length}일</span>
      </h3>
      <div className="chart-wrap">
        <TrendLineChart height={170} series={obvSeries} />
      </div>
      <div className="table-note">주가와 OBV 가 같이 가면 거래가 주가를 받쳐 주는 것, 갈라지면(주가↓ OBV↑ 또는 반대) 거래가 다른 말을 하는 것입니다.</div>

      <h3 className="section-heading">
        거래량 터진 날 <span className="ot-span">최근 60일 · 직전 20일 평균의 2배 이상</span>
      </h3>
      {a.spikes.length === 0 ? (
        <div className="empty">최근 60일 동안 평균의 2배 넘게 터진 날이 없습니다</div>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table vol-spikes">
            <thead>
              <tr>
                <th>날짜</th>
                <th>배수</th>
                <th>등락</th>
                <th>마감</th>
                {hasFlow && (
                  <>
                    <th>외국인</th>
                    <th>기관</th>
                    <th>개인</th>
                  </>
                )}
                <th>그 뒤</th>
              </tr>
            </thead>
            <tbody>
              {a.spikes.map((s) => (
                <tr key={s.day.d}>
                  <td>{dd(s.day.d)}</td>
                  <td>{s.mult.toFixed(1)}배</td>
                  <td className={sgn(s.chg)}>{pct(s.chg)}</td>
                  <td title={`고저 사이 ${Math.round(s.pos * 100)}% 자리에서 마감`}>{s.pos >= 0.7 ? "고가권" : s.pos <= 0.3 ? "밀림" : "중간"}</td>
                  {hasFlow && (
                    <>
                      {([s.flow?.fgn, s.flow?.org, s.flow?.ind] as (number | null | undefined)[]).map((v, k) => (
                        <td key={k} className={v ? sgn(v) : ""}>
                          {v === null || v === undefined ? "-" : eok(v, true)}
                        </td>
                      ))}
                    </>
                  )}
                  <td className={sgn(s.since)} title={s.heldLow ? "그날 저가 아래로 마감한 날이 아직 없다" : "그 뒤 그날 저가 아래로 마감한 날이 있다"}>
                    {pct(s.since)}
                    {s.heldLow ? "" : " ✕"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="table-note">
        「마감」은 그날 고가·저가 사이 어디서 끝났나 — 밀림은 윗꼬리가 길었던 날. 「그 뒤」는 그날 종가에서 지금까지, ✕ 는 그 뒤 그날 저가 아래로 마감한 적이 있다는 뜻.
        {hasFlow ? " 순매수는 우리 원장(장 마감 뒤 확정치)." : ""}
      </div>
    </div>
  );
}
