/**
 * 전광판 (2026-09-08 다시) — **지금 시장에 무슨 일이 있나**를 한 장에.
 *
 * 벤티지 스케치(09-08 10:23, 갤럭시 노트):
 *
 *   ┌ 코스피 · 코스닥 지수정보 ─────────────────────────────┐
 *   │ 시장 이슈 (뉴스·텔레그램 키워드 버블) │ 오늘의 주도주   │
 *   │ 거래대금 상위                        │ 관심종목 현황   │
 *   │ 주요 뉴스                                              │
 *   └────────────────────────────────────────────────────────┘
 *
 * "지금 우리 전광판은 이렇게 설계하려고 만들어달라고 한 게 아니야. 실시간 시장의 정보에 집중해서
 *  보여주는 거거든. 현재 시장이 이런 분위기고, 어떻게 흘러가고 있고, 내가 관심 있는 것들은 이렇고,
 *  주요 뉴스는 이렇고, 텔레그램 뉴스의 키워드는 이렇게 해가지고 얘네가 뜨는 거구나."
 *
 * 그래서 첫 판(09-07, 타일 12개 + 국면 + 브리핑)을 접었다. 금리·원자재·섹터 타일은 시황 대시보드에 그대로
 * 있다. 여기 남긴 건 **지수 띠 하나**와 스케치의 다섯 칸. 국면 판정(`judge`)은 띠 맨 앞의 칸 하나로 줄였다.
 *
 * 조회 — 지수·수급은 섹션 캐시. 화제(topic-pulse)·거래대금 상위(ka10030 한 콜)·관심종목 시세·주요뉴스는
 * 각자 제 주기로. 주도주 스캔은 4콜쯤이라 5분에 한 번.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  api,
  normalizeStockCode,
  signClass,
  type GlobalQuote,
  type IndexCard,
  type LeaderScan,
  type MarketFlow,
  type MarketSignal,
  type MoneyNow,
  type PulseItem,
  type TriagePick,
  type TopTraderRow,
  type NaverNewsItem,
  type TopicPulse,
  type UsMajorResult,
  type WatchItem,
} from "../api";
import { useSection } from "../useSection";
import { useTabActive } from "../tabActive";
import { useMarketLens } from "../components/MarketLensPanel";
import { IndexDetailSheet } from "../components/overview/IndexDetailSheet";
import { YahooChartSheet, type ChartTarget } from "../components/overview/YahooChartSheet";
import { Sparkline } from "../components/overview/Sparkline";
import { useFutFlow } from "../components/overview/DomesticIndexGrid";
import { FuturesDetailSheet, type FuturesDetailTarget } from "../components/overview/FuturesDetailSheet";
import { TermEvidence } from "../components/TopicPulse";
import { RotationStrip, ThermoPanel } from "../components/MarketLensPanel";
import { PulsePanel } from "../components/overview/PulsePanel";
import { InquiryRankPanel } from "../components/overview/InquiryRankPanel";
import { DiscussionRankPanel } from "../components/overview/DiscussionRankPanel";
import { MoneyFlowPanel } from "../components/overview/MoneyFlowPanel";
import { NpayRankPanel } from "../components/overview/NpayRankPanel";

type Level = "green" | "yellow" | "red";
interface Regime {
  level: Level;
  name: string;
  verdict: string;
  reasons: { text: string; good: boolean | null }[];
  score: number;
}

const fmt = (n: number | null | undefined, d = 2): string => (n === null || n === undefined || !Number.isFinite(n) ? "-" : n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (n: number | null | undefined, d = 2): string => (n === null || n === undefined || !Number.isFinite(n) ? "-" : `${n > 0 ? "+" : ""}${n.toFixed(d)}%`);
const eok = (n: number | null | undefined): string => {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  const a = Math.abs(n);
  const s = n < 0 ? "−" : "+";
  if (a >= 10_000) return `${s}${(a / 10_000).toFixed(1)}조`;
  return `${s}${Math.round(a).toLocaleString()}억`;
};

/**
 * 시장 국면 — **시장 신호등이 기준**이다 (2026-09-07 밤). 벤티지: "시황 대시보드의 시장 신호등이랑 전광판이랑 다르네."
 * 두 화면이 서로 다른 셈을 하면 어느 쪽도 못 믿는다. 신호등(7항목·가중)이 국내 판정이고, 여기선 그 위에
 * 미장 신호등·VIX·야간선물만 얹는다. 신호등이 없을 때만 예전 셈(체온계·수급)으로 메운다.
 */
