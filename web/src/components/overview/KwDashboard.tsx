import { useEffect, useMemo, useState } from "react";
import {
  api,
  fmtNum,
  normalizeStockCode,
  type GlobalQuote,
  type IndexCard,
  type MarketFlow,
  type RateRow,
  type StockRow,
  type UsMajorResult,
  type ViRow,
} from "../../api";
import { useSection } from "../../useSection";
import { useTabActive } from "../../tabActive";
import { FlowIntradayChart } from "./FlowIntradayChart";
import { IndexDetailSheet } from "./IndexDetailSheet";
import { FuturesDetailSheet, type FuturesDetailTarget } from "./FuturesDetailSheet";
import { YahooChartSheet, type ChartTarget } from "./YahooChartSheet";
import { WatchStar } from "../../useWatchedCodes";

/**
 * **시황 대시보드 — 키움 증시동향식** (2026-12-04).
 *
 * 벤티지: "시황 대시보드 내가 보내준 거 보고 전면 개편 해줘. … 보기도 이게 너무 좋거든 …
 * 우리 거 차트는 지금 너무 작아서 이게 내가 잘 파악하기가 힘들거든."
 * 고른 것: 탭을 키움식으로 갈아엎기 · 지수 카드 선·지수 상세·종목 상세 차트를 크게 ·
 * 코인만 넣고 IPO 는 뺌 · 새 화면으로 바로 교체.
 *
 * 탭: 국내 · 해외 · 환율·금리 · 선물 · 코인 · 더보기.
 * 「더보기」는 **옛 시황 화면 통째**(요약·MAP·레이더·시황·미국)다 — 기능은 하나도 안 버렸다.
 *
 * 재료는 전부 원래 있던 것(서버 섹션 캐시)이고, 새로 받는 건 해외 줄의 당일 선뿐이다
 * (`/api/market/global-sparks`, 야후 spark 배치·3분 캐시 — 키움 조회 0).
 */

type KwTab = "kr" | "world" | "fx" | "fut" | "coin" | "more";

const TABS: { key: KwTab; label: string }[] = [
  { key: "kr", label: "국내" },
  { key: "world", label: "해외" },
  { key: "fx", label: "환율·금리" },
  { key: "fut", label: "선물" },
  { key: "coin", label: "코인" },
  { key: "more", label: "더보기" },
];

const TAB_KEY = "vntg.kw.tab";

function cls(v: number | null | undefined): string {
  return v == null || v === 0 ? "kw-flat" : v > 0 ? "kw-up" : "kw-down";
}
function arrow(v: number | null | undefined): string {
  return v == null || v === 0 ? "" : v > 0 ? "▲" : "▼";
}
function pct(v: number | null | undefined): string {
  return v == null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}
