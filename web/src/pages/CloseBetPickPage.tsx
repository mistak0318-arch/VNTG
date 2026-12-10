import { useEffect, useMemo, useState } from "react";
import { api, type CloseBetCase, type CloseBetPickResult, type CloseBetPickRow } from "../api";
import { MiniSpark } from "../components/MiniSpark";
import { setPref } from "../prefs";
import { CloseBetTestTab, type BetPick } from "../components/CloseBetTestTab";

/**
 * **종가 베팅** (2026-12-10 — 벤티지: "종가 베팅이라는 메뉴 안에 넣어줘. 내가 바로바로 검색해서 그날 장 마감하거나
 * 장중에 내가 이 종목 내일 오늘 종배도 괜찮겠는데 싶은 종목을 고를 수 있도록").
 *
 * 다섯 칸 — 체결강도·회전율·거래량 갱신·조회 상위 50, 신고가 20. 거르기는 시총·거래대금·거래량·등락률·보통주만.
 * 시스가 더한 것: 「겹친 종목」(두 칸 이상에 걸린 종목, 걸린 수 순) 칸과 줄마다 걸린 칸 꼬리표,
 * 전일 거래대금 대비(%) — 항해일지 종배가 쓰는 「거래대금이 평소보다 붙었나」를 눈으로 본다.
 * 재료·조회 수는 server/src/closeBetPick.ts 머리말.
 */

interface Filter {
  minCap: number;
  minTv: number;
  /** 만주 */
  minVolMan: number;
  minRate: number | null;
  commonOnly: boolean;
}
const FILTER_KEY = "vntg.cbp.filter";
const DEF: Filter = { minCap: 500, minTv: 0, minVolMan: 0, minRate: null, commonOnly: true };

function loadFilter(): Filter {
  try {
    const got = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null") as Partial<Filter> | null;
    return { ...DEF, ...(got ?? {}) };
  } catch {
    return DEF;
  }
}

type TabKey = "overlap" | CloseBetCase;
const TABS: { key: TabKey; label: string; tag: string; hint: string }[] = [
  { key: "overlap", label: "겹친 종목", tag: "", hint: "아래 일곱 칸 중 여러 칸에 걸린 종목 — 걸린 칸 수, 그다음 거래대금 순" },
  { key: "strength", label: "체결강도", tag: "강", hint: "체결강도 높은 순 50 — 오르는 종목 300개 안에서 잽니다(전종목 체결강도 순위 조회가 없습니다)" },
  { key: "turn", label: "회전율", tag: "회", hint: "거래량 ÷ 상장주식수 높은 순 50 — 전종목 스냅샷이라 장중엔 몇 분 늦을 수 있습니다" },
  { key: "volume", label: "거래량 갱신", tag: "량", hint: "오늘 거래량이 250일(1년) 최대를 넘은 종목 먼저, 그다음 60일 최대 — 거래대금 순 50" },
  { key: "inquiry", label: "조회 상위", tag: "조", hint: "키움 실시간 조회순위(1분마다 받는 표본, 최근 6시간)에 많이 오른 순 50" },
  { key: "newHigh", label: "신고가", tag: "신", hint: "250일 신고가 — 거래대금 순 20" },
  { key: "foreign", label: "외국인", tag: "외", hint: "외국인 오늘 순매수 금액 상위 50 (통합) — 장중엔 잠정치입니다" },
  { key: "inst", label: "기관", tag: "기", hint: "기관 오늘 순매수 금액 상위 50 (통합) — 장중엔 잠정치입니다" },
];
const CASES = TABS.filter((t) => t.key !== "overlap") as { key: CloseBetCase; label: string; tag: string; hint: string }[];

const TAB_KEY = "vntg.cbp.tab";
/* 종배 테스트에 담은 종목 — 기기 사이에 같이 보이게 setPref(서버) 로 */
const PICKS_KEY = "vntg.cbp.picks";
const SUB_KEY = "vntg.cbp.sub";