function judge(args: {
  sig: MarketSignal | null;
  kospi: IndexCard | undefined;
  above20: number | null;
  above20Trend: number | null;
  riseNow: number | null;
  flow: MarketFlow | null;
  usLevel: Level | null;
  vix: number | null;
  nightFut: number | null;
}): Regime {
  const r: Regime["reasons"] = [];
  let score = 0;
  const { sig, kospi, above20, above20Trend, riseNow, flow, usLevel, vix, nightFut } = args;
  if (sig && sig.level !== "unknown") {
    /* 신호등 점수(0~100)를 −3~+3 로 — 70 이상 +2, 85 이상 +3, 40 미만 −2, 25 미만 −3 */
    const s = sig.score;
    const base = s >= 85 ? 3 : s >= 70 ? 2 : s >= 55 ? 1 : s >= 40 ? 0 : s >= 25 ? -2 : -3;
    score += base;
    r.push({ text: `신호등 ${sig.level === "green" ? "초록" : sig.level === "yellow" ? "노랑" : "빨강"} ${s}점`, good: sig.level === "green" ? true : sig.level === "red" ? false : null });
    for (const c of sig.checks) {
      const short = c.value.length > 22 ? `${c.value.slice(0, 22)}…` : c.value;
      r.push({ text: `${c.label} ${short}`, good: c.pass === true ? true : c.pass === false ? false : null });
    }
    if (usLevel) {
      const good = usLevel === "green" ? true : usLevel === "red" ? false : null;
      r.push({ text: `미장 ${usLevel === "green" ? "양호" : usLevel === "red" ? "경고" : "주의"}`, good });
      if (good === true) score += 1;
      if (good === false) score -= 1;
    }
    if (vix !== null) {
      r.push({ text: `VIX ${vix.toFixed(1)}`, good: vix < 18 ? true : vix >= 30 ? false : null });
      if (vix >= 30) score -= 2;
      else if (vix >= 25) score -= 1;
    }
    if (nightFut !== null) r.push({ text: `야간선물 ${pct(nightFut)}`, good: nightFut > 0.3 ? true : nightFut < -0.3 ? false : null });
    /* 국면 이름·행동은 서버 판정 그대로 — 미장·VIX 는 색만 한 단계 내린다(공포는 여기서도) */
    const rg = sig.regime;
    let level: Level = sig.level === "green" ? "green" : sig.level === "red" ? "red" : "yellow";
    let name = rg?.name ?? (sig.level === "green" ? "상승 추세" : sig.level === "red" ? "하락 추세" : "횡보");
    let verdict = rg?.action ?? "";
    if (vix !== null && vix >= 30) {
      level = "red";
      name = "공포";
      verdict = "새로 사지 말고 손절선만 지킨다";
    } else if (rg?.key === "up" && (usLevel === "red" || (vix !== null && vix >= 25))) {
      level = "yellow";
      verdict = `${verdict} · 단, 미장이 흔들린다`;
    } else if (rg?.key === "down" || rg?.key === "fear") {
      level = "red";
    } else if (rg?.key !== "up") {
      level = "yellow";
    }
    return { level, name, verdict, reasons: r, score };
  }
  if (kospi) {
    const good = kospi.changeRate > 0.3 ? true : kospi.changeRate < -0.3 ? false : null;
    r.push({ text: `코스피 ${pct(kospi.changeRate)}`, good });
    if (good === true) score += 1;
    if (good === false) score -= 1;
  }
  if (above20 !== null) {
    const good = above20 >= 55 ? true : above20 < 40 ? false : null;
    r.push({ text: `20일선 위 종목 ${above20.toFixed(0)}%${above20Trend !== null ? (above20Trend > 3 ? " ↑" : above20Trend < -3 ? " ↓" : "") : ""}`, good });
    if (good === true) score += 1;
    if (good === false) score -= 1;
  }
  if (riseNow !== null) {
    const good = riseNow >= 55 ? true : riseNow < 40 ? false : null;
    r.push({ text: `상승 종목 ${riseNow.toFixed(0)}%`, good });
    if (good === true) score += 1;
    if (good === false) score -= 1;
  }
  if (flow) {
    const f = flow.kospi.foreign;
    const i = flow.kospi.institution;
    const good = f > 0 && i > 0 ? true : f < 0 && i < 0 ? false : null;
    r.push({ text: `외인 ${eok(f)} · 기관 ${eok(i)}`, good });
    if (good === true) score += 1;
    if (good === false) score -= 1;
  }
  if (usLevel) {
    const good = usLevel === "green" ? true : usLevel === "red" ? false : null;
    r.push({ text: `미장 ${usLevel === "green" ? "양호" : usLevel === "red" ? "경고" : "주의"}`, good });
    if (good === true) score += 1;
    if (good === false) score -= 1;
  }
  if (vix !== null) {
    const good = vix < 18 ? true : vix >= 30 ? false : null;
    r.push({ text: `VIX ${vix.toFixed(1)}`, good });
    if (vix >= 30) score -= 2;
    else if (vix >= 25) score -= 1;
    else if (vix < 15) score += 1;
  }
  if (nightFut !== null) {
    r.push({ text: `야간선물 ${pct(nightFut)}`, good: nightFut > 0.3 ? true : nightFut < -0.3 ? false : null });
  }
  const rebound = score >= 0 && score < 2 && above20Trend !== null && above20Trend > 3;
  let level: Level;
  let name: string;
  let verdict: string;
  if (vix !== null && vix >= 30) {
    level = "red";
    name = "공포";
    verdict = "새로 사지 말고 손절선만 지킨다";
  } else if (score >= 2) {
    level = "green";
    name = "상승 추세";
    verdict = "사도 되는 날 — 거르고, 추세를 따른다";
  } else if (score <= -2) {
    level = "red";
    name = "하락 추세";
    verdict = "새로 사지 않는다. 출구만 본다";
  } else if (rebound) {
    level = "yellow";
    name = "반등 시도";
    verdict = "소량만 — 확인되면 추종";
  } else {
    level = "yellow";
    name = "횡보";
    verdict = "관망 — 감시만 걸어 둔다";
  }
  return { level, name, verdict, reasons: r, score };
}

