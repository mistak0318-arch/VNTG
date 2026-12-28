import { INTERNAL_HEADER, internalPass } from "./auth.js";

/**
 * **클로드가 부르는 조회 도구들** (2026-12-28).
 *
 * 새로 계산하는 것은 없다 — 화면이 쓰는 길(`/api/...`)을 서버 안에서 그대로 불러 **작게 추려** 준다.
 * 그래서 화면과 숫자가 어긋날 수 없고, 과부하 관문·캐시도 똑같이 거친다.
 *
 * ⚠️ **읽기만.** 주문·계좌·보유종목·설정은 여기 넣지 않는다(벤티지와 정한 선). 앱의 GET 중에도 부수효과가 있는
 * 것(텔레그램 발송·동기화)이 있으니, 새 도구를 더할 때는 그 길이 정말 읽기만 하는지 보고 넣는다.
 * ⚠️ 금액 단위는 **값 이름에** 적는다([[ai-money-units-per-value]] — 제목에만 적으면 AI 가 환산하다 틀린다).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
type Args = Record<string, unknown>;

const base = () => process.env.MCP_SELF_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 4000}`;

async function get(path: string, ms = 45_000): Promise<Any> {
  const r = await fetch(`${base()}/api${path}`, {
    headers: { [INTERNAL_HEADER]: internalPass },
    signal: AbortSignal.timeout(ms),
  });
  const j = (await r.json().catch(() => null)) as Any;
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `조회 실패 (${r.status})`);
  return j;
}
/** 곁들이는 값 — 하나가 실패해도 나머지는 준다. 대신 **왜 비었는지 남긴다** */
async function soft(path: string, ms?: number): Promise<Any> {
  try {
    return await get(path, ms);
  } catch (e) {
    return { _실패: e instanceof Error ? e.message : "조회 실패" };
  }
}
const failed = (x: Any): string | undefined => x?._실패;

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(String(v).replace(/,/g, "").replace(/^--/, "-"));
  return Number.isFinite(x) ? x : null;
};
const r2 = (v: unknown): number | null => {
  const x = n(v);
  return x === null ? null : Math.round(x * 100) / 100;
};
/** 백만원 → 억원 */
const eok = (v: unknown): number | null => {
  const x = n(v);
  return x === null ? null : Math.round(x / 100);
};
const cut = (s: unknown, len: number): string => {
  const t = String(s ?? "").trim();
  return t.length > len ? `${t.slice(0, len)}…` : t;
};
const kst = (iso: unknown): string => {
  const d = new Date(String(iso));
  return Number.isNaN(d.getTime()) ? String(iso ?? "") : `${new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}`;
};
const lim = (v: unknown, def: number, max: number) => Math.min(Math.max(Math.round(Number(v) || def), 1), max);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const arr = (v: Any): Any[] => (Array.isArray(v) ? v : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function findStock(q: string): Promise<{ code: string; name: string }> {
  if (!q) throw new Error("종목 이름이나 코드를 적어 주세요");
  const list = arr((await get(`/market/search?q=${encodeURIComponent(q)}`)).results);
  const up = q.toUpperCase().replace(/\s/g, "");
  const same = list.find((x) => x.code === up || String(x.name).toUpperCase().replace(/\s/g, "") === up);
  const hit = same ?? (list.length === 1 ? list[0] : null);
  if (hit) return { code: hit.code, name: hit.name };
  if (list.length === 0) throw new Error(`「${q}」 종목을 못 찾았습니다`);
  throw new Error(`「${q}」 에 걸리는 종목이 여럿입니다. 하나를 골라 다시 부르세요: ${list.slice(0, 10).map((x) => `${x.name}(${x.code})`).join(", ")}`);
}

/** 순위·관심종목 표의 한 줄 — 앱 표와 같은 값 */
function rowOf(r: Any): Any {
  const f = (d: string) => {
    const x = r.flow?.[d];
    return x && x.days > 0 ? { 외국인: x.fgn, 주포: x.smart } : null;
  };
  return {
    종목: r.name,
    코드: r.code,
    현재가: Math.abs(n(r.cur_prc) ?? 0) || null,
    등락률퍼센트: r2(r.flu_rt),
    거래대금_억원: r.tv ?? null,
    시총_억원: r.cap ?? null,
    시장: r.mkt,
    업종: r.sector,
    순매수합_억원: r.flow ? { "1일": f("1"), "5일": f("5"), "20일": f("20") } : undefined,
    수급기준일: r.flowAsOf ?? undefined,
    외국인_5_10_20일_모두순매수: r.fgn3 || undefined,
    외국인과주포_모두순매수: r.twin || undefined,
  };
}

const RANKS: Record<string, { label: string; path: (limit: number, span: number) => string }> = {
  거래대금: { label: "거래대금 상위", path: (l) => `/rank/trade-value?limit=${l}` },
  등락률: { label: "전일대비 등락률 상위", path: (l) => `/rank/flu-rate?limit=${l}` },
  시가총액: { label: "시가총액 상위", path: (l) => `/rank/market-cap?limit=${l}` },
  조회순위: { label: "실시간 조회순위", path: (l) => `/rank/inquiry-rank?limit=${l}` },
  거래량급증: { label: "거래량 급증", path: (l) => `/rank/vol-surge?limit=${l}` },
  누적등락률: { label: "누적등락률 상위", path: (l, s) => `/rank/cumulative?days=${s}&limit=${l}` },
  외국인순매수: { label: "외국인 순매수 상위", path: (l, s) => `/rank/flow/fgn?span=${s}&limit=${l}` },
  주포순매수: { label: "주포(투신+연기금+사모) 순매수 상위", path: (l, s) => `/rank/flow/smart?span=${s}&limit=${l}` },
  주포외국인순매수: { label: "주포+외국인 순매수 상위", path: (l, s) => `/rank/flow/smartFgn?span=${s}&limit=${l}` },
  프로그램순매수: { label: "프로그램 순매수 상위", path: (l) => `/rank/program-net?limit=${l}` },
};

interface Tool {
  name: string;
  title: string;
  description: string;
  props?: Record<string, unknown>;
  required?: string[];
  run: (a: Args) => Promise<unknown>;
}

const P_STOCK = { type: "string", description: "종목 이름 또는 6자리 코드 (예: 삼성전자, 005930)" };
const P_LIMIT = (def: number, max: number) => ({ type: "integer", minimum: 1, maximum: max, description: `몇 개까지 (기본 ${def}, 최대 ${max})` });
const LEDGER = "수급은 마감 뒤 확정치라 장중에는 직전 거래일까지다(수급기준일 확인).";

export const TOOLS: Tool[] = [
  {
    name: "market_now",
    title: "지금 시황",
    description: "국내 증시의 지금 상태 — 장 상태, 코스피·코스닥 지수, 돈의 흐름 판정과 근거, 돈이 몰리는 테마, 해외 지수·환율. 시황을 물으면 먼저 부른다.",
    run: async () => {
      const [st, idx, m, gl] = await Promise.all([
        soft("/overview/status"),
        soft("/overview/section/indices"),
        soft("/market/money-now"),
        soft("/overview/section/global"),
      ]);
      const w = m.where ?? {};
      const th = (x: Any) => ({ 이름: x.name, 등락률퍼센트: r2(x.changeRate), 거래대금_억원: x.tradeValue ?? undefined, 종목: arr(x.stocks).map((s) => `${s.name} ${r2(s.changeRate)}%`) });
      return {
        장상태: failed(st) ?? `${st.label} (${st.session ?? st.state})`,
        지수: failed(idx) ?? arr(idx.data).map((x) => ({ 이름: x.name, 값: x.price, 등락률퍼센트: x.changeRate, 상승종목: x.rising, 하락종목: x.falling })),
        /* 보유종목 칸(account)과 그걸 보고 짠 계획(plan)은 일부러 뺀다 */
        돈의흐름: failed(m) ?? { 판정: m.verdict?.line, 근거: arr(m.verdict?.parts).map((p) => `${p.label}: ${p.text}`) },
        돈이몰리는테마: failed(m) ? undefined : { 새로들어온: arr(w.fresh).map(th), 계속강한: arr(w.lead).map(th), 쉬는중: arr(w.rest).map(th) },
        해외: failed(gl) ?? arr(gl.data).slice(0, 30).map((x) => ({ 이름: x.name ?? x.label, 값: x.price, 등락률퍼센트: r2(x.changeRate) })),
      };
    },
  },
  {
    name: "watchlist",
    title: "관심종목",
    description: `관심종목의 시세와 외국인·주포 순매수. 그룹을 주면 그 그룹만. 주포 = 투신+연기금+사모. ${LEDGER}`,
    props: { group: { type: "string", description: "관심종목 그룹 이름 (없으면 전체)" } },
    run: async (a) => {
      const items = arr((await get("/watchlist")).items);
      const groups = [...new Set(items.flatMap((x) => arr(x.groups).map(String)))];
      const g = str(a.group);
      if (g && !groups.includes(g)) throw new Error(`「${g}」 그룹이 없습니다. 있는 그룹: ${groups.join(", ")}`);
      const pick = g ? items.filter((x) => arr(x.groups).includes(g)) : items;
      const of = new Map(pick.map((x) => [x.code, x]));
      const rows = pick.length === 0 ? [] : arr((await get(`/rank/watch?codes=${pick.map((x) => x.code).join(",")}`)).rows);
      return {
        그룹목록: groups,
        종목수: pick.length,
        종목: rows.map((r) => ({ ...rowOf(r), 그룹: of.get(r.code)?.groups, 메모: of.get(r.code)?.memo || undefined })),
      };
    },
  },
  {
    name: "stock_overview",
    title: "종목 한눈에",
    description: `국내 종목 하나의 시세·시총·체결강도, 외국인/기관/개인/주포 수급, 목표주가 컨센서스, 속한 테마, 회사 설명. ${LEDGER}`,
    props: { stock: P_STOCK },
    required: ["stock"],
    run: async (a) => {
      const s = await findStock(str(a.stock));
      const [sm, dd, op, th, br] = await Promise.all([
        soft(`/market/summary/${s.code}`),
        soft(`/market/daily-detail/${s.code}?days=20`),
        soft(`/market/opinion/${s.code}`),
        soft(`/rank/themes-of?codes=${s.code}`),
        soft(`/company/${s.code}/brief`),
      ]);
      const f = sm.facts ?? {};
      const fs = dd.flowSummary;
      const span = (d: Any) => d && { 외국인: eok(d.fgn), 기관: eok(d.org), 개인: eok(d.ind), 연기금: eok(d.pen), 투신: eok(d.trust), 사모: eok(d.samo) };
      return {
        종목: s.name,
        코드: s.code,
        시세: failed(sm) ?? {
          현재가: f.price, 등락률퍼센트: f.changeRate, 시가: f.open, 고가: f.high, 저가: f.low, 전일종가: f.prevClose,
          거래대금_억원: f.tradeValue, 거래량: f.volume, 회전율퍼센트: r2(f.turnover), 체결강도: f.strength, 시총_억원: f.marketCap,
        },
        순매수합_억원: fs ? { 기준일: fs.asOf, "1일": span(fs.d1), "5일": span(fs.d5), "20일": span(fs.d20), 외국인연속일: fs.fgnStreak, 기관연속일: fs.orgStreak } : (failed(dd) ?? null),
        목표주가: failed(op) ?? { 중앙값: op.goalMedian, 최저: op.goalMin, 최고: op.goalMax, 증권사수: op.brokerCount, 상승여력퍼센트: r2(op.upside) },
        테마: failed(th) ?? th.themes?.[s.code] ?? [],
        회사설명: failed(br) ?? cut(br.brief?.text, 2500),
      };
    },
  },
  {
    name: "stock_daily",
    title: "종목 일별 시세·수급",
    description: `국내 종목의 일별 종가·등락률·거래대금과 외국인/기관/개인 순매수. 최근 날짜가 먼저. ${LEDGER}`,
    props: { stock: P_STOCK, days: P_LIMIT(20, 100) },
    required: ["stock"],
    run: async (a) => {
      const s = await findStock(str(a.stock));
      const d = await get(`/market/daily-detail/${s.code}?days=100`);
      const ok = d.flowUnit === "백만원";
      return {
        종목: s.name,
        코드: s.code,
        일별: arr(d.daly_trde_dtl).slice(0, lim(a.days, 20, 100)).map((r) => ({
          날짜: r.dt, 종가: Math.abs(n(r.close_pric) ?? 0), 등락률퍼센트: n(r.flu_rt), 거래량: n(r.trde_qty), 거래대금_억원: eok(r.trde_prica),
          ...(ok ? { 외국인_억원: eok(r.for_netprps), 기관_억원: eok(r.orgn_netprps), 개인_억원: eok(r.ind_netprps) } : {}),
        })),
      };
    },
  },
  {
    name: "stock_news",
    title: "종목 뉴스·공시·텔레그램",
    description: "국내 종목 하나의 최근 뉴스, DART 공시, 텔레그램 채널 언급을 한 번에.",
    props: { stock: P_STOCK, days: { type: "integer", minimum: 1, maximum: 14, description: "며칠 안 (기본 3)" } },
    required: ["stock"],
    run: async (a) => {
      const s = await findStock(str(a.stock));
      const days = lim(a.days, 3, 14);
      const q = encodeURIComponent(s.name);
      const [nw, ds, tg] = await Promise.all([
        soft(`/feed/news?q=${q}&days=${days}&display=30`),
        soft(`/feed/disclosures/${s.code}?days=${Math.max(days, 30)}`),
        soft(`/channels/search?q=${q}&minutes=${days * 1440}&limit=30`),
      ]);
      return {
        종목: s.name,
        뉴스: failed(nw) ?? arr(nw.items).slice(0, 30).map((x) => ({ 시각: kst(x.publishedAt), 제목: x.title, 언론사: x.press, 요약: cut(x.summary, 200), 링크: x.link })),
        공시_최근30일: failed(ds) ?? arr(ds.items).slice(0, 25).map((x) => ({ 날짜: x.receiptDate, 제목: x.reportName, 낸곳: x.filerName, 링크: x.url })),
        텔레그램: failed(tg) ?? arr(tg.hits).map(tgOf),
      };
    },
  },
  {
    name: "stock_finance",
    title: "종목 실적·리포트",
    description: "국내 종목의 연간·분기 실적, 추정 실적, 배당, 증권사 목표주가 변화와 최근 리포트 요지.",
    props: { stock: P_STOCK },
    required: ["stock"],
    run: async (a) => {
      const s = await findStock(str(a.stock));
      const [f, op, rp] = await Promise.all([soft(`/feed/finance/${s.code}`), soft(`/market/opinion/${s.code}`), soft(`/market/reports/${s.code}`)]);
      const est = f.estimate;
      return {
        종목: s.name,
        분기실적: failed(f) ?? arr(f.quarters).map((q) => ({ 분기: q.label, 매출_억원: r2(q.revenue), 영업이익_억원: r2(q.operatingProfit), 순이익_억원: r2(q.netIncome), 영업이익률퍼센트: r2(q.margin), 영업이익_전년비퍼센트: r2(q.yoy) })),
        연간과추정: arr(est?.columns).map((c) => ({ 기간: c.period, 매출_억원: c.revenue, 영업이익_억원: c.operatingProfit, 순이익_억원: c.netIncome, EPS_원: c.eps, PER: c.per, ROE퍼센트: c.roe, 부채비율퍼센트: c.debtRatio })),
        추정일: est?.estimatedAt,
        배당: f.dividend && { 수익률퍼센트: f.dividend.yieldRate, 주당_원: f.dividend.perShare },
        증권사의견: failed(op) ?? arr(op.items).slice(0, 15).map((x) => ({ 날짜: x.date, 증권사: x.broker, 의견: x.stance, 목표가: x.goalPrice, 이전목표가: x.prevGoalPrice })),
        리포트: failed(rp) ?? arr(rp.reports).slice(0, 6).map((x) => ({ 날짜: x.date, 증권사: x.broker, 제목: x.title, 목표가: x.goal, 요지: cut(x.body, 700) })),
      };
    },
  },
  {
    name: "stock_ranking",
    title: "종목 순위",
    description: `국내 종목 순위표. 누적등락률·외국인순매수·주포순매수·주포외국인순매수는 days 로 기간을 정한다. ${LEDGER}`,
    props: {
      kind: { type: "string", enum: Object.keys(RANKS), description: "무엇으로 줄 세울지" },
      days: { type: "integer", enum: [1, 5, 10, 20, 60], description: "기간 (기본 5)" },
      limit: P_LIMIT(30, 100),
    },
    required: ["kind"],
    run: async (a) => {
      const k = RANKS[str(a.kind)];
      if (!k) throw new Error(`없는 순위입니다. 고를 수 있는 것: ${Object.keys(RANKS).join(", ")}`);
      const limit = lim(a.limit, 30, 100);
      const span = [1, 5, 10, 20, 60].includes(Number(a.days)) ? Number(a.days) : 5;
      const path = k.path(Math.max(limit, 20), span);
      const d = await get(path);
      return {
        순위표: k.label,
        기간_일: /span=|days=/.test(path) ? span : undefined,
        종목: arr(d.rows).slice(0, limit).map((r, i) => ({ 순위: i + 1, ...rowOf(r), 순매수_억원: r.netEok, 누적등락률퍼센트: r2(r.cum ?? r.cumRate ?? r.cum_rt) ?? undefined })),
      };
    },
  },
  {
    name: "jradar",
    title: "J레이더",
    description: "VNTG 의 매수 후보 찾기. A = 조건 모두 통과, B = 하나 모자람, C = 관찰. 센 테마 + 외국인 수급 + 추세 조건으로 거른다. A·B 가 비어 있으면 「조건에 맞는 종목이 없는 날」이라는 뜻이다.",
    run: async () => {
      const d = await get("/jradar/scan");
      const one = (x: Any) => ({
        종목: x.name, 코드: x.code, 점수: x.score, 테마: x.themes, 현재가: x.now?.price, 등락률퍼센트: x.now?.changeRate,
        통과: arr(x.conds).filter((c) => c.pass).map((c) => `${c.label} ${c.value ?? ""}`.trim()),
        못넘은것: arr(x.conds).filter((c) => c.pass === false).map((c) => `${c.label} ${c.value ?? ""}`.trim()),
        계획: x.plan && { 기준가: x.plan.base, 손절가: x.plan.stop, 목표가: x.plan.target },
      });
      return {
        수급기준일: d.asOf,
        센테마: arr(d.hot).slice(0, 10).map((t) => ({ 이름: t.name, 수익률퍼센트: r2(t.ret), 시장대비: r2(t.excess) })),
        A: arr(d.A).map(one),
        B: arr(d.B).map(one),
        C: arr(d.C).map(one),
      };
    },
  },
  {
    name: "super_signal",
    title: "슈퍼신호등",
    description: "여러 조건에 동시에 걸려 추적 중인 종목과 편입 뒤 성적.",
    run: async () => {
      const d = await get("/signal/super");
      return {
        마지막훑은날: d.lastRunDate,
        종목: arr(d.entries).map((e) => ({
          종목: e.name, 코드: e.code, 편입일: e.addedDate, 편입가: e.addedPrice, 현재가: e.price, 편입뒤퍼센트: r2(e.sinceAdded), 점수: e.score,
          추적중: e.active, 걸린목록: arr(e.lists).map((l) => d.listLabels?.[l] ?? l),
        })),
      };
    },
  },
  {
    name: "signboard",
    title: "섹터 전광판",
    description: "벤티지가 만든 섹터 레이블별 평균 등락률과 상승/하락 종목 수, 레이블 안의 종목 등락률. label 을 주면 그 레이블만 자세히.",
    props: { label: { type: "string", description: "레이블 이름 일부 (예: 반도체, 희토류)" } },
    run: async (a) => {
      const q = str(a.label).toLowerCase();
      const ls = arr((await get("/rank/signboard/top")).labels);
      const hit = q ? ls.filter((l) => String(l.label).toLowerCase().includes(q)) : ls;
      if (q && hit.length === 0) throw new Error(`그런 레이블이 없습니다. 있는 것: ${ls.map((l) => l.label).join(", ")}`);
      return arr(hit).map((l) => ({
        레이블: l.label, 평균등락률퍼센트: r2(l.avg), 상승: l.up, 하락: l.dn,
        종목: (q ? arr(l.stocks) : arr(l.stocks).slice().sort((x, y) => (y.rate ?? -99) - (x.rate ?? -99)).slice(0, 3)).map((s) => `${s.name} ${r2(s.rate) ?? "-"}%`),
      }));
    },
  },
  {
    name: "my_themes",
    title: "내 태그",
    description: "벤티지가 직접 만든 테마(내 태그)의 오늘 등락률. theme 을 주면 구성종목까지. 종목은 시총 1,000억 이상만 잡힌다.",
    props: { theme: { type: "string", description: "태그 이름 일부" } },
    run: async (a) => {
      const q = str(a.theme).toLowerCase();
      const ts = arr((await get("/custom-themes")).themes);
      const hit = q ? ts.filter((t) => String(t.name).toLowerCase().includes(q)) : ts;
      if (q && hit.length === 0) throw new Error(`그런 태그가 없습니다. 있는 것: ${ts.map((t) => t.name).join(", ")}`);
      return hit
        .sort((x, y) => (y.simpleRate ?? -99) - (x.simpleRate ?? -99))
        .map((t) => ({
          태그: t.name, 시총가중등락률퍼센트: r2(t.changeRate), 단순평균퍼센트: r2(t.simpleRate), 상승: t.risingCount, 하락: t.fallingCount, 메모: cut(t.memo, 150) || undefined,
          종목: q ? arr(t.stocks).map((s) => ({ 종목: s.name, 코드: s.code, 현재가: s.price, 등락률퍼센트: s.changeRate, 거래대금_억원: s.tradeValue })) : undefined,
        }));
    },
  },
  {
    name: "closebet_picks",
    title: "종가베팅 후보",
    description: "종가베팅 화면의 후보. 체결강도·회전율·거래량갱신·조회순위·신고가·외국인·기관 중 많이 겹친 순서.",
    props: { limit: P_LIMIT(25, 60) },
    run: async (a) => {
      const d = await get("/rank/closebet-pick");
      const names: Record<string, string> = { strength: "체결강도", turn: "회전율", volume: "거래량갱신", inquiry: "조회순위", newHigh: "신고가", foreign: "외국인", inst: "기관" };
      const hits = (code: string) => Object.entries(d.cases ?? {}).filter(([, v]) => arr(v).includes(code)).map(([k]) => names[k] ?? k);
      return arr(d.rows)
        .map((r) => ({ 종목: r.name, 코드: r.code, 현재가: r.price, 등락률퍼센트: r.rate, 거래대금_억원: r.tv, 시총_억원: r.cap, 체결강도: r.strength, 걸린조건: hits(r.code) }))
        .sort((x, y) => y.걸린조건.length - x.걸린조건.length || (y.거래대금_억원 ?? 0) - (x.거래대금_억원 ?? 0))
        .slice(0, lim(a.limit, 25, 60));
    },
  },
  {
    name: "vi_today",
    title: "오늘 VI 발동",
    description: "오늘 변동성완화장치(VI)가 걸린 종목과 횟수.",
    run: async () =>
      Object.values((await get("/market/vi-today")).rows ?? {})
        .map((r: Any) => ({ 종목: r.name, 코드: r.code, 횟수: r.count, 마지막해제: r.releaseTime, 시가대비퍼센트: r.openChangeRate }))
        .sort((x, y) => y.횟수 - x.횟수)
        .slice(0, 80),
  },
  {
    name: "news_headlines",
    title: "주요 뉴스",
    description: "지금의 화제(여러 곳이 다룬 것 위주로 추린 것)와 증시 주요 뉴스.",
    run: async () => {
      const [t, m] = await Promise.all([soft("/feed/news/triage"), soft("/feed/news/main?size=20")]);
      return {
        지금의화제: failed(t) ?? arr(t.triage?.고른것).map((x) => ({ 시각: kst(x.시각), 제목: x.제목, 출처: x.출처, 이유: x.이유, 링크: x.링크 })),
        주요뉴스: failed(m) ?? arr(m.items).map((x) => ({ 시각: kst(x.at), 제목: x.title, 요약: cut(x.summary, 200), 언론사: x.press, 링크: x.link })),
      };
    },
  },
  {
    name: "telegram_news",
    title: "텔레그램 채널 글",
    description:
      "벤티지가 구독하는 주식 텔레그램 채널의 글. query 를 주면 모든 수집 채널에서 그 말을 찾고, room 을 주면 그 방의 최근 글, 둘 다 없으면 주요 방의 최근 글을 시간순으로. 확인 안 된 소문이 섞여 있으니 출처 채널을 밝힌다.",
    props: {
      query: { type: "string", description: "찾을 말. 쉼표로 여럿 (하나라도 걸리면 나온다)" },
      room: { type: "string", description: "방 이름 일부 (예: 한지영, 요약하는 고잉)" },
      minutes: { type: "integer", minimum: 10, maximum: 10080, description: "몇 분 안의 글 (기본 180, 최대 7일)" },
      limit: P_LIMIT(40, 100),
    },
    run: async (a) => {
      const limit = lim(a.limit, 40, 100);
      const minutes = Math.max(10, lim(a.minutes, 180, 10_080));
      if (str(a.query)) {
        const d = await get(`/channels/search?q=${encodeURIComponent(str(a.query))}&minutes=${minutes}&limit=${Math.max(limit, 5)}`);
        return { 훑은글: d.scanned, 글: arr(d.hits).slice(0, limit).map(tgOf) };
      }
      const rooms = arr((await get("/channels/major-rooms")).rooms);
      const q = str(a.room).toLowerCase();
      if (q) {
        const r = rooms.find((x) => String(x.name).toLowerCase().includes(q));
        if (!r) throw new Error(`그런 방이 없습니다. 있는 방: ${rooms.map((x) => x.name).join(", ")}`);
        const d = await get(`/channels/major-room/${encodeURIComponent(r.id)}?limit=${limit}`);
        return { 방: r.name, 글: arr(d.messages).slice(-limit).reverse().map(tgOf) };
      }
      const since = Date.now() - minutes * 60_000;
      const all = await Promise.all(rooms.map((r) => soft(`/channels/major-room/${encodeURIComponent(r.id)}?limit=30`)));
      const msgs = all.flatMap((d) => arr(d.messages)).filter((m) => Date.parse(m.at) >= since).sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
      return { 방목록: rooms.map((r) => r.name), 기간_분: minutes, 전체글수: msgs.length, 글: msgs.slice(0, limit).map(tgOf) };
    },
  },
  {
    name: "telegram_buzz",
    title: "텔레그램 급증 화제",
    description: "텔레그램 채널들에서 평소보다 갑자기 많이 나온 말과 종목 (최근 12시간 대 지난 7일).",
    props: { limit: P_LIMIT(30, 100) },
    run: async (a) => {
      const d = await get("/signal/buzz/board");
      return arr(d.rows).slice(0, lim(a.limit, 30, 100)).map((r) => ({ 말: r.term, 종류: r.kind === "stock" ? "종목" : "주제", 최근12시간: r.recent, 평소: r2(r.baseline), 몇배: r2(r.ratio), 채널수: r.channels }));
    },
  },
  {
    name: "calendar",
    title: "증시 일정",
    description: "앞으로의 증시 일정 — 경제지표, 휴장, 실적, 공모, 만기 등.",
    props: { days: P_LIMIT(14, 90) },
    run: async (a) => arr((await get(`/calendar/upcoming?days=${lim(a.days, 14, 90)}`)).events).map((e) => ({ 날짜: e.date, 시각: e.time, 제목: e.title, 종류: e.kind, 나라: e.country, 메모: cut(e.memo ?? e.note, 150) || undefined })),
  },
  {
    name: "daily_report",
    title: "데일리 리포트",
    description: "VNTG 가 발행한 시황 리포트 본문과 체크포인트. 기본은 가장 최근 판. 날짜와 판을 고를 수 있다.",
    props: { date: { type: "string", description: "YYYY-MM-DD" }, edition: { type: "string", description: "판 이름 (예: morning, midday). date 와 같이 준다" } },
    run: async (a) => {
      const q = new URLSearchParams();
      if (DATE.test(str(a.date))) q.set("date", str(a.date));
      if (/^[\w-]{1,30}$/.test(str(a.edition))) q.set("edition", str(a.edition));
      const d = await get(`/report/published?${q}`);
      const r = d.report;
      return {
        판: r ? `${r.date} ${r.label}` : null,
        발행: r && kst(r.publishedAt),
        본문: r ? r.summary?.text : "그 판은 없습니다. 아래 목록에서 고르세요",
        체크포인트: arr(r?.summary?.checkpoints).map((c) => ({ 대상: c.label, 방향: c.direction, 이유: c.reason })),
        있는판: arr(d.recent).map((x) => `${x.date} ${x.edition}`),
      };
    },
  },
  {
    name: "journal",
    title: "매매일지",
    description: "벤티지가 쓴 매매일지 — 그날의 판단, 배운 점, 내일 계획, 실수, 기분, 시황보드 메모. 매매 금액·수량·보유종목은 주지 않는다.",
    props: { days: P_LIMIT(7, 60), date: { type: "string", description: "YYYY-MM-DD — 주면 그날과 그날 시황보드만" } },
    run: async (a) => {
      const d = await get("/journal");
      const want = DATE.test(str(a.date)) ? str(a.date) : "";
      const tag = (list: Any, k: Any) => arr(list).find((t) => t.key === k)?.label ?? k;
      /* ⚠️ 필요한 칸만 **골라서** 낸다 — trades·orders 에 체결 금액과 수량이 있다. 통째로 펼치지 말 것 */
      const one = (e: Any) => ({
        날짜: e.date, 태도: e.stance === "watch" ? "관망" : e.stance === "trade" ? "매매" : e.stance, 한일: e.what, 까닭: e.why, 배운점: e.lesson, 내일: e.tomorrow,
        실수: arr(e.mistakes).map((k) => tag(d.mistakeTags, k)), 기분: tag(d.moodTags, e.mood), 관망이유: arr(e.watchReasons).map((k) => tag(d.watchTags, k)),
        원칙지킴: e.followedRules, 어긴원칙: e.brokenRule || undefined,
      });
      const es = arr(d.entries);
      if (!want) return es.slice().sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, lim(a.days, 7, 60)).map(one);
      const b = await soft(`/journal/board/${want}`);
      const e = es.find((x) => x.date === want);
      return { 일지: e ? one(e) : "그날 쓴 일지가 없습니다", 시황보드: failed(b) ?? arr(b.notes).map((x) => ({ 구분: x.side === "pos" ? "호재" : x.side === "neg" ? "악재" : x.side, 분류: x.category, 내용: x.text, AI초안: x.ai || undefined })) };
    },
  },
  {
    name: "daily_routine",
    title: "하루 루틴",
    description: "벤티지가 정한 하루 할 일과 오늘 한 것.",
    run: async () => {
      const d = await get("/routine");
      const checks = (d.checks ?? {}) as Record<string, Any>;
      return { 날짜: d.date, 할일: arr(d.items).filter((i) => !i.archived).map((i) => ({ 때: i.slot, 시각: i.at, 할일: i.label, 했음: checks[i.id]?.done === true })) };
    },
  },
  {
    name: "us_market",
    title: "미국 시장",
    description: "미국 관심 섹터별 평균과 종목 시세, 거래대금 상위 종목. group 을 주면 그 섹터 종목을 전부.",
    props: { group: { type: "string", description: "미국 섹터 그룹 이름 일부 (예: 반도체)" } },
    run: async (a) => {
      const q = str(a.group).toLowerCase();
      const [w, rk] = await Promise.all([get("/us-watch"), q ? Promise.resolve({}) : soft("/market/us-rank")]);
      const gs = arr(w.groups);
      const hit = q ? gs.filter((g) => String(g.name).toLowerCase().includes(q)) : gs;
      if (q && hit.length === 0) throw new Error(`그런 그룹이 없습니다. 있는 것: ${gs.map((g) => g.name).join(", ")}`);
      const st = (s: Any) => ({ 종목: s.name, 티커: s.symbol, 가격_달러: s.price, 등락률퍼센트: r2(s.changeRate), 장외등락률퍼센트: r2(s.afterChangeRate) ?? undefined, 거래량_전일비: r2(s.volumeVsPrev) });
      return {
        시세시각: w.quotedAt ? kst(new Date(w.quotedAt).toISOString()) : undefined,
        섹터: hit.map((g) => ({
          이름: g.name, 평균등락률퍼센트: r2(g.changeRate), 상승: g.rising, 하락: g.falling,
          종목: q ? arr(g.stocks).map(st) : arr(g.stocks).slice().sort((x, y) => Math.abs(y.changeRate ?? 0) - Math.abs(x.changeRate ?? 0)).slice(0, 4).map((s) => `${s.name} ${r2(s.changeRate)}%`),
        })),
        거래대금상위: q ? undefined : (failed(rk) ?? arr((rk as Any).rows).slice(0, 25).map((r) => ({ 종목: r.name, 티커: r.symbol, 가격_달러: r.price, 등락률퍼센트: r.rate, 업종: r.industry }))),
      };
    },
  },
  {
    name: "us_stock",
    title: "미국 종목",
    description: "미국 종목 하나의 시세, 52주 고저, 시총, 목표주가.",
    props: { symbol: { type: "string", description: "티커 (예: NVDA)" } },
    required: ["symbol"],
    run: async (a) => {
      const sym = str(a.symbol).toUpperCase();
      if (!/^[A-Z][A-Z.\-]{0,9}$/.test(sym)) throw new Error("티커를 영문으로 적어 주세요 (예: NVDA)");
      const [q, c] = await Promise.all([get(`/us-kiwoom/quote/${encodeURIComponent(sym)}`), soft(`/market/us-consensus/${encodeURIComponent(sym)}`)]);
      const abs = (v: unknown) => { const x = n(v); return x === null ? null : Math.abs(x); };
      const cs = c.consensus;
      return {
        종목: q.stk_nm, 티커: q.stk_cd, 가격_달러: abs(q.cur_prc), 등락률퍼센트: n(q.flu_rt), 업종: q.sm_inds_cd,
        "52주최고_달러": abs(q["52wk_hgst_pric"]), "52주최저_달러": abs(q["52wk_lwst_pric"]), /* mac 은 **천 달러**다 — 주식수×주가로 검산 (2026-12-28) */ 시총_억달러: n(q.mac) === null ? null : Math.round((n(q.mac) as number) / 100_000),
        목표주가_달러: failed(c) ?? (cs ? { 평균: cs.targetMean, 최고: cs.targetHigh, 최저: cs.targetLow, 추천점수_5점만점: cs.recommMean } : null),
      };
    },
  },
];

function tgOf(m: Any) {
  return { 시각: kst(m.at), 채널: m.channelName ?? m.channel, 글: cut(m.text, 900), 링크: m.link ?? undefined };
}
