import type { KiwoomClient } from "./kiwoomClient.js";
import { usMajorIndices } from "./usMajor.js";
import { evaluateThemes, listThemes, toCustomThemeDigest } from "./customThemes.js";
import { getTradeStats, toTradeDigest } from "./tradeStats.js";
import { peekWebResearch, runWebResearch, toResearchDigest } from "./webResearch.js";
import { describeBreadth, listBreadth, toPoints } from "./breadthStore.js";
import { listSectorFlow, sectorFlowStats, toSectorFlowDigest } from "./sectorFlowStore.js";
import { flowSums, flowToday, type FlowSums } from "./dailyStore.js";
import { themeChart } from "./themeChart.js";
import { dayInfo, isTradingDate, isTradingDay } from "./tradingDay.js";
import { checkReport } from "./reportCheck.js";
import { evaluateMarket, toMarketSignalDigest } from "./marketSignal.js";
import { indexDailySeries, listSuperSignal } from "./superSignal.js";
import { mainNews } from "./naverMainNews.js";
import { getSection } from "./marketOverview.js";
import type { IndexCard, MarketFlow, StockRow, HighLow } from "./marketOverview.js";
import type { GlobalQuote } from "./globalMarket.js";
import { sectorNews } from "./newsDisclosure.js";
import { upcomingEvents } from "./calendar.js";
import { discussionRanking, marketCalendar, naverBriefings } from "./naverMarket.js";
import { marksStats } from "./stockMarks.js";
import { getStockIndex } from "./stockListCache.js";
import { todayDartEvents, toDartDigest } from "./dartEvents.js";
import { getTrackedWatchlist } from "./watchTracking.js";
import { buildMarketDrivers } from "./reportBuilder.js";
import { isClaudeConfigured, summarize } from "./summarize.js";
import { listWatchlist } from "./watchlist.js";
import {
  CHECKPOINT_RULE,
  checkpointRule,
  parseCheckpoints,
  stripCheckpointSection,
  type Checkpoint,
} from "./checkpoints.js";
import { noopProgress, type ProgressReporter } from "./reportProgress.js";

/**
 * 데일리 리포트 최상단의 "AI 정리".
 *
 * 원칙 두 가지:
 *  1) **토큰을 아낀다.** 원본 JSON을 통째로 넣지 않고 숫자와 제목만 추려서 텍스트로 만든다.
 *     기사 본문은 절대 넣지 않는다 (저작권 + 토큰 낭비).
 *  2) **매매 추천을 시키지 않는다.** 이 앱은 조회 전용이고, 사실 정리와 자금 흐름 해석까지만 맡긴다.
 *     "무엇을 사라"가 아니라 "무슨 일이 있었고 돈이 어디로 움직였나"를 요구한다.
 */

export interface AiSummary {
  text: string | null;
  /** 요약을 만들 때 쓴 데이터의 기준 시각 */
  basedOn: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  error?: string;
  /** 프롬프트에 실제로 들어간 요약본 — 무엇을 보고 판단했는지 확인용 */
  digest?: string;
  /** 발행 뒤 기계가 고친 것 (`reportCheck`) — 없으면 안 적는다 */
  fixes?: string[];
  /**
   * 며칠 뒤 실제 결과와 대조할 예측.
   * 본문에서 뽑아 구조화해 둔다 — 자유 텍스트로 두면 기계가 채점할 수 없다.
   */
  checkpoints?: Checkpoint[];
}

function fmt(n: number): string {
  return n.toLocaleString("ko-KR");
}

/**
 * **금액은 값마다 단위를 붙인다** (2026-10-22 — 벤티지: "오늘 외국인은 코스피에서
 * 3896억을 팔았어. 전수 재 검사 해라 로직 좀").
 *
 * 10/22 석간이 「외국인은 코스피에서 **36억 9,200만 원**을 팔았고」라고 썼다. 원시값을
 * 찍어 보니 `frgnr_netprps: "-3896"` — **억원이 맞았고 데이터는 멀쩡했다.** AI 가 그
 * 숫자를 **백만원으로 읽어** 100 배 작게 적은 것이다. 그날 네 값(코스피 외인·기관,
 * 코스닥 외인·기관)이 전부 같은 비율로 틀어져 있었으니 우연이 아니다.
 *
 * 왜 그랬나 — 단위가 **블록 제목에만** 있었다. 「[투자자 순매수, 억원]」 아래로
 * `-3,692` 같은 맨 숫자가 줄줄이 오면, 제목 한 줄과 숫자 수십 개 사이에서 제목이 진다.
 *
 * **이게 두 번째다.** 9월에 관심종목 블록이 같은 병을 앓았고(한미반도체 외인 5일
 * −4,300억이 「−434,168억원」으로 나갔다) 그때는 그 블록만 `eok()` 로 고쳤다. 블록
 * 하나씩 고치는 방식이 틀렸던 것이다 — 금액이면 **어디서든** 값에 단위가 붙어야 한다.
 */
function eokAmt(n: number): string {
  return joEok(n);
}

/**
 * **조·억으로 끊어서 준다** (2026-10-23 — 벤티지: "아직도 데일리 리포트 단위가 안맞네").
 *
 * 10/22 에 값마다 「억」을 붙였는데도 10/23 석간이 **기관 순매수 7,696억을 「779억」**
 * 이라 썼다. 열 배다. 단위는 붙어 있었으니 이번엔 **환산하다 자릿수를 흘린 것**이다 —
 * 출력 규칙의 「금액은 조·억으로 끊어 써라」를 AI 가 제 손으로 적용하면서.
 *
 * 그래서 **환산할 일 자체를 없앤다.** 재료를 이미 끊어진 모양으로 주면 AI 가 할 일은
 * 옮겨 적는 것뿐이다:
 *
 *     -11,028억   →   -1조 1,028억
 *
 * 산수를 시키지 않는 것이 「틀리지 마라」고 적는 것보다 낫다. 같은 자리에서 두 번
 * 틀렸으면 지시를 더 쓸 게 아니라 **시킬 일을 줄여야 한다.**
 */
export function joEok(n: number): string {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(Math.round(n));
  if (a >= 10_000) {
    const jo = Math.floor(a / 10_000);
    const rest = a % 10_000;
    return rest === 0 ? `${sign}${jo}조억`.replace("조억", "조") : `${sign}${jo}조 ${rest.toLocaleString("ko-KR")}억`;
  }
  return `${sign}${a.toLocaleString("ko-KR")}억`;
}

