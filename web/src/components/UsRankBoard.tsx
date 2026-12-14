import { Fragment, useState, type ReactNode } from "react";
import type { UsRankRow } from "../api";
import { MiniCandle } from "./MiniCandle";
import { TableFontButtons, useTableFont } from "./TableFont";

/**
 * **해외 순위표 공용 몸통** (2026-12-14 — 벤티지: "시세분석 해외 메뉴도 국내 시세분석 메뉴에 있는 기능 거의 다 넣어보자").
 *
 * 국내 `ScreenerPage` 에서 미국 자료로도 되는 것만 옮겼다:
 *   · 표 | 목록 보기 (목록은 국내 목록 줄과 같은 꼴 — `.scr-li`)
 *   · 머리를 눌러 정렬 (내림 → 오름 → 원래)
 *   · 글자 크기 가−/가＋
 *   · 상승·하락·보합 집계
 *   · 거르기 — 시가총액·거래대금·등락 방향·ETF 빼기 (화면에서 거른다 · 이 기기에 남는다)
 *   · 업종으로 묶기 — 네이버 업종(industryGroupKor) 띠마다 평균·상승/하락, 위에 상위 3, 띠 접기
 * 못 옮긴 것: 신호등·뉴스/텔레 수·장중 흐름선 — 미국 종목엔 그 재료가 없다.
 */
type SortKey = "rate" | "price" | "value" | "volume" | "turn" | "cap" | "name";
type Filt = { cap: number; value: number; dir: "all" | "up" | "down"; noEtf: boolean };
const DEF_F: Filt = { cap: 0, value: 0, dir: "all", noEtf: false };
const CAPS = [
  { v: 0, label: "전부" },
  { v: 1e9, label: "10억$↑" },
  { v: 1e10, label: "100억$↑" },
  { v: 1e11, label: "1000억$↑" },
];
const VALUES = [
  { v: 0, label: "전부" },
  { v: 1e7, label: "$1천만↑" },
  { v: 1e8, label: "$1억↑" },
  { v: 1e9, label: "$10억↑" },
];

const load = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? d : ({ ...d, ...(JSON.parse(v) as object) } as T);
  } catch {
    return d;
  }
};
const save = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  } catch {
    /* 이번엔 그대로 */
  }
};