function loadPicks(): BetPick[] {
  try {
    const v = JSON.parse(localStorage.getItem(PICKS_KEY) ?? "[]") as BetPick[];
    return Array.isArray(v) ? v.filter((x) => x && typeof x.code === "string") : [];
  } catch {
    return [];
  }
}
/** 오늘(KST) YYYYMMDD — 담은 날 = 그날 종가에 산다 */
function kstYmd(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

function eok(v: number | null): string {
  if (v === null) return "-";
  if (v >= 10000) return `${(v / 10000).toFixed(v >= 100000 ? 0 : 1)}조`;
  return `${Math.round(v).toLocaleString("ko-KR")}억`;
}

export function CloseBetPickPage({ onSelectStock }: { onSelectStock?: (code: string, name: string) => void }) {
  const [filter, setFilter] = useState<Filter>(loadFilter);
  const [tab, setTab] = useState<TabKey>(() => {
    const t = localStorage.getItem(TAB_KEY) as TabKey | null;
    return t && TABS.some((x) => x.key === t) ? t : "overlap";
  });
  const [data, setData] = useState<CloseBetPickResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const [openF, setOpenF] = useState(false);
  /* 서브탭 — 후보 고르기 | 종배 테스트 (2026-12-11) */
  const [sub, setSub] = useState<"pick" | "test">(() => (localStorage.getItem(SUB_KEY) === "test" ? "test" : "pick"));
  const pickSub = (v: "pick" | "test") => {
    setSub(v);
    try {
      localStorage.setItem(SUB_KEY, v);
    } catch {
      /* 무시 */
    }
  };
  const [picks, setPicks] = useState<BetPick[]>(loadPicks);
  const savePicks = (next: BetPick[]) => {
    setPicks(next);
    setPref(PICKS_KEY, JSON.stringify(next));
  };
  const picked = useMemo(() => new Set(picks.map((x) => x.code)), [picks]);
  const togglePick = (code: string, name: string) => {
    if (picked.has(code)) savePicks(picks.filter((x) => x.code !== code));
    else savePicks([{ code, name, date: kstYmd() }, ...picks].slice(0, 40));
  };
  /* 겹친 종목 — 몇 칸 이상, 외국인·기관 둘 다만 */
  const [minHits, setMinHits] = useState(2);
  const [pairOnly, setPairOnly] = useState(false);

  const set = (patch: Partial<Filter>) => {
    const next = { ...filter, ...patch };
    setFilter(next);
    try {
      setPref(FILTER_KEY, JSON.stringify(next));
    } catch {
      /* 저장 못 해도 이번 화면에선 걸린다 */
    }
  };
  const pickTab = (k: TabKey) => {
    setTab(k);
    try {
      localStorage.setItem(TAB_KEY, k);
    } catch {
      /* 무시 */
    }
  };

  /* 조건이 바뀌면 0.4초 뒤에 묻는다 — 입력 칸을 칠 때마다 묻지 않게. 서버는 캐시 위에서 거르므로 조회는 안 는다 */
  useEffect(() => {
    /* 테스트 탭에선 후보를 안 받는다 — 키움 조회를 아낀다 */
    if (sub === "test") return;
    let dead = false;
    const t = setTimeout(() => {
      setLoading(true);
      api
        .closeBetPick({
          minCap: filter.minCap,
          minTv: filter.minTv,
          minVol: Math.round(filter.minVolMan * 10000),
          minRate: filter.minRate,
          commonOnly: filter.commonOnly,
        })
        .then((r) => {
          if (dead) return;
          setData(r);
          setErr(null);
        })
        .catch((e) => !dead && setErr(e instanceof Error ? e.message : "못 받았습니다"))
        .finally(() => !dead && setLoading(false));
    }, 400);
    return () => {
      dead = true;
      clearTimeout(t);
    };
  }, [filter, tick, sub]);

  /* 90초마다 새로 — 서버 캐시와 같은 박자 */
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 90_000);
    return () => clearInterval(id);
  }, []);

  const byCode = useMemo(() => new Map((data?.rows ?? []).map((r) => [r.code, r])), [data]);
  /** 종목 → 걸린 칸들 */
  const hitsOf = useMemo(() => {
    const m = new Map<string, CloseBetCase[]>();
    if (!data) return m;
    for (const c of CASES) for (const code of data.cases[c.key] ?? []) m.set(code, [...(m.get(code) ?? []), c.key]);
    return m;
  }, [data]);

  const list: CloseBetPickRow[] = useMemo(() => {
    if (!data) return [];
    if (tab === "overlap") {
      return [...hitsOf.entries()]
        .filter(([, h]) => h.length >= minHits && (!pairOnly || (h.includes("foreign") && h.includes("inst"))))
        .map(([code]) => byCode.get(code))
        .filter((r): r is CloseBetPickRow => !!r)
        .sort((a, b) => (hitsOf.get(b.code)?.length ?? 0) - (hitsOf.get(a.code)?.length ?? 0) || (b.tv ?? 0) - (a.tv ?? 0));
    }
    return (data.cases[tab] ?? []).map((c) => byCode.get(c)).filter((r): r is CloseBetPickRow => !!r);
  }, [data, tab, hitsOf, byCode, minHits, pairOnly]);

  /* 장중 선 — 서버가 체결로 쌓아 둔 것만(조회 0). 가격 칸 뒤에 옅게 깐다(시세분석 목록과 같은 모양) */
  const sparkCodes = list.map((r) => r.code).join(",");
  useEffect(() => {
    if (!sparkCodes) return;
    let dead = false;
    fetch(`/api/realtime/sparks?items=${encodeURIComponent(sparkCodes)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => !dead && j && setSparks((p) => ({ ...p, ...(j.lines ?? {}) })))
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [sparkCodes, tick]);

  const counts: Record<TabKey, number> = {
    overlap: [...hitsOf.values()].filter((h) => h.length >= 2).length,
    strength: data?.cases.strength.length ?? 0,
    turn: data?.cases.turn.length ?? 0,
    volume: data?.cases.volume.length ?? 0,
    inquiry: data?.cases.inquiry.length ?? 0,
    newHigh: data?.cases.newHigh.length ?? 0,
    foreign: data?.cases.foreign?.length ?? 0,
    inst: data?.cases.inst?.length ?? 0,
  };
  const cur = TABS.find((t) => t.key === tab)!;

  const metric = (r: CloseBetPickRow): string => {
    switch (tab) {
      case "strength":
        return r.strength !== null ? `체결강도 ${Math.round(r.strength)}%` : "";
      case "turn":
        return r.turn !== null ? `회전율 ${r.turn.toFixed(1)}%` : "";
      case "volume":
        return r.volRenew ? `${r.volRenew === 250 ? "1년" : `${r.volRenew}일`} 최대${r.volRenewX ? ` ×${r.volRenewX}` : ""}` : "";
      case "inquiry":
        return r.inqHits !== null ? `조회 ${r.inqHits}회 · 최고 ${r.inqBest}위` : "";
      case "newHigh":
        return "250일 신고가";
      case "foreign":
        return r.forNet !== null ? `외국인 +${eok(r.forNet)}` : "";
      case "inst":
        return r.instNet !== null ? `기관 +${eok(r.instNet)}` : "";
      default:
        return r.turn !== null ? `회전율 ${r.turn.toFixed(1)}%` : "";
    }
  };

  const chip = (k: keyof Filter, v: number | null, label: string) => (
    <button key={label} className={`filter-btn ${filter[k] === v ? "active" : ""}`} onClick={() => set({ [k]: v } as Partial<Filter>)}>
      {label}
    </button>
  );

  const summary =
    [
      filter.minCap > 0 ? `시총 ${eok(filter.minCap)}↑` : "",
      filter.minTv > 0 ? `거래대금 ${eok(filter.minTv)}↑` : "",
      filter.minVolMan > 0 ? `거래량 ${filter.minVolMan.toLocaleString("ko-KR")}만주↑` : "",
      filter.minRate !== null ? (filter.minRate === 0 ? "상승만" : `+${filter.minRate}%↑`) : "",
      filter.commonOnly ? "보통주만" : "",
    ]
      .filter(Boolean)
      .join(" · ") || "없음";

  return (
    <div className="page cbp">
      <div className="cbp-head">
        <h2>🌙 종가 베팅</h2>
        <span className="muted">
          {data ? `${new Date(data.at + 9 * 3600_000).toISOString().slice(11, 19)} 기준` : ""}
          {loading ? " · 받는 중…" : ""}
        </span>
        {sub === "pick" && (
          <button className="filter-btn" onClick={() => setTick((n) => n + 1)} disabled={loading}>
            ↻ 새로
          </button>
        )}
      </div>
      <div className="cbp-sub" role="tablist">
        <button className={sub === "pick" ? "on" : ""} onClick={() => pickSub("pick")}>
          후보 고르기
        </button>
        <button className={sub === "test" ? "on" : ""} onClick={() => pickSub("test")}>
          종배 테스트 <span className="cbp-n">{picks.length || ""}</span>
        </button>
      </div>
      {sub === "test" ? (
        <CloseBetTestTab
          picks={picks}
          onRemove={(c) => savePicks(picks.filter((x) => x.code !== c))}
          onClear={() => savePicks([])}
          onSelectStock={onSelectStock}
        />
      ) : (
      <>

      {/* 거르기는 접어 둔다 — 폰에서 네 줄이 화면 절반을 먹었다. 걸린 조건은 한 줄로 보인다 */}
      <button className="cbp-sum" onClick={() => setOpenF((v) => !v)} aria-expanded={openF}>
        ⚙ 조건 · {summary} <span className="muted">{openF ? "▴ 접기" : "▾ 바꾸기"}</span>
      </button>
      {openF && (
      <div className="cbp-filter">
        <div className="cbp-frow">
          <span className="cbp-fl">시총</span>
          {chip("minCap", 0, "전체")}
          {chip("minCap", 500, "500억↑")}
          {chip("minCap", 1000, "1천억↑")}
          {chip("minCap", 3000, "3천억↑")}
          <input
            className="cbp-in"
            type="number"
            inputMode="numeric"
            value={filter.minCap || ""}
            placeholder="억"
            onChange={(e) => set({ minCap: Math.max(0, Number(e.target.value) || 0) })}
          />
          <span className="muted">억↑</span>
        </div>
        <div className="cbp-frow">
          <span className="cbp-fl">거래대금</span>
          {chip("minTv", 0, "전체")}
          {chip("minTv", 50, "50억↑")}
          {chip("minTv", 100, "100억↑")}
          {chip("minTv", 300, "300억↑")}
          <input
            className="cbp-in"
            type="number"
            inputMode="numeric"
            value={filter.minTv || ""}
            placeholder="억"
            onChange={(e) => set({ minTv: Math.max(0, Number(e.target.value) || 0) })}
          />
          <span className="muted">억↑</span>
        </div>
        <div className="cbp-frow">
          <span className="cbp-fl">거래량</span>
          {chip("minVolMan", 0, "전체")}
          {chip("minVolMan", 10, "10만주↑")}
          {chip("minVolMan", 50, "50만주↑")}
          {chip("minVolMan", 100, "100만주↑")}
          <input
            className="cbp-in"
            type="number"
            inputMode="numeric"
            value={filter.minVolMan || ""}
            placeholder="만주"
            onChange={(e) => set({ minVolMan: Math.max(0, Number(e.target.value) || 0) })}
          />
          <span className="muted">만주↑</span>
        </div>
        <div className="cbp-frow">
          <span className="cbp-fl">등락률</span>
          {chip("minRate", null, "전체")}
          {chip("minRate", 0, "상승만")}
          {chip("minRate", 3, "+3%↑")}
          {chip("minRate", 5, "+5%↑")}
          <button className={`filter-btn ${filter.commonOnly ? "active" : ""}`} onClick={() => set({ commonOnly: !filter.commonOnly })}>
            보통주만
          </button>
        </div>
      </div>
      )}

      <div className="cbp-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} className={`filter-btn ${tab === t.key ? "active" : ""}`} onClick={() => pickTab(t.key)} title={t.hint}>
            {t.label} <span className="cbp-n">{data ? counts[t.key] : ""}</span>
          </button>
        ))}
      </div>
      <p className="muted cbp-hint">
        {cur.hint}
        {tab === "inquiry" && data && data.inqSamples === 0 ? " — 아직 조회순위 표본이 없습니다." : ""}
        {tab === "inquiry" && data?.inqError ? ` ⚠️ 마지막 수집 실패: ${data.inqError}` : ""}
      </p>

      {data && tab === "overlap" && (
        <div className="cbp-frow cbp-ov">
          {[2, 3, 4, 5].map((n) => {
            const c = [...hitsOf.values()].filter((h) => h.length >= n).length;
            return (
              <button key={n} className={`filter-btn ${minHits === n ? "active" : ""}`} onClick={() => setMinHits(n)}>
                {n}칸↑ <span className="cbp-n">{c}</span>
              </button>
            );
          })}
          <button className={`filter-btn ${pairOnly ? "active" : ""}`} onClick={() => setPairOnly((v) => !v)} title="외국인·기관 둘 다 순매수 상위">
            외+기 쌍끌이 <span className="cbp-n">{[...hitsOf.values()].filter((h) => h.includes("foreign") && h.includes("inst")).length}</span>
          </button>
        </div>
      )}
      {data && tab !== "overlap" && (
        <p className="muted cbp-hint">
          이 칸 {counts[tab]}개 중 다른 칸에도 걸린 종목 {(data.cases[tab] ?? []).filter((c) => (hitsOf.get(c)?.length ?? 0) >= 2).length}개
          {" · "}
          {CASES.filter((c) => c.key !== tab)
            .map((c) => {
              const mine = new Set(data.cases[tab] ?? []);
              const n = (data.cases[c.key] ?? []).filter((x) => mine.has(x)).length;
              return n > 0 ? `${c.tag}${n}` : "";
            })
            .filter(Boolean)
            .join(" ")}
        </p>
      )}

      {err && <div className="error-banner">{err}</div>}
      {data && list.length === 0 && <p className="muted">조건에 맞는 종목이 없습니다 — 거르기를 느슨하게 해 보세요.</p>}

      <div className="scr-list cbp-list">
        {list.map((r, i) => {
          const hits = hitsOf.get(r.code) ?? [];
          const rc = r.rate === null || r.rate === 0 ? "" : r.rate > 0 ? "positive" : "negative";
          const line = sparks[r.code];
          const base = r.rate !== null && r.rate > -100 && r.price > 0 ? r.price / (1 + r.rate / 100) : null;
          return (
            <div
              key={r.code}
              className={`scr-li${onSelectStock ? " clickable-row" : ""}`}
              data-dir={r.rate === null || r.rate === 0 ? undefined : r.rate > 0 ? "up" : "down"}
              onClick={() => onSelectStock?.(r.code, r.name)}
            >
              <div className="scr-li-name">
                <b className="scr-li-n1" title={r.name}>
                  {r.name}
                </b>
                <div className="scr-li-n2">
                  <button
                    className={`cbp-add${picked.has(r.code) ? " on" : ""}`}
                    title={picked.has(r.code) ? "종배 테스트에서 빼기" : "종배 테스트에 담기"}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePick(r.code, r.name);
                    }}
                  >
                    {picked.has(r.code) ? "✓" : "＋"}
                  </button>
                  <span className="num">{i + 1}</span>
                  <span className="cbp-tags">
                    {CASES.map((c) => (
                      <i key={c.key} className={`cbp-tag${hits.includes(c.key) ? " on" : ""}`} title={c.label}>
                        {c.tag}
                      </i>
                    ))}
                  </span>
                </div>
              </div>
              <div className="scr-li-rt num">
                <div className={`scr-li-r1 ${rc}`}>{r.rate === null ? "-" : `${r.rate > 0 ? "+" : ""}${r.rate.toFixed(2)}%`}</div>
                <div className="scr-li-r2">
                  {eok(r.tv)}
                  {r.pvr !== null && (
                    <span className={r.pvr > 0 ? "positive" : "negative"} title="전일 거래대금 대비">
                      {" "}
                      {r.pvr > 0 ? "+" : ""}
                      {Math.round(r.pvr)}%
                    </span>
                  )}
                </div>
                <div className="scr-li-r3">{metric(r)}</div>
              </div>
              <div className="scr-li-px num">
                {line && line.length >= 2 && (
                  <span className="scr-li-rtbg" aria-hidden>
                    <MiniSpark line={line} base={base} />
                  </span>
                )}
                <div className={`scr-li-p1 ${rc}`}>{r.price > 0 ? r.price.toLocaleString("ko-KR") : "-"}</div>
                <div className="scr-li-p2 muted">시총 {eok(r.cap)}</div>
              </div>
            </div>
          );
        })}
      </div>
      </>
      )}
    </div>
  );
}