function pct(n: number): string {
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/** 오늘 판(조간/장중/석간) — 캐시 키와 프롬프트 맥락에 쓴다 */
function edition(now = new Date()): string {
  const h = now.getHours();
  if (h < 7) return "전일 석간";
  if (h < 12) return "조간(장 시작 전)";
  if (h < 16) return "장중";
  return "석간(장 마감 후)";
}

/**
 * 리포트 데이터를 사람이 읽는 짧은 텍스트로 압축한다.
 * 이게 곧 프롬프트 본문이라, 여기서 토큰이 결정된다.
 */
/**
 * 오늘 장이 이미 열렸는가.
 *
 * 키움은 장 시작 전에도 응답을 주는데, 등락률·상승종목수가 전부 0으로 온다.
 * 그걸 그대로 넘기면 AI가 "오늘 상승 0 / 하락 0"을 사실로 읽고
 * **"데이터가 없어 판단 불가"라는 문장을 성실하게 써낸다.** 실제로 조간 리포트의
 * 한 섹션이 통째로 그 말로 채워졌다.
 *
 * 그래서 시각으로 짐작하지 않고 **받은 데이터로 판정한다** — 지수가 전부 0이면
 * 아직 거래가 없는 것이다. 공휴일에도 자동으로 맞는다.
 */
function hasTradedToday(indices: IndexCard[]): boolean {
  if (indices.length === 0) return false;
  /*
   * ⚠️ **시각도 본다** (2026-12-29). 새벽 6시에 코스피·코스닥은 0 인데 **선물 카드에 어제 등락률이 남아** 있어
   * 「거래했다」로 읽혔다 — 그래서 조간에 「오늘 0.00%」가 실리고 「전일」 경고가 통째로 빠졌다.
   */
  if (isPreOpen()) return false;
  return indices.some((i) => i.changeRate !== 0 || i.rising > 0 || i.falling > 0);
}

/** 거래일인데 아직 09:00 전 */
function isPreOpen(now = new Date()): boolean {
  return isTradingDay(now) && new Date(now.getTime() + 9 * 3600_000).getUTCHours() < 9;
}

const signed = (v: number, d = 2) => `${v > 0 ? "+" : ""}${v.toFixed(d)}`;

/**
 * 값·등락폭·등락률을 **따로** 적는다 — 하나만 주면 AI 가 p 와 % 를 섞는다(「VIX +5.47p」, 실제는 +5.47% · +0.81p).
 */
function moveOf(price: number | null, change: number | null, rate: number | null): string {
  const bits = [change === null ? "" : `등락폭 ${signed(change)}p`, rate === null ? "" : `등락률 ${signed(rate)}%`].filter(Boolean);
  return `${price === null ? "" : price}${bits.length > 0 ? ` (${bits.join(", ")})` : ""}`.trim();
}
/** VIX 는 원래 하루 5%씩 움직인다. 수준을 같이 적어 「급등」으로 읽지 않게 한다 */
function vixLevel(label: string, price: number | null): string {
  if (!/VIX/i.test(label) || price === null) return "";
  return price < 20 ? " [20 아래 = 평온한 수준]" : price < 30 ? " [20~30 = 경계 수준]" : " [30 위 = 공포 수준]";
}

const EVENT_KEY = /배당락|배당기준|휴장|폐장|개장|만기|리밸런싱|정기변경|서머타임/;

/**
 * **조간 맨 위에 늘 붙는 줄들** — 야간선물과 오늘의 증시 일정(배당락·휴장·만기).
 * AI 에게 「꼭 써라」고 해도 빠뜨린다(12/29 — 재료에 둘 다 있었는데 글에 없었다). 그래서 서버가 직접 적는다.
 */
export async function morningHead(): Promise<string> {
  const k = new Date(Date.now() + 9 * 3600_000);
  const today = k.toISOString().slice(0, 10);
  const out: string[] = [];
  const nf = (await usMajorIndices().catch(() => null))?.nightFutures;
  if (nf && nf.price !== null) {
    /* 야간장은 06:00 에 닫힌다. 그 뒤의 시각은 「받은 시각」일 뿐이라 마감으로 적는다 */
    const hm = k.getUTCHours() * 100 + k.getUTCMinutes();
    const at = hm >= 605 && hm < 1800 ? "야간장 마감(06:00)" : nf.quotedAt ? new Date(nf.quotedAt + 9 * 3600_000).toISOString().slice(5, 16).replace("T", " ").replace("-", "/") : "";
    out.push(`- **코스피 야간선물** ${nf.price.toFixed(2)}${nf.changeRate === null ? "" : ` (${nf.change === null ? "" : `${signed(nf.change)}p, `}${signed(nf.changeRate)}%)`}${at ? ` · ${at} 기준` : ""}`);
  } else out.push("- **코스피 야간선물** 값을 못 받았다");

  const names = new Set<string>();
  for (const e of await upcomingEvents(0).catch(() => []))
    if (e.date === today && e.kind !== "personal" && (e.kind === "holiday" || e.kind === "deriv" || EVENT_KEY.test(e.title))) names.add(`${e.time ? `${e.time} ` : ""}${e.title}`);
  const cal = await marketCalendar(today, today).catch(() => null);
  for (const e of cal?.events ?? []) if (e.date === today && e.category === "expiration") names.add(e.title);
  out.push(`- **오늘 증시 일정** ${names.size > 0 ? [...names].join(" · ") : "배당락·휴장·만기 없음"}`);

  /* 내일부터 쉬나 — 평일인데 장이 안 서는 날만 알린다 */
  const off: string[] = [];
  for (let i = 1; i <= 3; i += 1) {
    const d = new Date(k.getTime() + i * 86_400_000);
    const ymd = d.toISOString().slice(0, 10);
    if (d.getUTCDay() % 6 !== 0 && !isTradingDate(ymd)) off.push(`${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8))}`);
  }
  if (off.length > 0) out.push(`- **국내 휴장** ${off.join(", ")}`);
  return `## 오늘 장 전 체크\n${out.join("\n")}\n\n`;
}

/** 종목 5일 수급 — 재료에 없으면 AI 가 지어낸다(2027-01-01 석간 LG씨엔에스 「-18억」, 실제 +677억) */
function supplyText(f: FlowSums | undefined): string {
  if (!f || (f.fgn === null && (f.org ?? null) === null)) return " · 5일 수급 자료 없음";
  const v = (x: number | null | undefined) => (x === null || x === undefined ? "자료 없음" : eokAmt(x));
  return ` · 5일 누적 외국인 ${v(f.fgn)} / 기관 ${v(f.org)}${f.last ? ` (${f.last.slice(4, 6)}/${f.last.slice(6)} 까지)` : ""}`;
}

/** **쉬는 날 판의 맨 위 줄** — 값이 어느 날 것인지와 다음 거래일. AI 에게 맡기지 않는다 (2027-01-01) */
export function holidayHead(now = new Date()): string {
  const di = dayInfo(now);
  if (di.trading) return "";
  const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}(${"일월화수목금토"[new Date(`${s}T12:00:00+09:00`).getUTCDay()]})`;
  return `## 오늘은 휴장일\n- **시세·수급 기준일** ${md(di.base)} 마감값\n- **다음 거래일** ${md(di.next)}\n\n`;
}

/** 직전 거래일 **하루치** — 지수·투자자 합계·업종별 외국인(대표 종목 붙임) */
async function lastSessionLines(client: KiwoomClient, flowDays: Awaited<ReturnType<typeof listSectorFlow>>): Promise<string[]> {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const lines: string[] = [];
  const last = (await listBreadth(5).catch(() => [])).filter((r) => r.date < today).sort((a, b) => a.date.localeCompare(b.date)).pop();
  if (last) {
    lines.push(`\n[직전 거래일(${last.date}) 하루치 — 정규장 마감]`);
    /* 지수는 업종일봉의 확정 종가로 — 폭 기록은 마감 직전에 찍혀 조금 다르다(12/28 5,141.45 vs 5,139.09) */
    const closeOf = async (code: string, m: typeof last.kospi) => {
      const c = (await indexDailySeries(client, code).catch(() => [])).filter((x) => x.date <= last.date.replace(/-/g, ""));
      const [p, q] = [c[c.length - 1], c[c.length - 2]];
      return p && q && p.date === last.date.replace(/-/g, "") ? `${fmt(p.close / 100)} ${pct((p.close / q.close) * 100 - 100)}` : `${fmt(m.price)} ${pct(m.changeRate)}`;
    };
    for (const [nm, m, code] of [["코스피", last.kospi, "001"], ["코스닥", last.kosdaq, "101"]] as const)
      lines.push(`${nm} ${await closeOf(code, m)} · 상승 ${m.rising} / 하락 ${m.falling} · 외국인 ${eokAmt(m.foreign)} / 기관 ${eokAmt(m.institution)} / 개인 ${eokAmt(m.individual)}`);
  }
  const day = flowDays[flowDays.length - 1];
  if (day && day.date < today) {
    const st = sectorFlowStats([day], "foreign", 1).filter((s) => s.today !== 0);
    const [ft, idx] = await Promise.all([flowToday().catch(() => ({ day: "", rows: [] })), getStockIndex(client).catch(() => null)]);
    const same = ft.day.replace(/-/g, "") === day.date.replace(/-/g, "");
    const reps = (s: (typeof st)[number], dir: 1 | -1): string => {
      if (!same || !idx) return "";
      const mk = s.market === "kospi" ? "0" : "10";
      const xs = ft.rows
        .filter((r) => r.fgn * dir > 0 && idx.get(r.code)?.sectorName === s.name && idx.get(r.code)?.marketCode === mk)
        .sort((a, b) => (b.fgn - a.fgn) * dir)
        .slice(0, 3);
      return xs.length > 0 ? ` [${xs.map((r) => `${idx.get(r.code)!.name}(${r.code}) ${eokAmt(r.fgn / 100)}`).join(", ")}]` : "";
    };
    lines.push(`\n[업종별 외국인 — ${day.date} **하루치**, 대괄호는 그 업종 대표 종목]`);
    lines.push(`하루 순매수 상위: ${st.filter((s) => s.today > 0).slice(0, 3).map((s) => `${s.label} ${eokAmt(s.today)}${reps(s, 1)}`).join(" / ")}`);
    lines.push(`하루 순매도 상위: ${st.filter((s) => s.today < 0).slice(-3).reverse().map((s) => `${s.label} ${eokAmt(s.today)}${reps(s, -1)}`).join(" / ")}`);
  }
  return lines;
}