export function usd(n: number | null): string {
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
const EX_KO: Record<string, string> = { NASDAQ: "나스닥", NYSE: "뉴욕", AMEX: "아멕스" };
const turnOf = (r: UsRankRow) => (r.value && r.cap ? (r.value / r.cap) * 100 : null);
const sign = (x: number | null) => (x == null ? "" : x > 0 ? "positive" : x < 0 ? "negative" : "");

export function UsRankBoard({
  rows,
  keyCol,
  showOver,
  onOpen,
  status,
  rankLabel = "순위",
}: {
  rows: UsRankRow[];
  /** 이 순위의 기준 칸 — 노랗게 */
  keyCol: "value" | "volume" | "cap" | null;
  /** 정규장 밖 — 프리·애프터를 등락률 밑에 */
  showOver: boolean;
  onOpen: (r: UsRankRow) => void;
  /** 집계 줄 앞에 붙는 상태 글 (장 상태·시각) */
  status?: ReactNode;
  rankLabel?: string;
}) {
  const font = useTableFont("vntg.usscr.font");
  const [view, setViewRaw] = useState<"table" | "list">(() => (localStorage.getItem("vntg.usscr.view") === "list" ? "list" : "table"));
  const setView = (v: "table" | "list") => {
    setViewRaw(v);
    save("vntg.usscr.view", v);
  };
  const [f, setFRaw] = useState<Filt>(() => load("vntg.usscr.filter", DEF_F));
  const setF = (p: Partial<Filt>) =>
    setFRaw((cur) => {
      const n = { ...cur, ...p };
      save("vntg.usscr.filter", n);
      return n;
    });
  const [openF, setOpenF] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [grp, setGrpRaw] = useState(() => localStorage.getItem("vntg.usscr.group") === "ind");
  const setGrp = (v: boolean) => {
    setGrpRaw(v);
    save("vntg.usscr.group", v ? "ind" : "none");
  };
  const [fold, setFoldRaw] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("vntg.usscr.fold") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleFold = (id: string) =>
    setFoldRaw((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      save("vntg.usscr.fold", [...n]);
      return n;
    });

  /* 원래 순위를 먼저 매겨 둔다 — 정렬·거르기 뒤에도 「몇 위였나」가 남게 */
  const ranked = rows.map((r, i) => ({ r, rank: i + 1 }));
  const filtered = ranked.filter(({ r }) => {
    if (f.cap > 0 && !((r.cap ?? 0) >= f.cap)) return false;
    if (f.value > 0 && !((r.value ?? 0) >= f.value)) return false;
    if (f.dir === "up" && !((r.rate ?? 0) > 0)) return false;
    if (f.dir === "down" && !((r.rate ?? 0) < 0)) return false;
    if (f.noEtf && r.kind === "etf") return false;
    return true;
  });
  const val = (r: UsRankRow, k: SortKey): number | string | null =>
    k === "name" ? r.name : k === "turn" ? turnOf(r) : (r[k] as number | null);
  const sorted = sortKey
    ? [...filtered].sort((a, b) => {
        const av = val(a.r, sortKey);
        const bv = val(b.r, sortKey);
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        const c = typeof av === "string" ? av.localeCompare(String(bv), "ko") : (av as number) - (bv as number);
        return sortDir === "desc" ? -c : c;
      })
    : filtered;
  const clickSort = (k: SortKey) => {
    if (sortKey !== k) {
      setSortKey(k);
      setSortDir(k === "name" ? "asc" : "desc");
    } else if (sortDir === (k === "name" ? "asc" : "desc")) setSortDir(k === "name" ? "desc" : "asc");
    else setSortKey(null);
  };
  const arrow = (k: SortKey) => (sortKey === k ? (sortDir === "desc" ? " ▼" : " ▲") : "");

  const up = sorted.filter((x) => (x.r.rate ?? 0) > 0).length;
  const dn = sorted.filter((x) => (x.r.rate ?? 0) < 0).length;
  const flat = sorted.length - up - dn;

  /* 업종 묶기 — 띠 순서는 그 업종 첫 종목의 자리(지금 줄 순서). 한 종목뿐인 업종은 「기타」로 */
  type Blk = { id: string; label: string; items: typeof sorted; avg: number | null; up: number; dn: number };
  const blocks: Blk[] | null = grp
    ? (() => {
        const cnt = new Map<string, number>();
        for (const x of sorted) if (x.r.industry) cnt.set(x.r.industry, (cnt.get(x.r.industry) ?? 0) + 1);
        const by = new Map<string, typeof sorted>();
        for (const x of sorted) {
          const k = x.r.industry && (cnt.get(x.r.industry) ?? 0) >= 2 ? x.r.industry : "기타";
          if (!by.has(k)) by.set(k, []);
          by.get(k)!.push(x);
        }
        const out = [...by.entries()].map(([label, items]) => {
          const rs = items.map((x) => x.r.rate).filter((v): v is number => v != null);
          return {
            id: `ind:${label}`,
            label,
            items,
            avg: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
            up: rs.filter((v) => v > 0).length,
            dn: rs.filter((v) => v < 0).length,
          };
        });
        const etc = out.filter((b) => b.label === "기타");
        return [...out.filter((b) => b.label !== "기타"), ...etc];
      })()
    : null;
  const top3 = blocks
    ? blocks
        .filter((b): b is Blk & { avg: number } => b.avg != null && b.items.length >= 2 && b.label !== "기타")
        .sort((a, b) => b.avg - a.avg)
        .slice(0, 3)
    : [];

  const fOn = f.cap > 0 || f.value > 0 || f.dir !== "all" || f.noEtf;
  const candleOf = (r: UsRankRow) => {
    const pc = r.price !== null && r.change !== null ? r.price - r.change : null;
    return r.open && r.high && r.low && r.price && pc ? { o: r.open, h: Math.max(r.high, r.price), l: Math.min(r.low, r.price), c: r.price, pc } : null;
  };
  const overSpan = (r: UsRankRow) =>
    showOver && r.over && r.over.rate !== null ? (
      <span className={`scr-after ${r.over.rate > 0 ? "up" : r.over.rate < 0 ? "down" : ""}`}>
        {r.over.session === "pre" ? "프리" : "애프터"} {pct(r.over.rate)}
      </span>
    ) : null;
  const band = (b: Blk) => (
    <>
      <span className="sb-band-cv">{fold.has(b.id) ? "▸" : "▾"}</span>
      <span className="sb-band-nm">{b.label}</span>
      <span className="sb-band-st num">
        <span className="up">▲{b.up}</span>
        <span className="down">▼{b.dn}</span>
        <b className={`scr-li-div-rt ${b.avg == null ? "" : b.avg > 0 ? "up" : b.avg < 0 ? "down" : ""}`}>{b.avg == null ? "-" : pct(b.avg)}</b>
      </span>
    </>
  );

  /* ── 목록 한 줄 — 국내 목록과 같은 꼴 ── */
  const liRow = ({ r, rank }: (typeof sorted)[number]) => {
    const rc = sign(r.rate);
    const cd = candleOf(r);
    return (
      <div key={`${r.exchange}:${r.symbol}`} className="scr-li clickable-row" data-dir={!r.rate ? undefined : r.rate > 0 ? "up" : "down"} onClick={() => onOpen(r)}>
        <div className="scr-li-name">
          <b className="scr-li-n1" title={r.nameEng || r.name}>
            {r.name}
          </b>
          <div className="scr-li-n2">
            <span className="num">{rank}</span>
            <span className="scr-li-code">{r.symbol}</span>
            <span className="scr-li-marks">
              {r.exchange && <i className="usr-ex">{EX_KO[r.exchange] ?? r.exchange}</i>}
              {r.kind === "etf" && <i className="usr-ex">ETF</i>}
            </span>
          </div>
        </div>
        <div className="scr-li-chart">{cd && <MiniCandle d={cd} />}</div>
        <div className="scr-li-rt num">
          <div className={`scr-li-r1 ${rc}`}>
            {pct(r.rate)}
            {overSpan(r)}
          </div>
          <div className="scr-li-r2" title="거래대금">
            {r.value == null ? " " : usd(r.value)}
          </div>
        </div>
        <div className="scr-li-px num">
          <div className={`scr-li-p1 ${rc}`}>{price(r.price)}</div>
          <div className={`scr-li-p2 ${rc}`}>{r.change ? `${r.change > 0 ? "▲" : "▼"}${Math.abs(r.change).toFixed(2)}` : " "}</div>
        </div>
      </div>
    );
  };

  /* ── 표 한 줄 ── */
  const trRow = ({ r, rank }: (typeof sorted)[number]) => {
    const rc = sign(r.rate);
    const cd = candleOf(r);
    const turn = turnOf(r);
    return (
      <tr key={`${r.exchange}:${r.symbol}`} className="clickable-row" onClick={() => onOpen(r)}>
        <td className="sticky-col usr-name" title={r.nameEng || r.name}>
          <b>
            <span className="usr-rank">{rank}</span>
            {r.name}
          </b>
          <span>
            {r.symbol}
            {r.exchange ? ` · ${EX_KO[r.exchange] ?? r.exchange}` : ""}
            {r.kind === "etf" ? " · ETF" : ""}
            {r.industry && !grp ? ` · ${r.industry}` : ""}
          </span>
        </td>
        <td className={`num scr-rate ${rc}`}>
          {pct(r.rate)}
          {overSpan(r)}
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
        <td className={`num${keyCol === "value" ? " usr-key" : ""}`}>
          <b>{usd(r.value)}</b>
        </td>
        <td className={`num${keyCol === "volume" ? " usr-key" : ""}`}>{shares(r.volume)}</td>
        <td className={`num${turn !== null && turn >= 10 ? " positive" : ""}`}>{turn === null ? "-" : `${turn >= 10 ? Math.round(turn) : turn.toFixed(1)}%`}</td>
        <td className={`num pt-n${keyCol === "cap" ? " usr-key" : ""}`}>{usd(r.cap)}</td>
      </tr>
    );
  };
  const th = (k: SortKey, label: string, cls = "") => (
    <th className={`sortable${cls}${sortKey === k ? " sorted" : ""}`} onClick={() => clickSort(k)} title="눌러서 정렬 — 내림 → 오름 → 원래 순위">
      {label}
      {arrow(k)}
    </th>
  );

  return (
    <div className={`usr-board ${font.className}`} style={font.style}>
      {/* 도구 줄 — 국내와 같은 자리: 거르기 · 묶기 · 보기 · 글자 */}
      <div className="filter-row usr-tools">
        <button className={`filter-btn${fOn ? " active" : ""}`} onClick={() => setOpenF((v) => !v)} title="시가총액·거래대금·등락 방향·ETF 로 거릅니다 — 이 기기에 남습니다">
          ⚙ 거르기{fOn ? " ●" : ""} {openF ? "▴" : "▾"}
        </button>
        <select className="group-select sb-order" value={grp ? "ind" : "none"} onChange={(e) => setGrp(e.target.value === "ind")} title="네이버 업종으로 묶으면 업종마다 띠(평균 등락률·상승/하락)가 서고 위에 상위 3 업종이 뜹니다">
          <option value="none">묶지 않기</option>
          <option value="ind">업종으로 묶기</option>
        </select>
        {blocks && blocks.length > 0 && (
          <button
            className="filter-btn"
            onClick={() => {
              const all = blocks.every((b) => fold.has(b.id));
              setFoldRaw((cur) => {
                const n = new Set(cur);
                for (const b of blocks) {
                  if (all) n.delete(b.id);
                  else n.add(b.id);
                }
                save("vntg.usscr.fold", [...n]);
                return n;
              });
            }}
          >
            {blocks.every((b) => fold.has(b.id)) ? "⌄ 모두 펼치기" : "⌃ 모두 접기"}
          </button>
        )}
        <span className="scr-view">
          <button className={`filter-btn${view === "table" ? " active" : ""}`} onClick={() => setView("table")}>
            표
          </button>
          <button className={`filter-btn${view === "list" ? " active" : ""}`} onClick={() => setView("list")}>
            목록
          </button>
        </span>
        <TableFontButtons font={font} />
      </div>
      {openF && (
        <div className="usr-filter">
          <div className="filter-row">
            <span className="pt-n">시가총액</span>
            {CAPS.map((c) => (
              <button key={c.v} className={`filter-btn${f.cap === c.v ? " active" : ""}`} onClick={() => setF({ cap: c.v })}>
                {c.label}
              </button>
            ))}
          </div>
          <div className="filter-row">
            <span className="pt-n">거래대금</span>
            {VALUES.map((c) => (
              <button key={c.v} className={`filter-btn${f.value === c.v ? " active" : ""}`} onClick={() => setF({ value: c.v })}>
                {c.label}
              </button>
            ))}
          </div>
          <div className="filter-row">
            <span className="pt-n">등락</span>
            {(
              [
                ["all", "전부"],
                ["up", "오른 것만"],
                ["down", "내린 것만"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} className={`filter-btn${f.dir === k ? " active" : ""}`} onClick={() => setF({ dir: k })}>
                {l}
              </button>
            ))}
            <button className={`filter-btn${f.noEtf ? " active" : ""}`} onClick={() => setF({ noEtf: !f.noEtf })}>
              ETF 빼기
            </button>
            {fOn && (
              <button className="filter-btn" onClick={() => setF(DEF_F)}>
                모두 풀기
              </button>
            )}
          </div>
        </div>
      )}

      <div className="usr-status">
        {status}
        {rows.length > 0 && (
          <span className="scr-tally">
            <span className="scr-tally-n">{sorted.length}종목</span>
            {fOn && <span className="pt-n">(거르기 전 {rows.length})</span>}
            <span>
              상승 <b className="positive">{up}</b>
            </span>
            <span>
              하락 <b className="negative">{dn}</b>
            </span>
            <span>
              보합 <b>{flat}</b>
            </span>
          </span>
        )}
      </div>

      {top3.length > 0 && (
        <div className="sb-top">
          <span className="sb-top-k">🔥 상위</span>
          {top3.map((b, k) => (
            <button
              key={b.id}
              className="sb-top-i"
              onClick={() => {
                if (fold.has(b.id)) toggleFold(b.id);
                document.querySelector(`[data-usb="${CSS.escape(b.id)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
              }}
            >
              <b>{k + 1}</b> <span className="sb-top-nm">{b.label}</span>{" "}
              <span className={b.avg > 0 ? "up" : b.avg < 0 ? "down" : ""}>{pct(b.avg)}</span>
            </button>
          ))}
        </div>
      )}

      {view === "list" ? (
        <div className="scr-list has-chart has-candle">
          {blocks
            ? blocks.map((b) => (
                <Fragment key={b.id}>
                  <div className="scr-li-div etf sb-band" role="button" data-usb={b.id} onClick={() => toggleFold(b.id)}>
                    {band(b)}
                  </div>
                  {!fold.has(b.id) && b.items.map(liRow)}
                </Fragment>
              ))
            : sorted.map(liRow)}
        </div>
      ) : (
        <div className="data-table-wrap scr-freeze">
          <table className="data-table usr-table">
            <thead>
              <tr>
                {th("name", rankLabel === "순위" ? "종목명" : `종목명 (${rankLabel})`, " sticky-col")}
                {th("rate", "등락률")}
                <th>봉</th>
                {th("price", "현재가($)")}
                {th("value", "거래대금", keyCol === "value" ? " usr-key" : "")}
                {th("volume", "거래량", keyCol === "volume" ? " usr-key" : "")}
                {th("turn", "회전율")}
                {th("cap", "시가총액", keyCol === "cap" ? " usr-key" : "")}
              </tr>
            </thead>
            <tbody>
              {blocks
                ? blocks.map((b) => (
                    <Fragment key={b.id}>
                      <tr className="sb-tr-band" data-usb={b.id} onClick={() => toggleFold(b.id)}>
                        <td colSpan={99}>
                          <div className="scr-li-div etf sb-band">{band(b)}</div>
                        </td>
                      </tr>
                      {!fold.has(b.id) && b.items.map(trRow)}
                    </Fragment>
                  ))
                : sorted.map(trRow)}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && sorted.length === 0 && <div className="empty">거르기에 걸려 남은 종목이 없습니다 — 「⚙ 거르기」를 풀어 보세요.</div>}
    </div>
  );
}
