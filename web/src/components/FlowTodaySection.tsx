import { useEffect, useState } from "react";
import { api, type FlowToday, type FlowTodayRow } from "../api";

/**
 * **당일 수급 우위** — 데일리 리포트 (2026-12-17 — 벤티지: "전종목 마크집계는 없어도 될거 같고 당일 외국인 수급 우위
 * 당일 기관 수급 우위 쌍끌이 수급 우위 이렇게 해서 보여주자 상위 10개").
 *
 * 전 종목 일별 원장의 가장 최근 날 줄로 세운다(키움 조회 0). 쌍끌이는 외국인·기관계가 **그날 둘 다** 순매수한 종목을
 * 합으로 세운 것이다 — 시세분석의 🧲 쌍끌이 마크(외국인·주포 5·10·20일)와는 다른 물음이다.
 */
const eok = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("ko-KR")}억`;
const pct = (n: number | null) => (n === null ? "" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);
const cls = (n: number | null) => (n === null || n === 0 ? "" : n > 0 ? "up" : "down");

function Col({ title, hint, rows, val, sub, onSelectStock }: { title: string; hint: string; rows: FlowTodayRow[]; val: (r: FlowTodayRow) => number; sub?: (r: FlowTodayRow) => string; onSelectStock: (code: string, name: string) => void }) {
  return (
    <div className="ftd-col">
      <div className="ftd-h" title={hint}>
        {title}
      </div>
      {rows.length === 0 && <div className="pt-n">없음</div>}
      <ol className="ftd-list">
        {rows.map((r, i) => (
          <li key={r.code}>
            <button type="button" onClick={() => onSelectStock(r.code, r.name)}>
              <span className="ftd-n">{i + 1}</span>
              <span className="ftd-name">
                {r.name}
                {sub && <small>{sub(r)}</small>}
              </span>
              <span className={`ftd-rate ${cls(r.rate)}`}>{pct(r.rate)}</span>
              <b className="ftd-amt up">{eok(val(r))}</b>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function FlowTodaySection({ onSelectStock }: { onSelectStock: (code: string, name: string) => void }) {
  const [d, setD] = useState<FlowToday | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .flowToday()
      .then((r) => alive && setD(r))
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, []);
  if (err) return <p className="pt-n">수급 순위를 못 받았습니다 — {err}</p>;
  if (!d) return <p className="pt-n">불러오는 중…</p>;
  if (!d.day) return <p className="pt-n">아직 수급 원장이 없습니다 — 마감 뒤 정리가 돌면 채워집니다.</p>;
  return (
    <div className="ftd">
      <p className="pt-n">
        {d.day.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")} 기준 · 순매수 금액 상위 10 · KRX+NXT 통합 · 등락률은 지금 시세
      </p>
      <div className="ftd-grid">
        <Col title="외국인 수급 우위" hint="그날 외국인 순매수 금액 상위" rows={d.fgn} val={(r) => r.fgn} sub={(r) => `기관 ${eok(r.org)}`} onSelectStock={onSelectStock} />
        <Col title="기관 수급 우위" hint="그날 기관계 순매수 금액 상위" rows={d.org} val={(r) => r.org} sub={(r) => `외국인 ${eok(r.fgn)}`} onSelectStock={onSelectStock} />
        <Col
          title="쌍끌이 수급 우위"
          hint="그날 외국인·기관계가 둘 다 순매수 — 두 금액의 합 상위"
          rows={d.both}
          val={(r) => r.fgn + r.org}
          sub={(r) => `외 ${eok(r.fgn)} · 기 ${eok(r.org)}`}
          onSelectStock={onSelectStock}
        />
      </div>
    </div>
  );
}