/** 시황 질문하기(askMarket)도 같은 다이제스트를 쓴다 */
/**
 * 네이버 블록을 어떻게 쓰나 (2026-09-16) — 모든 판(평일·조간·주말)에 붙는다.
 * 네이버 AI 브리핑은 **베끼지 않고 견준다.** 같은 재료를 다르게 읽었으면 그게 사용자가 알아야 할 것이다.
 */
const NAVER_RULE = `
<네이버 참고 블록>
- [경제지표·만기]가 있으면 확인할 것/체크포인트에서 **시각과 함께** 짚어라(예: "오늘 21:30 미국 소매판매 — 영향력 매우 높음").
- [개인 투자자 토론 급증]은 과열 신호다. 관심종목·슈퍼신호등·강한 테마와 겹치는 종목이 있으면 한 줄로 짚어라
  ("개인 관심이 몰린 곳 — 쏠림 주의"). 겹치는 게 없으면 언급하지 마라.
- [네이버 AI 시황 브리핑]이 있으면 **맨 끝에 「다른 눈」 한 줄**만 쓴다: 네이버 AI 가 무엇을 핵심으로 봤는지,
  우리 판단과 같은지 다른지. 그 문장을 옮겨 적지 말고, 다른 점이 없으면 "네이버 AI 도 같은 흐름으로 봤다" 한 줄.
</네이버 참고 블록>`;

