import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  type JRadarBtState,
  type JRadarDuel,
  type JRadarBtSummary,
  type JRadarConfig,
  type JRadarHold,
  type JRadarRow,
  type JRadarScan,
  type JRadarTier,
} from "../api";

/**
 * **J레이더** (2026-12-20 — 벤티지: "대세 테마로 가야 되는데 … 수급과 그 차트의 모양 … 연기금, 사모펀드,
 * 투신 … 체결강도 … 체결에 매수세 유입되는 시그널 … 시가총액은 내가 조절 … 언제 보유하고 언제 매도하는
 * 시그널로, 언제 손절하는 시그널까지 … 후보군은 자동으로 … 기본값으로 모든 설정을 맞춰주고 그 세부 설정을
 * 내가 더 변경할 수 있게끔 … 실전 투자용 메뉴").
 *
 * 탭 넷: 후보(A 진입·B 대기·C 관찰) · 담은 종목(보유·매도·손절 신호) · 백테스트 · 설정.
 * 판정은 서버 `jRadarEngine` 하나 — 레이더와 백테스트가 같은 함수를 지난다.
 */

type Tab = "radar" | "hold" | "bt" | "cfg";
const TAB_KEY = "vntg.jr.tab";
const TIER_KEY = "vntg.jr.tier";

const TIERS: { key: JRadarTier; label: string; hint: string }[] = [
  { key: "A", label: "A 진입", hint: "켜 둔 조건을 전부 통과 — 지금 진입을 볼 종목" },
  { key: "B", label: "B 대기", hint: "하나만 모자람 — 무엇이 모자란지 빨간 칸으로" },
  { key: "C", label: "C 관찰", hint: "둘 이상 모자라지만 외국인이나 주포가 5일째 들어오기 시작" },
];

const kstYmd = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
const dateDot = (d: string) => (d.length === 8 ? `${d.slice(2, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d);
const won = (v: number | null | undefined) => (v === null || v === undefined ? "-" : Math.round(v).toLocaleString("ko-KR"));
const eok = (v: number | null | undefined) => {
  if (v === null || v === undefined) return "-";
  const a = Math.abs(v);
  const s = a >= 10000 ? `${(a / 10000).toFixed(a >= 100000 ? 0 : 1)}조` : `${Math.round(a).toLocaleString("ko-KR")}억`;
  return v < 0 ? `-${s}` : s;
};
const sEok = (v: number | null | undefined) => (v === null || v === undefined ? "-" : `${v > 0 ? "+" : ""}${eok(v)}`);
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`);
const sign = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? "" : v > 0 ? "positive" : "negative");

