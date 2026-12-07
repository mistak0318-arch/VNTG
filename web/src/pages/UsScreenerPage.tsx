import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, signClass, type UsKwRankResult, type UsRankKind, type UsRankResult, type UsRankRow } from "../api";
import { YahooChartSheet, type ChartTarget } from "../components/overview/YahooChartSheet";
import { MiniCandle } from "../components/MiniCandle";
import { useTabActive } from "../tabActive";
import { UsThemeMap } from "../components/UsThemeMap";

/**
 * **시세분석(해외)** — 미국 순위판 (2026-09-16).
 *
 * 벤티지: "시세분석 메뉴 있잖아 … 시세분석(해외) 이렇게 해서 해외 쪽도 거래대금·시가총액 … 전광판처럼 …
 * 미국 기준". 국내 시세분석(`ScreenerPage`)과 같은 모양 — 위에 순위 종류, 아래 표, 누르면 종목 상세.
 *
 * 값은 서버 `usRank.ts`(네이버 해외주식 거래소 목록, 실시간 · 나스닥·뉴욕·아멕스 합침). 미국 정규장 중엔
 * 15초마다, 밖에선 1분마다 다시 묻는다(서버도 장 밖엔 5분 캐시). 정규장 밖엔 프리·애프터 가격을 옆에 적는다.
 *
 * 국내판의 「실시간 조회순위」는 미국판 자료가 없어 **거래량 순위**로 대신한다(usRank.ts 머리 주석).
 */
type Kind = UsRankKind | "gap" | "kw" | "map";
const KINDS: { key: Kind; label: string }[] = [
  /* 인기 = 네이버 사용자가 많이 본 종목. 국내 「실시간 조회순위」 자리 (2026-09-16) */
  { key: "popular", label: "인기" },
  { key: "value", label: "거래대금" },
  { key: "volume", label: "거래량" },
  { key: "cap", label: "시가총액" },
  { key: "up", label: "상승률" },
  { key: "down", label: "하락률" },
  /* 키움 순위 (2026-12-06) — 12/07 부터 공식 야간장이 된 주간거래의 괴리율 · 키움 고객 매매 상위 */
  { key: "gap", label: "주간거래 괴리" },
  { key: "kw", label: "키움 고객" },
  /* 테마 MAP (2026-12-07 — 벤티지: "시세분석 해외쪽에 테마맵처럼") — 테마 ETF 하나 = 테마 하나 */
  { key: "map", label: "테마 MAP" },
];
const EXS: { key: "all" | "NASDAQ" | "NYSE" | "AMEX"; label: string }[] = [
  { key: "all", label: "전체" },
  { key: "NASDAQ", label: "나스닥" },
  { key: "NYSE", label: "뉴욕" },
  { key: "AMEX", label: "아멕스" },
];
/** 상승·하락률 잡주 거르기 — 거래대금 문턱(달러) */
const MIN_VALUES: { v: number; label: string }[] = [
  { v: 0, label: "전부" },
  { v: 10_000_000, label: "$1천만↑" },
  { v: 100_000_000, label: "$1억↑" },
];

function usd(n: number | null): string {
  if (n === null) return "-";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}조$`;
  if (n >= 1e8) return `${Math.round(n / 1e8).toLocaleString("ko-KR")}억$`;
  if (n >= 1e4) return `${Math.round(n / 1e4).toLocaleString("ko-KR")}만$`;
  return `${Math.round(n).toLocaleString("ko-KR")}$`;
}
function shares(n: number | null): string {
  if (n === null) return "-";
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)}억주`;
  if (n >= 1e4) return `${Math.round(n / 1e4).toLocaleString("ko-KR")}만주`;
  return `${n.toLocaleString("ko-KR")}주`;
}
const pct = (v: number | null) => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const price = (v: number | null) => (v === null ? "-" : v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.toFixed(2));

const STATUS: Record<string, string> = {
  OPEN: "정규장 거래 중",
  CLOSE: "장 마감",
  PREOPEN: "개장 전",
};

export function UsScreenerPage() {
  const [kind, setKind] = useState<Kind>("value");
  if (kind === "map")
    return (
      <div className="usr">
        {kwTabs(kind, setKind)}
        <UsThemeMap />
      </div>
    );
  if (kind === "gap" || kind === "kw") return <UsKwRankView kind={kind} setKind={setKind} />;
  return <NaverRankView kind={kind} setKind={setKind} />;
}