/* ------------------------------------------------------------------ */
/* 폴링 하나 — 칸마다 제 주기로 다시 묻는다. 실패하면 지난 값을 둔다        */
/* ------------------------------------------------------------------ */
function usePoll<T>(fn: () => Promise<T>, ms: number): { data: T | null; error: string | null; at: number } {
  const [st, setSt] = useState<{ data: T | null; error: string | null; at: number }>({ data: null, error: null, at: 0 });
  /*
   * **숨은 탭에서는 안 묻는다** (2026-09-22 — 벤티지: "오늘 이렇게 계속 끊기는데 … 탭 많이
   * 열려있음 이렇게 될수있는거면 활성화된 탭에서만 하면 되잖아"). 맞는 지적이다.
   *
   * 이 앱의 탭은 **언마운트하지 않고 `display:none` 으로 숨긴다**(App.tsx:577 — 스크롤·필터·입력을
   * 살려 두려고). 그래서 숨은 화면의 `setInterval` 이 그대로 돈다 — 탭을 다섯 개 열어 두면
   * 이 판의 조회 다섯 벌이 계속 나간다. 공용 훅(useAutoRefresh·useLive·useSection·useRealtime)은
   * 진작 `useTabActive` 로 멈추는데, 날 setInterval 로 도는 자리들이 그 관문을 안 거쳤다.
   *
   * ⚠️ `document.visibilityState` 로는 못 잡는다 — 브라우저 창이 앞에 있으면 숨은 인앱 탭도
   * 계속 "visible" 이다 (SuperDashboardPage.tsx:767 에 같은 함정이 적혀 있다).
   *
   * 탭으로 돌아오면 effect 가 다시 걸리면서 **곧바로 한 번 묻는다** — 묵은 값을 보여 주지 않는다.
   */
  const tabActive = useTabActive();
  useEffect(() => {
    if (!tabActive) return;
    let alive = true;
    const pull = async () => {
      try {
        const d = await fn();
        if (alive) setSt({ data: d, error: null, at: Date.now() });
      } catch (e) {
        if (alive) setSt((p) => ({ ...p, error: e instanceof Error ? e.message : "실패" }));
      }
    };
    void pull();
    const t = setInterval(() => void pull(), ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabActive]);
  return st;
}

/* ------------------------------------------------------------------ */
/* 시장 이슈 — 키워드 버블                                               */
/* ------------------------------------------------------------------ */
interface Bubble {
  term: string;
  r: number;
  x: number;
  y: number;
  where: "both" | "channel" | "news";
  fresh: boolean;
  n: number;
  codes: string[];
}

/**
 * 원 채우기 — 큰 것부터 가운데에, 다음 것은 **이미 놓인 원 둘레를 돌며** 겹치지 않는 자리 중
 * 가운데에 제일 가까운 곳에. d3 없이 이 정도면 열댓 개는 보기 좋게 모인다.
 */
function packBubbles(items: TopicPulse["items"], w: number, h: number): Bubble[] {
  const top = items.slice(0, 14);
  if (top.length === 0) return [];
  const max = Math.max(...top.map((i) => i.score), 1);
  const rMin = Math.min(w, h) * 0.085;
  const rMax = Math.min(w, h) * 0.2;
  const pad = 3;
  const placed: Bubble[] = [];
  const cx = w / 2;
  const cy = h / 2;
  for (const it of top) {
    const r = rMin + (rMax - rMin) * Math.sqrt(it.score / max);
    const b: Bubble = { term: it.term, r, x: cx, y: cy, where: it.where, fresh: it.fresh, n: it.buzzCount + it.newsCount, codes: it.codes };
    if (placed.length === 0) {
      placed.push(b);
      continue;
    }
    let best: { x: number; y: number; d: number } | null = null;
    for (const p of placed) {
      const dist = p.r + r + pad;
      for (let k = 0; k < 36; k++) {
        const a = (k / 36) * Math.PI * 2;
        const x = p.x + Math.cos(a) * dist;
        const y = p.y + Math.sin(a) * dist;
        if (x - r < 0 || x + r > w || y - r < 0 || y + r > h) continue;
        const hit = placed.some((q) => Math.hypot(q.x - x, q.y - y) < q.r + r + pad - 0.5);
        if (hit) continue;
        const d = Math.hypot(x - cx, y - cy);
        if (!best || d < best.d) best = { x, y, d };
      }
    }
    if (!best) continue; // 자리가 없으면 이 낱말은 뺀다 — 열네 개가 다 들어갈 필요는 없다
    b.x = best.x;
    b.y = best.y;
    placed.push(b);
  }
  return placed;
}

function IssueBubbles({ pulse, onPick }: { pulse: TopicPulse | null; onPick: (item: PulseItem) => void }) {
  const W = 480;
  const H = 300;
  const bubbles = useMemo(() => (pulse ? packBubbles(pulse.items, W, H) : []), [pulse]);
  if (!pulse) return <div className="bd-empty">화제를 모으는 중…</div>;
  if (bubbles.length === 0) return <div className="bd-empty">{pulse.headline || "아직 도드라진 낱말이 없습니다"}</div>;
  return (
    <svg className="bd-bubbles" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="시장 이슈 키워드">
      {bubbles.map((b) => {
        const fs = Math.max(10, Math.min(20, b.r * 0.42 - (b.term.length > 4 ? (b.term.length - 4) * 1.2 : 0)));
        /*
         * **누르면 그 자리에서 근거를 띄운다** (2026-12-17 — 벤티지: "시장 이슈에서 클릭하면 이상한대로
         * 넘어가고 미니 팝업으로 관련내용 뜨게 해야지"). 예전엔 종목이 걸려 있으면 **첫 종목 화면**으로,
         * 없으면 뉴스 메뉴로 갔다 — 「부사장」을 누르면 아무 종목이나 열렸다.
         */
        const go = () => {
          const it = pulse.items.find((x) => x.term === b.term);
          if (it) onPick(it);
        };
        return (
          <g key={b.term} className={`bd-bub ${b.where}${b.fresh ? " fresh" : ""}`} transform={`translate(${b.x.toFixed(1)} ${b.y.toFixed(1)})`} onClick={go} style={{ cursor: "pointer" }}>
            <title>
              {b.term} · {b.where === "both" ? "뉴스·텔레그램 둘 다" : b.where === "channel" ? "텔레그램" : "뉴스"} {b.n}건{b.fresh ? " · 처음 보는 말" : ""} · 눌러서 근거 보기
            </title>
            <circle r={b.r} />
            <text y={fs * 0.35} textAnchor="middle" fontSize={fs} fontWeight={700}>
              {b.term}
            </text>
            {b.r >= 26 && (
              <text y={fs * 0.35 + fs * 0.9} textAnchor="middle" fontSize={Math.max(8, fs * 0.55)} className="bd-bub-n">
                {b.n}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* 미니 팝업 — 메뉴로 넘어가지 않고 그 자리에서 (2026-12-17)              */
/* ------------------------------------------------------------------ */
function MiniPop({ title, sub, more, moreLabel, onClose, children }: { title: ReactNode; sub?: ReactNode; more?: string; moreLabel?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  /* 포털로 — 조상의 container-type 이 position:fixed 를 가두면 잘린다 (fixed-trapped-by-container-type) */
  return createPortal(
    <div className="bdp-back" onClick={onClose}>
      <div className="bdp" role="dialog" onClick={(e) => e.stopPropagation()}>
        <header className="bdp-h">
          <div className="bdp-t">
            <b>{title}</b>
            {sub && <small>{sub}</small>}
          </div>
          <button type="button" className="bdp-x" onClick={onClose} aria-label="닫기">
            ×
          </button>
        </header>
        <div className="bdp-b">{children}</div>
        {more && (
          <a className="bdp-more" href={more} onClick={onClose}>
            {moreLabel ?? "자세히"} ›
          </a>
        )}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* 칸 틀                                                                */
/* ------------------------------------------------------------------ */
function Panel({ title, sub, more, moreLabel = "더 보기", cls, children }: { title: string; sub?: string; more?: string; moreLabel?: string; cls?: string; children: ReactNode }) {
  return (
    <section className={`bd-panel ${cls ?? ""}`}>
      <header className="bd-panel-h">
        <b>{title}</b>
        {sub && <small>{sub}</small>}
        {more && (
          <a href={more} className="bd-more">
            {moreLabel} ›
          </a>
        )}
      </header>
      <div className="bd-panel-b">{children}</div>
    </section>
  );
}

const hm = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

type VolRow = { code: string; name: string; price: number; changeRate: number; tv: number };
type WatchRow = { code: string; name: string; price: number; changeRate: number };
type SbLabel = Awaited<ReturnType<typeof api.signboardTop>>["labels"][number];
type LeadSector = LeaderScan["sectors"][number];

/** 팝업 하나 — 한 번에 하나만 뜬다 */
type Pop =
  | { kind: "term"; item: PulseItem }
  | { kind: "sector"; label: SbLabel }
  | { kind: "lead"; sector: LeadSector }
  | { kind: "money" };

const MONEY_KIND: Record<MoneyNow["verdict"]["kind"], { label: string; cls: string; icon: string }> = {
  in: { label: "돈이 들어오는 장", cls: "in", icon: "🟢" },
  out: { label: "돈이 빠지는 장", cls: "out", icon: "🔴" },
  rotate: { label: "회전만 도는 장", cls: "rotate", icon: "🟡" },
  unknown: { label: "판정 보류", cls: "", icon: "⚪" },
};

const tvText = (eokV: number): string => (eokV >= 10_000 ? `${(eokV / 10_000).toFixed(2)}조` : `${Math.round(eokV).toLocaleString()}억`);

/**
 * 전광판 (2026-12-17 다시 — 벤티지: "전광판 메뉴 기능 좀 손봐봐 … 우리 기능도 많아졌고 하니깐
 * 전면적으로 재구성해봐" → 선택지 「지금 시장 한 장」).
 *
 *   ┌ 지수 띠 (국면·코스피·코스닥·수급·선물·VIX·환율) ─────────────────────┐
 *   │ 💧 돈의 흐름 판정 한 줄 (돈의 흐름 「지금」과 같은 판정)                │
 *   ├ 시장 이슈 버블 ──────┬ 섹터 전광판 상위 ─────┬ 거래대금 상위 ─────────┤
 *   │ 화제 뉴스            │ 오늘의 주도주         │ 관심종목                 │
 *   └──────────────────────┴───────────────────────┴──────────────────────────┘
 *
 * 9/22 뒤에 생긴 것(돈의 흐름 「지금」·섹터 전광판·화제 솎기)을 **요약으로만** 끌어온다 — 계산은
 * 각자의 서버 캐시 그대로라 키움 조회가 늘지 않는다. 칸을 누르면 **메뉴로 넘어가지 않고 미니 팝업**,
 * 메뉴로 가는 건 팝업 아래 「자세히 ›」와 칸 제목 옆 「더 보기 ›」 둘뿐이다.
 */
export function MarketBoardPage({ onSelectStock }: { onSelectStock: (code: string, name: string) => void }) {
  const indices = useSection<IndexCard[]>("indices", 5_000);
  const flow = useSection<MarketFlow>("flow", 20_000);
  const global = useSection<GlobalQuote[]>("global", 15_000);
  const usMajor = useSection<UsMajorResult>("usMajor", 15_000);
  const topTraders = useSection<TopTraderRow[]>("topTraders", 120_000);
  const { lens } = useMarketLens();
  const [sig, setSig] = useState<MarketSignal | null>(null);
  const [indexDetail, setIndexDetail] = useState<string | null>(null);
  const [chart, setChart] = useState<ChartTarget | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const closePop = useCallback(() => setPop(null), []);
  const pick = (code: string, name: string) => {
    setPop(null);
    onSelectStock(code, name);
  };

  /* 칸마다 제 주기 — 전부 서버 캐시가 있는 자리 */
  const pulse = usePoll<TopicPulse>(() => api.topicPulse("now"), 60_000);
  const money = usePoll<MoneyNow>(() => api.moneyNow(false), 60_000);
  const sbTop = usePoll(() => api.signboardTop(), 60_000);
  const leaders = usePoll<LeaderScan>(() => api.leaderScan(false), 300_000);
  const volume = usePoll<VolRow[]>(async () => {
    const raw = (await api.volumeRanking("000", "3")) as { tdy_trde_qty_upper?: Record<string, unknown>[] };
    return (raw.tdy_trde_qty_upper ?? []).slice(0, 12).map((r) => ({
      code: normalizeStockCode(String(r.stk_cd ?? "")),
      name: String(r.stk_nm ?? ""),
      price: Math.abs(Number(r.cur_prc)) || 0,
      changeRate: Number(r.flu_rt) || 0,
      /* trde_amt 는 백만원 → 억원 */
      tv: Math.round((Number(r.trde_amt) || 0) / 100),
    }));
  }, 60_000);
  const watch = usePoll<{ items: WatchItem[]; quotes: Record<string, { price: number; changeRate: number }> }>(async () => {
    const [w, q] = await Promise.all([api.watchlist(), api.watchQuotes()]);
    return { items: w.items.filter((i) => !i.divider), quotes: q.quotes };
  }, 30_000);
  /* 화제 뉴스 — 「지금의 화제」가 고른 것. 없으면 네이버 주요 뉴스로 메운다 */
  const news = usePoll<{ triage: TriagePick[] | null; main: NaverNewsItem[] }>(async () => {
    const t = await api.newsTriage().catch(() => null);
    const picks = t?.triage?.고른것 ?? [];
    if (picks.length > 0) return { triage: picks, main: [] };
    const r = await api.newsNaver("main", 1);
    return { triage: null, main: r.items.slice(0, 8) };
  }, 180_000);

  /* 숨은 탭에서는 안 묻는다 — 위 `usePoll` 주석 참고 (2026-09-22) */
  const tabActive = useTabActive();
  useEffect(() => {
    if (!tabActive) return;
    const pullSig = () => void api.marketSignal().then(setSig).catch(() => undefined);
    pullSig();
    const ts = setInterval(pullSig, 60_000);
    return () => clearInterval(ts);
  }, [tabActive]);

  const kospi = indices.data?.find((c) => c.code === "001");
  const kosdaq = indices.data?.find((c) => c.code === "101");
  const fut = indices.data?.find((c) => c.code === "F");
  const { futFlow } = useFutFlow();
  const [futDetail, setFutDetail] = useState<FuturesDetailTarget | null>(null);
  const g = (key: string) => global.data?.find((q) => q.key === key) ?? null;
  const um = (key: string) => usMajor.data?.rows.find((q) => q.key === key) ?? null;
  const vixQ = g("vix") ?? um("vix");
  const night = usMajor.data?.nightFutures ?? g("krNightFut");
  const es = g("esF");
  const usdkrw = g("usdkrw");
  const above20Series = lens?.thermo.series.above20 ?? [];
  const above20 = above20Series.length ? above20Series[above20Series.length - 1] : null;
  const above20Trend = above20Series.length > 5 ? above20Series[above20Series.length - 1] - above20Series[above20Series.length - 6] : null;
  const riseNow = lens?.thermo.riseNow ?? (kospi && kospi.rising + kospi.falling > 0 ? (kospi.rising / (kospi.rising + kospi.falling)) * 100 : null);
  const flowK = flow.data?.kospi ?? null;

  const regime = useMemo(
    () =>
      judge({
        sig,
        kospi,
        above20,
        above20Trend,
        riseNow,
        flow: flow.data,
        usLevel: usMajor.data?.boardSignal.level ?? null,
        vix: vixQ?.price ?? null,
        nightFut: night?.changeRate ?? null,
      }),
    [sig, kospi, above20, above20Trend, riseNow, flow.data, usMajor.data, vixQ, night],
  );

  const isNight = (() => {
    const h = new Date(Date.now() + 9 * 3600_000).getUTCHours();
    return h >= 16 || h < 8;
  })();

  /* ── 지수 띠 ── */
  /*
   * **지수 칸 밑에 그 시장의 수급** (2026-12-17 — 벤티지: "코스피 코스닥 밑에 수급 현황 보여주고 선물지수 정보도
   * 보여줘"). 시황 대시보드 지수 칸(DomesticIndexGrid)과 같은 재료 — 주식은 flow 섹션(ka10051, 억원),
   * 선물은 네이버 선물 수급(useFutFlow, 억원). 따로 있던 「오늘 수급」 칸은 여기로 녹였다.
   */
  const flowLines = (f: { foreign: number; institution: number; individual: number } | null | undefined) =>
    f ? (
      <span className="bd-cell-flow">
        {([["외", f.foreign], ["기", f.institution], ["개", f.individual]] as const).map(([l, v]) => (
          <i key={l}>
            {l} <b className={signClass(v)}>{eok(v)}</b>
          </i>
        ))}
      </span>
    ) : null;
  const idxCell = (c: IndexCard | undefined, label: string, code: string, f?: { foreign: number; institution: number; individual: number } | null) => (
    <button key={code} type="button" className={`bd-cell idx ${signClass(c?.changeRate ?? 0)}`} onClick={() => setIndexDetail(code)}>
      <span className="bd-cell-l">{label}</span>
      <b className="bd-cell-v">{c ? fmt(c.price) : "…"}</b>
      <span className="bd-cell-s">
        {c ? pct(c.changeRate) : ""}
        {c && (
          <i>
            ▲{c.rising} ▼{c.falling}
          </i>
        )}
      </span>
      {c && c.sparkline.length > 2 && (
        <span className="bd-cell-spark">
          <Sparkline values={c.sparkline} up={c.changeRate >= 0} />
        </span>
      )}
      {flowLines(f)}
    </button>
  );
  const cell = (key: string, label: string, value: string, sub?: string, cls?: string, onClick?: () => void) => (
    <button key={key} type="button" className={`bd-cell ${cls ?? ""}${onClick ? " click" : ""}`} onClick={onClick} disabled={!onClick}>
      <span className="bd-cell-l">{label}</span>
      <b className="bd-cell-v">{value}</b>
      {sub && <span className="bd-cell-s">{sub}</span>}
    </button>
  );

  /* ── 섹터 전광판: 오른 레이블 다섯 + 내린 레이블 둘 ── */
  const sbRows = useMemo(() => {
    const ls = (sbTop.data?.labels ?? []).filter((l) => l.avg !== null && l.n > 0);
    const sorted = [...ls].sort((a, b) => (b.avg ?? 0) - (a.avg ?? 0));
    const top = sorted.slice(0, 5);
    const bottom = sorted.slice(5).reverse().slice(0, 2).filter((l) => (l.avg ?? 0) < 0);
    const max = Math.max(0.5, ...ls.map((l) => Math.abs(l.avg ?? 0)));
    return { top, bottom, max, total: ls.length };
  }, [sbTop.data]);

  const leadSectors = (leaders.data?.sectors ?? []).slice(0, 5);

  /* ── 관심종목: 오른 것·내린 것 ── */
  const watchRows = useMemo(() => {
    if (!watch.data) return null;
    const quotes = watch.data.quotes;
    const rows: WatchRow[] = [];
    const seen = new Set<string>();
    for (const i of watch.data.items) {
      const q = quotes[i.code];
      if (q && !seen.has(i.code)) {
        seen.add(i.code);
        rows.push({ code: i.code, name: i.name, price: q.price, changeRate: q.changeRate });
      }
    }
    const up = rows.filter((r) => r.changeRate > 0).sort((a, b) => b.changeRate - a.changeRate);
    const down = rows.filter((r) => r.changeRate < 0).sort((a, b) => a.changeRate - b.changeRate);
    const flat = rows.length - up.length - down.length;
    const avg = rows.length ? rows.reduce((a, r) => a + r.changeRate, 0) / rows.length : 0;
    return { total: rows.length, up, down, flat, avg };
  }, [watch.data]);

  const tvMax = Math.max(1, ...(volume.data ?? []).map((v) => v.tv));
  const m = money.data;
  const mk = m ? MONEY_KIND[m.verdict.kind] : null;

  return (
    <div className="page board bd2 bd3">
      {/* ① 지수 띠 — 국면 점 · 코스피 · 코스닥 · 오늘 수급 · 선물 · VIX · 환율 */}
      <div className="bd-strip">
        <div className={`bd-cell regime ${regime.level}`} title={regime.reasons.map((r) => r.text).join(" · ")}>
          <span className="bd-regime-dot" />
          <span className="bd-cell-l">국면</span>
          <b className="bd-cell-v">{regime.name}</b>
          <span className="bd-cell-s">{regime.verdict}</span>
        </div>
        {idxCell(kospi, "코스피", "001", flow.data?.kospi)}
        {idxCell(kosdaq, "코스닥", "101", flow.data?.kosdaq)}
        {/* 코스피200 선물 — 지수 섹션의 「F」 칸. 밤엔 야간선물을 같이 */}
        <button
          type="button"
          className={`bd-cell idx ${signClass(fut?.changeRate ?? 0)}`}
          onClick={() =>
            fut?.futures &&
            setFutDetail({ code: fut.futures.code, name: fut.futures.name, price: fut.price, changeRate: fut.changeRate, basis: fut.futures.basis, openInterest: fut.futures.openInterest })
          }
          disabled={!fut?.futures}
        >
          <span className="bd-cell-l">코스피200 선물</span>
          <b className="bd-cell-v">{fut ? fmt(fut.price) : "…"}</b>
          <span className="bd-cell-s">
            {fut ? pct(fut.changeRate) : ""}
            {isNight && night && <i>야간 {pct(night.changeRate)}</i>}
          </span>
          {flowLines(futFlow)}
        </button>
        {cell(
          "es",
          "S&P500 선물",
          es ? pct(es.changeRate) : "…",
          es ? "미국 CME 지수선물" : undefined,
          signClass(es?.changeRate ?? 0),
          es ? () => setChart({ kind: "yahoo", symbol: es.symbol, label: "S&P500 선물", digits: 2, hintRate: es.changeRate ?? undefined }) : undefined,
        )}
        {/* VIX·환율도 오르면 빨강·내리면 파랑 (2026-12-17 — 벤티지: "떨어졌는데 왜 빨간색이야") */}
        {cell(
          "vix",
          "VIX",
          vixQ ? fmt(vixQ.price ?? null, 1) : "…",
          vixQ ? `${pct(vixQ.changeRate)} · ${(vixQ.price ?? 0) >= 30 ? "공포" : (vixQ.price ?? 0) >= 20 ? "불안" : "안정"}` : undefined,
          signClass(vixQ?.changeRate ?? 0),
          vixQ ? () => setChart({ kind: "yahoo", symbol: "^VIX", label: "VIX", digits: 2 }) : undefined,
        )}
        {cell(
          "fx",
          "달러/원",
          usdkrw ? fmt(usdkrw.price, 1) : "…",
          usdkrw ? `${pct(usdkrw.changeRate)} · ${(usdkrw.changeRate ?? 0) < 0 ? "원화 강세" : (usdkrw.changeRate ?? 0) > 0 ? "원화 약세" : "보합"}` : undefined,
          signClass(usdkrw?.changeRate ?? 0),
          usdkrw ? () => setChart({ kind: "yahoo", symbol: usdkrw.symbol, label: "달러/원", digits: 1, hintRate: usdkrw.changeRate ?? undefined }) : undefined,
        )}
      </div>

      {/* ② 돈의 흐름 판정 한 줄 — 「돈의 흐름 › 지금」과 같은 판정. 누르면 근거 팝업 */}
      <button type="button" className={`bd-money ${mk?.cls ?? ""}`} onClick={() => m && setPop({ kind: "money" })} disabled={!m}>
        <span className="bd-money-k">
          {mk ? `${mk.icon} ${mk.label}` : "💧 돈의 흐름"}
          {m && <small>{m.slot.label}</small>}
        </span>
        <span className="bd-money-line">{m ? m.verdict.line : (money.error ?? "돈의 흐름을 재는 중…")}</span>
        {m && (
          <span className="bd-money-parts">
            {m.verdict.parts
              .filter((p) => p.sign !== null)
              .map((p) => (
                <i key={p.key} className={p.sign === 1 ? "up" : p.sign === -1 ? "down" : "flat"}>
                  {p.label}
                </i>
              ))}
          </span>
        )}
      </button>

      {/* ③ 세 열 */}
      <div className="bd-cols">
        <div className="bd-col">
          <Panel title="시장 이슈" sub={pulse.data ? `${pulse.data.hours}시간 · 뉴스 ${pulse.data.health.newsArticles}건${pulse.data.health.channelReady ? " · 텔레그램" : ""}` : undefined} more="#/topic" cls="issue">
            {pulse.data?.headline && <div className={`bd-headline${pulse.data.hot ? " hot" : ""}`}>{pulse.data.headline}</div>}
            <IssueBubbles pulse={pulse.data} onPick={(item) => setPop({ kind: "term", item })} />
            <div className="bd-legend">
              <span className="both">뉴스·텔레그램 둘 다</span>
              <span className="channel">텔레그램</span>
              <span className="news">뉴스</span>
              <span className="fresh">처음 보는 말</span>
            </div>
          </Panel>

          <Panel title="화제 뉴스" sub={news.data?.triage ? "지금의 화제가 고른 것" : news.data ? "주요 뉴스" : undefined} more="#/topic" cls="news">
            {!news.data && <div className="bd-empty">{news.error ?? "뉴스를 받는 중…"}</div>}
            {news.data?.triage && (
              <ul className="bd-tri">
                {news.data.triage.slice(0, 7).map((p) => (
                  <li key={p.번호}>
                    <a href={p.링크} target="_blank" rel="noreferrer" className="bd-tri-t">
                      {p.제목}
                    </a>
                    <div className="bd-tri-m">
                      {p.시각 && <span>{hm(p.시각)}</span>}
                      {p.출처 && <span>{p.출처}</span>}
                      {p.확인필요 && <span className="bd-tri-unc">미확인</span>}
                      {(p.종목 ?? []).slice(0, 3).map((c) => (
                        <button key={c} type="button" className="bd-chip tiny" onClick={() => onSelectStock(c, c)}>
                          {c}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {news.data && !news.data.triage && (
              <ul className="bd-tri">
                {news.data.main.map((n) => (
                  <li key={n.link}>
                    <a href={n.link} target="_blank" rel="noreferrer" className="bd-tri-t">
                      {n.title}
                    </a>
                    <div className="bd-tri-m">
                      <span>{hm(n.at)}</span>
                      <span>{n.press}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {/* 시황 대시보드에서 녹여 온 칸들 (2026-12-17 — 벤티지: "시황의 이것들도 전광판에 녹이자") — 같은 부품·같은 조회 */}
          <Panel title="개미 토론" sub="네이버 종목토론 순위" more="#/overview" cls="ant">
            <DiscussionRankPanel onSelectStock={onSelectStock} />
          </Panel>
          <Panel title="시장 체온계" more="#/overview" cls="thermo">
            <ThermoPanel lens={lens} />
          </Panel>
        </div>

        <div className="bd-col">
          <Panel title="섹터 전광판" sub={sbTop.data ? `레이블 ${sbRows.total}개 · 평균 등락` : undefined} more="#/signboard" cls="sb">
            {!sbTop.data && <div className="bd-empty">{sbTop.error ?? "섹터를 재는 중…"}</div>}
            {sbTop.data && sbRows.total === 0 && <div className="bd-empty">섹터 전광판에 레이블이 없습니다</div>}
            {[...sbRows.top, ...(sbRows.bottom.length ? [null] : []), ...sbRows.bottom].map((l, i) =>
              l === null ? (
                <div key="sep" className="bd-sb-sep">
                  내린 쪽
                </div>
              ) : (
                <button key={l.id + i} type="button" className="bd-sb" onClick={() => setPop({ kind: "sector", label: l })}>
                  <span className="bd-sb-name">{l.label}</span>
                  <span className={`bd-sb-rate ${signClass(l.avg ?? 0)}`}>{pct(l.avg, 2)}</span>
                  <small>
                    ▲{l.up} ▼{l.dn}
                  </small>
                  <i className={`bd-sb-bar ${signClass(l.avg ?? 0)}`} style={{ width: `${(Math.abs(l.avg ?? 0) / sbRows.max) * 100}%` }} />
                </button>
              ),
            )}
          </Panel>

          <Panel title="오늘의 주도주" sub={leaders.data ? (leaders.data.intraday ? "장중 중간 모습" : leaders.data.date) : undefined} more="#/leaders" cls="leaders">
            {!leaders.data && !leaders.error && <div className="bd-empty">주도주를 훑는 중…</div>}
            {leaders.error && !leaders.data && <div className="bd-empty">{leaders.error}</div>}
            {leaders.data && leadSectors.length === 0 && <div className="bd-empty">{leaders.data.note}</div>}
            {leadSectors.map((s) => (
              <div key={s.name} className="bd-lead">
                <button type="button" className="bd-lead-h" onClick={() => setPop({ kind: "lead", sector: s })}>
                  <b>{s.name}</b>
                  <span className={signClass(s.weightedRate)}>{pct(s.weightedRate, 1)}</span>
                  <small>
                    {s.rising}/{s.members} 상승{s.streak && s.streak > 1 ? ` · ${s.streak}일째` : ""}
                  </small>
                  <i className="bd-lead-bar">
                    <i style={{ width: `${Math.max(4, Math.min(100, s.breadth))}%` }} />
                  </i>
                </button>
                <div className="bd-lead-stocks">
                  {s.leaders.slice(0, 3).map((l) => (
                    <button key={l.code} type="button" className={`bd-chip ${signClass(l.changeRate)}`} onClick={() => onSelectStock(l.code, l.name)} title={l.tags.join(" · ")}>
                      {l.name} <b>{pct(l.changeRate, 1)}</b>
                      {l.mark?.super && <em title="슈퍼신호등">★</em>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </Panel>
          <Panel title="주도주·급소" sub="상한가 · 거래 급증 · 1년 최대 거래 · 프로그램" more="#/overview" cls="pulse">
            <PulsePanel onSelectStock={onSelectStock} />
          </Panel>
          <Panel title="테마 흐름" sub="주도 · 부상 · 휴식" more="#/overview" cls="rot">
            <RotationStrip lens={lens} onSelectStock={onSelectStock} />
          </Panel>
        </div>

        <div className="bd-col">
          <Panel title="거래대금 상위" sub={volume.data ? "통합 · 억원" : undefined} more="#/volume" cls="volume">
            {!volume.data && <div className="bd-empty">{volume.error ?? "순위를 받는 중…"}</div>}
            {volume.data && (
              <ol className="bd-rank">
                {volume.data.slice(0, 10).map((v, i) => (
                  <li key={v.code}>
                    <button type="button" onClick={() => onSelectStock(v.code, v.name)}>
                      <i className="bd-rank-bar" style={{ width: `${(v.tv / tvMax) * 100}%` }} />
                      <span className="bd-rank-n">{i + 1}</span>
                      <span className="bd-rank-name">{v.name}</span>
                      <span className={`bd-rank-rate ${signClass(v.changeRate)}`}>{pct(v.changeRate)}</span>
                      <span className="bd-rank-tv">{tvText(v.tv)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          <Panel
            title="관심종목"
            sub={watchRows ? `${watchRows.total}종목 · 평균 ${pct(watchRows.avg)} · ▲${watchRows.up.length} ▼${watchRows.down.length}${watchRows.flat ? ` ·${watchRows.flat}` : ""}` : undefined}
            more="#/watchAi"
            cls="watch"
          >
            {!watchRows && <div className="bd-empty">{watch.error ? "시세를 다시 받는 중…" : "관심종목 시세를 받는 중…"}</div>}
            {watchRows && watchRows.total === 0 && <div className="bd-empty">관심종목이 비어 있습니다</div>}
            {watchRows && watchRows.total > 0 && (
              <div className="bd-watch">
                <div className="bd-watch-col up">
                  <small>오른 것</small>
                  {watchRows.up.slice(0, 6).map((r) => (
                    <button key={r.code} type="button" onClick={() => onSelectStock(r.code, r.name)}>
                      <span>{r.name}</span>
                      <b className="positive">{pct(r.changeRate)}</b>
                    </button>
                  ))}
                  {watchRows.up.length === 0 && <span className="bd-dim">없음</span>}
                </div>
                <div className="bd-watch-col down">
                  <small>내린 것</small>
                  {watchRows.down.slice(0, 6).map((r) => (
                    <button key={r.code} type="button" onClick={() => onSelectStock(r.code, r.name)}>
                      <span>{r.name}</span>
                      <b className="negative">{pct(r.changeRate)}</b>
                    </button>
                  ))}
                  {watchRows.down.length === 0 && <span className="bd-dim">없음</span>}
                </div>
              </div>
            )}
          </Panel>
          <Panel title="실시간 조회순위" sub="키움 고객 조회 1분 기준" more="#/overview" cls="inquiry">
            <InquiryRankPanel onSelectStock={onSelectStock} />
          </Panel>
          <Panel title="돈의 방향 (한미 ETF)" more="#/overview" cls="mflow">
            <MoneyFlowPanel onSelectStock={onSelectStock} />
          </Panel>
          <Panel title="수익률 상위 고객 · 네이버페이" sub="키움 상위 계좌 순매수 · 억원" more="#/overview" cls="top">
            {!topTraders.data && <div className="bd-empty">{topTraders.error ?? "불러오는 중…"}</div>}
            {topTraders.data && (
              <ol className="bd-rank bd-top">
                {topTraders.data.slice(0, 10).map((r, i) => (
                  <li key={r.code}>
                    <button type="button" onClick={() => onSelectStock(normalizeStockCode(r.code), r.name)} title={`상위 계좌 ${r.accounts}곳 · 평균단가 ${r.avgBuyPrice.toLocaleString()} · 수익률 ${r.profitRate.toFixed(0)}%`}>
                      <span className="bd-rank-n">{i + 1}</span>
                      <span className="bd-rank-name">{r.name}</span>
                      <span className={`bd-rank-rate ${signClass(r.changeRate)}`}>{pct(r.changeRate)}</span>
                      <span className={`bd-rank-tv ${signClass(r.netAmount)}`}>{Math.round(r.netAmount).toLocaleString()}억</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
            <NpayRankPanel onSelectStock={onSelectStock} />
          </Panel>
        </div>
      </div>

      {/* ── 미니 팝업 ── */}
      {pop?.kind === "term" && (
        <MiniPop title={pop.item.term} sub="시장 이슈" more="#/topic" moreLabel="지금의 화제" onClose={closePop}>
          <TermEvidence item={pop.item} names={pulse.data?.names} onSelectStock={pick} />
        </MiniPop>
      )}
      {pop?.kind === "sector" && (
        <MiniPop
          title={pop.label.label}
          sub={
            <>
              <span className={signClass(pop.label.avg ?? 0)}>{pct(pop.label.avg)}</span> · ▲{pop.label.up} ▼{pop.label.dn} · {pop.label.pageName}
            </>
          }
          more="#/signboard"
          moreLabel="섹터 전광판"
          onClose={closePop}
        >
          {!pop.label.stocks ? (
            <div className="bd-empty">종목 목록은 서버 새 버전부터 나옵니다</div>
          ) : (
            <ol className="bdp-list">
              {[...pop.label.stocks]
                .sort((a, b) => (b.rate ?? -999) - (a.rate ?? -999))
                .map((s) => (
                  <li key={s.code}>
                    <button type="button" onClick={() => pick(s.code, s.name)}>
                      <span>{s.name}</span>
                      <b className={signClass(s.rate ?? 0)}>{pct(s.rate)}</b>
                    </button>
                  </li>
                ))}
            </ol>
          )}
        </MiniPop>
      )}
      {pop?.kind === "lead" && (
        <MiniPop
          title={pop.sector.name}
          sub={
            <>
              <span className={signClass(pop.sector.weightedRate)}>{pct(pop.sector.weightedRate, 1)}</span> · {pop.sector.rising}/{pop.sector.members} 상승
              {pop.sector.streak && pop.sector.streak > 1 ? ` · ${pop.sector.streak}일째` : ""}
            </>
          }
          more="#/leaders"
          moreLabel="주도주"
          onClose={closePop}
        >
          <ol className="bdp-list">
            {pop.sector.leaders.map((l) => (
              <li key={l.code}>
                <button type="button" onClick={() => pick(l.code, l.name)}>
                  <span>
                    {l.name}
                    {l.mark?.super && <em className="bdp-star">★</em>}
                    {l.tags.length > 0 && <small>{l.tags.slice(0, 3).join(" · ")}</small>}
                  </span>
                  <b className={signClass(l.changeRate)}>{pct(l.changeRate, 1)}</b>
                  <i>{tvText(l.tradeValue)}</i>
                </button>
              </li>
            ))}
          </ol>
        </MiniPop>
      )}
      {pop?.kind === "money" && m && mk && (
        <MiniPop title={`${mk.icon} ${mk.label}`} sub={`${m.slot.label} · ${new Date(m.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}`} more="#/briefing" moreLabel="돈의 흐름" onClose={closePop}>
          <div className="bdp-line">{m.verdict.line}</div>
          <ul className="bdp-parts">
            {m.verdict.parts.map((p) => (
              <li key={p.key} className={p.sign === 1 ? "up" : p.sign === -1 ? "down" : p.sign === 0 ? "flat" : "na"}>
                <b>{p.label}</b>
                <span>{p.text}</span>
                {p.sign === null && <small>{p.note ?? "모름"}</small>}
              </li>
            ))}
          </ul>
          {flowK && (
            <div className="bdp-sec">
              <small>코스피 수급</small>
              <div>
                외인 <b className={signClass(flowK.foreign)}>{eok(flowK.foreign)}</b> · 기관 <b className={signClass(flowK.institution)}>{eok(flowK.institution)}</b> · 개인{" "}
                <b className={signClass(flowK.individual)}>{eok(flowK.individual)}</b>
              </div>
            </div>
          )}
          {m.where.lead.length + m.where.fresh.length > 0 && (
            <div className="bdp-sec">
              <small>돈이 가는 곳</small>
              {[...m.where.fresh, ...m.where.lead].slice(0, 4).map((t) => (
                <div key={t.key} className="bdp-theme">
                  <b className={signClass(t.changeRate)}>
                    {t.name} {pct(t.changeRate, 1)}
                  </b>
                  {t.stocks.slice(0, 3).map((s) => (
                    <button key={s.code} type="button" className="bd-chip tiny" onClick={() => pick(s.code, s.name)}>
                      {s.name}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          {m.buyers.length > 0 && (
            <div className="bdp-sec">
              <small>지금 사는 손</small>
              <div className="bdp-chips">
                {m.buyers.slice(0, 6).map((b) => (
                  <button key={b.code} type="button" className={`bd-chip ${signClass(b.rate ?? 0)}`} onClick={() => pick(b.code, b.name)}>
                    {b.name} <b>{pct(b.rate, 1)}</b>
                  </button>
                ))}
              </div>
            </div>
          )}
        </MiniPop>
      )}

      {indexDetail && <IndexDetailSheet code={indexDetail} onClose={() => setIndexDetail(null)} />}
      {chart && <YahooChartSheet target={chart} onClose={() => setChart(null)} />}
      {futDetail && <FuturesDetailSheet target={futDetail} onClose={() => setFutDetail(null)} />}
    </div>
  );
}
