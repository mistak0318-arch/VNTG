import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { get } from "./selfApi.js";
import { dayInfo } from "./tradingDay.js";
import type { PublishedReport } from "./reportStore.js";

/**
 * **데일리 리포트 화면의 모든 칸을 발행 시점 값으로 박제한다** (2027-01-01 — 리버 요청: 리포트를 검증해 노션에
 * 차트와 함께 다시 쓰려면 화면의 숫자가 그대로 필요하다).
 *
 * 발행본(`reports/*.json`)에는 AI 글과 그 재료만 있고, 화면의 나머지 칸은 **열 때마다 새로 받아 온다.** 그래서 지난
 * 판을 다시 열면 오늘 값이 나온다. 발행 직후 화면과 같은 길을 한 번씩 불러 `reportScreens/` 에 따로 남긴다.
 *
 * ⚠️ 칸 목록(`DEFS`)과 칸마다의 거르기·정렬은 웹의 `DailyReportPage`·`ReportSections` 를 옮긴 것이다 — 화면을 바꾸면 여기도.
 * ⚠️ 여기서 AI 를 부르지 않는다(고정 채널 세 줄은 이미 만들어진 것만).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "reportScreens");

export interface ScreenPart {
  이름: string;
  단위?: string;
  기준?: string;
  /** 화면에서 어떤 그림인가 — 표면 비운다 */
  차트?: string;
  칸: string[];
  줄: unknown[][];
}
export interface ScreenSection {
  키: string;
  제목: string;
  기준시각?: string;
  안내?: string;
  글?: string;
  자료?: ScreenPart[];
  못받음?: string;
}
export interface ReportScreen {
  date: string;
  edition: string;
  /** 칸들을 받은 시각 (ISO) */
  capturedAt: string;
  sections: ScreenSection[];
}

/** 웹 `REPORT_SECTION_DEFS` 와 같은 차례 — 벤티지가 저장한 순서(`report.sections`)가 있으면 그것이 먼저다 */
const DEFS: [string, string][] = [
  ["calendar", "오늘 일정"],
  ["topicPulse", "지금의 화제 (채널·뉴스)"],
  ["review", "복기 — 지난 예측과 실제 결과"],
  ["pinned", "고정 채널 시황"],
  ["nightFutures", "코스피 야간선물 · 환율"],
  ["indices", "국내외 주요 지수"],
  ["indexTrend", "코스피 · 코스닥 추이 (60거래일)"],
  ["investors", "투자자별 매매 동향"],
  ["moneyFlow", "시장 자금 흐름 (업종별 5일 누적)"],
  ["etfFlow", "돈의 방향 (한미 ETF)"],
  ["usThemeMap", "미국 테마 MAP"],
  ["krThemeMap", "국내 테마 MAP"],
  ["themes", "특징 테마 (상승 이유 포함)"],
  ["sectors", "강한 업종 (상승 이유 포함)"],
  ["myStocks", "내 관심종목"],
  ["superSignal", "슈퍼신호등"],
  ["marks", "당일 수급 우위 (외국인 · 기관 · 쌍끌이)"],
  ["crossSignal", "교차 신호 (주도주 ∩ 슈퍼신호등)"],
  ["featured", "특징주"],
  ["news", "주요 뉴스 클리핑 (종목·테마)"],
  ["channel", "텔레그램 채널 요약"],
  ["trade", "수출입 동향 — 크게 움직인 품목"],
];

