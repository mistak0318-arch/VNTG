import { useEffect, useMemo, useRef, useState } from "react";
import { api, type ThemeChartResult, type ThemeChartTheme, type ThemeMemberRow } from "../api";

/**
 * **테마 추이 차트** (2026-12-15 — 벤티지: MTN 「반도체 vs 비반도체」 선 그래프를 보고
 * "테마들도 각 테마별 등락률로 저렇게 그래프로 보여주면 확 눈에 보일 것 같거든").
 *
 * MAP 국내의 한 보기다. 지도가 「오늘」이라면 이쪽은 「기간」이다.
 *  · 기간: 5·10·20·60·120·250 거래일
 *  · 거르기: 기간 하루 평균 거래대금 문턱(몇백억·몇천억)
 *  · 고르기: 많이 오른 · 많이 내린 · 거래대금 큰 N 개, 또는 직접 골라 겹쳐 보기
 *  · 통계: 수익률·상승비율·오른 날·최대 낙폭·변동성·최고/최저일·거래대금 표 — 줄을 눌러 차트에 넣고 뺀다
 *
 * 선은 테마의 **동일가중 지수**(첫날 0%)다 — MAP·대세 테마와 같은 단순평균 자라 숫자가 서로 맞는다.
 * 서버는 일봉 원장·파일·스냅샷만 쓴다(키움 조회 0).
 */

type Source = "mine" | "naver";
type Pick = "up" | "down" | "value" | "custom";
type View = "chart" | "stats";
type SortKey = "name" | "ret" | "breadth" | "up" | "mdd" | "vol" | "best" | "worst" | "avgValue" | "members";

const DAYS = [5, 10, 20, 60, 120, 250] as const;
const VALUES = [0, 100, 500, 1000, 3000, 10000] as const;
/** 선 색 — 어두운·밝은 바탕 둘 다에서 가르기 쉬운 열 가지 */
const COLORS = ["#4ea1ff", "#ff6b6b", "#ffd43b", "#51cf66", "#cc5de8", "#ff922b", "#22b8cf", "#f783ac", "#a9e34b", "#ced4da"];
const MAX_LINES = 10;
const KEY = "vntg.tchart";

interface Saved {
  source: Source;
  imported: boolean;
  days: number;
  minValue: number;
  pick: Pick;
  topN: number;
  view: View;
  custom: Record<Source, string[]>;
}
const DEF: Saved = {
  source: "naver",
  imported: false,
  days: 20,
  minValue: 1000,
  pick: "up",
  topN: 5,
  view: "chart",
  custom: { mine: [], naver: [] },
};
function loadSaved(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    return raw ? { ...DEF, ...raw, custom: { ...DEF.custom, ...(raw.custom ?? {}) } } : DEF;
  } catch {
    return DEF;
  }
}