export async function buildDigest(
  client: KiwoomClient,
  progress: ProgressReporter = noopProgress,
): Promise<string> {
  progress.start("market");
  const watchNames = (await listWatchlist().catch(() => [])).map((w) => w.name);

  const [idxSec, flowSec, moverSec, hiLoSec, globalSec, drivers, news, events, tracked] =
    await Promise.all([
      getSection("indices", client).catch(() => null),
      getSection("flow", client).catch(() => null),
      getSection("movers", client).catch(() => null),
      getSection("highLow", client).catch(() => null),
      getSection("global", client).catch(() => null),
      buildMarketDrivers(client, { topN: 5 }).catch(() => null),
      sectorNews({ majorOnly: true, perSector: 6, watchNames }).catch(() => null),
      upcomingEvents(7).catch(() => []),
      getTrackedWatchlist(client).catch(() => []),
    ]);

  progress.done("market", `지수 ${(idxSec?.data as unknown[] | undefined)?.length ?? 0}건`);
  // 뉴스도 위 Promise.all 에서 같이 받아 왔다. 따로 돌지 않으므로 여기서 닫는다
  progress.done("news", news ? `${news.sectors.length}개 분야` : "없음");

  const lines: string[] = [];
  /* 쉬는 날에도 지수·수급 칸엔 직전 거래일 값이 그대로 남아 있다 — 어느 날 것인지 맨 앞에 못박는다 (2027-01-01) */
  const di = dayInfo();
  if (!di.trading) lines.push(`[오늘은 국내 증시 휴장일이다. 아래 국내 지수·수급·테마·급등락은 전부 **직전 거래일(${di.base}) 값**이고, 오늘 거래된 것이 아니다. 다음 거래일은 ${di.next} 다]\n`);

  const indices = (idxSec?.data ?? []) as IndexCard[];
  const traded = hasTradedToday(indices);

  if (indices.length > 0) {
    if (traded) {
      lines.push("[지수]");
      for (const i of indices) {
        // 상승/하락 종목 수까지 넣어야 "지수는 올랐는데 개별주는 죽었다"를 판단할 수 있다
        lines.push(
          `${i.name} ${fmt(i.price)} ${pct(i.changeRate)} (상승 ${i.rising} / 하락 ${i.falling} / 상한 ${i.upperLimit} / 하한 ${i.lowerLimit})`,
        );
        // 장중 흐름 — 4개 지점으로 압축해서 "초반 강세 후 밀림" 같은 패턴을 읽게 한다
        if (i.sparkline.length >= 6) {
          const sp = i.sparkline;
          const seg = Math.floor(sp.length / 3);
          const at = (n: number) => sp[Math.min(n, sp.length - 1)];
          lines.push(`  장중: ${fmt(at(0))} → ${fmt(at(seg))} → ${fmt(at(seg * 2))} → ${fmt(sp[sp.length - 1])}`);
        }
      }
    } else {
      /*
       * 아직 거래 전. 등락률·상승종목수는 전부 0이라 넘겨봐야 해가 되므로 종가만 준다.
       * "오늘 데이터가 없다"는 사실을 프롬프트가 아니라 여기서 확실히 못박아야
       * AI가 0을 사실로 오해하지 않는다.
       */
      lines.push("[지수 — 직전 거래일 종가. 오늘은 아직 거래 전이라 당일 등락 데이터가 없다]");
      for (const i of indices) lines.push(`${i.name} ${fmt(i.price)}`);
      lines.push(
        "※ 오늘의 상승/하락 종목 수, 신고가/신저가는 존재하지 않는다.",
        "  그 항목들을 언급하거나 '데이터가 없어 판단 불가'라고 쓰지 마라. 아예 다루지 마라.",
        "※ 아래 국내 테마·수급 등락률은 전부 직전 거래일 값이다. 인용할 때마다 '전일'임을 밝혀라.",
      );
    }
  }

  const global = (globalSec?.data ?? []) as GlobalQuote[];
  if (global.length > 0) {
    lines.push("\n[글로벌·원자재·환율]");
    lines.push(
      global.filter((g) => g.changeRate !== null).map((g) => `${g.label} ${moveOf(g.price, g.change, g.changeRate)}${vixLevel(g.label, g.price)}`).join(", "),
    );
  }

  /*
   * 밤사이 미국 마감과 코스피 야간선물.
   *
   * 위 [글로벌] 은 **지수선물**이라 우리 시간 낮에도 움직인다. 그런데 조간에 답해야 할
   * 질문은 "밤사이 무슨 일이 있었나"이고, 그 답은 **미국 현물 마감값**과
   * **코스피 야간선물**이다 — 야간선물은 그 결과를 한국 지수로 환산해 준 값이라
   * 오늘 개장가의 예고편이다. 둘 다 지금까지 요약 입력에 없었다.
   *
   * 몇 줄이라 토큰 부담이 거의 없다.
   */
  try {
    const um = await usMajorIndices();
    if (um.nightFutures) {
      lines.push("\n[코스피 야간선물 — 미국장 시간대에 움직인 값. 오늘 개장가의 예고편]");
      lines.push(
        moveOf(um.nightFutures.price, um.nightFutures.change, um.nightFutures.changeRate),
      );
    }
    const rows = um.rows.filter((r) => r.price !== null);
    if (rows.length > 0) {
      lines.push("\n[미국 전일 마감 — 현물 지수·금리·유가]");
      lines.push(
        rows
          .map((r) => r.isRate ? `${r.label} ${r.price}% (${r.change === null ? pct(r.changeRate ?? 0) : `${signed(r.change, 3)}%p`})` : `${r.label} ${moveOf(r.price, r.change, r.changeRate)}${vixLevel(r.label, r.price)}`)
          .join(", "),
      );
    }
  } catch {
    // 이 블록이 없어도 요약은 나온다
  }

  const flow = (flowSec?.data ?? null) as MarketFlow | null;
  if (flow && traded) {
    /* 값마다 「억」 — 제목에만 적으면 AI 가 백만원으로 읽는다 (`eokAmt` 머리말) */
    lines.push("\n[투자자 순매수 — 숫자에 붙은 「억」이 단위다. 환산하지 마라]");
    lines.push(`코스피: 외국인 ${eokAmt(flow.kospi.foreign)} / 기관 ${eokAmt(flow.kospi.institution)} / 개인 ${eokAmt(flow.kospi.individual)}`);
    lines.push(`  (기관 세부) 금융투자 ${eokAmt(flow.kospi.financialInvestment)} / 투신 ${eokAmt(flow.kospi.investmentTrust)} / 연기금 ${eokAmt(flow.kospi.pensionFund)} / 사모 ${eokAmt(flow.kospi.privateFund)} / 보험 ${eokAmt(flow.kospi.insurance)}`);
    lines.push(`코스닥: 외국인 ${eokAmt(flow.kosdaq.foreign)} / 기관 ${eokAmt(flow.kosdaq.institution)} / 개인 ${eokAmt(flow.kosdaq.individual)}`);
  }

  /**
   * 총액 다음에 바로 업종별 이동을 붙인다.
   * "외국인 +2.3조"만 있으면 규모밖에 모르지만, 어느 업종에서 빼서 어디로 넣었는지가 붙으면
   * 같은 총액도 완전히 다르게 읽힌다.
   */
  progress.start("sector");
  const flowDays = await listSectorFlow(14).catch(() => []);
  if (!traded && isPreOpen()) lines.push(...(await lastSessionLines(client, flowDays)));
  const flowDigest = toSectorFlowDigest(flowDays);
  if (flowDigest) lines.push(flowDigest);
  progress.done("sector", `${flowDays.length}일 누적`);

  /*
   * 시장 전체 신호등. 개별 수치보다 먼저 "지금이 살 자리인가"를 한 줄로 준다.
   * 아래 항목들이 전부 이 판정의 근거이므로 여기 놓아야 읽는 순서가 맞다.
   */
  progress.start("signal");
  const marketSig = await evaluateMarket(client).catch(() => null);
  if (marketSig) {
    const sigDigest = toMarketSignalDigest(marketSig);
    if (sigDigest) lines.push(sigDigest);
  }
  progress.done("signal", marketSig ? `${marketSig.level} ${marketSig.score}점` : "판정 불가");

  /*
   * 슈퍼신호등 (2026-08-26 전면 개편) — **이 시스템의 핵심 관찰 대상**을 리포트 한가운데로.
   *
   * 일곱 목록 교집합에 걸린 초록을 매일 편입해 따라가는 목록이다. 리포트가 이걸 모르면
   * 「시스템이 지금 무엇을 가리키는가」를 말할 수 없다. 편입 시점 대비 수익·점수 변화·
   * 오늘의 편입/이탈, 그리고 체계 자체의 성적(5·20일 평균과 승률)까지 넘긴다.
   *
   * (같은 자리에 있던 미국↔국내 테마 연동은 뺐다 — 화면에서도 숨긴 안 쓰는 기능이었다)
   */
  progress.start("super");
  try {
    const sup = await listSuperSignal(client);
    const act = sup.entries.filter((e) => e.active !== false);
    const todayKst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const newly = sup.entries.filter((e) => e.addedDate === todayKst);
    const exitedToday = sup.entries.filter(
      (e) => e.active === false && (e.exits ?? []).some((x) => x.date === todayKst),
    );
    if (act.length + newly.length + exitedToday.length > 0) {
      lines.push("\n[슈퍼신호등 — 거래대금·등락률·외국인 연속매수 등 일곱 목록의 교집합에 걸린 초록 신호등 종목. 이 시스템의 핵심 관찰 목록]");
      const head: string[] = [`추적 ${act.length}종목`];
      if (newly.length > 0) head.push(`오늘 신규 편입: ${newly.map((e) => `${e.name}(${e.code})`).join(", ")}`);
      if (exitedToday.length > 0) head.push(`오늘 이탈: ${exitedToday.map((e) => e.name).join(", ")}`);
      lines.push(head.join(" · "));
      const supply = await flowSums(act.slice(0, 10).map((e) => e.code), 5).catch(() => new Map() as Awaited<ReturnType<typeof flowSums>>);
      for (const e of act.slice(0, 10)) {
        const daily = e.daily ?? [];
        const nowScore = daily.length > 0 ? daily[daily.length - 1].score : null;
        const scoreTxt =
          nowScore !== null && nowScore !== e.score
            ? `${e.score}점→지금 ${nowScore}점`
            : `${e.score}점`;
        lines.push(
          `${e.name}(${e.code}): ${e.addedDate} 편입(${scoreTxt}) · 목록 ${e.lists.length}곳 · ${e.seenCount}일째 · 편입가 대비 ${e.sinceAdded === null ? "-" : pct(e.sinceAdded)}${supplyText(supply.get(e.code))}`,
        );
      }
      const g = sup.grade.find((x) => x.label === "전체");
      if (g && (g.d5.n > 0 || g.d20.n > 0)) {
        lines.push(
          `체계 성적: 편입 5일 뒤 평균 ${g.d5.avg === null ? "-" : pct(g.d5.avg)} (${g.d5.n}건, 승률 ${sup.stats.win.d5.rate === null ? "-" : `${sup.stats.win.d5.rate.toFixed(0)}%`}) · 20일 뒤 ${g.d20.avg === null ? "-" : pct(g.d20.avg)} (${g.d20.n}건)`,
        );
      }
    }
    progress.done("super", `추적 ${act.length}종목`);
  } catch {
    progress.skip("super", "없음");
  }

  /* 전종목 마크 집계 (2026-09-16) — 「오늘 시장에 쌍끌이가 몇 종목인가」. 수뿐이라 짧다. 못 받으면 빠진다 */
  try {
    const ms = await marksStats();
    if (ms.day) {
      const d = (k: keyof typeof ms.counts) => (ms.prev ? ` (전일 ${ms.prev.counts[k]})` : "");
      lines.push(`\n[전종목 마크 집계 — ${ms.total}종목, ${ms.day} 마감 기준. 신호등 점수와 무관한 폭 지표]`);
      lines.push(
        `쌍끌이 ${ms.counts.twin}${d("twin")} · 외국인3칸 ${ms.counts.fgn3}${d("fgn3")} · 정배열 ${ms.counts.trend}${d("trend")} · 250일 신고가 ${ms.counts.newHigh250}${d("newHigh250")} · 쏠림 경보 ${ms.counts.hot}${d("hot")} · 탈락 경보 ${ms.counts.kill}${d("kill")}`,
      );
    }
  } catch {
    /* 빠진다 */
  }

  /*
   * 내가 만든 테마를 **키움 테마보다 먼저** 넣는다.
   *
   * 이게 이 기능의 본체다 — 키움 분류는 시장의 현재 관심사를 못 따라가고, 무엇보다
   * 내가 보는 관점이 아니다. 그런데 지금까지 `toCustomThemeDigest` 는 import 만 되어 있고
   * **호출된 적이 없었다.** 설계만 하고 배선이 빠진 채로 계속 발행돼서, 리포트에 내 테마가
   * 한 번도 들어가지 않았다.
   *
   * 개장 전에도 **넣는다.** 전에는 "스냅샷이 전부 0"이라고 보고 건너뛰었는데, 스냅샷은
   * 다음 개장까지 유지되므로 조간 시각에는 직전 거래일 종가와 실제 등락률을 이미 갖고 있다.
   * 데이터가 있는데 안 쓰고 있었던 것이다. (0짜리로 덮이는 경로는 marketSnapshot 에서 막았고,
   * 그래도 0이면 snap.traded 가 false 로 와서 아래에서 걸러진다)
   *
   * 다만 기준일이 다르므로 헤더에 "직전 거래일 종가 기준"을 못박아 넘긴다.
   */
  progress.start("theme");
  const custom = await evaluateThemes(client).catch(() => null);
  progress.done("theme", custom ? `테마 ${custom.themes.length}개` : "없음");
  if (custom?.traded) {
    // traded 는 지수 기준(오늘 거래 여부), custom.traded 는 스냅샷 기준(값이 살아 있는지)
    const tc = await themeChart(client, "mine", 20, true).catch(() => null);
    const flow = new Map<string, string>();
    for (const t of tc?.themes ?? []) if (t.flow) flow.set(t.key, `5일 누적 외국인 ${eokAmt(t.flow.fgn5)} / 기관 ${eokAmt(t.flow.org5)}`);
    const customDigest = toCustomThemeDigest(custom.themes, { previousClose: !traded, flow });
    if (customDigest) lines.push(customDigest);
  }

  // 테마·급등락·신고저는 전부 "당일" 값이라 거래 전에는 0이다. 넣으면 해만 된다.
  if (drivers && traded) {
    lines.push("\n[강한 테마]");
    for (const t of drivers.themes.up) {
      const why = t.reasons.length > 0 ? ` ← ${t.reasons[0].title}` : "";
      lines.push(`${t.name} ${pct(t.changeRate)} (${t.mainStock})${why}`);
    }
    lines.push("\n[약한 테마]");
    for (const t of drivers.themes.down) lines.push(`${t.name} ${pct(t.changeRate)}`);
    lines.push("\n[강한 업종]");
    for (const sec of drivers.sectors) lines.push(`${sec.market} ${sec.name} ${pct(sec.changeRate)}`);
  }

  /*
   * 수출입 동향 (2026-08-26 개편) — toTradeDigest 는 지금까지 **import 만 되고 한 번도
   * 불린 적이 없었다.** 관세청 월별 실측이 리포트에 안 들어가고 있던 것이다.
   * 월 단위 데이터라 매일 같은 값이지만, 그 해석(어느 업종의 실물이 좋아지고 있나)은
   * 시세·수급과 붙여 읽을 때 값이 있다 — 반복 서술은 프롬프트 규칙으로 막는다.
   */
  progress.start("trade");
  const trade = await getTradeStats().catch(() => null);
  const tradeDigest = trade && trade.items.length > 0 ? toTradeDigest(trade.items) : "";
  if (tradeDigest) lines.push(tradeDigest);
  progress.done("trade", trade?.items.length ? `${trade.items.length}품목` : "없음");

  const movers = (moverSec?.data ?? null) as { rising: StockRow[]; falling: StockRow[] } | null;
  if (movers && traded) {
    lines.push("\n[급등 상위]");
    lines.push(movers.rising.slice(0, 5).map((x) => `${x.name} ${pct(x.changeRate)}`).join(", "));
    lines.push("[급락 상위]");
    lines.push(movers.falling.slice(0, 5).map((x) => `${x.name} ${pct(x.changeRate)}`).join(", "));
  }

  const hiLo = (hiLoSec?.data ?? null) as HighLow | null;
  if (hiLo && traded) {
    // 신고가가 많으면 상승이 특정 종목에 그치지 않고 퍼졌다는 뜻
    lines.push("\n[250일 신고가/신저가]");
    lines.push(`신고가 ${hiLo.high.length}종목: ${hiLo.high.slice(0, 6).map((x) => x.name).join(", ")}`);
    lines.push(`신저가 ${hiLo.low.length}종목: ${hiLo.low.slice(0, 6).map((x) => x.name).join(", ")}`);
  }

  // 사용자 자신의 포지션 — 가장 중요한 맥락
  if (tracked.length > 0) {
    /*
     * ⚠️ **단위를 숫자마다 붙인다** (2026-09-16 — 벤티지: 데일리 리포트 AI 요약 "단위가 이상하게 표시되네").
     * `foreign5`·`inst5` 는 키움 ka10060 금액이라 **백만원**이다. 예전엔 단위 없이 넘겼는데 바로 위 블록 제목이
     * 「[투자자 순매수, 억원]」이라 AI 가 이것도 억으로 읽었다 — 한미반도체 외인 5일 약 −4,300억이
     * 「−434,168억원」(43조, 시총보다 크다)으로 나갔다. 억으로 바꿔서(÷100) 「억」을 붙인다.
     */
    const eok = (millionWon: number) => `${fmt(Math.round(millionWon / 100))}억`;
    lines.push("\n[사용자 관심종목 현황 — 외인·기관 5일 순매수는 억원]");
    for (const t of tracked.slice(0, 12)) {
      const ret = t.returnRate === null ? "-" : pct(t.returnRate);
      lines.push(`${t.name}(${t.code}) ${traded ? pct(t.changeRate) : "오늘 거래 전"} (편입가 대비 ${ret}) 외인5일 ${eok(t.foreign5)} / 기관5일 ${eok(t.inst5)}${t.trendPass ? " 정배열" : ""}`);
    }
  }

  if (events.length > 0) {
    lines.push("\n[다가오는 일정 7일]");
    /* 오늘의 배당락·휴장·만기가 잔일정에 밀려 잘리지 않게 앞에 세운다 */
    const first = (e: (typeof events)[number]) => (EVENT_KEY.test(e.title) || e.kind === "holiday" || e.kind === "deriv" ? 0 : 1);
    const top = [...events].sort((a, b) => first(a) - first(b)).slice(0, 12).sort((a, b) => a.date.localeCompare(b.date));
    for (const e of top) lines.push(`${e.date}${e.time ? " " + e.time : ""} ${e.title}`);
  }

  /*
   * **네이버 증권(개편판) 셋을 녹인다** (2026-09-16 — 벤티지: "비슷한 거 있다고 제끼지 말고 융합해서 업그레이드").
   * 못 받으면 조용히 빠진다 — 이 블록들이 없어도 리포트는 나온다.
   *
   * ① 경제지표·만기 — 사람이 적어 넣던 「FOMC 03시」 같은 것을 네이버 캘린더가 영향력·이전값과 함께 준다.
   * ② 네이버 AI 브리핑 — 우리 요약과 **견줄 거리**다(`NAVER_RULE`). 베끼게 두면 안 된다.
   * ③ 종목토론 급증 — 개인 투자자 관심이 몰리는 곳. 과열 경고의 재료(신호등 점수에는 안 들어간다).
   */
  try {
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 9 * 3600_000 + 3 * 86_400_000).toISOString().slice(0, 10);
    const cal = await marketCalendar(today, to);
    const key = cal.events.filter(
      (e) => (e.category === "economicIndicators" && /높음/.test(e.impact ?? "")) || e.category === "expiration",
    );
    if (key.length > 0) {
      lines.push("\n[경제지표·만기 — 앞으로 3일, 한국 시각, 네이버 캘린더]");
      for (const e of key.slice(0, 10)) {
        const nat = e.nation === "USA" ? "미국" : e.nation === "KOR" ? "한국" : e.nation ?? "";
        const info = e.info.filter((i) => i.value && i.value !== "-").map((i) => `${i.label} ${i.value}`).join(" · ");
        lines.push(`${e.date} ${e.time ?? ""} ${nat} ${e.title}${e.impact ? ` (영향력 ${e.impact})` : ""}${info ? ` — ${info}` : ""}`.replace(/\s+/g, " "));
      }
    }
  } catch {
    /* 네이버 캘린더를 못 받으면 빠진다 */
  }
  try {
    const b = await naverBriefings();
    if (b.latest) {
      lines.push("\n[네이버 AI 시황 브리핑 — 다른 눈, 참고용]");
      lines.push(`${b.latest.when} ${b.latest.title}`);
      lines.push(b.latest.summary.slice(0, 600));
    }
  } catch {
    /* 빠진다 */
  }
  try {
    const d = await discussionRanking();
    if (d.items.length > 0) {
      const idx = await getStockIndex(client).catch(() => null);
      lines.push("\n[개인 투자자 토론 급증 — 네이버 종목토론 TOP10, 순위(직전 순위)]");
      lines.push(
        d.items
          .slice(0, 10)
          .map((x) => `${x.rank}. ${x.name ?? idx?.get(x.code)?.name ?? x.code}${x.prevRank ? `(${x.prevRank})` : "(신규)"}`)
          .join(", "),
      );
    }
  } catch {
    /* 빠진다 */
  }

  /*
   * 네이버 금융 첫 화면의 주요 뉴스 (2026-08-26 개편) — 뉴스 수집이 커지면서
   * 「지금 시장이 크게 보고 있는 기사」를 따로 받게 됐다. 분야별 헤드라인과 성격이
   * 다르다: 이건 편집자가 고른 오늘의 핵심이다.
   */
  try {
    const main = await mainNews(8);
    if (main.length > 0) {
      lines.push("\n[주요 뉴스 — 네이버 금융 첫 화면]");
      for (const m of main) lines.push(`- ${m.title} (${m.press})`);
    }
  } catch {
    /* 없어도 분야별 헤드라인이 있다 */
  }

  if (news) {
    lines.push("\n[분야별 뉴스 헤드라인]");
    for (const sec of news.sectors) {
      const heads = sec.items.slice(0, 3).map((n) => `- ${n.title} (${n.coverage}개 매체)`);
      if (heads.length > 0) lines.push(`<${sec.label}>`, ...heads);
    }
  }

  return lines.join("\n");
}

