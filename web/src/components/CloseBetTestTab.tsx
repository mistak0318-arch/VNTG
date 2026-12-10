import { useEffect, useState } from "react";
import { api, type BetStats, type BetTrade, type CloseBetTestResult } from "../api";

/**
 * **종배 테스트** (2026-12-11 — 벤티지: "그 종목에 내가 몇 개를 골라. 그런 다음에 종배 테스트에 집어넣어.
 * … 전날 얘가 종배했을 때 이익을 할 수 있는지 없는지 그걸 테스트하는 탭").
 *
 * 종목마다 ① 이번 종배(고른 날 종가 → 다음날) ② 최근 n일 매일 종배했다면 ③ 「강한 날」만 종배했다면.
 * 산 값은 **정규장 종가**, 판 값은 다음날 시가·고가·저가·종가. 수수료·세금은 안 뺐다.
 */

export interface BetPick {
  code: string;
  name: string;
  /** 고른 날 YYYYMMDD — 그날 종가에 산다 */
  date: string;
}

const DAYS_KEY = "vntg.cbp.testDays";

function p(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}
const cls = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? "" : v > 0 ? "positive" : "negative");
const ret = (a: number | null, b: number) => (a === null || !(b > 0) ? null : ((a - b) / b) * 100);
const md = (d: string | null) => (d ? `${Number(d.slice(4, 6))}/${Number(d.slice(6, 8))}` : "");

function PickLine({ t, pending }: { t: BetTrade; pending: boolean }) {
  if (pending) {
    return (
      <div className="cbt-pick muted">
        {md(t.d)} 종가에 삽니다 — 아직 장 마감 전이라 지금 값 {t.entry.toLocaleString("ko-KR")}원으로 잡아 둡니다. 마감 뒤에 정규장 종가로 바뀝니다.
      </div>
    );
  }
  if (!t.nd) {
    return (
      <div className="cbt-pick muted">
        {md(t.d)} 종가 {t.entry.toLocaleString("ko-KR")}원에 샀다면 — 다음날을 기다리는 중
      </div>
    );
  }
  const cells: [string, number | null][] = t.live
    ? [["지금", ret(t.close, t.entry)]]
    : [
        ["시가", ret(t.open, t.entry)],
        ["고가", ret(t.high, t.entry)],
        ["저가", ret(t.low, t.entry)],
        ["종가", ret(t.close, t.entry)],
      ];
  return (
    <div className="cbt-pick">
      <span className="muted">
        {md(t.d)} 종가 {t.entry.toLocaleString("ko-KR")} → {md(t.nd)}
        {t.live ? " (장중)" : ""}
      </span>
      {cells.map(([k, v]) => (
        <span key={k} className="cbt-c">
          <i>{k}</i>
          <b className={`num ${cls(v)}`}>{p(v)}</b>
        </span>
      ))}
    </div>
  );
}

function StatRow({ label, s }: { label: string; s: BetStats }) {
  if (s.n === 0) {
    return (
      <tr>
        <th>{label}</th>
        <td colSpan={5} className="muted">
          해당 날 없음
        </td>
      </tr>
    );
  }
  return (
    <tr>
      <th>
        {label}
        <br />
        <span className="muted">{s.n}번</span>
      </th>
      <td className={`num ${s.openWin >= 50 ? "positive" : "negative"}`}>{s.openWin.toFixed(0)}%</td>
      <td className={`num ${cls(s.openAvg)}`}>{p(s.openAvg)}</td>
      <td className={`num ${cls(s.highAvg)}`}>{p(s.highAvg)}</td>
      <td className="num">{s.high2.toFixed(0)}%</td>
      <td className={`num ${cls(s.closeAvg)}`}>
        {p(s.closeAvg)}
        <br />
        <span className="muted">{s.closeWin.toFixed(0)}%</span>
      </td>
    </tr>
  );
}