const kwTabs = (kind: Kind, setKind: (k: Kind) => void) => (
  <div className="filter-row">
    {KINDS.map((k) => (
      <button key={k.key} type="button" className={`filter-btn${kind === k.key ? " active" : ""}`} onClick={() => setKind(k.key)}>
        {k.label}
      </button>
    ))}
  </div>
);

const GAP_SORTS: { v: "0" | "3"; label: string }[] = [
  { v: "0", label: "위로 벌어짐" },
  { v: "3", label: "아래로 벌어짐" },
];
const KW_QRY: { v: "1" | "2" | "3"; label: string }[] = [
  { v: "3", label: "순매수" },
  { v: "1", label: "매수" },
  { v: "2", label: "매도" },
];
const KW_UNIT: { v: "1" | "2" | "3"; label: string }[] = [
  { v: "1", label: "오늘" },
  { v: "2", label: "이번 주" },
  { v: "3", label: "이번 달" },
];
const EX_KO: Record<string, string> = { NASDAQ: "나스닥", NYSE: "뉴욕", AMEX: "아멕스" };

/** 키움 미국 순위 — usa24290(주간거래 괴리율) · usa20880(키움 고객 매매 상위). 서버 60초 캐시라 1분마다 다시 묻는다. */
function UsKwRankView({ kind, setKind }: { kind: "gap" | "kw"; setKind: (k: Kind) => void }) {
  const [sort, setSort] = useState<"0" | "3">("0");
  const [qry, setQry] = useState<"1" | "2" | "3">("3");
  const [unit, setUnit] = useState<"1" | "2" | "3">("1");
  const [data, setData] = useState<UsKwRankResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [chart, setChart] = useState<ChartTarget | null>(null);
  const tabActive = useTabActive();
  const seq = useRef(0);

  useEffect(() => {
    let alive = true;
    const my = ++seq.current;
    setData(null);
    const pull = (quiet: boolean) => {
      if (!quiet) setLoading(true);
      api
        .usKwRank(kind, { sort, qry, unit })
        .then((r) => {
          if (!alive || my !== seq.current) return;
          setData(r);
          setError(null);
        })
        .catch((e: Error) => alive && my === seq.current && setError(e.message))
        .finally(() => alive && my === seq.current && setLoading(false));
    };
    pull(false);
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !tabActive) return;
      pull(true);
    }, 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [kind, sort, qry, unit, tabActive]);

  const rows = data?.rows ?? [];
  const gap = kind === "gap";

  return (
    <div className="usr">
      {kwTabs(kind, setKind)}
      <div className="filter-row usr-sub">
        {gap
          ? GAP_SORTS.map((o) => (
              <button key={o.v} type="button" className={`filter-btn${sort === o.v ? " active" : ""}`} onClick={() => setSort(o.v)}>
                {o.label}
              </button>
            ))
          : (
            <>
              {KW_QRY.map((o) => (
                <button key={o.v} type="button" className={`filter-btn${qry === o.v ? " active" : ""}`} onClick={() => setQry(o.v)}>
                  {o.label}
                </button>
              ))}
              <span className="usr-min">
                {KW_UNIT.map((o) => (
                  <button key={o.v} type="button" className={`filter-btn${unit === o.v ? " active" : ""}`} onClick={() => setUnit(o.v)}>
                    {o.label}
                  </button>
                ))}
              </span>
            </>
          )}
      </div>
      <div className="table-note usr-pop-note">
        {gap
          ? "주간거래(한국 낮 · 미국 21:00~04:00 ET, 12/07부터 공식 야간장) 가격이 직전 정규장 종가에서 얼마나 벌어졌는지 순서. 그 시간이 아니면 직전 세션 값입니다."
          : "키움 고객이 실제로 사고판 미국 종목 순위 — 국내 개인 자금이 어디로 가는지."}
      </div>
      <div className="usr-status">
        <span className="usr-dot" />
        {data && `${new Date(data.at).toLocaleTimeString("ko-KR", { hour12: false })} 기준 · 키움`}
        {loading && " · 불러오는 중…"}
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="data-table-wrap scr-freeze">
        <table className="data-table usr-table">
          <thead>
            <tr>
              <th className="usr-no">#</th>
              <th className="sticky-col">종목</th>
              {gap && <th className="usr-key">괴리율</th>}
              <th>현재가($)</th>
              <th>등락률</th>
              {gap && <th>정규장 종가</th>}
              {gap && <th>체결강도</th>}
              {!gap && <th>순위 변동</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={`${r.exchange}:${r.symbol}:${i}`}
                className="clickable-row"
                onClick={() => setChart({ kind: "usStock", symbol: r.symbol, label: r.name, hintRate: r.rate ?? undefined, hintPrice: r.price ?? undefined })}
              >
                <td className="usr-no">{r.rank || i + 1}</td>
                <td className="sticky-col usr-name">
                  <b>{r.name}</b>
                  <span>
                    {r.symbol}
                    {EX_KO[r.exchange] ? ` · ${EX_KO[r.exchange]}` : ""}
                  </span>
                </td>
                {gap && <td className={`num usr-key ${signClass(r.gap ?? 0)}`}>{pct(r.gap)}</td>}
                <td className="num">{price(r.price)}</td>
                <td className={`num ${signClass(r.rate ?? 0)}`}>{pct(r.rate)}</td>
                {gap && <td className="num">{price(r.regClose)}</td>}
                {gap && <td className="num">{r.strength === null ? "-" : r.strength.toFixed(1)}</td>}
                {!gap && (
                  <td className="num">
                    {!r.rankMove
                      ? "-"
                      : r.rankMove.sig === "0"
                        ? "신규"
                        : r.rankMove.sig === "1"
                          ? <span className="positive">▲{r.rankMove.by ?? ""}</span>
                          : r.rankMove.sig === "2"
                            ? <span className="negative">▼{r.rankMove.by ?? ""}</span>
                            : "-"}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && !loading && !error && <div className="empty">받은 순위가 없습니다.</div>}
      <div className="table-note">키움 순위 · 1분마다 갱신 · 누르면 해외종목 상세</div>
      {chart && createPortal(<YahooChartSheet target={chart} onClose={() => setChart(null)} />, document.body)}
    </div>
  );
}

function NaverRankView({ kind, setKind }: { kind: UsRankKind; setKind: (k: Kind) => void }) {
  const [ex, setEx] = useState<(typeof EXS)[number]["key"]>("all");
  const [minValue, setMinValue] = useState(10_000_000);
  const [data, setData] = useState<UsRankResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [chart, setChart] = useState<ChartTarget | null>(null);
  const tabActive = useTabActive();
  const seq = useRef(0);

  const rateKind = kind === "up" || kind === "down";

  useEffect(() => {
    let alive = true;
    const my = ++seq.current;
    const pull = (quiet: boolean) => {
      if (!quiet) setLoading(true);
      api
        .usRank(kind, ex, rateKind ? minValue : 0)
        .then((r) => {
          if (!alive || my !== seq.current) return;
          setData(r);
          setError(null);
        })
        .catch((e: Error) => alive && setError(e.message))
        .finally(() => alive && setLoading(false));
    };
    pull(false);
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !tabActive) return;
      pull(true);
    }, data?.marketStatus === "OPEN" ? 15_000 : 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, ex, minValue, tabActive, data?.marketStatus === "OPEN"]);

  const rows = data?.rows ?? [];
  const showOver = data?.marketStatus !== "OPEN" && rows.some((r) => r.over);

  return (
    <div className="usr">
      {kwTabs(kind, setKind)}
      <div className="filter-row usr-sub">
        {EXS.map((e) => (
          <button key={e.key} type="button" className={`filter-btn${ex === e.key ? " active" : ""}`} onClick={() => setEx(e.key)}>
            {e.label}
          </button>
        ))}
        {rateKind && (
          <span className="usr-min">
            거래대금
            {MIN_VALUES.map((m) => (
              <button key={m.v} type="button" className={`filter-btn${minValue === m.v ? " active" : ""}`} onClick={() => setMinValue(m.v)}>
                {m.label}
              </button>
            ))}
          </span>
        )}
      </div>
      {kind === "popular" && (
        <div className="table-note usr-pop-note">네이버 사용자가 많이 본 미국 종목 — 국내 시세분석의 「실시간 조회순위」에 해당합니다.</div>
      )}
      <div className="usr-status">
        <span className={`usr-dot${data?.marketStatus === "OPEN" ? " on" : ""}`} />
        {data ? STATUS[data.marketStatus] ?? data.marketStatus ?? "" : ""}
        {data && ` · ${new Date(data.at).toLocaleTimeString("ko-KR", { hour12: false })} 기준 · 네이버 실시간`}
        {loading && " · 불러오는 중…"}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/*
        **국내 시세분석과 같은 꼴** (2026-12-06 — 벤티지 "해외쪽 부분도 시세분석 국내 기준에 최대한 맞춰서").
        종목명(순위 붙임) | 등락률(밑에 전일 대비·프리/애프터) | 봉 | 현재가(굵게·색) | 거래대금(굵게) | 거래량 | 회전율 | 시가총액.
        회전율은 상장주식수가 없어 거래대금 ÷ 시가총액으로 낸다(같은 값이다 — 시총 = 주식수 × 가격).
        머리줄은 국내처럼 틀고정(`scr-freeze`).
      */}
      <div className="data-table-wrap scr-freeze">
        <table className="data-table usr-table">
          <thead>
            <tr>
              <th className="sticky-col">종목명</th>
              <th>등락률</th>
              <th>봉</th>
              <th>현재가($)</th>
              <th className={kind === "value" ? "usr-key" : ""}>거래대금</th>
              <th className={kind === "volume" ? "usr-key" : ""}>거래량</th>
              <th>회전율</th>
              <th className={kind === "cap" ? "usr-key" : ""}>시가총액</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const rc = r.rate === null ? "" : r.rate > 0 ? "positive" : r.rate < 0 ? "negative" : "";
              const pc = r.price !== null && r.change !== null ? r.price - r.change : null;
              const cd =
                r.open && r.high && r.low && r.price && pc
                  ? { o: r.open, h: Math.max(r.high, r.price), l: Math.min(r.low, r.price), c: r.price, pc }
                  : null;
              const turn = r.value && r.cap ? (r.value / r.cap) * 100 : null;
              return (
                <tr
                  key={`${r.exchange}:${r.symbol}`}
                  className="clickable-row"
                  onClick={() => setChart({ kind: "usStock", symbol: r.symbol, label: r.name, hintRate: r.rate, hintPrice: r.price })}
                >
                  <td className="sticky-col usr-name" title={r.nameEng || r.name}>
                    <b>
                      <span className="usr-rank">{i + 1}</span>
                      {r.name}
                    </b>
                    <span>
                      {r.symbol} · {r.exchange === "NASDAQ" ? "나스닥" : r.exchange === "NYSE" ? "뉴욕" : "아멕스"}
                      {r.kind === "etf" ? " · ETF" : ""}
                    </span>
                  </td>
                  <td className={`num scr-rate ${rc}`}>
                    {pct(r.rate)}
                    {showOver && r.over && r.over.rate !== null && (
                      <span className={`scr-after ${r.over.rate > 0 ? "up" : r.over.rate < 0 ? "down" : ""}`}>
                        {r.over.session === "pre" ? "프리" : "애프터"} {pct(r.over.rate)}
                      </span>
                    )}
                    {r.change !== null && r.change !== 0 && (
                      <i className={`scr-diff ${rc}`}>
                        {r.change > 0 ? "▲" : "▼"}
                        {Math.abs(r.change).toFixed(2)}
                      </i>
                    )}
                  </td>
                  <td className="dcd-cell">{cd ? <MiniCandle d={cd} /> : null}</td>
                  <td className="num">
                    <b className={`scr-px${rc === "positive" ? " up" : rc === "negative" ? " down" : ""}`}>{price(r.price)}</b>
                  </td>
                  <td className={`num${kind === "value" ? " usr-key" : ""}`}>
                    <b>{usd(r.value)}</b>
                  </td>
                  <td className={`num${kind === "volume" ? " usr-key" : ""}`}>{shares(r.volume)}</td>
                  <td className={`num${turn !== null && turn >= 10 ? " positive" : ""}`}>
                    {turn === null ? "-" : `${turn >= 10 ? Math.round(turn) : turn.toFixed(1)}%`}
                  </td>
                  <td className={`num pt-n${kind === "cap" ? " usr-key" : ""}`}>{usd(r.cap)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && !loading && !error && <div className="empty">받은 순위가 없습니다.</div>}
      <div className="table-note">
        나스닥·뉴욕·아멕스 상위를 합쳐 다시 줄 세운 것 · 값은 달러(억$ = 1억 달러) · 누르면 해외종목 상세
        {rateKind && " · 상승·하락률은 거래대금 문턱으로 잡주를 거른다"}
      </div>
      {chart && createPortal(<YahooChartSheet target={chart} onClose={() => setChart(null)} />, document.body)}
    </div>
  );
}