const arr = (v: Any): Any[] => (Array.isArray(v) ? v : []);
const r2 = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const r0 = (v: unknown): number | null => (r2(v) === null ? null : Math.round(Number(v)));
const cut = (s: unknown, n: number) => {
  const t = String(s ?? "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** ISO·ms → 한국 시각 */
const kst = (v: unknown): string | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const d = new Date(typeof v === "number" || /^\d{12,13}$/.test(String(v)) ? Number(v) : String(v));
  return Number.isNaN(d.getTime()) ? undefined : new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
};
const day = (d: unknown) => String(d ?? "").replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
const part = (이름: string, 칸: string[], 줄: unknown[][], more: Partial<ScreenPart> = {}): ScreenPart => ({ 이름, ...more, 칸, 줄 });

/** 저장된 순서 + 코드 순서 — 웹 `orderMap` 과 같은 규칙(모르는 칸은 코드에서 바로 앞 칸 뒤에) */
export function sectionOrder(saved: string[]): string[] {
  const known = DEFS.map(([k]) => k);
  const out = saved.filter((k) => known.includes(k));
  known.forEach((k, i) => {
    if (out.includes(k)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const p = out.indexOf(known[j]);
      if (p >= 0) {
        at = p + 1;
        break;
      }
    }
    out.splice(at, 0, k);
  });
  return out;
}

/** 한 번 박제하는 동안 같은 길은 한 번만 부른다. 넷까지만 한꺼번에, 실패하면 한 번 더 */
function fetcher() {
  const memo = new Map<string, Promise<Any>>();
  let running = 0;
  const queue: (() => void)[] = [];
  const slot = async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (running >= 4) await new Promise<void>((ok) => queue.push(ok));
    else running += 1;
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next();
      else running -= 1;
    }
  };
  return (path: string): Promise<Any> => {
    let p = memo.get(path);
    if (!p) {
      p = slot(() =>
        get(path, 60_000).catch(async () => {
          await new Promise((ok) => setTimeout(ok, 3000));
          return get(path, 60_000);
        }),
      );
      memo.set(path, p);
    }
    return p;
  };
}
type Api = ReturnType<typeof fetcher>;
type Body = Omit<ScreenSection, "키" | "제목">;

const isKospi = (c: Any) => /^(KOSPI|코스피)$/i.test(String(c?.name));
const isKosdaq = (c: Any) => /^(KOSDAQ|코스닥)$/i.test(String(c?.name));
const SUBJECTS: [string, string][] = [
  ["individual", "개인"], ["foreign", "외국인"], ["institution", "기관 합계"], ["financialInvestment", "금융투자"], ["investmentTrust", "투신"],
  ["pensionFund", "연기금"], ["privateFund", "사모펀드"], ["insurance", "보험"], ["bank", "은행"], ["otherCorp", "기타법인"],
];

/** 수급 표의 기준일 — 장 전이면 서버가 지난 장을 준다(`asOf`), 쉬는 날이면 직전 거래일 */
const flowDay = (f: Any, now: Date): string => f?.asOf ?? dayInfo(now).base;

/* ── 머리 칸들 — 순서 설정 밖이라 늘 맨 위 ───────────────────────────── */
async function glance(api: Api): Promise<Body> {
  const [idx, gl, fl, a, b] = await Promise.all([
    api("/overview/section/indices"), api("/overview/section/global"), api("/overview/section/flow"),
    api("/overview/index/001?range=day"), api("/overview/index/101?range=day"),
  ]);
  const last = [["코스피", a], ["코스닥", b]].map(([name, d]: Any) => {
    const cs = arr(d.candles).filter((c) => c.tradeValue > 0);
    const [p, c] = cs.slice(-2);
    const prev20 = cs.slice(-21, -1);
    return { name, c, rate: p && c ? r2((c.close / p.close) * 100 - 100) : null, avg: prev20.length ? prev20.reduce((s, x) => s + x.tradeValue, 0) / prev20.length : 0 };
  });
  const total = last.reduce((s, x) => s + (x.c?.tradeValue ?? 0), 0);
  const avg = last.reduce((s, x) => s + x.avg, 0);
  const ks = arr(idx.data).find(isKospi);
  const kq = arr(idx.data).find(isKosdaq);
  const f = fl.data;
  const night = ["krNightFut", "esF", "nqF", "vix", "wti", "usdkrw"].map((k) => arr(gl.data).find((x) => x.key === k)).filter(Boolean);
  return {
    기준시각: kst(gl.updatedAt),
    자료: [
      part("국내 마감", ["항목", "값", "등락률퍼센트", "덧붙임"], [
        ...last.map((x) => [x.name, x.c?.close ?? null, x.rate, `거래대금 ${r0(x.c?.tradeValue)}억원`]),
        ["거래대금 합계_억원", r0(total), null, avg > 0 ? `20일 평균의 ${Math.round((total / avg) * 100)}%` : ""],
        ["상승·하락 종목수", `${(ks?.rising ?? 0) + (kq?.rising ?? 0)} : ${(ks?.falling ?? 0) + (kq?.falling ?? 0)}`, null, "코스피+코스닥"],
        ["외국인_억원", f ? f.kospi.foreign + f.kosdaq.foreign : null, null, "코스피+코스닥"],
        ["기관_억원", f ? f.kospi.institution + f.kosdaq.institution : null, null, "코스피+코스닥"],
      ], { 기준: `${day(last[0].c?.dt)} 종가` }),
      part("밤사이", ["항목", "값", "등락률퍼센트"], night.map((x) => [x.label, x.price, r2(x.changeRate)]), { 기준: "받은 시각의 값" }),
    ],
  };
}