export function JRadarPage({ onSelectStock }: { onSelectStock?: (code: string, name: string) => void }) {
  const [tab, setTab] = useState<Tab>(() => {
    const t = localStorage.getItem(TAB_KEY) as Tab | null;
    return t && ["radar", "hold", "bt", "cfg"].includes(t) ? t : "radar";
  });
  const pick = (t: Tab) => {
    setTab(t);
    localStorage.setItem(TAB_KEY, t);
  };
  const [scan, setScan] = useState<JRadarScan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hold, setHold] = useState<JRadarHold[] | null>(null);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      setScan(await api.jradarScan(force));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  const loadHold = useCallback(async () => {
    try {
      setHold((await api.jradarHold()).rows);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadHold();
  }, [load, loadHold]);
  /* 장중엔 30초마다 — 체결강도·체결 무늬·오늘 등락이 바뀐다 */
  useEffect(() => {
    if (!scan?.live) return;
    const t = window.setInterval(() => {
      void load();
      void loadHold();
    }, 30_000);
    return () => window.clearInterval(t);
  }, [scan?.live, load, loadHold]);

  const held = useMemo(() => new Set((hold ?? []).map((h) => h.code)), [hold]);
  const addFromRow = async (r: JRadarRow) => {
    try {
      setHold((await api.jradarAddHold({ code: r.code, name: r.name, entryDate: kstYmd(), entryPrice: r.plan.base })).rows);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="page jr">
      <div className="jr-head">
        <h2>
          J레이더 <span className="muted jr-sub">대세 테마 · 수급 · 차트 · 체결</span>
        </h2>
        <div className="jr-tabs" role="tablist">
          {(
            [
              ["radar", "후보"],
              ["hold", `담은 종목${hold && hold.length ? ` ${hold.length}` : ""}`],
              ["bt", "백테스트"],
              ["cfg", "설정"],
            ] as [Tab, string][]
          ).map(([k, l]) => (
            <button key={k} className={`filter-btn ${tab === k ? "active" : ""}`} onClick={() => pick(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {err && <div className="error-banner">{err}</div>}
      {tab === "radar" && (
        <RadarTab scan={scan} loading={loading} onReload={() => void load(true)} onSelectStock={onSelectStock} held={held} onAdd={addFromRow} />
      )}
      {tab === "hold" && <HoldTab rows={hold} setRows={setHold} onSelectStock={onSelectStock} setErr={setErr} />}
      {tab === "bt" && <BtTab onSelectStock={onSelectStock} />}
      {tab === "cfg" && (
        <CfgTab
          onSaved={() => {
            void load(true);
            void loadHold();
          }}
        />
      )}
    </div>
  );
}

/* ───────── 후보 ───────── */

function RadarTab({
  scan,
  loading,
  onReload,
  onSelectStock,
  held,
  onAdd,
}: {
  scan: JRadarScan | null;
  loading: boolean;
  onReload: () => void;
  onSelectStock?: (code: string, name: string) => void;
  held: Set<string>;
  onAdd: (r: JRadarRow) => void;
}) {
  const [tier, setTier] = useState<JRadarTier>(() => (localStorage.getItem(TIER_KEY) as JRadarTier | null) ?? "A");
  const [theme, setTheme] = useState<string | null>(null);
  if (!scan) return <p className="muted">{loading ? "레이더를 돌리는 중…" : "아직 결과가 없습니다."}</p>;
  const cfg = scan.cfg;
  const rows = (scan[tier] ?? []).filter((r) => !theme || r.themes.includes(theme));
  const pickTier = (t: JRadarTier) => {
    setTier(t);
    localStorage.setItem(TIER_KEY, t);
  };
  return (
    <>
      <div className="jr-sum">
        <span>
          기준일 <b>{dateDot(scan.asOf)}</b> 마감
          {scan.live && <span className="jr-live">장중 · 오늘 등락·체결 얹음</span>}
        </span>
        <span>
          시장 평균 {cfg.themeDays}일 <b className={sign(scan.mkt)}>{pct(scan.mkt)}</b>
        </span>
        <span className="jr-funnel">
          체 통과 <b>{scan.counts.universe}</b> → {cfg.themeOn ? "대세 테마" : "테마 관문 끔"} <b>{scan.counts.gated}</b> → A <b>{scan.counts.A}</b> · B{" "}
          <b>{scan.counts.B}</b> · C <b>{scan.counts.C}</b>
        </span>
        <button className="filter-btn" onClick={onReload} disabled={loading}>
          {loading ? "도는 중…" : "다시 돌리기"}
        </button>
      </div>

      {cfg.themeOn && (
        <div className="jr-themes">
          <button className={`jr-theme ${theme === null ? "on" : ""}`} onClick={() => setTheme(null)}>
            전체 테마
          </button>
          {scan.hot.map((h) => (
            <button
              key={h.no}
              className={`jr-theme ${theme === h.name ? "on" : ""}`}
              onClick={() => setTheme(theme === h.name ? null : h.name)}
              title={`${cfg.themeDays}일 평균 ${pct(h.ret)} · 시장 대비 +${h.excess.toFixed(1)}%p · 상승비율 ${h.breadth.toFixed(0)}% · ${h.measured}/${h.members}종목`}
            >
              {h.name} <span className="positive">+{h.excess.toFixed(0)}</span>
              {h.passed > 0 && <span className="jr-theme-a">A{h.passed}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="jr-tiers">
        {TIERS.map((t) => (
          <button key={t.key} className={`filter-btn jr-tier-${t.key} ${tier === t.key ? "active" : ""}`} onClick={() => pickTier(t.key)} title={t.hint}>
            {t.label} <span className="jr-n">{t.key === "C" ? scan.C.length : scan.counts[t.key]}</span>
          </button>
        ))}
        <span className="muted jr-hint">{TIERS.find((t) => t.key === tier)?.hint}</span>
      </div>
      {scan.notes.map((n) => (
        <p key={n} className="muted jr-hint">
          {n}
        </p>
      ))}
      {rows.length === 0 ? (
        <p className="muted">
          이 단에 종목이 없습니다.{tier === "A" ? " B 대기를 보거나 설정에서 문턱을 낮춰 보세요." : ""}
        </p>
      ) : (
        <div className="jr-tablewrap">
          <table className="jr-table">
            <thead>
              <tr>
                <th>종목</th>
                <th>오늘</th>
                <th>시총</th>
                <th title={`외국인 ${cfg.flowDays}일 순매수 · 시총 대비`}>외국인 {cfg.flowDays}일</th>
                <th title="투신+연기금+사모">주포 {cfg.flowDays}일</th>
                <th>연기금·사모·투신</th>
                <th title="20일선 이격 · 20일 수익률">차트</th>
                <th>조건</th>
                <th title={`기준가에서 손절 −${cfg.stopPct}%${cfg.targetPct ? ` · 익절 +${cfg.targetPct}%` : ""}`}>손절·익절</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <RadarLine key={r.code} r={r} onSelectStock={onSelectStock} held={held.has(r.code)} onAdd={() => onAdd(r)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted jr-foot">
        수급·차트는 기준일 마감 값입니다(원장은 장 끝나고 쌓여요). 장중엔 오늘 등락·체결강도·체결 무늬를 위에 얹고 30초마다 다시 봅니다. 체결
        무늬는 A·B 상위 20종목만 실시간으로 걸어요. 조회는 하나도 안 늘어납니다.
      </p>
    </>
  );
}

function RadarLine({ r, onSelectStock, held, onAdd }: { r: JRadarRow; onSelectStock?: (code: string, name: string) => void; held: boolean; onAdd: () => void }) {
  const m = r.metrics;
  return (
    <tr className={onSelectStock ? "clickable-row" : undefined} onClick={() => onSelectStock?.(r.code, r.name)}>
      <td className="jr-name">
        <b>{r.name}</b>
        <span className="muted jr-th">{r.themes.slice(0, 2).join(" · ")}</span>
      </td>
      <td className={`num ${sign(r.now?.changeRate)}`}>{r.now ? pct(r.now.changeRate, 2) : <span className="muted">{won(m.close)}</span>}</td>
      <td className="num">{eok(m.cap)}</td>
      <td className={`num ${sign(m.flow.fgn)}`}>
        {sEok(m.flow.fgn)}
        <span className="muted jr-small">{m.fgnBp === null ? "" : ` ${(m.fgnBp / 100).toFixed(2)}%`}</span>
      </td>
      <td className={`num ${sign(m.flow.smart)}`}>{sEok(m.flow.smart)}</td>
      <td className="num jr-small">
        <span className={sign(m.flow.pen)}>{sEok(m.flow.pen)}</span> · <span className={sign(m.flow.samo)}>{sEok(m.flow.samo)}</span> ·{" "}
        <span className={sign(m.flow.trust)}>{sEok(m.flow.trust)}</span>
      </td>
      <td className="num jr-small">
        이격 {pct(m.gap20)}
        <br />
        <span className={sign(m.r20)}>20일 {pct(m.r20)}</span>
      </td>
      <td>
        <div className="jr-conds">
          {r.conds.map((c) => (
            <span
              key={c.key}
              className={`jr-cond ${c.pass === true ? "ok" : c.pass === false ? "no" : "na"}`}
              title={`${c.group} · ${c.label}: ${c.value || "-"}`}
            >
              {c.pass === false ? c.label : c.group === "장중" ? `${c.key === "strength" ? "강도" : "무늬"} ${c.value}` : ""}
            </span>
          ))}
        </div>
      </td>
      <td className="num jr-small">
        <span className="negative">{won(r.plan.stop)}</span>
        {r.plan.target !== null && (
          <>
            <br />
            <span className="positive">{won(r.plan.target)}</span>
          </>
        )}
      </td>
      <td>
        <button
          className={`jr-add ${held ? "on" : ""}`}
          disabled={held}
          title={held ? "이미 담았어요" : `오늘 ${won(r.plan.base)}원에 산 것으로 담기 — 담은 종목 탭에서 매도 신호를 봅니다`}
          onClick={(e) => {
            e.stopPropagation();
            onAdd();
          }}
        >
          {held ? "담음" : "담기"}
        </button>
      </td>
    </tr>
  );
}

/* ───────── 담은 종목 ───────── */

const SIGNAL_CLASS: Record<string, string> = {
  보유: "hold",
  "보유 중": "hold",
  손절: "stop",
  익절: "take",
  트레일링: "take",
  "20일선 이탈": "warn",
  "수급 이탈": "warn",
  "보유 기간": "warn",
};

function HoldTab({
  rows,
  setRows,
  onSelectStock,
  setErr,
}: {
  rows: JRadarHold[] | null;
  setRows: (r: JRadarHold[]) => void;
  onSelectStock?: (code: string, name: string) => void;
  setErr: (e: string | null) => void;
}) {
  const [form, setForm] = useState({ code: "", name: "", date: kstYmd(), price: "" });
  const add = async () => {
    try {
      setRows(
        (
          await api.jradarAddHold({
            code: form.code.trim(),
            name: form.name.trim() || form.code.trim(),
            entryDate: form.date.replace(/-/g, ""),
            entryPrice: Number(form.price.replace(/,/g, "")),
          })
        ).rows,
      );
      setForm({ code: "", name: "", date: kstYmd(), price: "" });
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const remove = async (code: string) => {
    try {
      setRows((await api.jradarRemoveHold(code)).rows);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (!rows) return <p className="muted">불러오는 중…</p>;
  return (
    <>
      <p className="muted jr-hint">
        후보에서 「담기」를 누르거나 아래에 직접 적으면, 설정의 매도 전략으로 날마다 신호를 냅니다. 실제 주문은 내지 않아요.
      </p>
      {rows.length === 0 && <p className="muted">담은 종목이 없습니다.</p>}
      <div className="jr-holds">
        {rows.map((h) => (
          <div key={h.code} className={`jr-hold sig-${SIGNAL_CLASS[h.signal] ?? "hold"}`}>
            <div className="jr-hold-top">
              <button className="jr-link" onClick={() => onSelectStock?.(h.code, h.name)}>
                <b>{h.name}</b>
              </button>
              <span className={`jr-sig sig-${SIGNAL_CLASS[h.signal] ?? "hold"}`}>
                {h.signal === "보유" || h.signal === "보유 중" ? "보유" : `${h.signal} 신호`}
                {h.signalAt && <span className="jr-small"> {h.signalAt === "장중" ? "장중" : dateDot(h.signalAt)}</span>}
              </span>
              <button className="jr-x" title="빼기" onClick={() => void remove(h.code)}>
                ×
              </button>
            </div>
            <div className="jr-hold-mid">
              <span>
                {dateDot(h.entryDate)} {won(h.entryPrice)}원 → <b>{won(h.last)}</b>
              </span>
              <b className={sign(h.ret)}>{pct(h.ret, 2)}</b>
              <span className="muted">{h.days}일째</span>
            </div>
            <div className="jr-lines">
              <span>
                손절 <b className="negative">{won(h.stop)}</b> <span className="muted">({pct(h.dist.stop)})</span>
              </span>
              {h.target !== null && (
                <span>
                  익절 <b className="positive">{won(h.target)}</b> <span className="muted">({pct(h.dist.target)})</span>
                </span>
              )}
              {h.trailLine !== null && (
                <span>
                  트레일링 <b>{won(h.trailLine)}</b> <span className="muted">({pct(h.dist.trail)})</span>
                </span>
              )}
              <span className="muted">최고 {won(h.peak)}</span>
            </div>
            <div className="jr-checks">
              {h.checks.map((c) => (
                <span key={c.label} className={`jr-cond ${c.ok === true ? "ok" : c.ok === false ? "no" : "na"}`}>
                  {c.label} {c.value}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="jr-addform">
        <input placeholder="종목코드" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
        <input placeholder="이름(선택)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="산 날 YYYYMMDD" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <input placeholder="산 값" inputMode="numeric" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        <button className="filter-btn" onClick={() => void add()}>
          담기
        </button>
      </div>
    </>
  );
}

/* ───────── 백테스트 ───────── */

function BtTab({ onSelectStock }: { onSelectStock?: (code: string, name: string) => void }) {
  const [st, setSt] = useState<JRadarBtState | null>(null);
  const [days, setDays] = useState(160);
  const [err, setErr] = useState<string | null>(null);
  const [cur, setCur] = useState<JRadarConfig | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    void api.jradarBacktest().then(setSt).catch((e: Error) => setErr(e.message));
    void api.jradarConfig().then((c) => setCur(c.cfg)).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (st?.state !== "running") return;
    const t = window.setInterval(() => void api.jradarBacktest().then(setSt).catch(() => undefined), 1500);
    return () => window.clearInterval(t);
  }, [st?.state]);
  const run = async () => {
    try {
      setSt(await api.jradarRunBacktest(days));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const stale = st?.cfg && cur && JSON.stringify(st.cfg) !== JSON.stringify(cur);
  const r = st?.result ?? null;
  const main = r?.variants.find((v) => v.key === "main") ?? null;
  return (
    <>
      <DuelSection />
      <h4>규칙 백테스트</h4>
      <div className="jr-sum">
        <span>신호를 볼 기간</span>
        {[60, 120, 160].map((d) => (
          <button key={d} className={`filter-btn ${days === d ? "active" : ""}`} onClick={() => setDays(d)}>
            최근 {d}거래일
          </button>
        ))}
        <button className="filter-btn active" onClick={() => void run()} disabled={st?.state === "running"}>
          {st?.state === "running" ? `도는 중 ${st.progress.total ? Math.round((st.progress.done / st.progress.total) * 100) : 0}%` : "지금 설정으로 돌리기"}
        </button>
      </div>
      <p className="muted jr-hint">
        「A 진입 후보가 나온 날 종가로 판정 → 다음 날 시가에 사서 → 설정의 매도 전략대로 팔았다면」. 대세 테마 관문을 켠 것과 끈 것을 같이 잽니다. 수급 원장이
        4월부터라 길게 잡아도 160거래일쯤이 끝입니다.
      </p>
      {err && <div className="error-banner">{err}</div>}
      {st?.state === "error" && <div className="error-banner">백테스트 실패: {st.error}</div>}
      {stale && <p className="jr-warn">⚠️ 아래 결과는 지금과 다른 설정으로 돈 것입니다 — 다시 돌려 보세요.</p>}
      {r && (
        <>
          <p className="muted jr-hint">
            {dateDot(r.from)} ~ {dateDot(r.to)} 신호 {r.signalDays}거래일 · 공통주 {r.universe.toLocaleString("ko-KR")}종목 · {st?.finishedAt ? new Date(st.finishedAt).toLocaleString("ko-KR") : ""}
          </p>
          <div className="jr-bt-cards">
            {r.variants.map((v) => (
              <BtCard key={v.key} label={v.label} s={v.summary} open={v.openCount} main={v.key === "main"} />
            ))}
          </div>
          {main && (
            <div className="jr-bt-grid">
              <section>
                <h4>어떻게 팔았나 ({main.label})</h4>
                <table className="jr-table jr-mini">
                  <tbody>
                    {Object.entries(main.summary.byReason)
                      .sort((a, b) => b[1].n - a[1].n)
                      .map(([k, x]) => (
                        <tr key={k}>
                          <td>{k}</td>
                          <td className="num">{x.n}건</td>
                          <td className={`num ${sign(x.avg)}`}>{pct(x.avg, 2)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </section>
              <section>
                <h4>달마다</h4>
                <table className="jr-table jr-mini">
                  <tbody>
                    {main.summary.byMonth.map((x) => (
                      <tr key={x.month}>
                        <td>
                          {x.month.slice(2, 4)}.{x.month.slice(4)}
                        </td>
                        <td className="num">{x.n}건</td>
                        <td className="num">승 {x.win.toFixed(0)}%</td>
                        <td className={`num ${sign(x.avg)}`}>{pct(x.avg, 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>
          )}
          {main && main.trades.length > 0 && (
            <>
              <h4>거래 ({main.label}, 최근 것부터)</h4>
              <div className="jr-tablewrap">
                <table className="jr-table">
                  <thead>
                    <tr>
                      <th>종목</th>
                      <th>산 날</th>
                      <th>산 값</th>
                      <th>판 날</th>
                      <th>판 값</th>
                      <th>수익</th>
                      <th>시장 대비</th>
                      <th>일</th>
                      <th>이유</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(showAll ? main.trades : main.trades.slice(0, 40)).map((t) => (
                      <tr key={`${t.code}-${t.entryDate}`} className="clickable-row" onClick={() => onSelectStock?.(t.code, t.name)}>
                        <td className="jr-name">
                          <b>{t.name}</b>
                          <span className="muted jr-th">{t.themes.slice(0, 1).join("")}</span>
                        </td>
                        <td className="num">{dateDot(t.entryDate)}</td>
                        <td className="num">{won(t.entry)}</td>
                        <td className="num">{dateDot(t.exitDate)}</td>
                        <td className="num">{won(t.exit)}</td>
                        <td className={`num ${sign(t.ret)}`}>{pct(t.ret, 2)}</td>
                        <td className={`num ${sign(t.excess)}`}>{t.excess === null ? "-" : `${t.excess > 0 ? "+" : ""}${t.excess.toFixed(1)}%p`}</td>
                        <td className="num">{t.days}</td>
                        <td>{t.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!showAll && main.trades.length > 40 && (
                <button className="filter-btn" onClick={() => setShowAll(true)}>
                  {main.trades.length}건 다 보기
                </button>
              )}
            </>
          )}
          {r.notes.map((n) => (
            <p key={n} className="muted jr-foot">
              {n}
            </p>
          ))}
        </>
      )}
      {!r && st?.state !== "running" && <p className="muted">아직 돌린 결과가 없습니다.</p>}
    </>
  );
}

/**
 * **실전 나란히 — 옛 신호등(세대 6) vs J** (2026-12-21). 신호등을 J레이더로 갈아 끼우면서 옛것은 뒤에서 계속
 * 채점한다(벤티지: 「뒤에서 계속 돌려 나란히」). 마감 뒤 정리가 매일 한 줄씩 적고, 성적은 일봉으로 자란다.
 */
function DuelSection() {
  const [d, setD] = useState<JRadarDuel | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void api.jradarDuel().then(setD).catch((e: Error) => setErr(e.message));
  }, []);
  const p = (v: number | null, unit = "%") => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(2)}${unit}`);
  const rows: { key: keyof JRadarDuel["sides"]; label: string }[] = [
    { key: "j", label: "J 신호등 초록 (A 진입)" },
    { key: "jB", label: "J 노랑 (B 대기)" },
    { key: "gen6", label: "옛 신호등 초록 (세대 5)" },
  ];
  return (
    <section className="jr-duel">
      <h4>실전 나란히 — 옛 신호등(세대 5) vs J</h4>
      {err && <div className="error-banner">{err}</div>}
      {d && d.days === 0 && (
        <p className="muted jr-hint">아직 기록이 없습니다 — 다음 거래일 마감 뒤 정리부터 하루 한 줄씩 쌓입니다. 옛 편입 기록은 설정 › 보관함에서 계속 쫓아갑니다.</p>
      )}
      {d && d.days > 0 && (
        <>
          <p className="muted jr-hint">
            {dateDot(d.first ?? "")} ~ {dateDot(d.last ?? "")} · {d.days}거래일 기록 · {d.note}
          </p>
          <div className="jr-tablewrap">
            <table className="jr-table jr-mini">
              <thead>
                <tr>
                  <th>무엇</th>
                  <th>건수</th>
                  <th>하루</th>
                  <th>1일</th>
                  <th>5일</th>
                  <th>5일 시장대비</th>
                  <th>5일 승률</th>
                  <th>20일</th>
                  <th>20일 시장대비</th>
                  <th>20일 승률</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const s = d.sides[r.key];
                  return (
                    <tr key={r.key}>
                      <td>{r.label}</td>
                      <td>{s.n}</td>
                      <td>{s.perDay.toFixed(1)}</td>
                      <td className={sign(s.d1)}>{p(s.d1)}</td>
                      <td className={sign(s.d5)}>{p(s.d5)}</td>
                      <td className={sign(s.ex5)}>{p(s.ex5, "%p")}</td>
                      <td>{s.win5 === null ? "-" : `${s.win5.toFixed(0)}% (${s.n5})`}</td>
                      <td className={sign(s.d20)}>{p(s.d20)}</td>
                      <td className={sign(s.ex20)}>{p(s.ex20, "%p")}</td>
                      <td>{s.win20 === null ? "-" : `${s.win20.toFixed(0)}% (${s.n20})`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function BtCard({ label, s, open, main }: { label: string; s: JRadarBtSummary; open: number; main: boolean }) {
  const f = (v: number | null, d = 2, unit = "%") => (v === null ? "-" : `${v > 0 && unit !== "" ? "+" : ""}${v.toFixed(d)}${unit}`);
  return (
    <div className={`jr-bt-card ${main ? "main" : ""}`}>
      <div className="jr-bt-title">{label}</div>
      <div className="jr-bt-big">
        <span>
          평균 <b className={sign(s.avg)}>{f(s.avg)}</b>
        </span>
        <span>
          시장 대비 <b className={sign(s.avgExcess)}>{s.avgExcess === null ? "-" : `${s.avgExcess > 0 ? "+" : ""}${s.avgExcess.toFixed(2)}%p`}</b>
        </span>
      </div>
      <div className="jr-bt-rows">
        <span>거래 {s.trades}건</span>
        <span>하루 후보 {s.perDay.toFixed(1)}개</span>
        <span>승률 {s.winRate === null ? "-" : `${s.winRate.toFixed(0)}%`}</span>
        <span>중앙값 {f(s.median)}</span>
        <span>
          이긴 평균 <span className="positive">{f(s.avgWin)}</span>
        </span>
        <span>
          진 평균 <span className="negative">{f(s.avgLoss)}</span>
        </span>
        <span>손익비 {s.pf === null ? "-" : s.pf.toFixed(2)}</span>
        <span>평균 {s.avgDays === null ? "-" : s.avgDays.toFixed(1)}일 보유</span>
        <span>
          최악 <span className="negative">{f(s.worst)}</span>
        </span>
        <span>
          최고 <span className="positive">{f(s.best)}</span>
        </span>
        {open > 0 && <span className="muted">아직 보유 중 {open}건(빼고 잼)</span>}
      </div>
    </div>
  );
}

/* ───────── 설정 ───────── */

type NumKey = { [K in keyof JRadarConfig]: JRadarConfig[K] extends number ? K : never }[keyof JRadarConfig];
type NullKey = { [K in keyof JRadarConfig]: JRadarConfig[K] extends number | null ? (null extends JRadarConfig[K] ? K : never) : never }[keyof JRadarConfig];
type BoolKey = { [K in keyof JRadarConfig]: JRadarConfig[K] extends boolean ? K : never }[keyof JRadarConfig];

function CfgTab({ onSaved }: { onSaved: () => void }) {
  const [cfg, setCfg] = useState<JRadarConfig | null>(null);
  const [def, setDef] = useState<JRadarConfig | null>(null);
  const [saved, setSaved] = useState<JRadarConfig | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void api.jradarConfig().then((r) => {
      setCfg(r.cfg);
      setSaved(r.cfg);
      setDef(r.defaults);
    });
  }, []);
  if (!cfg || !def) return <p className="muted">불러오는 중…</p>;
  const set = (p: Partial<JRadarConfig>) => setCfg({ ...cfg, ...p });
  const dirty = JSON.stringify(cfg) !== JSON.stringify(saved);
  const changed = (k: keyof JRadarConfig) => cfg[k] !== def[k];

  const numIn = (k: NumKey, label: string, unit: string, step = 1) => (
    <label className={`jr-f ${changed(k) ? "chg" : ""}`}>
      <span>{label}</span>
      <input type="number" step={step} value={cfg[k]} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<JRadarConfig>)} />
      <span className="muted">{unit}</span>
    </label>
  );
  const nullIn = (k: NullKey, label: string, unit: string, fallback: number, step = 1) => {
    const v = cfg[k];
    return (
      <label className={`jr-f ${changed(k) ? "chg" : ""}`}>
        <input type="checkbox" checked={v !== null} onChange={(e) => set({ [k]: e.target.checked ? ((def[k] as number | null) ?? fallback) : null } as Partial<JRadarConfig>)} />
        <span>{label}</span>
        <input
          type="number"
          step={step}
          disabled={v === null}
          value={v ?? ""}
          onChange={(e) => set({ [k]: e.target.value === "" ? null : Number(e.target.value) } as Partial<JRadarConfig>)}
        />
        <span className="muted">{unit}</span>
      </label>
    );
  };
  const boolIn = (k: BoolKey, label: string, hint?: string) => (
    <label className={`jr-f ${changed(k) ? "chg" : ""}`} title={hint}>
      <input type="checkbox" checked={cfg[k]} onChange={(e) => set({ [k]: e.target.checked } as Partial<JRadarConfig>)} />
      <span>{label}</span>
    </label>
  );
  const seg = <K extends "themeDays" | "flowDays">(k: K, label: string) => (
    <div className={`jr-f ${changed(k) ? "chg" : ""}`}>
      <span>{label}</span>
      {[5, 10, 20].map((d) => (
        <button key={d} className={`filter-btn ${cfg[k] === d ? "active" : ""}`} onClick={() => set({ [k]: d } as Partial<JRadarConfig>)}>
          {d}일
        </button>
      ))}
    </div>
  );

  const save = async () => {
    try {
      const r = await api.jradarSaveConfig(cfg);
      setCfg(r.cfg);
      setSaved(r.cfg);
      setMsg("저장했어요 — 레이더를 다시 돌립니다. 백테스트는 백테스트 탭에서 다시 눌러 주세요.");
      onSaved();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const reset = async () => {
    const r = await api.jradarResetConfig();
    setCfg(r.cfg);
    setSaved(r.cfg);
    setMsg("기본값으로 되돌렸어요.");
    onSaved();
  };

  return (
    <div className="jr-cfg">
      <p className="muted jr-hint">기본값과 다른 칸은 노란 테두리로 보입니다. 저장하면 모든 기기에 같이 적용돼요.</p>
      <section>
        <h4>① 체 — 너무 작은 종목 거르기</h4>
        {numIn("capMin", "시가총액 하한", "억")}
        {nullIn("capMax", "시가총액 상한", "억", 100000)}
        {numIn("tvMin", "20일 평균 거래대금 하한", "억")}
      </section>
      <section>
        <h4>② 대세 테마 관문</h4>
        {boolIn("themeOn", "대세 테마 소속 종목만", "끄면 테마와 상관없이 수급·차트로만 고릅니다")}
        {seg("themeDays", "테마 수익률 기간")}
        {numIn("themeExcess", "테마 수익률 − 시장 평균", "%p 이상", 0.5)}
        {numIn("themeBreadth", "테마 상승비율", "% 이상")}
        {numIn("themeTop", "그중 상위", "개 테마까지")}
        {numIn("themeMinMembers", "구성종목", "개 이상인 테마만")}
      </section>
      <section>
        <h4>③ 수급 — 외국인과 주포 3대장</h4>
        {seg("flowDays", "수급 합 기간")}
        {boolIn("needFgn", "외국인 순매수")}
        {boolIn("needFgn5", "외국인 5일도 순매수")}
        {nullIn("fgnBpMin", "외국인 순매수가 시총의", "bp 이상 (50bp = 0.5%)", 50, 5)}
        {boolIn("needSmart", "주포(투신+연기금+사모) 합 순매수")}
        {boolIn("needPen", "연기금 순매수")}
        {boolIn("needSamo", "사모 순매수")}
        {boolIn("needTrust", "투신 순매수")}
        {numIn("minMajor", "메이저 넷(외국인·연기금·사모·투신) 중", "곳 이상 순매수 (0 = 안 봄)")}
      </section>
      <section>
        <h4>④ 차트 모양</h4>
        {boolIn("aboveMa20", "종가가 20일선 위")}
        {boolIn("ma20Up", "20일선 우상향")}
        {boolIn("maAlign", "정배열 5 > 20 > 60")}
        {nullIn("maxGap20", "20일선 이격", "% 이하 (너무 뜬 종목 거르기)", 15)}
        {nullIn("nearHighPct", "60일 고가에서", "% 안쪽", 10)}
        {nullIn("volRatioMin", "거래량 5일 ÷ 20일", "배 이상", 1.2, 0.1)}
        {nullIn("stockExcess", "종목 수익률 − 시장 평균", "%p 이상", 0)}
        {nullIn("maxVol20", "20일 변동성", "% 이하", 3.5, 0.5)}
      </section>
      <section>
        <h4>⑤ 장중 — 장이 열려 있을 때만 셉니다</h4>
        {nullIn("strengthMin", "체결강도", "이상", 100, 5)}
        {boolIn("tapeBuy", "체결 무늬(같은 수량 반복·연타) 매수 ≥ 매도")}
      </section>
      <section>
        <h4>⑥ 매도 전략 — 담은 종목 신호와 백테스트에 같이 씁니다</h4>
        {numIn("stopPct", "손절: 산 값에서", "% 빠지면", 0.5)}
        {nullIn("targetPct", "익절: 산 값에서", "% 오르면", 20)}
        {nullIn("trailPct", "트레일링: 산 뒤 최고 종가에서", "% 빠지면", 12)}
        {boolIn("exitMa20", "종가가 20일선 아래로 가면")}
        {boolIn("exitFlow", "외국인+주포 5일 합이 순매도로 돌면")}
        {numIn("maxHold", "최대 보유", "거래일")}
      </section>
      <div className="jr-cfg-bar">
        <button className="filter-btn active" onClick={() => void save()} disabled={!dirty}>
          저장
        </button>
        <button className="filter-btn" onClick={() => setCfg(saved)} disabled={!dirty}>
          되돌리기
        </button>
        <button className="filter-btn" onClick={() => void reset()}>
          기본값으로
        </button>
        {msg && <span className="muted">{msg}</span>}
      </div>
      <p className="muted jr-foot">
        기본값은 12/20 원장(4월 말~12월 중순)으로 재서 골랐어요. 이 구간은 중소형주가 크게 빠진 장이라 어떤 조합도 절대 수익은 마이너스였고, 「시장 대비」로 견줘서
        외국인 순매수를 시총 대비 크기(0.5%)로 거르는 쪽, 20일선 조건과 이격 상한을 남기는 쪽이 나았습니다. 대세 테마 관문은 이 구간에선 켠 쪽이 끈 쪽보다 낫지
        않았어요 — 백테스트가 늘 둘을 나란히 보여 줍니다.
      </p>
    </div>
  );
}