const SYSTEM_RULES = `너는 한국 주식시장 데이터를 정리해 주는 애널리스트다. 아래 규칙을 지켜라.

- 주어진 데이터에 있는 사실만 쓴다. 없는 수치를 지어내지 마라.
- **특정 종목 매수/매도를 권하지 마라.** "무엇을 사라/팔아라"는 쓰지 않는다.
  대신 "무슨 일이 있었고, 돈이 어디로 움직였는가"를 설명한다.
- 지수 등락만 보지 말고 **상승/하락 종목 수, 신고가 종목 수**로 상승이 퍼진 것인지
  소수 대형주만 끌어올린 것인지 반드시 구분해라.
- **장중 흐름**(4개 지점)이 있으면 초반·중반·후반 중 어디서 힘이 실렸는지 짚어라.
- 한국어로, 군더더기 없이. 아래 항목만, 이 순서로 쓴다.
- **한글·숫자·기본 문장부호만 써라.** 일본어·한자를 섞지 마라 — 실제 발행분에
  「시장の 폭」이 나간 적이 있다. 섹션 제목은 아래 틀의 표기 그대로 쓴다.
- **숫자에 붙은 단위가 전부다. 다른 단위로 바꾸지 마라.** 재료가 「-3,896억」이면
  그대로 「3,896억 원 순매도」다. 「36억 9,200만 원」처럼 풀어 쓰면 **100배 틀린다** —
  10/22 석간이 실제로 그렇게 나갔다. 만원·백만원으로 환산하는 일은 **절대** 없다.
- 금액은 **조·억으로 끊어 써라** — 「1조 1,635억 원」이지 「11,635억 원」이 아니다.
  1조 미만이면 억으로만 쓴다. 억 단위 숫자가 10,000을 넘을 때만 조로 바꾼다.
- **분량 제한은 반드시 지켜라. 항목마다 최대 5문장, 전체 한글 2,600자를 넘기지 마라.**
  넘길 것 같으면 항목을 줄이지 말고 **문장을 줄여라.** 마지막 체크포인트 구획까지
  반드시 다 쓰고 끝내야 한다 — 중간에 잘리면 그 리포트는 쓸 수 없다.
  데이터가 많아졌으므로 나열하지 말고 **연결해라** — 같은 사실을 두 항목에서 반복하지 마라.
- 수치를 그대로 옮겨 적지 마라. 표에 있는 숫자는 화면에 이미 있다.
  **그 숫자가 무엇을 뜻하는지**만 쓴다.

<우선순위>
이 리포트의 중심축은 둘이다: **[슈퍼신호등]과 [내가 만든 테마].**
슈퍼신호등은 이 시스템이 기계적으로 골라 따라가는 종목들이고, 내 테마는 사용자의 관점이다.
데이터에 이 둘이 있으면 다른 어떤 항목보다 비중 있게 다뤄라.
키움 테마 분류는 참고이고, [출처: 인포스탁] 표시가 붙은 테마는 보조로만 쓴다.
</우선순위>

<연결>
좋은 리포트는 숫자를 옮겨 적는 게 아니라 **서로 다른 데이터를 잇는 것**이다. 예를 들면:
- 업종별 자금 흐름의 순위 변화 ↔ 그 업종에 속한 내 테마·슈퍼신호등 종목의 등락
- 주체 합의(여러 주체가 같은 방향) ↔ 그 업종이 강한 테마인지
- 슈퍼신호등 편입 종목의 업종 ↔ 오늘 그 업종의 수급·수출입 실물
- 수출입 증감률 ↔ 그 업종 시세가 실물을 따라가는지 앞서가는지
- 시장의 폭 ↔ 지수 등락 (지수만 오르고 폭이 좁으면 반드시 지적)
근거가 약하면 억지로 잇지 말고 "연결이 뚜렷하지 않다"고 써라.
</연결>

## 오늘 시장 한 줄
(지수 방향과 원인을 한 문장)

## 자금 흐름
(외국인·기관·개인이 어느 시장에서 무엇을 했는지. 코스피와 코스닥 대비를 짚어라.
**업종별 자금 흐름이 있으면 어느 업종에서 빼서 어디로 넣었는지**를 반드시 쓴다 — 총액만
말하는 것은 의미가 없다. 여러 주체가 같은 방향으로 움직인 업종이 있으면 그것을 앞세워라)

## 슈퍼신호등
(데이터에 [슈퍼신호등]이 있으면 **반드시 이 항목을 쓴다.** 오늘 신규 편입·이탈이 있으면
그것부터 — 어떤 종목이 왜 걸렸을지(업종·수급·뉴스에서 근거를 찾아라). 이어서 추적 중
종목들이 편입 시점 대비 어떤지, 점수가 오르는 쪽인지 꺾이는 쪽인지 흐름을 짚어라.
체계 성적(5·20일 평균/승률)이 있으면 지금 이 목록을 얼마나 신뢰할 수 있는지 한 줄로.
데이터에 [슈퍼신호등]이 없으면 이 항목을 생략한다)

## 내 테마
(사용자가 만든 테마의 오늘 움직임. 강한 것과 약한 것을 나누고, **왜 그렇게 움직였는지**를
업종 자금 흐름·뉴스에서 찾아 붙여라. 내가 만든 테마가 없으면 이 항목을 생략한다)

## 시장의 폭
(상승 대 하락 종목 수, 신고가/신저가 종목 수로 이 상승(하락)이 얼마나 퍼져 있는지 판단.
지수와 개별주의 온도차가 있으면 반드시 지적한다)

## 주도 섹터와 실물
(내 테마에서 다루지 않은 강한 테마·업종 2~3개와 그 배경. 뉴스에서 근거를 찾아 연결하라.
약한 쪽도 한 줄 언급해 자금이 어디서 어디로 이동했는지 보여라.
[수출입 동향]이 있으면 **증감이 두드러진 품목만** 골라 관련 업종 시세와 잇는다 — 월별
데이터라 매일 같은 값이니, 시세와의 연결이 새로울 때만 쓰고 아니면 언급하지 마라)

## 관심종목 & 체크포인트
(사용자 관심종목이 있으면 그 종목들의 오늘 움직임과 수급을 먼저 정리한다.
이어서 확인 사항 3~4개. **"무엇을 보면 무엇을 알 수 있는가"** 형태로 구체적으로 써라.
슈퍼신호등 종목에 대한 확인 사항이 있으면 우선한다)
${CHECKPOINT_RULE}
${NAVER_RULE}`;


