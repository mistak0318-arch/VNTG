import { useEffect, useMemo, useState } from "react";
import { useSheetBack } from "../useSheetBack";
import { createPortal } from "react-dom";
import { api, signClass, type UsEtfHoldings } from "../api";
import { useAppearance } from "../useAppearance";
import { ETF_META } from "../usEtfMeta";
import { SizeByPicker, TreemapGrid, type MapTile, type SizeMode } from "./TreemapGrid";
import { YahooChartSheet, type ChartTarget } from "./overview/YahooChartSheet";
import { useTabActive } from "../tabActive";

/**
 * **미국 테마 MAP** — 시세분석(해외) (2026-12-07 — 벤티지: "시세분석 해외쪽에 테마맵처럼 하나 만들어줄수있나?
 * 우리 시황대시보드의 맵 처럼". 고른 답: 「테마 ETF로 묶고 종목까지」).
 *
 * 미국엔 국내처럼 「테마 → 종목」 분류표가 없다. 그래서 **테마 ETF 하나 = 테마 하나**로 둔다.
 * 이름·한 줄 뜻은 `usEtfMeta.ts`(운용사 원문에서 추린 사전)에서 — 여기서 새로 지어내지 않는다.
 *
 *   · 타일 색 = 그 ETF 의 등락률 (야후 spark 묶음, `/us-watch/fast?sub=0` — 한투 소켓 자리를 안 건드린다)
 *   · 타일 아래 ▲/▼ = 구성종목 상위 10 중 오른·내린 수 (구성종목은 서버 하루 캐시)
 *   · 누르면 지도 아래에 구성종목 상위 10 의 등락률·가격. 종목을 누르면 해외종목 상세
 *
 * 키움 조회 0회. 1분마다 시세만 다시 받는다(구성종목은 처음 한 번).
 */
const THEMES = [
  "SOXX", "DRAM", "CAPA", "CHAT", "IGV", "SKYY", "FDN", "BOTZ", "ROBO",
  "IBB", "XBI", "IHI", "ITA", "ARKX", "PAVE", "ITB", "IDRV",
  "URA", "QCLN", "TAN", "LIT", "XME", "AMLP", "PHO",
  "ARKK", "ARKG", "ARKQ", "ARKW", "ARKF", "BITQ", "BLOK", "MSOS",
];
const SECTORS = ["XLK", "XLC", "XLY", "XLF", "XLV", "XLI", "XLE", "XLB", "XLP", "XLU", "XLRE"];
type Mode = "theme" | "sector";

type Q = { price: number; changeRate: number | null };