const pct = (v: number | null | undefined, d = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
const cls = (v: number | null | undefined) => (v == null ? "" : v > 0 ? "positive" : v < 0 ? "negative" : "");
const eok = (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(1)}조` : `${Math.round(v).toLocaleString("ko-KR")}억`);
const md = (d: string) => `${Number(d.slice(4, 6))}/${Number(d.slice(6, 8))}`;
const valueLabel = (v: number) => (v === 0 ? "전체" : `${eok(v)}↑`);

/** 보기 좋은 눈금 — 범위를 4~6칸으로 */
function ticks(lo: number, hi: number): number[] {
  const span = Math.max(hi - lo, 1);
  const raw = span / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= 6) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

export function ThemeChartView({ initialSource, onSelectStock }: { initialSource?: Source; onSelectStock?: (code: string, name: string) => void }) {
  const [s, setS] = useState<Saved>(() => {
    const v = loadSaved();
    return initialSource ? { ...v, source: initialSource } : v;
  });
  const set = (patch: Partial<Saved>) =>
    setS((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* 못 적어도 이번엔 바뀐다 */
      }
      return next;
    });

  const [data, setData] = useState<ThemeChartResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    api
      .themeChart(s.source, s.days, s.imported)
      .then((r) => {
        if (my !== seq.current) return;
        setData(r);
      })
      .catch((e: Error) => {
        if (my !== seq.current) return;
        setError(e.message);
      })
      .finally(() => {
        if (my === seq.current) setLoading(false);
      });
  }, [s.source, s.days, s.imported]);

  /* 거르기 — 기간 하루 평균 거래대금 */
  const pool = useMemo(
    () => (data?.themes ?? []).filter((t) => t.avgValue >= s.minValue),
    [data, s.minValue],
  );

  const customKeys = s.custom[s.source] ?? [];
  const shown: ThemeChartTheme[] = useMemo(() => {
    if (!data) return [];
    if (s.pick === "custom") {
      const byKey = new Map(data.themes.map((t) => [t.key, t]));
      return customKeys.map((k) => byKey.get(k)).filter((t): t is ThemeChartTheme => !!t).slice(0, MAX_LINES);
    }
    const arr = pool.slice();
    if (s.pick === "up") arr.sort((a, b) => (b.ret ?? -1e9) - (a.ret ?? -1e9));
    else if (s.pick === "down") arr.sort((a, b) => (a.ret ?? 1e9) - (b.ret ?? 1e9));
    else arr.sort((a, b) => b.avgValue - a.avgValue);
    return arr.slice(0, s.topN);
  }, [data, pool, s.pick, s.topN, customKeys]);

  const toggleCustom = (key: string) => {
    const cur = new Set(s.pick === "custom" ? customKeys : shown.map((t) => t.key));
    if (cur.has(key)) cur.delete(key);
    else if (cur.size < MAX_LINES) cur.add(key);
    set({ pick: "custom", custom: { ...s.custom, [s.source]: [...cur] } });
  };

  const [q, setQ] = useState("");
  const hits = q.trim()
    ? (data?.themes ?? []).filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 12)
    : [];

  return (
    <div className="tc-root">
      <div className="filter-row tc-row">
        <button type="button" className={`filter-btn${s.view === "chart" ? " active" : ""}`} onClick={() => set({ view: "chart" })}>
          📈 차트
        </button>
        <button type="button" className={`filter-btn${s.view === "stats" ? " active" : ""}`} onClick={() => set({ view: "stats" })}>
          📊 통계
        </button>
        <span className="tc-sep" />
        <button type="button" className={`filter-btn${s.source === "mine" ? " active" : ""}`} onClick={() => set({ source: "mine" })}>
          내 태그
        </button>
        <button type="button" className={`filter-btn${s.source === "naver" ? " active" : ""}`} onClick={() => set({ source: "naver" })}>
          네이버 테마
        </button>
        {s.source === "mine" && (
          <label className="tc-check">
            <input type="checkbox" checked={s.imported} onChange={(e) => set({ imported: e.target.checked })} /> 옮겨온 것 포함
          </label>
        )}
      </div>

      <div className="tc-row tc-chips">
        <b className="tc-lab">기간</b>
        {DAYS.map((d) => (
          <button key={d} type="button" className={`chip${s.days === d ? " on" : ""}`} onClick={() => set({ days: d })}>
            {d}일
          </button>
        ))}
      </div>
      <div className="tc-row tc-chips">
        <b className="tc-lab" title="기간 하루 평균 거래대금(종가×거래량 어림)">거래대금</b>
        {VALUES.map((v) => (
          <button key={v} type="button" className={`chip${s.minValue === v ? " on" : ""}`} onClick={() => set({ minValue: v })}>
            {valueLabel(v)}
          </button>
        ))}
      </div>
      <div className="tc-row tc-chips">
        <b className="tc-lab">고르기</b>
        {(
          [
            ["up", "많이 오른"],
            ["down", "많이 내린"],
            ["value", "거래대금 큰"],
            ["custom", "직접 고르기"],
          ] as [Pick, string][]
        ).map(([k, l]) => (
          <button key={k} type="button" className={`chip${s.pick === k ? " on" : ""}`} onClick={() => set({ pick: k })}>
            {l}
          </button>
        ))}
        {s.pick !== "custom" && (
          <select className="tc-sel" value={s.topN} onChange={(e) => set({ topN: Number(e.target.value) })}>
            {[3, 5, 7, 10].map((n) => (
              <option key={n} value={n}>
                {n}개
              </option>
            ))}
          </select>
        )}
      </div>

      {s.pick === "custom" && (
        <div className="tc-row tc-search">
          <input
            className="tc-input"
            placeholder={`테마 이름으로 찾아 넣기 (최대 ${MAX_LINES}개)`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {hits.length > 0 && (
            <div className="tc-hits">
              {hits.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`chip${customKeys.includes(t.key) ? " on" : ""}`}
                  onClick={() => toggleCustom(t.key)}
                >
                  {t.name} <span className={cls(t.ret)}>{pct(t.ret)}</span>
                </button>
              ))}
            </div>
          )}
          {customKeys.length === 0 && !q && (
            <div className="table-note">위에서 찾거나 「📊 통계」 표에서 줄을 눌러 넣으세요. 고른 것은 이 기기에 남습니다.</div>
          )}
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}
      {loading && !data && <div className="empty">불러오는 중...</div>}

      {data && s.view === "chart" && (
        <LineChart data={data} lines={shown} onRemove={s.pick === "custom" ? toggleCustom : undefined} onSelectStock={onSelectStock} />
      )}
      {data && s.view === "stats" && (
        <StatsTable rows={pool} selected={new Set(shown.map((t) => t.key))} onToggle={toggleCustom} onSelectStock={onSelectStock} />
      )}

      {data && (
        <div className="table-note">
          선은 테마 구성종목의 <b>하루 등락률 단순평균</b>을 이어 곱한 지수(첫날 0%) · 시총 1,000억 이하 종목은 뺐습니다(MAP과 같은 자) ·
          거래대금은 기간 하루 평균(종가×거래량 어림) · {valueLabel(s.minValue)} {pool.length}개 / 전체 {data.themes.length}개
          {data.live && " · 마지막 점은 오늘 장중"}
        </div>
      )}
    </div>
  );
}

/* ───────── 선 그래프 ───────── */
function LineChart({
  data,
  lines,
  onRemove,
  onSelectStock,
}: {
  data: ThemeChartResult;
  lines: ThemeChartTheme[];
  onRemove?: (key: string) => void;
  onSelectStock?: (code: string, name: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(280, el.clientWidth)));
    ro.observe(el);
    setW(Math.max(280, el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  const n = data.dates.length;
  const narrow = w < 520;
  const H = narrow ? 240 : 320;
  const pad = { l: narrow ? 40 : 48, r: 12, t: 12, b: 26 };
  const vals = lines.flatMap((t) => t.series.filter((v): v is number => v !== null).map((v) => v - 100));
  let lo = Math.min(0, ...vals);
  let hi = Math.max(0, ...vals);
  if (hi - lo < 2) {
    hi += 1;
    lo -= 1;
  }
  const m = (hi - lo) * 0.06;
  lo -= m;
  hi += m;
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * (w - pad.l - pad.r));
  const y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * (H - pad.t - pad.b);
  const ys = ticks(lo, hi);
  const xCount = narrow ? 4 : 7;
  const xs = [...new Set(Array.from({ length: xCount }, (_, k) => Math.round((k / (xCount - 1)) * (n - 1))))];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * w;
    const i = Math.round(((px - pad.l) / (w - pad.l - pad.r)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  if (lines.length === 0) return <div className="empty">그릴 테마가 없습니다 — 거래대금 문턱을 낮추거나 직접 골라 보세요.</div>;

  const dateOf = (i: number) => (data.live && i === n - 1 ? "오늘" : md(data.dates[i]));
  const tip =
    hover === null
      ? null
      : lines
          .map((t, k) => ({ t, k, v: t.series[hover] }))
          .filter((r) => r.v !== null)
          .sort((a, b) => (b.v as number) - (a.v as number));

  return (
    <div className="tc-chart" ref={box}>
      <svg
        width={w}
        height={H}
        viewBox={`0 0 ${w} ${H}`}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
        style={{ touchAction: "pan-y", display: "block" }}
      >
        {ys.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} className={v === 0 ? "tc-zero" : "tc-grid"} />
            <text x={pad.l - 4} y={y(v) + 4} textAnchor="end" className="tc-axis">
              {v > 0 ? "+" : ""}
              {Number.isInteger(v) ? v : v.toFixed(1)}%
            </text>
          </g>
        ))}
        {xs.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="tc-axis">
            {dateOf(i)}
          </text>
        ))}
        {lines.map((t, k) => {
          let d = "";
          t.series.forEach((v, i) => {
            if (v === null) return;
            d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(v - 100).toFixed(1)}`;
          });
          const dim = focus !== null && focus !== t.key;
          return (
            <path
              key={t.key}
              d={d}
              fill="none"
              stroke={COLORS[k % COLORS.length]}
              strokeWidth={focus === t.key ? 3.2 : 2}
              strokeOpacity={dim ? 0.18 : 1}
              strokeLinejoin="round"
            />
          );
        })}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} className="tc-cross" />
            {lines.map((t, k) => {
              const v = t.series[hover];
              return v === null ? null : (
                <circle key={t.key} cx={x(hover)} cy={y(v - 100)} r={3} fill={COLORS[k % COLORS.length]} />
              );
            })}
          </g>
        )}
      </svg>
      {tip && hover !== null && (
        <div className={`tc-tip${x(hover) > w / 2 ? " left" : ""}`} style={x(hover) > w / 2 ? { right: w - x(hover) + 8 } : { left: x(hover) + 8 }}>
          <b>{dateOf(hover)}</b>
          {tip.map(({ t, k, v }) => (
            <div key={t.key}>
              <i style={{ background: COLORS[k % COLORS.length] }} />
              {t.name} <span className={cls((v as number) - 100)}>{pct((v as number) - 100)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="tc-legend">
        {lines.map((t, k) => (
          <span
            key={t.key}
            className={`tc-leg${focus === t.key ? " on" : ""}`}
            onClick={() => setFocus((f) => (f === t.key ? null : t.key))}
            title={`구성 ${t.members}종목 · 기간 평균 거래대금 ${eok(t.avgValue)} · 누르면 이 선만 진하게 + 구성종목`}
          >
            <i style={{ background: COLORS[k % COLORS.length] }} />
            {t.name} <b className={cls(t.ret)}>{pct(t.ret)}</b>
            {onRemove && (
              <button
                type="button"
                className="tc-x"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(t.key);
                }}
                aria-label="빼기"
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {(() => {
        const t = lines.find((l) => l.key === focus);
        return t ? <ThemeMembers t={t} onSelectStock={onSelectStock} onClose={() => setFocus(null)} /> : null;
      })()}
    </div>
  );
}

/*
 * **테마 구성종목** (2026-12-19 — 벤티지: "테마 추이에서 테마 선택하면은 테마별 종목을 확인할 수 있게").
 * 범례(또는 통계 표의 종목 수)를 누르면 펼친다. 기간 등락률 순 · 마지막 날 등락 · 기간 평균 거래대금.
 */
function ThemeMembers({
  t,
  onSelectStock,
  onClose,
}: {
  t: ThemeChartTheme;
  onSelectStock?: (code: string, name: string) => void;
  onClose?: () => void;
}) {
  const base = t.stocks ?? [];
  const [rows, setRows] = useState<ThemeMemberRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  type MKey = Exclude<keyof ThemeMemberRow, "code" | "name">;
  const [sort, setSort] = useState<{ k: MKey; desc: boolean }>({ k: "r20", desc: true });
  useEffect(() => {
    let alive = true;
    setRows(null);
    setErr(null);
    if (base.length === 0) return;
    api
      .themeMembers(base.map((r) => r.code))
      .then((r) => alive && setRows(r.rows))
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.key]);
  const sorted = (rows ?? []).slice().sort((a, b) => {
    const A = a[sort.k] ?? -1e12;
    const B = b[sort.k] ?? -1e12;
    return sort.desc ? B - A : A - B;
  });
  const th = (k: MKey, label: string, extra = "") => (
    <th className={`sortable${sort.k === k ? " sorted" : ""}${extra}`} onClick={() => setSort((p) => ({ k, desc: p.k === k ? !p.desc : true }))}>
      {label}
      {sort.k === k ? (sort.desc ? "▼" : "▲") : ""}
    </th>
  );
  const ek = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toLocaleString("ko-KR")}`);
  return (
    <div className="tc-members">
      <div className="tc-members-h">
        <b>{t.name}</b> 구성 {base.length}종목 <span className={cls(t.ret)}>{pct(t.ret)}</span>
        <span className="tc-members-sub">등락률 % · 수급 억원 · 주포 = 투신+연기금+사모 · 머리글을 누르면 정렬</span>
        {onClose && (
          <button type="button" className="tc-x" onClick={onClose} aria-label="닫기">
            ×
          </button>
        )}
      </div>
      {base.length === 0 && <div className="empty">구성종목 정보가 없습니다</div>}
      {err && <div className="error-banner">{err}</div>}
      {base.length > 0 && !rows && !err && <div className="empty">불러오는 중…</div>}
      {rows && (
        <div className="data-table-wrap tc-mem-wrap">
          <table className="data-table tc-mem-table">
            <thead>
              <tr>
                <th rowSpan={2} className="sticky-col">종목</th>
                <th colSpan={5}>등락률</th>
                <th colSpan={3} className="tc-msep">외국인</th>
                <th colSpan={3} className="tc-msep">주포</th>
              </tr>
              <tr>
                {th("today", "하루")}
                {th("r5", "5일")}
                {th("r10", "10일")}
                {th("r20", "20일")}
                {th("r60", "60일")}
                {th("fgn1", "당일", " tc-msep")}
                {th("fgn5", "5일")}
                {th("fgn20", "20일")}
                {th("smart1", "당일", " tc-msep")}
                {th("smart5", "5일")}
                {th("smart20", "20일")}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.code} className={onSelectStock ? "clickable-row" : undefined} onClick={() => onSelectStock?.(r.code, r.name)}>
                  <td className="sticky-col tc-mem-n">{r.name}</td>
                  {(["today", "r5", "r10", "r20", "r60"] as const).map((k) => (
                    <td key={k} className={`num ${cls(r[k])}`}>{pct(r[k])}</td>
                  ))}
                  {(["fgn1", "fgn5", "fgn20", "smart1", "smart5", "smart20"] as const).map((k) => (
                    <td key={k} className={`num ${cls(r[k])}${k === "fgn1" || k === "smart1" ? " tc-msep" : ""}`}>{ek(r[k])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ───────── 통계 표 ───────── */
function StatsTable({
  rows,
  selected,
  onToggle,
  onSelectStock,
}: {
  rows: ThemeChartTheme[];
  selected: Set<string>;
  onToggle: (key: string) => void;
  onSelectStock?: (code: string, name: string) => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const opened = openKey ? rows.find((t) => t.key === openKey) ?? null : null;
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: "ret", desc: true });
  const val = (t: ThemeChartTheme, k: SortKey): number | string =>
    k === "name"
      ? t.name
      : k === "up"
        ? t.days ? t.upDays / t.days : -1
        : ((t as unknown as Record<string, number | null>)[k] ?? -1e9);
  const sorted = rows.slice().sort((a, b) => {
    const A = val(a, sort.k);
    const B = val(b, sort.k);
    const c = typeof A === "string" ? A.localeCompare(String(B), "ko") : (A as number) - (B as number);
    return sort.desc ? -c : c;
  });
  const th = (k: SortKey, label: string, title?: string) => (
    <th
      className={`sortable${sort.k === k ? " sorted" : ""}`}
      title={title}
      onClick={() => setSort((p) => ({ k, desc: p.k === k ? !p.desc : k !== "name" }))}
    >
      {label}
      {sort.k === k ? (sort.desc ? " ▼" : " ▲") : ""}
    </th>
  );
  if (rows.length === 0) return <div className="empty">문턱을 넘는 테마가 없습니다.</div>;
  return (
    <div className="tc-stats">
      {opened && <ThemeMembers t={opened} onSelectStock={onSelectStock} onClose={() => setOpenKey(null)} />}
      <table className="data-table tc-table">
        <thead>
          <tr>
            <th title="차트에 넣기">📈</th>
            {th("name", "테마")}
            {th("ret", "수익률")}
            {th("breadth", "상승비율", "기간 동안 오른 종목 비율")}
            {th("up", "오른 날", "지수가 오른 날 / 전체 날")}
            {th("mdd", "최대낙폭", "기간 안 고점 대비 가장 깊이 빠진 정도")}
            {th("vol", "변동성", "하루 등락률의 표준편차")}
            {th("best", "최고일")}
            {th("worst", "최저일")}
            {th("avgValue", "거래대금", "기간 하루 평균(어림)")}
            {th("members", "종목")}
          </tr>
        </thead>
        <tbody>
          {sorted.map((t) => (
            <tr key={t.key} className={selected.has(t.key) ? "tc-on" : undefined} onClick={() => onToggle(t.key)}>
              <td>
                <input type="checkbox" readOnly checked={selected.has(t.key)} />
              </td>
              <td className="tc-name">{t.name}</td>
              <td className={cls(t.ret)}>{pct(t.ret)}</td>
              <td>{t.breadth === null ? "—" : `${t.breadth.toFixed(0)}%`}</td>
              <td>
                {t.upDays}/{t.days}
              </td>
              <td className="negative">{pct(t.mdd)}</td>
              <td>{t.vol === null ? "—" : `${t.vol.toFixed(1)}%`}</td>
              <td className={cls(t.best)}>{pct(t.best)}</td>
              <td className={cls(t.worst)}>{pct(t.worst)}</td>
              <td>{eok(t.avgValue)}</td>
              <td>
                <button
                  type="button"
                  className={`tc-mem-btn${openKey === t.key ? " on" : ""}`}
                  title="구성종목 보기"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenKey((k) => (k === t.key ? null : t.key));
                  }}
                >
                  {t.members} ▾
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