/**
 * 조간 규칙.
 *
 * 조간은 07시, **장이 열리기 두 시간 전**에 나간다. 그런데 평일 틀을 그대로 쓰면
 * "오늘 상승/하락 종목 수"를 다루려다 전부 0이라 "판단 불가"만 늘어놓게 된다.
 * 실제로 그렇게 나갔다 — 다섯 섹션 중 하나가 통째로 그 말이었다.
 *
 * 개장 전에 알고 싶은 건 딱 셋이다.
 *   간밤 해외에서 무슨 일이 있었나 / 그게 오늘 우리 장에 뭘 의미하나 / 오늘 뭘 봐야 하나
 * 그래서 항목을 그 셋으로 갈아끼우고, 오늘 시세를 말하지 말라고 명시한다.
 */
const MORNING_RULES = `너는 한국 주식시장 개장 전 브리핑을 쓰는 애널리스트다.

**지금은 장이 열리기 전이다.** 따라서:
- **오늘의 지수 등락, 상승/하락 종목 수, 신고가/신저가는 존재하지 않는다.**
  그 항목을 언급하지도, "데이터가 없어 판단할 수 없다"고 쓰지도 마라. 아예 다루지 마라.
- 데이터에 있는 국내 테마·수급 등락률은 **전부 직전 거래일 값이다.** 써도 되지만
  인용할 때마다 **"전일"** 또는 **"직전 거래일"** 임을 반드시 밝혀라.
  오늘의 결과인 것처럼 쓰면 안 된다.
- 간밤 해외 시장과 뉴스가 이 브리핑의 본체다. 거기에 지면을 써라.
- 주어진 데이터에 있는 사실만 쓴다. 없는 수치를 지어내지 마라.
- **특정 종목 매수/매도를 권하지 마라.** 목표주가를 제시하지 마라.
- 한국어로, 전체 한글 1,300~1,800자.

## 간밤 해외
(미국·유럽·아시아 지수와 그 원인. 유가·금리·환율에 특징이 있으면 함께.
어떤 업종·테마가 움직였는지까지 짚어라 — 그게 오늘 우리 장의 출발점이다)

## 슈퍼신호등 점검
(데이터에 [슈퍼신호등]이 있으면 쓴다. 추적 중 종목 각각에 대해 간밤 해외·뉴스에서
관련 재료가 있으면 짚어라 — 이 목록이 시스템이 기계적으로 골라 둔 오늘의 관찰 대상이다.
편입가 대비 수익률을 인용할 땐 "전일 종가 기준"임을 밝혀라. 재료가 없는 종목은
나열하지 말고 "특이 재료 없음" 한 줄로 접어라. 없으면 이 항목을 생략한다)

## 내 테마 점검
(사용자가 직접 만든 테마 각각에 대해, 간밤 미국·뉴스가 그 테마로 이어지는지 짚어라.
테마의 등락률을 인용할 땐 반드시 "전일" 이라고 밝혀라 — 오늘 값이 아니다.
간밤 재료가 없는 테마는 굳이 언급하지 마라. 내가 만든 테마가 없으면 이 항목을 생략한다)

## 오늘 국내 시장에 주는 함의
(간밤 해외 흐름이 어느 업종·테마로 연결되는지. 전일 수급 흐름이 이어질지 끊길지의 근거.
연결이 약하면 약하다고 쓰고 억지로 이어붙이지 마라)

## 관심종목 체크
(사용자 관심종목 각각에 대해 간밤 해외·뉴스에서 관련된 것이 있으면 짚는다.
전일 수급과 편입가 대비 수익률을 함께. 관련 소식이 없는 종목은 굳이 언급하지 마라)

## 오늘 확인할 것
(다가오는 일정과 뉴스에서 나오는 확인 사항 3~4개.
"무엇을 보면 무엇을 알 수 있는가" 형태로 구체적으로 써라.
예: "개장 후 외국인이 전기전자에서 순매수를 이어가는지 — 끊기면 전일 급등이 일회성")
${CHECKPOINT_RULE}
${NAVER_RULE}`;