export function UsThemeMap() {
  const { theme } = useAppearance();
  const active = useTabActive();
  const [mode, setMode] = useState<Mode>("theme");
  const syms = mode === "theme" ? THEMES : SECTORS;
  const [holds, setHolds] = useState<Record<string, UsEtfHoldings | null>>({});
  const [quotes, setQuotes] = useState<Record<string, Q>>({});
  const [at, setAt] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useSheetBack(open !== null, () => setOpen(null));
  const [chart, setChart] = useState<ChartTarget | null>(null);
  /*
   * **보기 둘** (2026-12-07 — 벤티지: "국내맵 처럼 … 등락률로도 정렬하고 히트맵 형식으로도 보고").
   *   heat  히트맵 — 크기 = 20일 평균 거래대금(국내 MAP 의 「거래대금」과 같은 뜻), 색 = 등락률
   *   rate  등락률순 — 같은 크기의 칸을 오른 순으로 (다시 누르면 내린 순)
   * 고른 것은 이 기기에 남는다.
   */
  const [view, setViewRaw] = useState<"heat" | "rate">(() => (localStorage.getItem("vntg.usmap.view") === "rate" ? "rate" : "heat"));
  const setView = (v: "heat" | "rate") => {
    setViewRaw(v);
    try {
      localStorage.setItem("vntg.usmap.view", v);
    } catch {
      /* 이번엔 바뀐다 */
    }
  };
  const [rateDesc, setRateDesc] = useState(true);
  const [sizeBy, setSizeBy] = useState<SizeMode>("value");
  const [compress, setCompress] = useState(true);
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  useEffect(() => {
    const need = [...THEMES, ...SECTORS].filter((s) => !(s in sizes));
    if (need.length === 0) return;
    let alive = true;
    void api
      .usThemeSizes(need)
      .then((r) => alive && setSizes((o) => ({ ...o, ...r.sizes })))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 구성종목 — 처음 한 번, 여섯 개씩 (서버는 하루 캐시) */
  useEffect(() => {
    let alive = true;
    const need = syms.filter((s) => !(s in holds));
    if (need.length === 0) return;
    void (async () => {
      for (let i = 0; i < need.length && alive; i += 6) {
        const part = need.slice(i, i + 6);
        const got = await Promise.all(part.map((s) => api.usEtfHoldings(s).catch(() => null)));
        if (!alive) return;
        setHolds((h) => {
          const n = { ...h };
          part.forEach((s, k) => (n[s] = got[k]));
          return n;
        });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  /* 시세 — ETF 와 구성종목을 한 자루에. 1분마다, 탭이 보일 때만 */
  const allSyms = useMemo(() => {
    const s = new Set<string>(syms);
    for (const e of syms) for (const h of holds[e]?.holdings ?? []) if (h.symbol) s.add(h.symbol.toUpperCase());
    return [...s];
  }, [syms, holds]);
  const symKey = allSyms.join(",");
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const pull = async () => {
      try {
        const out: Record<string, Q> = {};
        for (let i = 0; i < allSyms.length; i += 200) {
          const r = await api.usWatchFast(allSyms.slice(i, i + 200), false);
          Object.assign(out, r.quotes);
        }
        if (!alive) return;
        setQuotes((q) => ({ ...q, ...out }));
        setAt(Date.now());
        setErr(null);
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : "시세를 못 받았습니다");
      }
    };
    void pull();
    const t = setInterval(pull, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symKey, active]);

  const tiles: MapTile[] = syms.map((s) => {
    const q = quotes[s];
    const hs = holds[s]?.holdings ?? [];
    let up = 0;
    let dn = 0;
    for (const h of hs) {
      const r = quotes[h.symbol?.toUpperCase()]?.changeRate;
      if (r == null) continue;
      if (r > 0) up += 1;
      else if (r < 0) dn += 1;
    }
    const meta = ETF_META[s];
    return {
      key: s,
      name: meta?.ko ?? s,
      changeRate: q?.changeRate ?? 0,
      /* 달러 → 억원 어림이 아니라 그냥 「상대 크기」다. TreemapGrid 는 비율만 쓴다 */
      tradeValue: sizes[s] ?? null,
      sub: hs.length > 0 ? `${s} ▲${up}/▼${dn}` : s,
      title: meta ? `${s} — ${meta.why}` : s,
      onClick: () => {
        setOpen(s);
      },
    };
  });
  /* 주도 셋 — 오늘 등락률 하나로만 고른다(대시보드 섹터 MAP 과 같은 기준) */
  const lead = [...tiles].filter((t) => quotes[t.key]?.changeRate != null).sort((a, b) => b.changeRate - a.changeRate).slice(0, 3);

  const openMeta = open ? ETF_META[open] : null;
  const openRows = open
    ? (holds[open]?.holdings ?? []).map((h) => ({ ...h, q: quotes[h.symbol?.toUpperCase()] ?? null }))
    : [];

  return (
    <div className="ustm">
      <div className="filter-row">
        <button type="button" className={`filter-btn${mode === "theme" ? " active" : ""}`} onClick={() => setMode("theme")}>
          테마 {THEMES.length}
        </button>
        <button type="button" className={`filter-btn${mode === "sector" ? " active" : ""}`} onClick={() => setMode("sector")}>
          S&amp;P 11섹터
        </button>
        <span className="pt-n">
          {at ? `${new Date(at).toTimeString().slice(0, 8)} · 1분마다` : "시세 받는 중…"}
          {err ? ` · ${err}` : ""}
        </span>
      </div>
      {lead.length > 0 && (
        <div className="ustm-lead">
          오늘 앞선 셋:{" "}
          {lead.map((t, i) => (
            <button key={t.key} type="button" className="ustm-lead-btn" onClick={t.onClick}>
              {i + 1}. {t.name} <b className={signClass(t.changeRate)}>{t.changeRate > 0 ? "+" : ""}{t.changeRate.toFixed(2)}%</b>
            </button>
          ))}
        </div>
      )}
      <div className="filter-row ustm-view">
        <button type="button" className={`filter-btn${view === "heat" ? " active" : ""}`} onClick={() => setView("heat")}>
          히트맵
        </button>
        <button
          type="button"
          className={`filter-btn${view === "rate" ? " active" : ""}`}
          onClick={() => (view === "rate" ? setRateDesc((d) => !d) : setView("rate"))}
          title="다시 누르면 순서가 뒤집힙니다"
        >
          등락률순 {view === "rate" ? (rateDesc ? "▼" : "▲") : ""}
        </button>
        {view === "heat" && (
          <SizeByPicker value={sizeBy} onChange={setSizeBy} hasCap={false} hasValue={Object.values(sizes).some((v) => v != null)} compress={compress} onCompress={setCompress} />
        )}
      </div>
      {view === "heat" ? (
        <TreemapGrid
          tiles={tiles}
          sizeBy={sizeBy}
          theme={theme}
          compress={compress}
          fmtWeight={(v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : `$${Math.round(v / 1e6)}M`) + " (20일 평균)"}
        />
      ) : (
        <TreemapGrid
          tiles={[...tiles].sort((a, b) => (rateDesc ? b.changeRate - a.changeRate : a.changeRate - b.changeRate))}
          sizeBy="flat"
          theme={theme}
        />
      )}
      {/*
        구성종목은 **팝업**으로 (2026-12-07 — 벤티지: "누르면 팝업으로 떠야지 국내처럼. 지금은 밑에 뜨네").
        국내 MAP 의 ConstituentSheet 와 같은 overlay·sheet 껍질. 시트는 포털로 — .sheet 를 가두는 조상이 있다.
      */}
      {open &&
        createPortal(
          <div className="overlay" onClick={() => setOpen(null)}>
          <div className="sheet ustm-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <h2>
                {openMeta?.ko ?? open}
                <span className="sheet-sub">
                  {open}{" "}
                  {quotes[open]?.changeRate != null && (
                    <b className={signClass(quotes[open].changeRate)}>
                      {quotes[open].changeRate! > 0 ? "+" : ""}
                      {quotes[open].changeRate!.toFixed(2)}%
                    </b>
                  )}{" "}
                  구성종목
                </span>
              </h2>
              <button type="button" className="filter-btn ustm-etf" onClick={() => setChart({ kind: "usStock", symbol: open, label: openMeta?.ko ?? open, etf: true })}>
                ETF 상세
              </button>
              <button className="close-btn" onClick={() => setOpen(null)}>
                ✕
              </button>
            </div>
            {openMeta && <div className="table-note">{openMeta.why}</div>}
            {holds[open] === undefined ? (
              <div className="page-note">구성종목 받는 중…</div>
            ) : openRows.length === 0 ? (
              <div className="page-note">구성종목을 못 받았습니다.</div>
            ) : (
              <table className="data-table ustm-table">
                <thead>
                  <tr>
                    <th className="sticky-col">종목</th>
                    <th className="num">비중</th>
                    <th className="num">등락률</th>
                    <th className="num">현재가</th>
                  </tr>
                </thead>
                <tbody>
                  {openRows.map((h) => {
                    const r = h.q?.changeRate ?? null;
                    const sc = r == null ? "" : signClass(r);
                    return (
                      <tr key={h.symbol} className="clickable-row" onClick={() => setChart({ kind: "usStock", symbol: h.symbol, label: h.name || h.symbol, hintRate: r })}>
                        <td className="sticky-col" title={h.name}>
                          <b>{h.symbol}</b> <span className="ustm-nm">{h.name}</span>
                        </td>
                        <td className="num pt-n">{h.weight == null ? "-" : `${h.weight.toFixed(1)}%`}</td>
                        <td className={`num ${sc}`}>{r == null ? "-" : `${r > 0 ? "+" : ""}${r.toFixed(2)}%`}</td>
                        <td className="num">
                          {h.q ? <b className={`scr-px ${r == null ? "" : r > 0 ? "up" : r < 0 ? "down" : ""}`}>${h.q.price.toFixed(2)}</b> : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          </div>,
          document.body,
        )}
      <div className="table-note">
        미국엔 「테마 → 종목」 분류표가 없어 <b>테마 ETF 하나를 테마 하나</b>로 묶었습니다. 타일 색은 그 ETF 의 오늘
        등락률, ▲/▼ 는 구성종목 상위 10 중 오른·내린 수입니다. 시세는 야후(미국 정규장 기준), 구성종목은 하루에 한 번
        받습니다. 칸을 누르면 구성종목이 팝업으로 뜹니다.
      </div>
      {chart && createPortal(<YahooChartSheet target={chart} onClose={() => setChart(null)} />, document.body)}
    </div>
  );
}