function num(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return v.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function eok(v: number): string {
  return v >= 10_000 ? `${(v / 10_000).toFixed(1)}조` : `${fmtNum(Math.round(v))}억`;
}

/** 당일 선 — 전일 종가 점선 위는 빨강, 아래는 파랑 (키움과 같은 읽기) */
function Spark({ pts, prev, h = 34, w = 100 }: { pts: number[]; prev: number | null; h?: number; w?: number }) {
  if (!pts || pts.length < 2) return <svg className="kw-spark" viewBox={`0 0 ${w} ${h}`} />;
  const lo = Math.min(...pts, prev ?? Infinity);
  const hi = Math.max(...pts, prev ?? -Infinity);
  const span = hi - lo || 1;
  const y = (v: number) => 2 + (h - 4) * (1 - (v - lo) / span);
  const step = w / (pts.length - 1);
  const d = pts.map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const last = pts[pts.length - 1];
  const up = prev == null ? last >= pts[0] : last >= prev;
  return (
    <svg className="kw-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      {prev != null && <line x1={0} x2={w} y1={y(prev)} y2={y(prev)} className="kw-spark-prev" />}
      <path d={d} fill="none" className={up ? "kw-spark-up" : "kw-spark-down"} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** 해외·환율·선물·코인 줄들의 당일 선을 한 번에 — 3분마다 */
function useSparks(symbols: string[], on: boolean) {
  const key = symbols.join(",");
  const [sparks, setSparks] = useState<Record<string, { pts: number[]; prev: number | null }>>({});
  useEffect(() => {
    if (!on || !key) return;
    let alive = true;
    const load = () =>
      api
        .globalSparks(key.split(","))
        .then((r) => alive && setSparks((s) => ({ ...s, ...r.sparks })))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 180_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [key, on]);
  return sparks;
}

/* ───────────────────────────── 국내 ───────────────────────────── */

/*
 * **지수 카드 선은 야후 하루치 5분봉으로** (2026-12-04 — 벤티지: "위에 그래프는 왜 1자로 나오고?").
 * 키움 ka20001 의 「시간별 지수」는 **최근 몇 분치만** 준다. 장 마감 뒤엔 그 몇 분이 다 같은 값이라
 * 선이 바닥에 일자로 깔렸다. 야후 ^KS11·^KQ11·^KS200 은 하루 전체(09:00~15:30)를 준다. 못 받으면 키움 것.
 */
const IDX_YAHOO: Record<string, string> = { "001": "^KS11", "101": "^KQ11", "201": "^KS200" };

function IndexBigCard({ c, onOpen, day }: { c: IndexCard; onOpen?: () => void; day?: { pts: number[]; prev: number | null } }) {
  const isFut = c.code === "F";
  const prev = c.price - c.change;
  const pts = day && day.pts.length > (c.sparkline?.length ?? 0) ? day.pts : (c.sparkline ?? []);
  const name = isFut ? (c.futures?.name ?? "코스피200 선물") : c.name;
  return (
    <button type="button" className="kw-idx" onClick={onOpen} disabled={!onOpen}>
      <div className="kw-idx-name">{name}</div>
      <div className={`kw-idx-px ${cls(c.change)}`}>{num(c.price)}</div>
      <div className={`kw-idx-ch ${cls(c.change)}`}>
        {arrow(c.change)}
        {num(Math.abs(c.change))} ({pct(c.changeRate)})
      </div>
      <Spark pts={pts} prev={prev > 0 ? prev : null} h={56} />
      {!isFut && c.rising + c.falling > 0 && (
        <div className="kw-idx-br">
          <span className="kw-up">상승 {c.rising}</span>
          <span className="kw-flat">보합 {c.flat}</span>
          <span className="kw-down">하락 {c.falling}</span>
        </div>
      )}
      {isFut && c.futures?.basis != null && (
        <div className="kw-idx-br">
          <span className="kw-flat">베이시스 {c.futures.basis.toFixed(2)}</span>
        </div>
      )}
    </button>
  );
}

function FlowTotals({ f }: { f: MarketFlow["kospi"] | undefined }) {
  if (!f) return null;
  const items: [string, number][] = [
    ["개인", f.individual],
    ["외국인", f.foreign],
    ["기관", f.institution],
  ];
  return (
    <div className="kw-flow-tot">
      {items.map(([k, v]) => (
        <div key={k}>
          <span>{k}</span>
          <b className={cls(v)}>{fmtNum(Math.round(v))}</b>
        </div>
      ))}
    </div>
  );
}

type RankSeg = "rise" | "fall" | "tv" | "high" | "low";
const RANK_SEGS: { key: RankSeg; label: string }[] = [
  { key: "rise", label: "상승" },
  { key: "fall", label: "하락" },
  { key: "tv", label: "거래대금" },
  { key: "high", label: "신고가" },
  { key: "low", label: "신저가" },
];

interface KwRankRow {
  code: string;
  name: string;
  price: number | null;
  rate: number | null;
  /** 거래대금(억원) — 있을 때만 */
  tv?: number | null;
}

function RankBlock({
  movers,
  highLow,
  onSelectStock,
  active,
}: {
  movers: { rising: StockRow[]; falling: StockRow[] } | null;
  highLow: { high: StockRow[]; low: StockRow[] } | null;
  onSelectStock: (code: string, name: string) => void;
  active: boolean;
}) {
  const [seg, setSeg] = useState<RankSeg>(() => (localStorage.getItem("vntg.kw.rank") as RankSeg) || "tv");
  const [tvRows, setTvRows] = useState<KwRankRow[] | null>(null);
  useEffect(() => {
    if (seg !== "tv" || !active) return;
    let alive = true;
    const load = () =>
      api
        .rank("trade-value", "000", "3", 30)
        .then((r) => {
          if (!alive) return;
          setTvRows(
            (r.rows ?? []).map((x) => {
              const o = x as Record<string, unknown>;
              const p = Number(o.cur_prc);
              const rt = Number(o.flu_rt);
              return {
                code: normalizeStockCode(String(x.code)),
                name: String(x.name),
                price: Number.isFinite(p) ? Math.abs(p) : null,
                rate: Number.isFinite(rt) ? rt : null,
                tv: x.tv,
              };
            }),
          );
        })
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [seg, active]);

  const fromStock = (xs: StockRow[] | undefined): KwRankRow[] =>
    (xs ?? []).map((s) => ({ code: normalizeStockCode(s.code), name: s.name, price: s.price, rate: s.changeRate }));
  const rows: KwRankRow[] | null =
    seg === "tv"
      ? tvRows
      : seg === "rise"
        ? movers && fromStock(movers.rising)
        : seg === "fall"
          ? movers && fromStock(movers.falling)
          : seg === "high"
            ? highLow && fromStock(highLow.high)
            : highLow && fromStock(highLow.low);
  const [n, setN] = useState(10);
  return (
    <section className="kw-sec">
      <h3 className="kw-h">실시간 순위</h3>
      <div className="kw-seg">
        {RANK_SEGS.map((s) => (
          <button
            key={s.key}
            type="button"
            className={seg === s.key ? "on" : ""}
            onClick={() => {
              setSeg(s.key);
              localStorage.setItem("vntg.kw.rank", s.key);
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      {!rows ? (
        <div className="kw-empty">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="kw-empty">지금은 목록이 비어 있습니다</div>
      ) : (
        <ol className="kw-rank">
          {rows.slice(0, n).map((r, i) => (
            <li key={r.code} onClick={() => onSelectStock(r.code, r.name)}>
              <span className="kw-rank-no">{i + 1}</span>
              <span className="kw-rank-nm">{r.name}</span>
              <span className="kw-rank-v">{seg === "tv" && r.tv != null ? eok(r.tv) : r.price != null ? fmtNum(r.price) : ""}</span>
              <span className={`kw-rank-r ${cls(r.rate)}`}>{pct(r.rate)}</span>
              <span className="kw-rank-star" onClick={(e) => e.stopPropagation()}>
                <WatchStar code={r.code} />
              </span>
            </li>
          ))}
        </ol>
      )}
      {rows && rows.length > n && (
        <button type="button" className="kw-more" onClick={() => setN((v) => v + 10)}>
          더보기 ›
        </button>
      )}
    </section>
  );
}

function ViBlock({ vi, onSelectStock }: { vi: ViRow[] | null; onSelectStock: (code: string, name: string) => void }) {
  const [n, setN] = useState(5);
  if (!vi) return null;
  return (
    <section className="kw-sec">
      <h3 className="kw-h">
        VI 발동현황 <small>{vi.length}건</small>
      </h3>
      {vi.length === 0 ? (
        <div className="kw-empty">오늘 발동한 VI 가 없습니다</div>
      ) : (
        <ol className="kw-rank">
          {vi.slice(0, n).map((v) => (
            <li key={`${v.code}-${v.releaseTime}`} onClick={() => onSelectStock(normalizeStockCode(v.code), v.name)}>
              <span className="kw-rank-nm">{v.name}</span>
              <span className="kw-rank-v">{fmtNum(v.motionPrice)}</span>
              <span className={`kw-rank-r ${cls(v.openChangeRate)}`}>{pct(v.openChangeRate)}</span>
              <span className="kw-rank-t">{v.releaseTime ? `해제 ${v.releaseTime.slice(0, 2)}:${v.releaseTime.slice(2, 4)}` : "발동 중"}</span>
            </li>
          ))}
        </ol>
      )}
      {vi.length > n && (
        <button type="button" className="kw-more" onClick={() => setN((v) => v + 10)}>
          더보기 ›
        </button>
      )}
    </section>
  );
}

/* ───────────────────────────── 해외·환율·선물·코인 줄 ───────────────────────────── */

interface LineRow {
  key: string;
  label: string;
  sub?: string;
  symbol: string;
  price: number | null;
  change: number | null;
  changeRate: number | null;
  digits: number;
  isRate?: boolean;
  krw?: GlobalQuote["krw"];
  chart?: ChartTarget;
}

function LineList({
  title,
  rows,
  sparks,
  onChart,
}: {
  title: string;
  rows: LineRow[];
  sparks: Record<string, { pts: number[]; prev: number | null }>;
  onChart: (t: ChartTarget) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="kw-sec">
      <h3 className="kw-h">{title}</h3>
      <div className="kw-lines">
        {rows.map((r) => {
          const sp = sparks[r.symbol];
          return (
            <button
              key={r.key}
              type="button"
              className="kw-line"
              disabled={!r.chart}
              onClick={() => r.chart && onChart(r.chart)}
            >
              <span className="kw-line-nm">
                <b>{r.label}</b>
                {r.sub && <small>{r.sub}</small>}
              </span>
              <span className="kw-line-px">
                <b className={cls(r.change)}>{num(r.price, r.digits)}</b>
                <small className={cls(r.change)}>
                  {r.isRate
                    ? `${arrow(r.change)}${num(r.change == null ? null : Math.abs(r.change), 3)}%p`
                    : `${arrow(r.change)}${num(r.change == null ? null : Math.abs(r.change), r.digits)} ${pct(r.changeRate)}`}
                </small>
                {r.krw && (
                  <small className="kw-krw" title="업비트 원화 실거래">
                    ₩{fmtNum(Math.round(r.krw.price))} ({pct(r.krw.changeRate)})
                  </small>
                )}
              </span>
              <span className="kw-line-sp">{sp ? <Spark pts={sp.pts} prev={sp.prev} h={36} /> : null}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function fromGlobal(g: GlobalQuote): LineRow {
  const digits = g.isRate ? 3 : (g.price ?? 0) >= 1000 ? 2 : (g.price ?? 0) >= 10 ? 2 : 4;
  return {
    key: g.key,
    label: g.label,
    symbol: g.symbol,
    price: g.price,
    change: g.change,
    changeRate: g.changeRate,
    digits,
    isRate: g.isRate,
    krw: g.krw ?? null,
    sub: g.quotedAt ? new Date(g.quotedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }) : undefined,
    chart: g.symbol
      ? {
          kind: g.key === "krNightFut" ? "futures" : undefined,
          symbol: g.symbol,
          label: g.label,
          digits: g.isRate ? 3 : 2,
          isRate: g.isRate,
          hintRate: g.changeRate,
          hintPrice: g.price,
          hintKrw: g.krw?.price ?? null,
        }
      : undefined,
  };
}

/* ───────────────────────────── 본체 ───────────────────────────── */

export function KwDashboard({
  onSelectStock,
  legacy,
}: {
  onSelectStock: (code: string, name: string) => void;
  /** 「더보기」 — 옛 시황 화면 통째 */
  legacy: React.ReactNode;
}) {
  const [tab, setTabRaw] = useState<KwTab>(() => {
    const t = localStorage.getItem(TAB_KEY) as KwTab | null;
    return t && TABS.some((x) => x.key === t) ? t : "kr";
  });
  const setTab = (t: KwTab) => {
    setTabRaw(t);
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {
      /* 비공개 창 */
    }
  };
  const pageActive = useTabActive();

  const indices = useSection<IndexCard[]>("indices", 5_000);
  const flow = useSection<MarketFlow>("flow", 20_000);
  const movers = useSection<{ rising: StockRow[]; falling: StockRow[] }>("movers", 20_000);
  const highLow = useSection<{ high: StockRow[]; low: StockRow[] }>("highLow", 120_000);
  const vi = useSection<ViRow[]>("vi", 20_000);
  const global = useSection<GlobalQuote[]>("global", 15_000);
  const usMajor = useSection<UsMajorResult>("usMajor", 15_000);
  const rates = useSection<RateRow[]>("rates", 30_000);

  const [indexDetail, setIndexDetail] = useState<string | null>(null);
  const [futDetail, setFutDetail] = useState<FuturesDetailTarget | null>(null);
  const [chart, setChart] = useState<ChartTarget | null>(null);

  const g = global.data ?? [];
  const byGroup = (name: string) => g.filter((x) => x.group === name).map(fromGlobal);

  const usRows: LineRow[] = (usMajor.data?.rows ?? [])
    .filter((r) => !r.isRate && ["gspc", "ndx", "rut", "sox"].includes(r.key))
    .map((r) => ({
      key: `us:${r.key}`,
      label: r.label,
      symbol: r.symbol,
      price: r.price,
      change: r.change,
      changeRate: r.changeRate,
      digits: r.digits,
      chart: { symbol: r.symbol, label: r.label, digits: r.digits, hintRate: r.changeRate, hintPrice: r.price },
    }));
  const usRateRows: LineRow[] = (usMajor.data?.rows ?? [])
    .filter((r) => r.isRate)
    .map((r) => ({
      key: `usr:${r.key}`,
      label: r.label,
      symbol: r.symbol,
      price: r.price,
      change: r.change,
      changeRate: null,
      digits: 3,
      isRate: true,
      chart: { symbol: r.symbol, label: r.label, digits: 3, isRate: true, hintPrice: r.price },
    }));
  const krRateRows: LineRow[] = (rates.data ?? []).map((r) => ({
    key: `kr:${r.code}`,
    label: r.name,
    sub: r.asOf ? r.asOf.slice(5).replace("-", "/") : undefined,
    symbol: "",
    price: r.rate,
    change: r.change,
    changeRate: null,
    digits: 3,
    isRate: true,
  }));

  const groups = useMemo(() => {
    return {
      world: [
        { title: "미국", rows: usRows },
        { title: "아시아", rows: byGroup("아시아") },
        { title: "유럽", rows: byGroup("유럽") },
      ],
      fx: [
        { title: "환율", rows: byGroup("환율") },
        { title: "미국 금리", rows: usRateRows },
        { title: "국내·기타 금리", rows: krRateRows },
      ],
      fut: [
        { title: "코스피 야간선물", rows: byGroup("야간선물") },
        { title: "미국 지수선물", rows: byGroup("미국 지수선물") },
        { title: "변동성", rows: byGroup("변동성") },
        { title: "원자재", rows: byGroup("원자재") },
      ],
      coin: [{ title: "암호화폐", rows: byGroup("암호화폐") }],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [global.data, usMajor.data, rates.data]);

  const lineTab = tab === "world" || tab === "fx" || tab === "fut" || tab === "coin" ? tab : null;
  const sparkSymbols = lineTab
    ? groups[lineTab].flatMap((s) => s.rows.map((r) => r.symbol)).filter((s) => s && !s.startsWith("A0") && !/^\d/.test(s))
    : [];
  const sparks = useSparks(sparkSymbols, pageActive && !!lineTab);
  const idxSparks = useSparks(Object.values(IDX_YAHOO), pageActive && tab === "kr");

  const idx = indices.data ?? [];
  const order = ["001", "101", "201", "F"];
  const cards = order.map((c) => idx.find((x) => x.code === c)).filter((x): x is IndexCard => !!x);

  return (
    <div className="kw">
      <nav className="kw-tabs">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "kr" && (
        <div className="kw-body">
          <div className="kw-idx-row">
            {cards.map((c) => (
              <IndexBigCard
                key={c.code}
                c={c}
                day={IDX_YAHOO[c.code] ? idxSparks[IDX_YAHOO[c.code]] : undefined}
                onOpen={
                  c.code === "001" || c.code === "101"
                    ? () => setIndexDetail(c.code)
                    : c.code === "F" && c.futures
                      ? () =>
                          setFutDetail({
                            code: c.futures!.code,
                            name: c.futures!.name,
                            price: c.price,
                            changeRate: c.changeRate,
                            basis: c.futures!.basis,
                            openInterest: c.futures!.openInterest,
                          })
                      : undefined
                }
              />
            ))}
            {cards.length === 0 && <div className="kw-empty">지수를 불러오는 중…</div>}
          </div>

          <section className="kw-sec">
            <h3 className="kw-h">
              투자자 수급 <small>억원 · 장중 누적{flow.data?.asOf ? ` · ${flow.data.asOf} 기준` : ""}</small>
            </h3>
            <div className="kw-flow">
              <div className="kw-flow-one">
                <div className="kw-flow-t" onClick={() => setIndexDetail("001")}>
                  코스피
                </div>
                <FlowIntradayChart market="kospi" />
                <FlowTotals f={flow.data?.kospi} />
              </div>
              <div className="kw-flow-one">
                <div className="kw-flow-t" onClick={() => setIndexDetail("101")}>
                  코스닥
                </div>
                <FlowIntradayChart market="kosdaq" />
                <FlowTotals f={flow.data?.kosdaq} />
              </div>
            </div>
          </section>

          <RankBlock movers={movers.data} highLow={highLow.data} onSelectStock={onSelectStock} active={pageActive} />
          <ViBlock vi={vi.data} onSelectStock={onSelectStock} />
        </div>
      )}

      {lineTab && (
        <div className="kw-body">
          {groups[lineTab].map((s) => (
            <LineList key={s.title} title={s.title} rows={s.rows} sparks={sparks} onChart={setChart} />
          ))}
          {lineTab === "coin" && (
            <p className="kw-note">가격은 야후 달러, ₩ 는 업비트 원화 실거래입니다(김치프리미엄만큼 어긋납니다).</p>
          )}
          {!global.data && <div className="kw-empty">불러오는 중…</div>}
        </div>
      )}

      {tab === "more" && <div className="kw-legacy">{legacy}</div>}

      {indexDetail && <IndexDetailSheet code={indexDetail} onClose={() => setIndexDetail(null)} />}
      {futDetail && <FuturesDetailSheet target={futDetail} onClose={() => setFutDetail(null)} />}
      {chart && <YahooChartSheet target={chart} onClose={() => setChart(null)} />}
    </div>
  );
}