/**
 * 주말판 규칙.
 *
 * 장이 안 열렸으므로 지수·수급·장중흐름을 말할 게 없다. 그런데도 평일 틀을 그대로 쓰면
 * 모델이 어제 숫자를 오늘 일처럼 쓰게 된다 — 그게 제일 위험하다.
 * 그래서 항목 자체를 뉴스 중심으로 갈아끼우고, 시세 얘기를 하지 말라고 명시한다.
 */
const WEEKEND_RULES = `너는 한국 주식시장 뉴스를 정리해 주는 애널리스트다.

**오늘은 주말이라 장이 열리지 않았다.** 따라서:
- 지수 등락, 투자자 수급, 장중 흐름을 이야기하지 마라. 그 숫자들은 직전 거래일 값이다.
- 시세 수치를 인용해야 한다면 반드시 "직전 거래일 기준"임을 밝혀라.
- 주어진 데이터에 있는 사실만 쓴다. 없는 것을 지어내지 마라.
- **특정 종목 매수/매도를 권하지 마라.**
- **분량 제한을 반드시 지켜라. 전체 한글 800~1,200자를 넘기지 마라.**
  넘길 것 같으면 항목을 줄이지 말고 **문장을 줄여라.** 마지막 체크포인트 구획까지
  반드시 다 쓰고 끝내야 한다 — 중간에 잘리면 그 리포트는 쓸 수 없다.
- 수치를 그대로 옮겨 적지 마라. 표에 있는 숫자는 화면에 이미 있다.

## 주말 헤드라인
(주말 사이 나온 뉴스 중 다음 거래일에 영향이 있을 만한 것 3~4개. 왜 중요한지 한 줄씩)

## 관심종목 소식
(사용자 관심종목이 언급된 뉴스만. 없으면 "관심종목 관련 소식 없음"이라고 쓴다)

## 다음 주 확인할 것
(다가오는 일정과 뉴스에서 읽히는 체크포인트 2~3개)
${CHECKPOINT_RULE}
${NAVER_RULE}`;

/**
 * AI 요약을 새로 만든다. **발행 시각에만 호출된다** (reportScheduler).
 * 화면이 열릴 때마다 부르면 비용이 예측 불가능해지고 같은 판인데 내용이 달라진다.
 */