async function topCard(api: Api, now: Date): Promise<Body> {
  const [sig, idx, fl] = await Promise.all([api("/signal/market"), api("/overview/section/indices"), api("/overview/section/flow")]);
  const two = arr(idx.data).filter((c) => isKospi(c) || isKosdaq(c));
  const sum = (k: string) => two.reduce((s, c) => s + (c[k] ?? 0), 0);
  const level: Record<string, string> = { green: "초록", yellow: "노랑", red: "빨강" };
  return {
    기준시각: kst(sig.evaluatedAt),
    글: sig.summary,
    자료: [
      part("시장 신호등", ["판정", "점수"], [[level[sig.level] ?? "판정 불가", sig.score]], { 차트: "게이지 (0~100점)" }),
      part("신호등 근거", ["항목", "값", "판정", "무게"], arr(sig.checks).map((c) => [c.label, c.value, c.pass === true ? "우호" : c.pass === false ? "비우호" : "중립", c.weight])),
      part("코스피 수급", ["주체", "순매수"], fl.data ? [["외국인", fl.data.kospi.foreign], ["기관", fl.data.kospi.institution], ["개인", fl.data.kospi.individual]] : [], { 단위: "억원", 차트: "가로 막대", 기준: flowDay(fl.data, now) }),
      part("시장의 폭", ["상승", "보합", "하락"], [[sum("rising"), sum("flat"), sum("falling")]], { 단위: "종목수 (코스피+코스닥)", 차트: "누적 가로 막대 한 줄" }),
    ],
  };
}

function aiSection(r: PublishedReport): Body {
  return {
    기준시각: kst(r.summary.basedOn),
    글: r.summary.text ?? undefined,
    자료: [
      part("체크포인트", ["구분", "대상", "방향", "근거"], arr(r.summary.checkpoints).map((c) => [c.kind, c.key, c.direction, c.reason])),
      ...arr(r.picks?.groups).map((g: Any) =>
        part(`매매 참고 — ${g.label}`, ["종목", "코드", "까닭"], arr(g.picks).map((p) => [p.name, p.code, p.why]), { 기준: g.note }),
      ),
    ],
  };
}

async function naverBrief(api: Api): Promise<Body> {
  const d = await api("/market/naver/briefing");
  return { 기준시각: d.latest?.when, 안내: "네이버 증권의 AI 시황 (남의 글)", 글: d.latest ? `${d.latest.title}\n${d.latest.summary}` : undefined };
}