export function CloseBetTestTab({
  picks,
  onRemove,
  onClear,
  onSelectStock,
}: {
  picks: BetPick[];
  onRemove: (code: string) => void;
  onClear: () => void;
  onSelectStock?: (code: string, name: string) => void;
}) {
  const [days, setDays] = useState<number>(() => Number(localStorage.getItem(DAYS_KEY)) || 60);
  const [data, setData] = useState<CloseBetTestResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const key = picks.map((x) => `${x.code}${x.date}`).join(",");

  useEffect(() => {
    if (picks.length === 0) {
      setData(null);
      return;
    }
    let dead = false;
    setLoading(true);
    api
      .closeBetTest(picks, days)
      .then((r) => !dead && (setData(r), setErr(null)))
      .catch((e) => !dead && setErr(e instanceof Error ? e.message : "못 받았습니다"))
      .finally(() => !dead && setLoading(false));
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, days]);

  if (picks.length === 0) {
    return (
      <p className="muted cbt-empty">
        아직 담은 종목이 없습니다. 「후보 고르기」에서 종목 줄의 <b>＋</b> 를 눌러 담으세요 — 담은 날 종가에 샀다고 치고 다음날을 채점합니다.
      </p>
    );
  }

  const rows = data?.rows ?? [];
  /* 맨 위 한 줄 — 담은 종목들의 이번 종배(시가에 팔았다면) */
  const done = rows.filter((r) => r.pick && r.pick.nd && !r.pick.live && r.pick.open !== null);
  const openRets = done.map((r) => ret(r.pick!.open, r.pick!.entry) ?? 0);
  const avgOpen = openRets.length ? openRets.reduce((a, b) => a + b, 0) / openRets.length : null;

  return (
    <div className="cbt">
      <div className="cbp-frow">
        <span className="cbp-fl">성적 기간</span>
        {[20, 60, 120].map((n) => (
          <button
            key={n}
            className={`filter-btn ${days === n ? "active" : ""}`}
            onClick={() => {
              setDays(n);
              try {
                localStorage.setItem(DAYS_KEY, String(n));
              } catch {
                /* 무시 */
              }
            }}
          >
            {n}일
          </button>
        ))}
        <span className="muted">{loading ? "받는 중…" : ""}</span>
        <button className="filter-btn cbt-clear" onClick={() => confirm(`담은 ${picks.length}종목을 모두 뺄까요?`) && onClear()}>
          모두 빼기
        </button>
      </div>
      {avgOpen !== null && (
        <div className="cbt-sum">
          이번 종배 채점 {done.length}종목 · 다음날 시가에 팔았다면 평균 <b className={`num ${cls(avgOpen)}`}>{p(avgOpen)}</b> · 이익{" "}
          {openRets.filter((x) => x > 0).length} / 손실 {openRets.filter((x) => x <= 0).length}
        </div>
      )}
      <p className="muted cbp-hint">
        산 값 = 그날 <b>정규장 종가</b>, 판 값 = 다음날 시가·고가·저가·종가. 수수료·세금은 빼지 않았습니다. 「강한 날」 = 그날 +3%↑ 이고 거래량이
        20일 평균의 2배↑ — 종가 베팅 후보에 오를 만한 날만 골라 본 성적입니다.
      </p>
      {err && <div className="error-banner">{err}</div>}

      <div className="cbt-cards">
      {picks.map((pk) => {
        const r = rows.find((x) => x.code === pk.code);
        return (
          <section key={pk.code} className="card cbt-card">
            <div className="cbt-h">
              <button className="cbt-name" onClick={() => onSelectStock?.(pk.code, pk.name)}>
                <b>{pk.name}</b> <span className="muted">{pk.code}</span>
              </button>
              <span className="muted">{md(pk.date)} 담음</span>
              <button className="cbt-x" onClick={() => onRemove(pk.code)} aria-label="빼기" title="빼기">
                ×
              </button>
            </div>
            {!r ? (
              <p className="muted">{loading ? "받는 중…" : "-"}</p>
            ) : r.bars < 3 ? (
              <p className="muted">일봉 원장에 이 종목이 아직 없습니다 (매일 밤 쌓입니다).</p>
            ) : (
              <>
                {r.pick ? <PickLine t={r.pick} pending={r.pickPending} /> : <p className="muted cbt-pick">담은 날의 일봉이 원장에 없습니다.</p>}
                <div className="cbt-tw">
                  <table className="cbt-t">
                    <thead>
                      <tr>
                        <th>최근 {days}일</th>
                        <th title="다음날 시가가 산 값보다 높았던 비율">시가<br />승률</th>
                        <th>시가<br />평균</th>
                        <th title="다음날 고가까지 — 잘 팔았을 때의 상한">고가<br />평균</th>
                        <th title="다음날 고가가 +2%에 닿은 비율">+2%<br />닿음</th>
                        <th title="괄호 = 종가 승률">종가<br />평균</th>
                      </tr>
                    </thead>
                    <tbody>
                      <StatRow label="모든 날" s={r.all} />
                      <StatRow label="강한 날" s={r.strong} />
                    </tbody>
                  </table>
                </div>
                {/* 최근 10번 — 다음날 시가 기준 칸 줄. ★ = 강한 날 */}
                <div className="cbt-dots" title="최근 10번 종배 — 다음날 시가에 팔았다면 (★ = 강한 날)">
                  {r.recent
                    .filter((t) => t.nd && !t.live && t.open !== null)
                    .slice(0, 10)
                    .reverse()
                    .map((t) => {
                      const v = ret(t.open, t.entry);
                      return (
                        <span key={t.d} className={`cbt-dot ${cls(v)}`} title={`${md(t.d)} → ${md(t.nd)} 시가 ${p(v)}${t.strong ? " · 강한 날" : ""}`}>
                          <i>
                            {md(t.d)}
                            {t.strong ? "★" : ""}
                          </i>
                          {p(v, 1)}
                        </span>
                      );
                    })}
                </div>
              </>
            )}
          </section>
        );
      })}
      </div>
    </div>
  );
}