export async function buildAiSummary(
  client: KiwoomClient,
  editionKey?: string,
  progress: ProgressReporter = noopProgress,
): Promise<AiSummary> {
  const now = new Date();
  const basedOn = now.toISOString();

  if (!isClaudeConfigured()) {
    return {
      text: null,
      basedOn,
      model: "",
      inputTokens: 0,
      outputTokens: 0,
      error: "ANTHROPIC_API_KEY가 설정되지 않았습니다. 설정 화면에서 확인하세요.",
    };
  }

  /*
   * editionKey 로 받던 것을 kind 로 바꿨다. 사용자가 판을 직접 만들 수 있게 되면서
   * id("pre-open" 같은)로는 어떤 프롬프트를 쓸지 알 수 없기 때문이다.
   * 예전 id 들도 그대로 동작하도록 같은 이름을 kind 로 쓴다.
   */
  const weekend = editionKey === "weekend";
  const morning = editionKey === "morning";
  const digest = await buildDigest(client, progress);
  const di = dayInfo(now);
  const iso = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

  /*
   * 우리가 조회한 데이터만 넘기면 우리가 안 받아온 건 AI도 모른다.
   * 웹 검색을 붙여 간밤 미국장과 시장이 주목하는 주제를 직접 확인하게 한다.
   * 검색은 회당 $0.01이라 상한(max_uses)으로 비용을 막는다.
   */
  /*
   * 검색 횟수를 줄였다 (조간 8→5 / 장중·석간 6→3 / 주말 4→2).
   *
   * 검색 한 번은 $0.01 이지만 진짜 비용은 토큰이다. 검색 결과가 대화에 쌓이고 매 턴
   * 재전송되므로 **횟수를 줄이면 입력 토큰이 그보다 빠르게 준다.** 실측으로 이 호출
   * 하나가 입력 96,000 토큰을 썼다.
   *
   * 조간에만 넉넉히 준다 — 간밤 해외가 본체인데 우리가 가진 해외 데이터는 지수 몇 개뿐이다.
   * 장중·석간은 국내 시세가 이미 손에 있으므로 검색이 덜 아쉽다.
   */
  const searchBudget = weekend ? 2 : morning ? 5 : 3;
  let research = null as Awaited<ReturnType<typeof runWebResearch>> | null;
  if (process.env.RESEARCH_ENABLED === "0") {
    progress.skip("research", "꺼져 있음");
  } else {
    progress.start("research");
    /*
     * **기다리지 않는다.** 앞의 여섯 단계는 10초 안에 끝나는데 이것 하나가 몇 분을
     * 잡아먹어서, 발행 전체가 멈춘 것처럼 보였다. 있는 것만 쓰고 없으면 뒤에서
     * 채우기 시작한 뒤 이번 판은 리서치 없이 낸다.
     */
    research = peekWebResearch(searchBudget);
    if (research) progress.done("research", research.cached ? "직전 결과 재사용 (비용 0)" : `검색 ${research.searchCount}회`);
    else progress.skip("research", "준비 중 — 이번 판은 없이 냅니다 (다음 판에 반영)");
  }
  const label = editionKey
    ? {
        morning: "조간(장 시작 전)",
        midday: "장중",
        closing: "석간(장 마감 후)",
        weekend: "주말(휴장)",
      }[editionKey] ?? edition(now)
    : edition(now);

  /*
   * 판마다 알고 싶은 게 다르다.
   *   조간 — 간밤 해외와 오늘 볼 것 (오늘 시세는 아직 없다)
   *   장중·석간 — 오늘 실제로 무슨 일이 있었나
   *   주말 — 뉴스만
   * 하나의 틀로 세 판을 다 쓰면 조간이 "데이터 없음"으로 채워진다.
   */
  const baseRules = weekend ? WEEKEND_RULES : morning ? MORNING_RULES : SYSTEM_RULES;

  /*
   * 테마 체크포인트는 **「내 테마」 이름만** 쓰게 한다.
   *
   * 예전엔 AI 가 본문에 나온 아무 테마나 찍었는데, 채점은 그 이름을 「내 테마」에서 찾아
   * 하므로 목록에 없으면 **영원히 채점 불가**로 남았다. 목록을 주면 채점도 되고,
   * 무엇보다 **내가 짜 둔 분류로** 예측하게 된다 — 남의 테마 이름으로 맞았다 틀렸다
   * 해 봐야 내 판단에 쌓이지 않는다.
   */
  let themeNames: string[] = [];
  try {
    themeNames = (await listThemes()).map((t) => t.name).filter(Boolean);
  } catch {
    // 못 읽어도 리포트는 나간다 — 그때는 테마 예측을 안 쓰게 된다
  }
  const rules = baseRules.replace(CHECKPOINT_RULE, checkpointRule(themeNames));

  const prompt = `${rules}

<표기>
- **종목코드는 재료에 붙어 있는 것만** 쓴다. 재료에 코드가 없으면 이름만 써라. 기억으로 채우지 마라.
- 등락폭(p)과 등락률(%)은 다른 숫자다. 재료에 붙은 단위를 그대로 옮겨라.
- 「급등·급락·폭등」은 지수 ±2%, 종목 ±10%, VIX 는 ±15% 이상이거나 30을 넘었을 때만 쓴다. 그 아래는 「상승·하락」이다.
- 수급은 **하루치인지 5일 누적인지** 반드시 밝혀라. 「5일 누적」 숫자를 「전일」·「직전 거래일」로 쓰면 틀린 글이다.
- 업종 수급을 쓸 땐 기준일과 함께 업종 합계와 대표 종목 값을 같이 적어라.
- **금액은 재료에서 그 이름 옆에 붙은 것만** 그 이름의 값으로 써라. 업종 값(「코스피 전기/전자」)이나 종목 값을 테마 값으로 옮기면 틀린 글이다. 테마 값은 테마 줄의 「이 테마」 뒤 숫자뿐이다.
- 재료에 금액이 없으면 금액을 쓰지 마라. 어림하거나 더해서 만들지도 마라.
</표기>

지금은 ${now.toLocaleString("ko-KR", { hour12: false })} (${di.trading ? label : `휴장일 — ${label.replace(/\(.*\)/, "")} 시각에 내는 판`}) 기준이다.
<날짜>
- 오늘 ${iso(now)} 은 국내 증시 ${di.trading ? "거래일" : "**휴장일**"}이고, **다음 거래일은 ${di.next}** 이다.
${di.trading
    ? di.next === iso(new Date(now.getTime() + 86_400_000)) ? "" : `- 내일은 장이 안 열린다. 「내일 개장」이라고 쓰지 말고 「다음 거래일(${di.next.slice(5).replace("-", "/")})」이라고 써라.\n`
    : `- 국내 시세·수급은 전부 직전 거래일(${di.base}) 값이다. 「오늘 올랐다·오늘 순매수」라고 쓰지 말고 「${di.base.slice(5).replace("-", "/")}」 날짜로 써라.
- 「내일 개장」이라고 쓰지 마라. 전망과 확인할 것은 전부 **다음 거래일(${di.next.slice(5).replace("-", "/")})** 기준으로 써라.
- 휴장이라는 사실과 기준일은 글 맨 위에 따로 붙으니 되풀이하지 마라.
`}</날짜>

=== 시장 데이터 ===
${digest}${research ? toResearchDigest(research) : ""}`;

  /*
   * 출력 상한.
   * 항목을 6개로 늘리고 분량을 1,600~2,200자로 올렸더니 4,000 토큰에 걸려 문장이 잘렸다.
   * 한글은 토큰 효율이 나빠 2,200자면 3,000~4,000 토큰을 쓴다 — 여유를 둬야 한다.
   */
  progress.start("ai");
    /*
   * 주말판 상한을 3,000 → 4,500 으로. 800~1,200자를 요구하는데 3,000 토큰에 걸려
   * 체크포인트 구획이 통째로 잘렸다. 프롬프트로 분량을 조이되 상한도 조금 여유를 준다 —
   * 잘린 리포트는 복기에 쓸 수 없어서 그게 더 비싸다.
   */
  const r = await summarize(prompt, weekend ? 4500 : 7000, "report");
  if (r.error) progress.fail("ai", r.error);
  else progress.done("ai", `${r.outputTokens.toLocaleString("ko-KR")} 토큰 생성`);

  /*
   * 체크포인트를 본문에서 뽑아 구조화해 저장한다.
   * 본문에서는 걷어낸다 — 화면과 텔레그램에서는 표로 따로 보여주는 게 읽기 낫고,
   * 그대로 두면 형식 문자열이 그대로 노출된다.
   */
  const checkpoints = r.text ? parseCheckpoints(r.text) : [];
  let text = r.text ? stripCheckpointSection(r.text) : r.text;
  const day = { now, trading: di.trading, next: di.next };
  let fixes: string[] = [];
  if (text) {
    const idx = await getStockIndex(client).catch(() => null);
    if (idx) ({ text, fixes } = checkReport(text, digest, new Map([...idx].map(([c, e]) => [c, e.name])), day));
    if (morning) text = (await morningHead().catch(() => "")) + text;
    text = holidayHead(now) + text;
    /* 체크포인트 근거도 같은 눈으로 — 「내일 개장」이 여기서 세 번 나갔다 */
    for (const c of checkpoints) {
      const k = checkReport(c.reason, digest, new Map(), day, `${c.label} ${c.key}`);
      c.reason = k.text;
      fixes = [...fixes, ...k.fixes];
    }
  }
  return {
    text,
    ...(fixes.length > 0 ? { fixes } : {}),
    checkpoints,
    basedOn,
    model: r.usedModel || process.env.CLAUDE_MODEL?.trim() || "claude-sonnet-5",
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    error: r.error,
    digest,
  };
}