/* ── 순서 설정을 따르는 칸들 ─────────────────────────────────────────── */
const BODY: Record<string, (api: Api, ctx: { edition: string; now: Date }) => Promise<Body>> = {
  calendar: async (api, { now }) => {
    /* 개인 약속은 뺀다 — 이 자료는 리포트를 다시 쓰는 데 쓰인다 */
    const ev = arr((await api("/calendar/upcoming?days=14")).events).filter((e) => e.kind !== "personal");
    const today = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
    const row = (e: Any) => [e.date, e.time ?? null, e.title, e.kind, cut(e.memo, 200) || null];
    const 칸 = ["날짜", "시각", "제목", "종류", "메모"];
    return { 자료: [part("오늘", 칸, ev.filter((e) => e.date === today).map(row)), part("다가오는 일정", 칸, ev.filter((e) => e.date > today).slice(0, 6).map(row))] };
  },
  topicPulse: async (api) => {
    const p = await api("/signal/topic-pulse?window=today");
    return {
      기준시각: kst(p.at), 안내: "최근 6시간. 채널 글과 기사 제목은 남이 쓴 것이다", 글: [p.headline, p.detail].filter(Boolean).join("\n"),
      자료: [
        part("화제", ["말", "채널언급", "기사언급", "평소대비배수", "채널수", "언론사수", "대표글", "출처"], arr(p.items).map((x) => [x.term, x.buzzCount, x.newsCount, r2(x.buzzRatio), x.rooms, x.presses, x.quote, x.quoteFrom])),
        part("근거 글", ["말", "제목", "어디", "시각", "링크"], arr(p.items).flatMap((x) => arr(x.posts).map((q) => [x.term, q.title, q.from, kst(q.at), q.link]))),
      ],
    };
  },
  review: async (api) => {
    const list = arr((await api("/report/reviewable")).reports);
    const pick = list.find((x) => x.elapsedDays >= 1) ?? list[0];
    if (!pick) return { 안내: "채점할 지난 리포트가 없다" };
    const { result: r } = await api(`/report/review?date=${pick.date}&edition=${encodeURIComponent(pick.edition)}`);
    return {
      기준시각: kst(r?.publishedAt), 안내: `${pick.date} ${pick.label} 의 예측을 채점한 것`,
      자료: [
        part("점수", ["맞음", "틀림", "일부"], [[r?.hit, r?.miss, r?.partial]]),
        part("예측과 결과", ["구분", "대상", "방향", "기준가", "지금값", "실제등락률퍼센트", "판정", "메모", "근거"], arr(r?.items).map((x) => [x.kind, x.label, x.direction, x.basePrice, x.lastPrice, r2(x.actual), x.verdict, x.note, x.reason])),
      ],
    };
  },
  pinned: async (api, { edition }) => {
    const d = await api(`/channels/pinned?edition=${encodeURIComponent(edition)}&limit=3&ai=0`);
    return { 안내: "텔레그램 채널 글 원문 (남의 글)", 글: d.summary ?? undefined, 자료: [part("글", ["채널", "시각", "본문", "링크"], arr(d.posts).map((p) => [p.channelName, kst(p.at), cut(p.text, 6000), p.link]))] };
  },
  nightFutures: async (api) => {
    const [us, gl] = await Promise.all([api("/overview/section/usMajor"), api("/overview/section/global")]);
    const rows = [us.data?.nightFutures, arr(gl.data).find((x) => x.symbol === "KRW=X")].filter(Boolean);
    return { 기준시각: kst(us.updatedAt), 자료: [part("값", ["항목", "값", "전일대비", "등락률퍼센트", "시세시각"], rows.map((x) => [x.label, x.price, r2(x.change), r2(x.changeRate), kst(x.quotedAt) ?? null]))] };
  },
  indices: async (api) => {
    const [idx, gl] = await Promise.all([api("/overview/section/indices"), api("/overview/section/global")]);
    return {
      기준시각: kst(idx.updatedAt),
      자료: [
        part("국내", ["이름", "값", "전일대비", "등락률퍼센트", "상승종목", "하락종목"], arr(idx.data).map((c) => [c.name, c.price, c.change, r2(c.changeRate), c.rising, c.falling])),
        part("해외·환율·원자재", ["묶음", "이름", "값", "전일대비", "등락률퍼센트", "시세시각"], arr(gl.data).map((x) => [x.group, x.label, x.price, r2(x.change), r2(x.changeRate), kst(x.quotedAt) ?? null]), { 기준: `${kst(gl.updatedAt)} 받음` }),
      ],
    };
  },
  indexTrend: async (api) => {
    const ds = await Promise.all([api("/overview/index/001?range=day"), api("/overview/index/101?range=day")]);
    return {
      자료: ds.map((d, i) => {
        const cs = arr(d.candles).filter((c) => c.tradeValue > 0).slice(-60);
        return part(i === 0 ? "코스피" : "코스닥", ["날짜", "시가", "고가", "저가", "종가", "거래대금_억원"], cs.map((c) => [day(c.dt), c.open, c.high, c.low, c.close, r0(c.tradeValue)]), { 차트: "일봉 캔들 + 아래 거래대금 막대", 단위: "포인트", 기준: `마지막 봉 ${day(cs[cs.length - 1]?.dt)}` });
      }),
    };
  },
  investors: async (api, { now }) => {
    const s = await api("/overview/section/flow");
    const f = s.data;
    if (!f) return { 못받음: "수급 값이 비어 있었다" };
    return {
      기준시각: kst(s.updatedAt),
      자료: [
        part("당일 순매수", ["주체", "코스피", "코스닥", "합계"], SUBJECTS.map(([k, l]) => [l, f.kospi[k], f.kosdaq[k], (f.kospi[k] ?? 0) + (f.kosdaq[k] ?? 0)]), { 단위: "억원", 차트: "가로 막대 (0 기준 좌우)", 기준: flowDay(f, now) }),
        part("누적 순매수 (코스피+코스닥)", ["주체", ...arr(f.windows).map((w) => `${w.days}일`)], ([["foreign", "외국인"], ["institution", "기관"], ["individual", "개인"]] as const).map(([k, l]) => [l, ...arr(f.windows).map((w) => w.kospi[k] + w.kosdaq[k])]), { 단위: "억원", 기준: "마감된 거래일만" }),
      ],
    };
  },
  moneyFlow: async (api) => {
    const subs = [["foreign", "외국인"], ["institution", "기관"], ["pension", "연기금"]];
    const ds = await Promise.all(subs.map(([k]) => api(`/sector-flow?subject=${k}&window=5`)));
    const dates = arr(ds[0]?.dates);
    return {
      기준시각: dates[dates.length - 1],
      안내: "화면은 외국인이 먼저 보이고 기관·연기금은 단추로 바꿔 본다",
      자료: subs.flatMap(([, l], i) => {
        const st = arr(ds[i]?.stats);
        const opt = { 단위: "억원", 차트: "목록 (값 크기순)", 기준: `5거래일 누적, ${dates[dates.length - 1]} 까지` };
        const row = (x: Any) => [x.label, r0(x.sum)];
        return [part(`${l} — 들어온 곳`, ["업종", "5일누적순매수"], st.slice(0, 5).map(row), opt), part(`${l} — 빠져나간 곳`, ["업종", "5일누적순매수"], st.slice(-5).reverse().map(row), opt)];
      }),
    };
  },
  etfFlow: async (api) => {
    const [us, kr, se, li] = await Promise.all([api("/market/us/etf-flow"), api("/etf/flow"), api("/etf/sentiment"), api("/etf/list")]);
    const ends = (x: Any[]) => (x.length <= 6 ? x : [...x.slice(0, 3), ...x.slice(-3)]);
    const by = (k: string) => (a: Any, b: Any) => (b[k] ?? 0) - (a[k] ?? 0);
    const usSec = arr(us.rows).filter((r) => r.group === "섹터" && r.d1 !== null).sort(by("d1"));
    const krTh = arr(kr.rows).filter((r) => r.group === "테마·업종" && r.d1 !== null).sort(by("d1"));
    const 칸 = ["이름", "코드", "1일퍼센트", "5일퍼센트", "20일퍼센트", "거래대금배수"];
    const PAIRS = [["SMH", "반도체"], ["XLK", "소프트웨어·AI"], ["XLF", "은행"], ["XLE", "원유"], ["XLV", "바이오"], ["XLY", "자동차"], ["XLB", "화학"], ["XLU", "원전·전력"], ["XLI", "조선"], ["XLRE", "리츠"], ["GLD", "금"], ["TLT", "미국 장기채"], ["UUP", "달러"], ["QQQ", "나스닥100"]];
    const pairs = PAIRS.map(([u, k]) => ({ k, u: arr(us.rows).find((r) => r.symbol === u), r: arr(kr.rows).find((r) => r.label === k) }))
      .filter((x) => x.u && x.r && x.u.d1 !== null && x.r.d1 !== null).sort((a, b) => Math.abs(b.u.d1) - Math.abs(a.u.d1)).slice(0, 8);
    const liquid = arr(li.rows).filter((r) => r.tradeValue >= 10 && r.deviation !== null).sort(by("deviation"));
    const hot = arr(kr.rows).filter((r) => r.volRatio !== null).sort(by("volRatio"))[0];
    return {
      기준시각: kst(kr.at), 안내: "거래대금배수 = 최근 5일 평균 ÷ 그 앞 20일 평균",
      자료: [
        part("미국 섹터 ETF (위 3·아래 3)", 칸, ends(usSec).map((r) => [r.name, r.symbol, r.d1, r.d5, r.d20, r.volRatio])),
        part("국내 테마 ETF (위 3·아래 3)", 칸, ends(krTh).map((r) => [r.label, r.code, r.d1, r.d5, r.d20, r.volRatio]), { 기준: kr.asOf === "어제" ? "직전 거래일" : "오늘" }),
        part("한미 짝", ["이름", "미국1일퍼센트", "국내1일퍼센트"], pairs.map((x) => [x.k, x.u.d1, x.r.d1])),
        part("심리 — 인버스 ÷ 레버리지 거래대금", ["시장", "날짜", "비율", "20일평균"], arr(se.sides).map((s) => { const c = s.today ?? s.days[s.days.length - 1]; return [s.market, day(c?.d), c?.ratio, s.avg20]; })),
        part("튀는 ETF", ["구분", "이름", "값"], [["돈 몰림 배수", hot?.label, hot?.volRatio], ["프리미엄 퍼센트", liquid[0]?.name, r2(liquid[0]?.deviation)], ["디스카운트 퍼센트", liquid[liquid.length - 1]?.name, r2(liquid[liquid.length - 1]?.deviation)]].filter((x) => x[1])),
      ],
    };
  },
  usThemeMap: async (api) => {
    const d = await api("/us-watch");
    const rows = arr(d.groups).map((g) => {
      const rs = arr(g.stocks).map((s) => s.changeRate).filter((x) => Number.isFinite(x));
      return [g.name, rs.length ? r2(rs.reduce((a: number, b: number) => a + b, 0) / rs.length) : null, rs.filter((x) => x > 0).length, rs.filter((x) => x < 0).length];
    });
    return { 기준시각: kst(d.quotedAt), 자료: [part("해외 관심그룹", ["그룹", "평균등락률퍼센트", "상승", "하락"], rows.sort((a, b) => Number(b[1] ?? -99) - Number(a[1] ?? -99)), { 차트: "타일 (등락률로 색)", 기준: "정규장 등락률 단순평균 — 화면 타일은 시간외·실시간이 섞여 조금 다를 수 있다" })] };
  },
  krThemeMap: async (api) => {
    const d = await api("/custom-themes");
    const ts = arr(d.themes).filter((t) => t.changeRate !== null && arr(t.stocks).length > 0).sort((a, b) => b.changeRate - a.changeRate);
    return { 기준시각: kst(d.snapshotAt), 자료: [part("내 테마", ["테마", "시총가중등락률퍼센트", "상승", "하락"], ts.map((t) => [t.name, r2(t.changeRate), t.risingCount, t.fallingCount]), { 차트: "타일 (등락률로 색)" })] };
  },
  themes: async (api) => {
    const [d, lens] = await Promise.all([api("/report/drivers?top=5"), api("/market/lens")]);
    const row = (t: Any) => [t.name, r2(t.changeRate), t.stockCount, t.mainStock, arr(t.reasons).map((x) => `${x.press}: ${x.title}`).join(" / ") || null];
    const 칸 = ["테마", "등락률퍼센트", "종목수", "대표종목", "관련기사"];
    const ro = lens.rotation?.ready ? lens.rotation : {};
    return {
      기준시각: kst(d.fetchedAt),
      자료: [
        part("로테이션 (네이버 테마)", ["자리", "테마", "등락률퍼센트"], ([["lead", "주도"], ["fresh", "부상"], ["rest", "휴식"]] as const).flatMap(([k, l]) => arr(ro[k]).slice(0, 3).map((t) => [l, t.name, r2(t.changeRate)]))),
        part("상승 테마 (키움)", 칸, arr(d.themes?.up).map(row)),
        part("하락 테마 (키움)", 칸, arr(d.themes?.down).map(row)),
      ],
    };
  },
  sectors: async (api) => {
    const d = await api("/report/drivers?top=5");
    return { 기준시각: kst(d.fetchedAt), 자료: [part("강한 업종", ["업종", "시장", "등락률퍼센트", "관련기사"], arr(d.sectors).map((s) => [s.name, s.market, r2(s.changeRate), arr(s.reasons).map((x) => `${x.press}: ${x.title}`).join(" / ") || null]))] };
  },
  myStocks: async (api) => {
    const [mine, groups, dart] = await Promise.all([api("/watchlist/tracking"), api("/watchlist/kiwoom/groups").catch(() => null), api("/dart/today").catch(() => null)]);
    const first = arr(groups?.groups)[0];
    const kw = first ? await api(`/watchlist/kiwoom/groups/${first.code}`).catch(() => null) : null;
    const big = (x: Any[]) => [...x].sort((a, b) => Math.abs(b.changeRate) - Math.abs(a.changeRate)).slice(0, 12);
    return {
      안내: `많이 움직인 순 12종목까지. 관심종목 전체는 ${arr(mine.items).length}종목`,
      자료: [
        part("오늘 공시 — 내 종목", ["회사", "제목", "날짜", "접수번호", "정정"], arr(dart?.events).filter((e) => e.watched).slice(0, 6).map((e) => [e.corpName, e.title, day(e.date), /rcpNo=(\d{14})/.exec(String(e.url))?.[1] ?? null, !!e.amended])),
        part("관심종목 (VNTG)", ["종목", "코드", "현재가", "등락률퍼센트", "충족조건수", "전체조건수"], big(arr(mine.items)).map((s) => [s.name, s.code, s.price, r2(s.changeRate), s.passCount, s.passTotal])),
        part(`키움 ${first?.name ?? "관심종목"}`, ["종목", "코드", "현재가", "등락률퍼센트"], big(arr(kw?.items)).map((s) => [s.name, s.code, s.price, r2(s.changeRate)])),
      ],
    };
  },
  superSignal: async (api) => {
    const d = await api("/signal/super");
    const on = arr(d.entries).filter((e) => e.active !== false && (e.groupTags?.includes("super") ?? true));
    const w = d.stats?.win ?? {};
    return {
      기준시각: d.lastRunDate,
      자료: [
        part("추적 중", ["종목", "코드", "편입일", "편입가", "현재가", "등락률퍼센트", "편입뒤퍼센트", "편입점수", "지금점수", "걸린목록수"], on.map((e) => [e.name, e.code, e.addedDate, e.addedPrice, e.price, r2(e.changeRate), r2(e.sinceAdded), e.score, arr(e.daily).slice(-1)[0]?.score ?? null, arr(e.lists).length])),
        part("체계 성적", ["기간", "승률퍼센트", "건수"], [["1일", w.d1?.rate, w.d1?.n], ["5일", w.d5?.rate, w.d5?.n], ["20일", w.d20?.rate, w.d20?.n]]),
      ],
    };
  },
  marks: async (api) => {
    const d = await api("/rank/flow-today");
    const row = (r: Any) => [r.name, r.code, r2(r.rate), r.fgn, r.org];
    const 칸 = ["종목", "코드", "등락률퍼센트", "외국인_억원", "기관_억원"];
    return { 기준시각: day(d.day), 자료: ([["fgn", "외국인 수급 우위"], ["org", "기관 수급 우위"], ["both", "쌍끌이 수급 우위"]] as const).map(([k, l]) => part(l, 칸, arr(d[k]).map(row), { 기준: `${day(d.day)} 하루, KRX+NXT` })) };
  },
  crossSignal: async (api) => {
    const d = await api("/pulse");
    return { 기준시각: kst(d.at), 안내: d.cross?.note, 자료: [part("교차 종목", ["종목", "코드", "업종", "등락률퍼센트", "업종자금유입"], arr(d.cross?.stocks).map((s) => [s.name, s.code, s.sector, r2(s.changeRate), !!s.sectorInflow]))] };
  },
  featured: async (api) => {
    const [runs, hl, mv] = await Promise.all([api("/signal/screen/runs"), api("/overview/section/highLow"), api("/overview/section/movers")]);
    const latest = arr(runs.runs)[0];
    const run = latest ? await api(`/signal/screen/runs/${latest.id}`).catch(() => null) : null;
    const 칸 = ["종목", "코드", "현재가", "등락률퍼센트"];
    const row = (s: Any) => [s.name, String(s.code).replace(/_AL$/, ""), s.price, r2(s.changeRate)];
    return {
      기준시각: kst(mv.updatedAt),
      자료: [
        part("신호등 80점 이상", [...칸, "점수"], arr(run?.results).filter((h) => h.score >= 80).slice(0, 8).map((h) => [...row(h), h.score]), { 기준: latest ? `${kst(latest.at)} 에 돌린 스캔 — 오래됐으면 지금 값이 아니다` : "돌린 스캔 없음" }),
        part("52주 신고가", 칸, arr(hl.data?.high).slice(0, 8).map(row)),
        part("오늘 급등", 칸, arr(mv.data?.rising).slice(0, 8).map(row)),
      ],
    };
  },
  news: async (api) => {
    const d = await api("/feed/news/sectors?scope=major&per=8&sort=importance");
    return { 기준시각: kst(d.fetchedAt), 안내: "기사 제목은 남이 쓴 것이다", 자료: [part("기사", ["분야", "제목", "언론사", "시각", "보도매체수", "중요도", "링크"], arr(d.sectors).flatMap((s) => arr(s.items).slice(0, 5).map((x) => [s.label, x.title, x.press, kst(x.publishedAt), x.coverage, r2(x.score), x.link])))] };
  },
  channel: async (api) => {
    const r = arr((await api("/channels/reports?limit=1")).reports)[0];
    if (!r) return { 안내: "만든 채널 요약이 없다" };
    const count = (k: string, n: number) => {
      const m = new Map<string, number>();
      for (const it of arr(r.items)) for (const x of arr(it[k])) m.set(x, (m.get(x) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    };
    return { 기준시각: kst(r.generatedAt), 안내: `채널 ${r.channels}개, 원문 ${r.rawCount}건 중 ${r.usedCount}건을 AI 가 정리`, 글: cut(r.summary, 8000), 자료: [part("핵심 종목", ["종목", "언급수"], count("stocks", 10)), part("테마", ["테마", "언급수"], count("themes", 6))] };
  },
  trade: async (api) => {
    let b = await api("/trade/brief");
    /* 첫 물음엔 「받는 중」만 오는 날이 있다(pending) — 조금 기다렸다 새로 묻는다 */
    for (let i = 0; i < 3 && arr(b.rows).length === 0 && b.pending > 0; i++) {
      await new Promise((ok) => setTimeout(ok, 10_000));
      b = await get("/trade/brief", 60_000);
    }
    const top = [...arr(b.rows)].sort((x, y) => y.top - x.top).slice(0, 4);
    if (top.length === 0) return { 못받음: "관세청 자료를 아직 받는 중이었다" };
    const hs = await Promise.all(top.map((t) => api(`/trade/${encodeURIComponent(t.key)}/history`).catch(() => null)));
    return {
      안내: "관세청 월별 실측",
      자료: [
        part("크게 움직인 품목", ["품목", "방향", "분기증감률퍼센트", "반기증감률퍼센트", "연간증감률퍼센트"], top.map((t) => [t.label, t.watch === "import" ? "수입" : "수출", r2(t.quarter?.rate), r2(t.half?.rate), r2(t.year?.rate)])),
        ...top.map((t, i) => part(`${t.label} 월별`, ["월", "수출_백만달러", "수입_백만달러"], arr(hs[i]?.months).slice(-36).map((m) => [m.month, r0(m.exportUsd / 1e6), r0(m.importUsd / 1e6)]), { 단위: "백만달러", 차트: `세로 막대 (화면은 ${t.watch === "import" ? "수입" : "수출"}, 전년동월보다 늘면 빨강)` })),
      ],
    };
  },
};

/** 지금 값으로 화면 한 벌을 만든다. `report` 가 있으면 AI 글 칸도 넣는다 */
export async function buildScreen(edition: string, report: PublishedReport | null): Promise<ScreenSection[]> {
  const api = fetcher();
  const now = new Date();
  const saved = arr((await api("/settings/cards").catch(() => ({})))["report.sections"]).map(String);
  const title = new Map(DEFS);
  const jobs: [string, string, () => Promise<Body>][] = [
    ["glance", "한눈에 (국내 마감 · 밤사이)", () => glance(api)],
    ["top", "맨 위 한 장 (신호등 · 수급 · 시장의 폭)", () => topCard(api, now)],
    ...(report ? [["ai", "AI 정리", async () => aiSection(report)] as [string, string, () => Promise<Body>]] : []),
    ["naver", "네이버 AI 브리핑", () => naverBrief(api)],
    ...sectionOrder(saved).map((k) => [k, title.get(k) ?? k, () => BODY[k](api, { edition, now })] as [string, string, () => Promise<Body>]),
  ];
  return Promise.all(
    jobs.map(async ([키, 제목, run]) => {
      try {
        return { 키, 제목, ...(await run()) };
      } catch (e) {
        return { 키, 제목, 못받음: e instanceof Error ? e.message : "조회 실패" };
      }
    }),
  );
}

const file = (date: string, edition: string) => resolve(DIR, `${date}_${edition}.json`);

export async function captureScreen(report: PublishedReport): Promise<void> {
  const capturedAt = new Date().toISOString();
  const sections = await buildScreen(report.edition, report);
  await mkdir(DIR, { recursive: true });
  await writeFile(file(report.date, report.edition), JSON.stringify({ date: report.date, edition: report.edition, capturedAt, sections } satisfies ReportScreen), "utf-8");
  const miss = sections.filter((s) => s.못받음).map((s) => s.제목);
  console.log(`[report] ${report.date} ${report.label} 화면 박제 — ${sections.length}칸${miss.length ? `, 못 받음: ${miss.join(", ")}` : ""}`);
}

export async function loadScreen(date: string, edition: string): Promise<ReportScreen | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[\w-]{1,30}$/.test(edition)) return null;
  try {
    return JSON.parse(await readFile(file(date, edition), "utf-8")) as ReportScreen;
  } catch {
    return null;
  }
}
