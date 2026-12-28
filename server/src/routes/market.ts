import { getGlobalSparks } from "../globalSparks.js";
import { Router } from "express";
import { getStockIndex } from "../stockListCache.js";
import { depositTrend, discussionRanking, marketCalendar, naverBriefings, npayRanking, researchBoard, type NpayAge } from "../naverMarket.js";
import { usBuzz, usEtfFlow, usEvents, usSectorMap } from "../usMarket.js";
import { viTodayMap } from "../marketOverview.js";
import { moneyNow } from "../moneyNow.js";
import { usRank, type UsExchange, type UsRankKind } from "../usRank.js";
import { bridgeForTheme, bridgePairs, overnightBridge, usIndustryTop } from "../themeBridge.js";
import { clearHidden, listHidden, setHidden } from "../hiddenThemes.js";
import type { KiwoomClient } from "../kiwoomClient.js";
import { alCode } from "../alCode.js";
/* 같은 업종 시세를 요청마다 덮을 때 — 순위 표와 같은 파서를 쓴다 (2026-10-08) */
import { bare, toNum } from "../rankExtras.js";
import { afterMarketTradable, krxAfterMarket, sessionOf } from "../marketHours.js";
import { isTradingDay } from "../tradingDay.js";
import { peekRealtime } from "../realtimeHub.js";
import { viDirText } from "../realtimeStore.js";
import { intradayLevels } from "../intraday.js";
import { stockSummary } from "../stockSummary.js";
import { getSectorMood } from "../sectorMood.js";
import { findStock, searchStocks } from "../stockListCache.js";
import { analystOpinion } from "../analystOpinion.js";
import { listWatchlist } from "../watchlist.js";
import { orderAccount } from "../orders.js";
import { hantooReady } from "../hantooClient.js";
import { investorEstimate } from "../hantooSchedule.js";
import { fillSyncStatus, syncRecent, tradesOf } from "../fillStore.js";
import { stockProfile } from "../stockProfile.js";
import { tradeSizeMix } from "../tradeSizeMix.js";
import { CHART_RANGES, yahooChart } from "../yahooChart.js";
import { usEtfHoldings } from "../usEtfHoldings.js";
import { etfNews, usEtfBrief } from "../usEtfBrief.js";
import { themeStrength } from "../themeStrength.js";
/* 시장 전체 공매도·대차잔고 — 원장을 더한 것이라 조회 0회 (2026-11-27) */
import { shortLoanMarket } from "../shortLoanMarket.js";
/* 대세 테마 분석 — 기간별 흐름 (2026-10-08) */
import { themeTrend, themeTrendOverview, TREND_DAYS } from "../themeTrend.js";
import { themeChart, themeMembers, CHART_DAYS, type ChartDays } from "../themeChart.js";
import { marketThermo, themeRotation, usOvernight } from "../marketLens.js";
import { buildCloses, closesProgress, loadBars, loadCloses, regularCloseOf } from "../dailyCloses.js";
import { flowSnapOf, loadExtraLedger, loadLedger as loadLedgerSnap, type DailyLedger, type FlowSnap } from "../dailyStore.js";

/** 오늘 수급 원장 줄의 15:55 사진 — 없으면 null */
/**
 * **일별상세의 외인·기관·개인을 우리 수급 원장으로** (2026-12-21 — 벤티지: "외인비중 외인 순매수 기관 순매수 이런거
 * 값 왜 안나와"). ka10015 를 통합(_AL)으로 부르면 수급 칸이 전부 0 으로 온다. 같은 날짜의 원장(ka10060 _AL,
 * 백만원)·외국인 지분율로 채우고, 맨 위 요약(1·5·20일 합)도 같이 싣는다. 단위가 바뀌니 `flowUnit` 을 붙인다.
 */
async function fillDailyDetailFlow(data: Record<string, unknown>, code: string): Promise<void> {
  const rows = (data.daly_trde_dtl as Record<string, unknown>[]) ?? [];
  const led = await loadLedgerSnap(code).catch(() => null);
  const flow = led?.flow ?? [];
  if (flow.length === 0) return;
  const byD = new Map(flow.map((r) => [r.d, r]));
  const ratio = new Map((led?.fgnRatio ?? []).map((r) => [r.d, r.ratio]));
  for (const r of rows) {
    const d = String(r.dt ?? "");
    const f = byD.get(d);
    if (f) {
      r.for_netprps = f.fgn ?? "";
      r.orgn_netprps = f.org ?? "";
      r.ind_netprps = f.ind ?? "";
    } else {
      r.for_netprps = r.orgn_netprps = r.ind_netprps = "";
    }
    const w = ratio.get(d);
    if (w !== undefined && w !== null && !Number(r.for_wght)) r.for_wght = w.toFixed(2);
  }
  data.flowUnit = "백만원";
  const sorted = [...flow].sort((a, b) => b.d.localeCompare(a.d));
  const sum = (n: number, k: "fgn" | "org" | "ind" | "pen" | "trust" | "samo") => {
    let t = 0;
    let seen = 0;
    for (const r of sorted.slice(0, n)) {
      const v = r[k];
      if (typeof v === "number") (t += v), (seen += 1);
    }
    return seen > 0 ? t : null;
  };
  const span = (n: number) => ({ n: Math.min(n, sorted.length), fgn: sum(n, "fgn"), org: sum(n, "org"), ind: sum(n, "ind"), pen: sum(n, "pen"), trust: sum(n, "trust"), samo: sum(n, "samo") });
  /* 연속 순매수 일수 — 맨 위 줄부터 부호가 같은 날을 센다 */
  const streak = (k: "fgn" | "org") => {
    const first = sorted[0]?.[k];
    if (typeof first !== "number" || first === 0) return 0;
    let c = 0;
    for (const r of sorted) {
      const v = r[k];
      if (typeof v !== "number" || Math.sign(v) !== Math.sign(first)) break;
      c += 1;
    }
    return first > 0 ? c : -c;
  };
  data.flowSummary = { asOf: sorted[0]?.d ?? null, d1: span(1), d5: span(5), d20: span(20), fgnStreak: streak("fgn"), orgStreak: streak("org") };
}

async function closeSnapOf(code: string): Promise<({ d: string } & FlowSnap) | null> {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  for (const load of [loadLedgerSnap, loadExtraLedger] as ((c: string) => Promise<DailyLedger>)[]) {
    const led = await load(code).catch(() => null);
    /*
     * 맨 끝 줄이 15:55 사진을 갖고 있으면 날짜와 상관없이 준다 (2026-12-21 — 벤티지: "정규장외 표시하라고 한
     * 부분 왜 안나오냐"). 「오늘」만 찾아서 자정이 넘거나 주말이면 금요일 장외 몫이 통째로 사라졌다.
     * 화면은 그 날짜가 맨 위 줄과 같을 때만 붙인다.
     */
    const lastRow = led?.flow?.[led.flow.length - 1];
    if (lastRow?.c && lastRow.d !== today) return { d: lastRow.d, ...lastRow.c };
    const row = led?.flow?.find((r) => r.d === today);
    if (!row) continue;
    if (row.c) return { d: today, ...row.c };
    const at = Date.parse(String(led?.fetchedAt?.flow ?? ""));
    const hm = Number.isFinite(at) ? new Date(at + 9 * 3600_000).toISOString().slice(11, 16) : "";
    return hm && hm < "20:00" ? { d: today, ...flowSnapOf(row) } : null;
  }
  return null;
}
import { themeLinks } from "../themeLinks.js";
import {
  fetchAllThemes,
  loadThemes,
  refreshEtfs,
  refreshUsThemes,
  themeFetchProgress,
  themeSummary,
  themesOfStock,
} from "../naverThemes.js";
import { futuresCandles } from "../kospiFutures.js";
import { krOutlook, usConsensus } from "../naverOutlook.js";
import { allSectorValues, sectorValueOf } from "../sectorValuation.js";
import { stockReports } from "../naverResearch.js";
import { usCandles, usDetail } from "../usDetail.js";
import { orderBook } from "../orderBook.js";
import { brokerFlow } from "../brokerFlow.js";
import { brokerAutoStatus, brokerAutoTracks } from "../brokerAuto.js";
import { getEtfInfo } from "../etfInfo.js";
import { etfRowOf, etfTaxInfo } from "./etf.js";
import { futuresFlow } from "../naverFuturesFlow.js";
import { intradayFlow, type FlowMarket } from "../naverIntradayFlow.js";
import { strengthDay } from "../strengthDay.js";
import { brokerHistory, programByTime } from "../stockHistory.js";
import { themeFlow } from "../themeFlow.js";

/**
 * **날짜별 줄의 종가·전일대비를 KRX 로 덮는다** (2026-10-22 — 벤티지: "이제 KRX가
 * 메인이잖아 KRX로 가는게 맞겠어 … 다른데도 그런데 있는지 찾고 고치자고").
 *
 * 수급·거래상세·체결강도·프로그램 TR 은 `_AL`(통합)로 부른다. **그건 옳다** — 외국인이
 * NXT 에서 산 것도 산 것이고, 통합이라야 키움 앱과 자리수까지 맞는다(2026-08-26 실측).
 *
 * 문제는 그 응답에 **날짜별 시세가 같이 실려 온다**는 것이다. 화면은 그걸 「그날 종가·
 * 등락률」로 적는데, 통합 종가는 **공식 종가가 아니다.** 10/22 실측으로 다섯 TR
 * (`ka10059`·`ka10060`·`ka10015`·`ka10047`·`ka90013`)이 전부 같은 날 KRX 와 갈렸다:
 *
 *     20261019  KRX 1,220,000  vs  통합 1,219,000
 *
 * 수급은 통합으로 두고 **시세만 KRX 로 덮는다.** 재료는 이미 들고 있는 일봉 캐시라
 * **조회가 늘지 않는다**(`dailyCloses` 는 KRX 기준으로 쌓인다).
 *
 * ⚠️ 일봉에 없는 날은 **건드리지 않는다.** 캐시가 못 따라온 오늘치까지 지우면 멀쩡하던
 * 줄이 빈다 — 「틀린 값」을 고치려다 「없는 값」을 만들면 안 된다.
 */
async function overlayKrxCloses(
  rows: Record<string, unknown>[],
  bareCode: string,
  opts: { dateKey?: string; priceKey?: string; diffKey?: string } = {},
): Promise<void> {
  const dateKey = opts.dateKey ?? "dt";
  const priceKey = opts.priceKey ?? "cur_prc";
  const diffKey = opts.diffKey ?? "pred_pre";
  const bars = await loadBars(bareCode);
  if (bars.length === 0) return;
  const idx = new Map(bars.map((b, i) => [b.d, i]));
  for (const r of rows) {
    const i = idx.get(String(r[dateKey] ?? ""));
    if (i === undefined || i <= 0) continue; // 첫 봉은 전일이 없어 전일대비를 못 낸다
    const close = bars[i].c;
    const prev = bars[i - 1].c;
    if (!(close > 0) || !(prev > 0)) continue;
    /*
     * **등락률도 같은 종가로** (2026-12-28). 종가만 덮고 등락률은 통합(시간외 포함) 값을 두어서
     * LS에코에너지가 「54,800원 +20.44%」로 나왔다 — 54,800 이면 +21.78% 다. 기준가는 원래 줄에서
     * 되짚는다(가격 − 전일대비) — 권리락이 있어도 맞는다. 되짚은 값이 원래 등락률과 안 맞으면 안 건드린다.
     */
    const was = Math.abs(Number(String(r[priceKey] ?? "").replace(/,/g, "")));
    const diff = Math.abs(Number(String(r[diffKey] ?? "").replace(/[,+-]/g, "")));
    const rate = Number(String(r.flu_rt ?? "").replace(/^--/, "-"));
    if ("flu_rt" in r && was > 0 && Number.isFinite(diff) && Number.isFinite(rate) && Math.abs(close / was - 1) < 0.31) {
      const base = was - Math.sign(rate) * diff;
      const back = base > 0 ? ((was - base) / base) * 100 : NaN;
      const scale = Math.abs(back - rate) < 0.02 ? 1 : Math.abs(back * 100 - rate) < 2 ? 100 : 0; // ka10059 는 2.61% 를 261 로 준다
      if (scale > 0) {
        const v = ((close - base) / base) * 100 * scale;
        r.flu_rt = `${v > 0 ? "+" : ""}${scale === 1 ? v.toFixed(2) : Math.round(v)}`;
      }
    }
    r[priceKey] = String(close);
    /* 부호를 살려 둔다 — 화면이 `cur_prc - pred_pre` 로 전일종가를 되짚는다 */
    if (diffKey in r) r[diffKey] = String(close - prev);
  }
}

/**
 * **일봉의 종가를 정규장 기준으로 덮는다** (2026-10-22 — 벤티지: "아직도 안
 * 맞잖아 차트에 21일 주가 종가랑 수급에 나와있는 종가를 봐봐").
 *
 * `ka10081` 은 **KRX 로 불러도 애프터(16:00~20:00)가 섞인 값**을 준다. 9/14 부터
 * 애프터가 KRX 에서 열리기 때문이다. 10/21 삼성전기 실측:
 *
 *     ka10081 KRX   종가 1,184,000   ← 애프터 종가
 *     정규장 종가           1,168,000   ← 증권사·네이버가 적는 값
 *
 * 그래서 차트 툴팁이 전일(10/20)을 1,125,000(애프터)으로 잡고 **시·고·저 등락률까지
 * 통째로 밀렸다** — 종가 +5.24%, 고가 +8.00% 처럼 어디서도 못 보는 숫자가 나왔다.
 *
 * `dailyCloses` 의 `DayBar` 는 **`c` 의 뜻이 정규장 종가로 고정**돼 있다(2026-09-12,
 * 애프터마켓 개편 때 신호등 표본·백테스트와의 연속성 때문에 그렇게 못박았다). 그걸로
 * 덮으면 차트가 수급 표·증권사와 같은 말을 한다. 캐시라 **조회가 늘지 않는다.**
 *
 * ⚠️ **종가만 덮는다.** `DayBar` 에서 뜻이 고정된 것은 `c` 하나고, `o`·`h`·`l` 이
 *    정규장 것이라는 보장은 어디에도 없다. 실측(10/21 삼성전기)으로 TR 의 시·고·저는
 *    이미 맞았다 — 시 1,182,000 · 고 1,215,000 · 저 1,155,000, 셋 다 증권사와 같다.
 *    맞는 값을 보장 없는 값으로 갈아치우면 고치는 게 아니라 옮기는 것이다.
 * ⚠️ 캐시에 없는 날(오늘치가 아직 안 쌓인 장중)은 건드리지 않는다.
 */
async function overlayKrxCloseBars(rows: Record<string, unknown>[], bareCode: string): Promise<void> {
  const bars = await loadBars(bareCode);
  if (bars.length === 0) return;
  const byDate = new Map(bars.map((b) => [b.d, b]));
  for (const r of rows) {
    const b = byDate.get(String(r.dt ?? ""));
    if (!b || !(b.c > 0)) continue;
    r.cur_prc = String(b.c);
  }
}

const MRKCOND_RESOURCE = "/api/dostk/mrkcond";
const CHART_RESOURCE = "/api/dostk/chart";
const STKINFO_RESOURCE = "/api/dostk/stkinfo";
const FRGNISTT_RESOURCE = "/api/dostk/frgnistt";
const SHSA_RESOURCE = "/api/dostk/shsa";
const SLB_RESOURCE = "/api/dostk/slb";

function todayYyyymmdd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function daysAgoYyyymmdd(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}${m}${day}`;
}

/** `/quotes` 서버 캐시 — 같은 종목 묶음은 30초에 한 번만 키움까지 간다 (2026-09-21) */
const quotesCache = new Map<string, { at: number; quotes: Record<string, { price: number; changeRate: number; mine: "hold" | "watch" | null }> }>();

export function createMarketRouter(client: KiwoomClient): Router {
  const router = Router();




  // 종목 검색 (ka10099 코스피/코스닥 전종목 리스트를 캐싱해서 이름/코드로 필터링)
  router.get("/search", async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : "";
      /* ETF 도 찾는다 (2026-10-07) — 돋보기로 ETF 를 못 찾던 구멍. `stockListCache` 주석 참고 */
      const results = await searchStocks(client, q, { etf: true });
      res.json({ results });
    } catch (err) {
      next(err);
    }
  });

  /** 코스피200 선물 투자자별 수급 — 네이버 (키움엔 없다). 10분 캐시 */
  router.get("/futures-flow", async (req, res, next) => {
    try {
      res.json({ days: await futuresFlow(Math.min(Number(req.query.days) || 30, 60)) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 장중 투자자별 누적 순매수 (2026-08-26) — 코스피(01)·코스닥(02)·K200선물(03).
   * 네이버 Time 표가 2026-09-18 에 닫혀(410) **우리가 찍는 표본**으로 돈다 — 01/02 는 키움 flow 섹션,
   * 03 은 네이버 FUT/trend. **셋 다 억원**이다(03 이 계약이던 건 옛 표 시절).
   * 간격도 2분이 아니다 — 01/02 는 2분, 03 은 10분이고 값이 안 바뀌면 점을 안 찍는다.
   * 시트를 열 때만 부른다.
   */
  router.get("/intraday-flow", async (req, res, next) => {
    try {
      const m = String(req.query.market ?? "01");
      if (!["01", "02", "03"].includes(m)) {
        res.status(400).json({ error: "market 은 01·02·03 입니다" });
        return;
      }
      res.json(await intradayFlow(m as FlowMarket));
    } catch (err) {
      next(err);
    }
  });

  /*
   * ETF 구성종목 — 키움 REST 엔 없는 값이라 네이버 etfAnalysis 를 쓴다 (etfInfo.ts).
   * ETF 가 아니면 {etf:false} — 화면이 이걸 보고 탭을 숨긴다. 6시간 캐시.
   *
   * (2026-08-27) 키움 값도 병합한다 — **과세유형**(ka40002, 비과세/보유기간과세 —
   * 퇴직연금 세금 판단), **추적오차·NAV·괴리율**(ka40004 리스트 캐시). 네이버 NAV 와
   * 키움 NAV 가 둘 다 있으면 키움 것을 쓴다(장중 갱신이 더 잦다).
   */
  router.get("/etf/:code", async (req, res, next) => {
    try {
      const info = await getEtfInfo(req.params.code);
      if (!info.etf) return res.json(info);
      const [tax, row] = await Promise.all([
        etfTaxInfo(client, req.params.code).catch(() => null),
        etfRowOf(client, req.params.code).catch(() => null),
      ]);
      res.json({
        ...info,
        taxType: tax?.taxType || undefined,
        nav: row?.nav ?? info.nav,
        deviation: row?.deviation ?? info.deviation,
        traceErr: row?.traceErr ?? undefined,
        baseIndex: info.baseIndex || tax?.index || row?.index || undefined,
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 지금 이 현재가가 **어느 시장 값인가** (2026-08-26 — 「NXT 값일 땐 NXT 라고
   * 표기해 달라」). ka10001 응답엔 없어서 시각으로 라벨을 정한다.
   *
   * 시간표는 [marketHours](../marketHours.ts) 하나만 본다 (2026-09-12) — 여기에 시각을
   * 또 박아 두면 9/14 개편 때 한쪽만 고쳐지고, 「상세 머리엔 애프터인데 배지는 마감」
   * 같은 어긋남이 생긴다. **날짜로 갈리므로 9/13 까지는 지금 글자 그대로다.**
   *
   *   · 9/13 까지  15:30~20:00 → 「NXT 애프터마켓」
   *   · 9/14 부터  15:30~16:00 → 「거래 없음」(어느 시장도 안 연다)
   *                16:00~20:00 → 「애프터마켓 (KRX·NXT)」
   *
   * 프리 안의 08:50 경계(장전 시간외)는 NXT 쪽 사정이라 marketHours 가 안 나눈다 —
   * 여기서만 한 번 더 가른다.
   */
  function venueNow(): string {
    const kst = new Date(Date.now() + 9 * 3600_000);
    const day = kst.getUTCDay();
    if (day === 0 || day === 6) return "마감";
    const m = kst.getUTCHours() * 60 + kst.getUTCMinutes();
    const date = kst.toISOString().slice(0, 10);
    switch (sessionOf(date, m)) {
      case "프리":
        return m < 8 * 60 + 50 ? "NXT 프리마켓" : "장전 시간외";
      case "정규장":
        return "정규장";
      case "공백":
        /* KRX 만 쉰다 — NXT 애프터는 15:30 단일가·15:40 연속으로 돈다 (2026-09-16 키움 시간표) */
        return "KRX 휴장 · NXT 애프터";
      case "애프터":
        return krxAfterMarket(date, m) ? "애프터마켓 (KRX·NXT)" : "NXT 애프터마켓";
      default:
        // 「장전」(08:00 전)·「마감」(20:00 뒤) — 예전처럼 둘 다 마감으로 적는다
        return "마감";
    }
  }

  // 종목 기본정보 (ka10001) - 종목명, 현재가, 등락률 등
  router.get("/info/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(STKINFO_RESOURCE, "ka10001", {
        /*
         * 통합(_AL) — 2026-08-26. KRX 단독은 NXT 프리·애프터 체결이 안 보여서
         * 「관심종목에 NXT 값이 안 들어온다」가 됐다. 키움 앱(통합)과 같은 기준.
         */
        stk_cd: alCode(req.params.code),
      });
      /*
       * 시장 구분을 얹는다 (2026-08-25) — ka10001 엔 코스피/코스닥이 없다.
       * 전종목 캐시(ka10099)에서 붙이므로 조회가 늘지 않는다. 밑줄 접두는
       * 「키움 응답이 아니라 우리가 붙인 것」이라는 표시다.
       */
      const entry = await findStock(client, req.params.code).catch(() => undefined);
      /*
       * VI 발동 표시 (2026-08-26 — 「멈춰 있으면 헷갈린다」). 실시간 저장소의 오늘
       * VI 중 이 종목 것을 찾는다: 해제 안 된 게 있으면 「발동 중」, 최근 발동은 시각만.
       */
      const bareCode = req.params.code.replace(/_(AL|NX)$/i, "");
      const viEvents = peekRealtime().store?.getVi(3000) ?? [];
      const myVi = viEvents.find((v) => v.code === bareCode);
      const _vi = myVi
        ? {
            active: !myVi.clearedAt,
            firedAt: myVi.firedAt,
            clearedAt: myVi.clearedAt || null,
            /* ▲상방/▼하방 + 몇 % (2026-08-28) — 헤더 배지가 방향까지 말한다 */
            dirText: viDirText(myVi),
          }
        : null;
      /*
       * **정규장 종가를 따로 얹는다** (2026-09-14). 16:00 뒤로 `cur_prc` 는 애프터 체결가라 「정규장에서 어땠나」가
       * 사라진다. 15:40 에 KRX 로 찍어 두는 파일에서 이 종목 값을 꺼내 준다.
       *
       * 언제 보여 주나 — 정규장 중엔 안 보인다(그땐 현재가가 곧 정규장 값). 평일 15:30 뒤인데 오늘 파일이 아직이면
       * (15:30~15:40) 앞 장 값으로 떨어지면 틀리므로 안 보인다. 아침(08:00~09:00 NXT 프리)은 앞 장 종가가 기준이다.
       */
      const k = new Date(Date.now() + 9 * 3600_000);
      const today = k.toISOString().slice(0, 10);
      const minute = k.getUTCHours() * 60 + k.getUTCMinutes();
      const session = sessionOf(today, minute);
      const rc = await regularCloseOf(bareCode, today).catch(() => null);
      const trading = isTradingDay(new Date(`${today}T12:00:00+09:00`));
      const _regular =
        rc && session !== "정규장" && !(trading && minute >= 930 && rc.date !== today)
          ? {
              ...rc,
              /*
               * 지금 값이 어느 장의 것인가 — 머리에 붙일 짧은 이름.
               *
               * ⚠️ **15:30~16:00(공백)도 「애프터」다** (2026-10-16 — 벤티지: "이거 NXT 가
               * 아니라 애프터 아냐 이제?").
               *
               * 맞다. 9/14 개편 뒤 그 30분은 **NXT 가 애프터 단일가를 돌리는 시간**이다 —
               * 본문은 같은 값을 「NXT 애프터 · 애프터 단일가」라고 부르면서 머리줄만
               * 「NXT」라고 적고 있었다. **한 화면이 같은 값을 두 이름으로 불렀다.**
               *
               * 거래소 이름이 아니라 **지금이 어느 장인가**를 적는 자리다. KRX 가 아직
               * 안 도는 것(16:00 부터)은 본문이 이미 말한다.
               */
              liveLabel:
                session === "애프터" ? (krxAfterMarket(today, minute) ? "애프터" : "NXT") : session === "공백" ? "애프터" : session === "프리" ? "프리" : "장외 마감",
            }
          : null;
      /* KRX 애프터에 들어가는 종목인가 — ETF·ETN 은 16:00~20:00 에도 KRX 값이 15:30 에 멈춰 있다 */
      const _afterTradable = entry ? afterMarketTradable(entry.marketName ?? "") : null;
      res.json({ ...data, _market: entry?.marketName ?? "", _venue: venueNow(), _vi, _regular, _afterTradable });
    } catch (err) {
      next(err);
    }
  });

  // 주식호가 (ka10004)
  /**
   * **여러 종목의 지금 값 + 내 것인지** (2026-09-19) — 뉴스 카드의 관련 종목 칩이 쓴다.
   *
   * 벤티지가 증시플러스 뉴스속보를 보여 주며 "참고할 만한 게 있냐"고 물었다. 우리 뉴스 카드는 썸네일·요약·
   * 언론사까지 그쪽보다 많이 주는데 **관련 종목 칩이 이름뿐**이라, 「이 뉴스에 시장이 반응했나」를 누르기 전엔
   * 몰랐다. 그쪽은 칩에 등락률을 붙여 목록에서 바로 답을 준다 — 그거 하나만 가져온다.
   *
   * 다만 우리는 한 발 더 간다: 그 종목이 **내 보유·관심종목인지**를 함께 준다(`mine`). 남의 앱은 편집자가
   * 「중요」를 고르지만 우리는 **네 포트폴리오 기준**으로 고를 수 있다.
   *
   * 비용: `ka10095` 는 `|` 로 여러 종목을 한 번에 준다 — 뉴스 한 쪽(30여 종목)이 **조회 1~2회**.
   * 보유는 주문 쪽 계좌 캐시(2.5초)를 얹기만 한다.
   *
   * ⚠️ 캐시는 **서버에 둔다** (2026-09-21 회귀 점검). 처음엔 `Cache-Control` 헤더만 달아 놓고 주석에
   * 「30초 캐시」라 적었는데, 그건 브라우저에게 주는 힌트일 뿐이라 창이 여럿이거나 앱이 무시하면
   * 매 호출이 그대로 키움까지 갔다. 같은 종목 묶음은 30초 동안 한 번만 받는다.
   */
  router.get("/quotes", async (req, res, next) => {
    try {
      const codes = [
        ...new Set(
          String(req.query.codes ?? "")
            .split(",")
            .map((c) => c.trim())
            /* ETF 코드는 숫자가 아니다 — `0177R0`. 여섯 자리 영숫자 (2026-12-02) */
            .filter((c) => /^[0-9A-Z]{6}$/i.test(c)),
        ),
      ].slice(0, 80);
      if (codes.length === 0) {
        res.json({ quotes: {} });
        return;
      }
      const key = codes.slice().sort().join(",");
      const hit = quotesCache.get(key);
      if (hit && Date.now() - hit.at < 30_000) {
        res.set("Cache-Control", "private, max-age=30");
        res.json({ quotes: hit.quotes });
        return;
      }
      const quotes: Record<string, { price: number; changeRate: number; mine: "hold" | "watch" | null }> = {};
      /* ka10095 는 한 번에 무한정은 아니다 — 다른 곳(cisRun·etfHoldingsScore)과 같이 50개씩 끊는다 */
      for (let i = 0; i < codes.length; i += 50) {
        const part = codes.slice(i, i + 50);
        const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
          stk_cd: part.map((c) => `${c}_AL`).join("|"),
        });
        const rows = Array.isArray(data.atn_stk_infr) ? (data.atn_stk_infr as Record<string, unknown>[]) : [];
        for (const r of rows) {
          const code = String(r.stk_cd ?? "").replace(/_(AL|NX)$/i, "");
          const n = (v: unknown) => {
            const x = Number(String(v ?? "").replace(/[+,\s]/g, ""));
            return Number.isFinite(x) ? x : 0;
          };
          const price = Math.abs(n(r.cur_prc));
          if (code && price > 0) quotes[code] = { price, changeRate: n(r.flu_rt), mine: null };
        }
      }
      /* 내 것인지 — 관심종목은 파일, 보유는 주문 계좌 캐시. 둘 다 실패해도 시세는 준다 */
      const [watch, acct] = await Promise.all([
        listWatchlist().catch(() => [] as { code: string }[]),
        orderAccount().catch(() => null),
      ]);
      const held = new Set((acct?.holdings ?? []).filter((h) => h.qty > 0).map((h) => h.code));
      const watched = new Set(watch.map((w) => w.code));
      for (const [code, q] of Object.entries(quotes)) {
        q.mine = held.has(code) ? "hold" : watched.has(code) ? "watch" : null;
      }
      quotesCache.set(key, { at: Date.now(), quotes });
      /* 파일이 아니라 메모리라 무한정 두면 안 된다 — 오래된 것부터 버린다 */
      if (quotesCache.size > 40) {
        const oldest = [...quotesCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) quotesCache.delete(oldest[0]);
      }
      res.set("Cache-Control", "private, max-age=30");
      res.json({ quotes });
    } catch (err) {
      next(err);
    }
  });

  router.get("/quote/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(MRKCOND_RESOURCE, "ka10004", {
        stk_cd: req.params.code,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 일봉 차트 (ka10081)
  router.get("/chart/daily/:code", async (req, res, next) => {
    try {
      const baseDt = typeof req.query.base_dt === "string" ? req.query.base_dt : todayYyyymmdd();
      // noAl — 차트는 화면에 KRX/NXT/통합 셀렉터가 있어 코드 접미를 화면이 정한다
      const { data } = await client.request<Record<string, unknown>>(CHART_RESOURCE, "ka10081", {
        stk_cd: req.params.code,
        base_dt: baseDt,
        upd_stkpc_tp: "1", // 수정주가 반영
      }, { noAl: true });
      /*
       * **KRX 를 골랐을 때만** 정규장 값으로 덮는다 — `overlayKrxBars` 머리말.
       * 통합·NXT 를 일부러 고른 사람에게 KRX 값을 돌려주면 셀렉터가 거짓말이 된다.
       */
      if (!/_(AL|NX)$/i.test(req.params.code)) {
        await overlayKrxCloseBars(
          (data.stk_dt_pole_chart_qry as Record<string, unknown>[]) ?? [],
          req.params.code,
        );
      }
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 주봉 차트 (ka10082)
  router.get("/chart/weekly/:code", async (req, res, next) => {
    try {
      const baseDt = typeof req.query.base_dt === "string" ? req.query.base_dt : todayYyyymmdd();
      const { data } = await client.request(CHART_RESOURCE, "ka10082", {
        stk_cd: req.params.code,
        base_dt: baseDt,
        upd_stkpc_tp: "1",
      }, { noAl: true });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 월봉 차트 (ka10083)
  router.get("/chart/monthly/:code", async (req, res, next) => {
    try {
      const baseDt = typeof req.query.base_dt === "string" ? req.query.base_dt : todayYyyymmdd();
      const { data } = await client.request(CHART_RESOURCE, "ka10083", {
        stk_cd: req.params.code,
        base_dt: baseDt,
        upd_stkpc_tp: "1",
      }, { noAl: true });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 년봉 차트 (ka10094) · 틱 차트 (ka10079) — 2026-12-23, 증권플러스식 주기 고르기
  router.get("/chart/yearly/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(CHART_RESOURCE, "ka10094", {
        stk_cd: req.params.code,
        base_dt: todayYyyymmdd(),
        upd_stkpc_tp: "1",
      }, { noAl: true });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });
  router.get("/chart/tick/:code", async (req, res, next) => {
    try {
      const tic = String(req.query.tic_scope ?? "1");
      if (!["1", "3", "5", "10", "30"].includes(tic)) {
        res.status(400).json({ error: "틱은 1·3·5·10·30 만 됩니다" });
        return;
      }
      const { data } = await client.request(CHART_RESOURCE, "ka10079", {
        stk_cd: req.params.code,
        tic_scope: tic,
        upd_stkpc_tp: "1",
      }, { noAl: true });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 종목별 투자자(외인/기관) 순매매 차트 (ka10060)
  router.get("/chart/investor/:code", async (req, res, next) => {
    try {
      const dt = typeof req.query.dt === "string" ? req.query.dt : todayYyyymmdd();
      /*
       * 며칠치 (2026-08-31 요청 — 「30일밖에 안 되네, 60·120·240 정도로」).
       *
       * ⚠️ 한 번 부르면 **100줄**이 온다(실측: 삼성전자 2026-04-03~08-28).
       * 그래서 60·120 은 조회가 안 늘고, 240 만 한 쪽 더 넘긴다. 안 물어보면
       * 예전 그대로 한 번만 부른다 — 화면 열 때마다 세 번 부르면 안 된다.
       */
      const want = Math.max(1, Math.min(400, Number(req.query.days) || 0));
      const params = {
        dt,
        // 통합(_AL) — 키움 앱(통합)과 수급이 달랐던 원인 (2026-08-26 실측: NXT 미포함)
        stk_cd: alCode(req.params.code),
        amt_qty_tp: "1", // 1:금액(백만원)
        trde_tp: "0", // 0:순매수
        unit_tp: "1000",
      };
      const first = await client.request<Record<string, unknown>>(CHART_RESOURCE, "ka10060", params);
      const data = first.data;
      const rows = (data.stk_invsr_orgn_chart as Record<string, unknown>[]) ?? [];
      let contYn = first.contYn;
      let nextKey = first.nextKey;
      for (let page = 0; page < 4 && rows.length < want && contYn === "Y" && nextKey; page += 1) {
        const more = await client.request<Record<string, unknown>>(CHART_RESOURCE, "ka10060", params, {
          contYn: "Y",
          nextKey,
        });
        const add = (more.data.stk_invsr_orgn_chart as Record<string, unknown>[]) ?? [];
        if (add.length === 0) break;
        rows.push(...add);
        contYn = more.contYn;
        nextKey = more.nextKey;
      }
      data.stk_invsr_orgn_chart = rows;
      /*
       * 수급은 통합, 시세는 KRX — `overlayKrxCloses` 머리말.
       * **종목 상세의 「투자자 수급」 탭이 이 길로 온다.** 벤티지가 일별 표의 등락률이
       * 실제와 안 맞는다고 한 자리다.
       */
      await overlayKrxCloses(rows, req.params.code.replace(/_(AL|NX)$/i, ""));
      /*
       * **장마감 뒤 칸의 기준** (2026-12-17 — 벤티지: "정규장 끝나고 3시 30분부터 8시까지의 수급변화추이").
       * 원장의 오늘 줄 15:55 사진(c). 사진이 없고 줄이 20:00 뒤에 받은 것이면 기준이 못 된다 — 안 준다.
       */
      data.closeSnap = await closeSnapOf(req.params.code.replace(/_(AL|NX)$/i, "")).catch(() => null);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 외국인 보유 추이 (ka10008) - 일자별 보유주식수·지분율
  /**
   * 장중 외인·기관 **추정** 순매수 (한투 `HHPTJ04160200`, 2026-09-10). 09:30·10:00·11:20·13:20·14:30
   * 다섯 번 나오는 잠정치 — 확정 수급보다 몇 시간 먼저 방향을 말한다. 단위 주.
   */
  /**
   * 거래원 **일별 매매** `ka10043` (2026-09-10) — 한 창구가 이 종목을 며칠째 사고 있나.
   * 거래원 탭의 상위 5 는 「오늘 누적」뿐이라, 아침에 크게 산 창구와 며칠째 붙는 창구를 못 가른다.
   */
  router.get("/broker-days/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code).replace(/_(AL|NX)$/, "");
      const mmcm = String(req.query.mmcm ?? "").trim();
      if (!/^\d{3}$/.test(mmcm)) {
        res.status(400).json({ error: "창구 코드(3자리)가 필요합니다." });
        return;
      }
      const days = Math.min(Math.max(Number(req.query.days) || 10, 5), 60);
      const kst = (o: number) => new Date(Date.now() + 9 * 3600_000 - o * 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
      const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10043", {
        stk_cd: code,
        strt_dt: kst(Math.round(days * 1.6) + 3),
        end_dt: kst(0),
        qry_dt_tp: "0",
        pot_tp: "0",
        dt: String(days),
        sort_base: "1",
        mmcm_cd: mmcm,
        stex_tp: "3",
      });
      const list = Array.isArray(data.trde_ori_prps_anly) ? (data.trde_ori_prps_anly as Record<string, unknown>[]) : [];
      const n = (v: unknown) => {
        const x = Number(String(v ?? "").replace(/[,+]/g, ""));
        return Number.isFinite(x) ? x : 0;
      };
      const rows = list
        .map((r) => ({
          date: String(r.dt ?? ""),
          close: Math.abs(n(r.close_pric)),
          change: n(r.pred_pre),
          sell: Math.abs(n(r.sel_qty)),
          buy: Math.abs(n(r.buy_qty)),
          net: n(r.netprps_qty),
          total: Math.abs(n(r.trde_qty_sum)),
          weight: n(r.trde_wght),
        }))
        .filter((r) => /^\d{8}$/.test(r.date))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, days);
      res.json({ code, mmcm, rows });
    } catch (err) {
      next(err);
    }
  });
  /** 거래원 날짜별 상위 5 (ka10038 하루씩) · 프로그램 시간대별 (ka90008) — 클로드 연결용 (2026-12-28) */
  router.get("/broker-history/:code", async (req, res, next) => {
    try {
      const days = Math.min(Math.max(Number(req.query.days) || 20, 1), 20);
      res.json(await brokerHistory(client, String(req.params.code).replace(/_(AL|NX)$/, ""), days));
    } catch (err) {
      next(err);
    }
  });
  router.get("/program-time/:code", async (req, res, next) => {
    try {
      res.json(await programByTime(client, String(req.params.code).replace(/_(AL|NX)$/, "")));
    } catch (err) {
      next(err);
    }
  });
  /** 내 체결 — 차트 「복기」 (2026-09-10). 체결 창고(fillStore, kt00007 날짜별)에서 그 종목만 */
  router.get("/trades/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code).replace(/_(AL|NX)$/, "");
      const days = Math.min(Math.max(Number(req.query.days) || 365, 7), 1300);
      res.json({ ...(await tradesOf(code, days)), sync: fillSyncStatus() });
    } catch (err) {
      next(err);
    }
  });
  router.post("/trades/sync", async (req, res, next) => {
    try {
      const days = Math.min(Math.max(Number(req.body?.days) || 3, 0), 30);
      res.json({ count: await syncRecent(client, days), sync: fillSyncStatus() });
    } catch (err) {
      next(err);
    }
  });
  router.get("/investor-estimate/:code", async (req, res, next) => {
    try {
      res.json({ rows: await investorEstimate(req.params.code), ready: hantooReady() });
    } catch (err) {
      next(err);
    }
  });
  router.get("/foreign/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(FRGNISTT_RESOURCE, "ka10008", {
        stk_cd: req.params.code,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /**
   * **차트 아래 「지분·공매도」 칸의 재료** (2026-12-03 — 벤티지: "차트에 외국인 지분율이랑
   * 기관 지분율 그래프로 나오게 할 수 있어? 하단에" · "공매도랑 대차도 넣을 수 있는지 봐줘").
   *
   * **조회 0회다** — 밤마다 쌓는 일별 원장(`daily/<코드>.json`)과 하루 캐시인 종목목록만 읽는다.
   * 「공매도·대차」 패널은 `ka10008` 을 화면 열 때마다 직접 부르는데(석 달치쯤), 같은 값을 원장이
   * 더 길게(쌓기 시작한 날부터) 들고 있다.
   *
   *   fgn    외국인 지분율(%)            — 거래소 공식 값
   *   org    기관계 순매수(백만원)         — **기관 지분율은 공식 일별 값이 없다.** 화면이 이걸
   *                                         종가로 주식 수로 바꿔 누적하고 상장주식수로 나눈다
   *   short  공매도 거래비중(%, 거래대금 대비)
   *   loan   대차잔고(주)                 — 화면이 상장주식수로 나눠 비율로 그린다
   */
  router.get("/ownership/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code).replace(/_(AL|NX)$/, "");
      const { loadLedger } = await import("../dailyStore.js");
      const [led, idx] = await Promise.all([loadLedger(code), getStockIndex(client).catch(() => null)]);
      const ent = idx?.get(code) as { shares?: number } | undefined;
      res.json({
        code,
        shares: ent?.shares && ent.shares > 0 ? ent.shares : null,
        fgn: (led.fgnRatio ?? []).filter((r) => r.ratio !== null).map((r) => ({ d: r.d, v: r.ratio })),
        org: (led.flow ?? []).filter((r) => Number.isFinite(r.org)).map((r) => ({ d: r.d, v: r.org })),
        short: (led.short ?? []).filter((r) => r.ratio !== null).map((r) => ({ d: r.d, v: r.ratio })),
        loan: (led.loan ?? []).filter((r) => r.rmnd !== null).map((r) => ({ d: r.d, v: r.rmnd })),
        /* 거래량 탭(2026-12-03) — 급증한 날 누가 샀나. 원장 그대로라 TR 0. 단위 백만원 */
        flow: (led.flow ?? []).slice(-130).map((r) => ({ d: r.d, fgn: r.fgn, org: r.org, ind: r.ind })),
      });
    } catch (err) {
      next(err);
    }
  });

  // 공매도 추이 (ka10014)
  router.get("/shortsale/:code", async (req, res, next) => {
    try {
      const days = Math.min(Number(req.query.days) || 60, 365);
      const { data } = await client.request(SHSA_RESOURCE, "ka10014", {
        /*
         * 통합(_AL) — 2026-08-26 실측. KRX 단독은 매매비중 분모(거래대금)가 작아
         * 4.59% 로 나왔는데 키움 앱(통합)은 2.79% 였다. _AL 이 앱과 천원 단위까지
         * 일치(공매도 대금 302,272,068).
         */
        stk_cd: alCode(req.params.code),
        tm_tp: "1", // 1:기간
        strt_dt: daysAgoYyyymmdd(days),
        end_dt: todayYyyymmdd(),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 대차거래 추이 (ka20068) - 잔고주수·잔고금액
  router.get("/lending/:code", async (req, res, next) => {
    try {
      const days = Math.min(Number(req.query.days) || 60, 365);
      const { data } = await client.request(SLB_RESOURCE, "ka20068", {
        strt_dt: daysAgoYyyymmdd(days),
        end_dt: todayYyyymmdd(),
        all_tp: "0", // 입력 종목만
        stk_cd: req.params.code,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /*
   * 업종 분류 비교 — 키움 vs 한투.
   *
   * 바꾸기 전에 **실제로 나은지 눈으로 보려고** 둔다. 업종은 신호등의 「섹터 강세」와
   * 테마/업종 MAP 이 같이 쓰는 값이라 바꿔 놓고 나빠지면 되돌리기가 번거롭다.
   */
  router.get("/sector-compare", async (req, res, next) => {
    try {
      const codes = String(req.query.codes ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 20);
      const rows = [];
      for (const code of codes) {
        const [mood, profile] = await Promise.all([
          getSectorMood(client, code).catch(() => null),
          stockProfile(code).catch(() => null),
        ]);
        rows.push({
          code,
          name: profile?.name ?? "",
          kiwoom: mood?.sector?.name ?? null,
          hantooLarge: profile?.sectorLarge ?? null,
          hantooMid: profile?.sectorMid ?? null,
          hantooSmall: profile?.sectorSmall ?? null,
          hantooIndustry: profile?.industry ?? null,
        });
      }
      res.json({ rows });
    } catch (err) {
      next(err);
    }
  });

  // ---------------- 개별종목분석 화면용 ----------------

  // 거래원 (ka10002) - 매도/매수 상위 5개 증권사
  router.get("/broker/:code", async (req, res, next) => {
    try {
      const bareCd = req.params.code.replace(/_(AL|NX)$/i, "");
      const { data } = await client.request<Record<string, unknown>>(STKINFO_RESOURCE, "ka10002", {
        // 통합(_AL) — NXT 물량이 많은 창구(키움 등)가 KRX 단독에선 반토막으로 보였다.
        // ?stex=krx|nxt 는 진단용 — 기준이 의심될 때 단독값과 맞대 본다
        stk_cd:
          req.query.stex === "krx"
            ? bareCd
            : req.query.stex === "nxt"
              ? `${bareCd}_NX`
              : alCode(bareCd),
      }, { noAl: true });
      /*
       * 새벽엔 통합·단독 모두 빈 값이라 _AL 미지원 여부를 아직 실측 못 했다.
       * 만약 _AL 이 빈 응답이면 단독으로 한 번 더 — 기준이 좁아지는 건 아쉽지만
       * 거래원 패널이 통째로 비는 것보단 낫다.
       */
      const empty = !String(data?.buy_trde_qty_1 ?? "").replace(/[0\s]/g, "") &&
        !String(data?.sel_trde_qty_1 ?? "").replace(/[0\s]/g, "");
      if (empty && req.query.stex !== "krx") {
        const retry = await client.request(STKINFO_RESOURCE, "ka10002", {
          stk_cd: req.params.code,
        });
        const retryHas = String(retry.data?.buy_trde_qty_1 ?? "").replace(/[0\s]/g, "");
        if (retryHas) {
          res.json(retry.data);
          return;
        }
      }
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 시세표성정보 (ka10007) - 시/고/저/기준가/상하한가/예상체결 등 시세 한 덩어리
  router.get("/snapshot/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(MRKCOND_RESOURCE, "ka10007", {
        // 통합(_AL) — 거래대금·거래량이 키움 앱(통합)과 같아야 한다
        stk_cd: alCode(req.params.code),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /**
   * 거래소별 시세 — KRX / NXT / 통합.
   *
   * 키움은 **종목코드 접미사로 거래소를 가른다** (실측 확인):
   *   005930     → KRX      고가 275,500  거래량 11,158,647
   *   005930_NX  → NXT      고가 278,000  거래량 11,553,547
   *   005930_AL  → 통합     고가 278,000  거래량 22,712,194  (= KRX + NXT)
   *
   * 지금까지 화면의 고가·저가는 KRX만 본 값이었다. NXT에서 더 높이 찍힌 걸 놓치고 있었으므로
   * 둘을 나란히 준다. `_AL` 은 두 곳을 합친 값이라 "그날 진짜 고가"가 여기 있다.
   */
  router.get("/exchanges/:code", async (req, res, next) => {
    try {
      // 이미 접미사가 붙어 오면 떼고 다시 붙인다 (화면마다 코드 형태가 달라서)
      const bare = String(req.params.code).replace(/_(AL|NX)$/i, "");
      const targets = [
        { key: "krx", label: "KRX", code: bare },
        { key: "nxt", label: "NXT", code: `${bare}_NX` },
        { key: "all", label: "통합", code: `${bare}_AL` },
      ];

      const num = (v: unknown) => {
        const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
        return Number.isFinite(n) ? Math.abs(n) : null;
      };

      // 초당 5회 제한 안쪽이라 한 번에 보낸다
      const rows = await Promise.all(
        targets.map(async (t) => {
          try {
            /*
             * ⚠️ **`ka10001` 이 아니라 `ka10007`.**
             *
             * `ka10001`(주식기본정보)에는 **거래대금이 없다.** 거래량만 준다.
             * 그래서 요약줄의 거래대금이 일봉에서 오고 있었고, 개장 전에는 어제 값이
             * 그대로 남아 08~09시 NXT 프리마켓에 「0억」이 떴다.
             *
             * `ka10007`(시세표성정보)은 같은 값에 **`trde_prica` 까지** 준다. 접미사도
             * 그대로 먹는다 — 09:13 실측으로 KRX 19,425억 + NXT 16,736억 = 통합 36,161억,
             * 정확히 합계다.
             */
            /*
             * ⚠️ noAl (2026-08-26) — 이 라우트는 접미를 **스스로** 관리한다(KRX=bare).
             * 중앙 _AL 래퍼가 bare 를 _AL 로 바꿔서 KRX 줄에 통합 값이 들어갔었다 —
             * 「모든 종목의 NXT 고저가 KRX 와 똑같다」의 원인.
             */
            const { data } = await client.request<Record<string, unknown>>(
              MRKCOND_RESOURCE,
              "ka10007",
              { stk_cd: t.code },
              { noAl: true },
            );
            return {
              key: t.key,
              label: t.label,
              price: num(data.cur_prc),
              open: num(data.open_pric),
              high: num(data.high_pric),
              low: num(data.low_pric),
              volume: num(data.trde_qty),
              /*
               * **거래대금도 거래소별로 준다.**
               *
               * 요약줄의 거래대금은 KRX 조회 하나에서만 오고 있었다. 그래서 08~09시
               * NXT 프리마켓에는 KRX 가 장전 시간외 몇 백 주뿐이라 **「거래대금 0억」**
               * 이 떴다 — 정작 그 시간에 실제로 도는 건 NXT 쪽이다.
               *
               * 키움은 백만원 단위로 준다. 억으로 바꾸는 건 화면이 한다.
               */
              tradeValue: num(data.trde_prica),
              /* 상장주식수(천주) — 회전율을 내려면 있어야 한다. 거래소가 달라도 같은 값이다 */
              shares: num(data.flo_stkcnt),
              // 등락률은 부호가 의미를 가지므로 절댓값을 취하지 않는다
              changeRate: Number(String(data.flu_rt ?? "").replace(/[+,\s]/g, "")) || 0,
              error: null as string | null,
            };
          } catch (err) {
            return {
              key: t.key,
              label: t.label,
              price: null, open: null, high: null, low: null, volume: null, tradeValue: null,
              shares: null, changeRate: 0,
              error: err instanceof Error ? err.message : "조회 실패",
            };
          }
        }),
      );

      res.json({ code: bare, exchanges: rows });
    } catch (err) {
      next(err);
    }
  });

  // 신용매매동향 (ka10013) - 융자 신규/상환/잔고, 잔고율
  router.get("/credit/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(STKINFO_RESOURCE, "ka10013", {
        stk_cd: req.params.code,
        dt: todayYyyymmdd(),
        qry_tp: "1", // 1:융자
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 일별 거래상세 (ka10015) - 장전/장중/장후 거래 비중, 체결강도, 수급
  // strt_dt는 "조회 시작일"이 아니라 기준일이고, 이 날짜에서 과거로 거슬러 내려온다.
  // 과거 날짜를 넣으면 최신 데이터가 안 나오므로 오늘을 넘겨야 한다.
  router.get("/daily-detail/:code", async (req, res, next) => {
    try {
      const { data } = await client.request<Record<string, unknown>>(STKINFO_RESOURCE, "ka10015", {
        // 통합(_AL) — 거래 비중·수급이 키움 앱(통합)과 같아야 한다
        stk_cd: alCode(req.params.code),
        strt_dt: todayYyyymmdd(),
      });
      /* 거래 비중은 통합, 종가는 KRX — `overlayKrxCloses` 머리말 */
      await overlayKrxCloses(
        (data.daly_trde_dtl as Record<string, unknown>[]) ?? [],
        req.params.code.replace(/_(AL|NX)$/i, ""),
        { priceKey: "close_pric" },
      );
      await fillDailyDetailFlow(data, req.params.code.replace(/_(AL|NX)$/i, "")).catch(() => undefined);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /*
   * 체결강도 추이 (ka10046 시간별 / ka10047 일별).
   *
   * 시간별은 **한 번에 60줄 — 최근 한 시간**뿐이다(2026-10-08 실측). 그래서 장중에 봐도
   * 「장 초반엔 셌는데 지금 식네」가 안 보였다. `strengthDay` 가 연속조회로 09:00 까지
   * 뒤로 걸어가 하루치를 모아 들고 있다가, 그 뒤로는 맨 앞 한 쪽만 덧댄다.
   * 키움 차례(최신이 앞)를 그대로 지켜 돌려준다 — 화면이 이미 그 차례로 뒤집어 읽는다.
   */
  router.get("/strength/:code", async (req, res, next) => {
    try {
      if (req.query.mode === "daily") {
        const { data } = await client.request<Record<string, unknown>>(MRKCOND_RESOURCE, "ka10047", {
          // 통합(_AL) — 체결강도도 전체 체결 기준
          stk_cd: alCode(req.params.code),
        });
        await overlayKrxCloses(
          (data.cntr_str_daly as Record<string, unknown>[]) ?? [],
          req.params.code.replace(/_(AL|NX)$/i, ""),
        );
        res.json(data);
        return;
      }
      const rows = await strengthDay(client, req.params.code.replace(/_(AL|NX)$/i, ""));
      res.json({ cntr_str_tm: rows.slice().reverse() });
    } catch (err) {
      next(err);
    }
  });

  // 일별 투자자별 순매매 (ka10059) - 개인/외국인/기관 + 기관 세부(투신·연기금 등)
  router.get("/investor-daily/:code", async (req, res, next) => {
    try {
      // amt_qty_tp 1:금액(백만) 2:수량
      const amtQty = req.query.qty === "1" ? "2" : "1";
      /*
       * 며칠치가 필요한가 (2026-08-31 요청 — 「30일밖에 안 되네, 240일까지」).
       *
       * ⚠️ 한 번 부르면 **100줄**이 온다(실측: 삼성전자 2026-04-03~08-28).
       * 60·120일은 그 안에서 해결되지만 240일은 **연속조회**가 있어야 한다.
       * 필요한 만큼만 넘긴다 — 넉넉히 부르면 조회 수만 버린다.
       */
      const want = Math.max(1, Math.min(400, Number(req.query.days) || 30));
      const params = {
        dt: todayYyyymmdd(),
        /*
         * 통합(_AL) — 2026-08-26 실측. KRX 단독은 하이닉스 8/25 개인 +618,857 인데
         * 키움 앱(통합)은 +802,218 이었다(NXT 몫 누락). _AL 이 앱과 자리수까지 일치.
         */
        stk_cd: alCode(req.params.code),
        amt_qty_tp: amtQty,
        trde_tp: "0", // 순매수
        unit_tp: "1000",
      };
      const first = await client.request<Record<string, unknown>>(
        STKINFO_RESOURCE,
        "ka10059",
        params,
      );
      const data = first.data;
      const rows = (data.stk_invsr_orgn as Record<string, unknown>[]) ?? [];
      let contYn = first.contYn;
      let nextKey = first.nextKey;
      /* 다섯 쪽이면 500줄 — 400일을 달라 해도 넘친다. 무한 루프 방지도 겸한다 */
      for (let page = 0; page < 5 && rows.length < want && contYn === "Y" && nextKey; page += 1) {
        const more = await client.request<Record<string, unknown>>(
          STKINFO_RESOURCE,
          "ka10059",
          params,
          { contYn: "Y", nextKey },
        );
        const add = (more.data.stk_invsr_orgn as Record<string, unknown>[]) ?? [];
        if (add.length === 0) break;
        rows.push(...add);
        contYn = more.contYn;
        nextKey = more.nextKey;
      }
      data.stk_invsr_orgn = rows;
      /* 수급은 통합, 시세는 KRX — 위 `overlayKrxCloses` 머리말 */
      await overlayKrxCloses(rows, req.params.code.replace(/_(AL|NX)$/i, ""));
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 종목별 프로그램매매 추이 (ka90013) - 일자별 프로그램 순매수 금액/수량
  router.get("/program/:code", async (req, res, next) => {
    try {
      const { data } = await client.request<Record<string, unknown>>(MRKCOND_RESOURCE, "ka90013", {
        // 통합(_AL) — 프로그램도 NXT 몫 포함 (실측: _AL 로 값이 온다)
        stk_cd: alCode(req.params.code),
        date: todayYyyymmdd(),
        amt_qty_tp: "1", // 1:금액(백만)
      });
      await overlayKrxCloses(
        (data.stk_daly_prm_trde_trnsn as Record<string, unknown>[]) ?? [],
        req.params.code.replace(/_(AL|NX)$/i, ""),
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /**
   * 업종(지수) 분봉 — ka20005. 지수의 장중 흐름을 그리는 데 쓴다.
   * inds_cd: 001 코스피 / 101 코스닥 / 201 코스피200
   */
  /**
   * 업종(지수) 일봉 — ka20006. 손질 전 원본 그대로.
   *
   * `indexDetail` 이 이미 이 조회를 쓰지만 **캔들만 꺼내 쓴다.** 거래량·거래대금 같은
   * 필드가 실제로 오는지는 원본을 봐야 안다 — 분봉(`index-intraday`)과 같은 자리에 둔다.
   */
  router.get("/index-daily/:code", async (req, res, next) => {
    try {
      const { data } = await client.request(CHART_RESOURCE, "ka20006", {
        inds_cd: req.params.code,
        base_dt: todayYyyymmdd(),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/index-intraday/:code", async (req, res, next) => {
    try {
      const tic = typeof req.query.tic === "string" ? req.query.tic : "5";
      const { data } = await client.request(CHART_RESOURCE, "ka20005", {
        inds_cd: req.params.code,
        tic_scope: tic,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // 업종·테마 분위기 — 이 종목이 속한 섹터가 오늘 오르고 있는지
  router.get("/sector-mood/:code", async (req, res, next) => {
    try {
      /*
       * 업종 등락률은 **키움**이다. 한투 지수업종은 쓸 수 없다 —
       * 대분류가 「시가총액규모대/중/소」라 업종이 아니고, 중분류는 셀트리온·포스코퓨처엠을
       * 「증권」으로 넣는다(실측). 게다가 등락률을 내려면 업종**지수**가 있어야 하는데
       * 표준산업분류에는 지수가 없다.
       *
       * 대신 **표준산업분류를 같이 실어 보낸다.** 이건 키움보다 확실히 자세하다 —
       * 키움이 「전기/전자」 하나로 묶는 삼성전자·SK하이닉스·포스코퓨처엠이
       * 통신방송장비 / 반도체 / 이차전지로 갈린다.
       */
      /*
       * 네이버 테마를 **같이 실어 보낸다** (2026-08-28) — 조회가 아니라 파일이라 공짜다.
       * 키움 테마는 묶음이 거칠어서 「왜 여기 있나」가 안 풀렸는데, 네이버는 종목마다
       * 편입 사유가 한 줄씩 붙어 있다. 그 한 줄이 이 화면에서 제일 쓸모 있다.
       */
      const [mood, profile, naver] = await Promise.all([
        getSectorMood(client, req.params.code),
        stockProfile(req.params.code).catch(() => null),
        themesOfStock(req.params.code).catch(() => []),
      ]);
      res.json({ ...mood, industry: profile?.industry ?? null, naverThemes: naver });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 체결 목록 하나만 — **체결강도를 싸게 얻는 길.**
   *
   * 호가 조회(`orderBook`)는 TR 을 셋 부른다. 시세 요약줄과 체결강도 화면은
   * 체결강도만 있으면 되는데 그때마다 셋을 부르면 **초당 5건 제한**에 금방 닿는다.
   * `ka10003` 하나만 부른다.
   *
   * 체결강도는 `100` 을 넘으면 매수 체결이 우세하다는 뜻이다.
   */
  router.get("/ticks/:code", async (req, res, next) => {
    try {
      const bare = String(req.params.code).replace(/_(AL|NX)$/i, "");
      const { data } = await client.request<Record<string, unknown>>(
        "/api/dostk/stkinfo",
        "ka10003",
        { stk_cd: bare },
      );
      const rows = Array.isArray(data.cntr_infr) ? (data.cntr_infr as Record<string, unknown>[]) : [];
      const n = (v: unknown) => Number(String(v ?? "").replace(/[+,\s]/g, "")) || 0;
      const ticks = rows
        .map((r) => ({
          t: String(r.tm ?? "").trim(),
          price: Math.abs(n(r.cur_prc)),
          // 부호가 방향이다 — 음수면 매도 체결
          qty: Number(String(r.cntr_trde_qty ?? "").replace(/[,\s]/g, "")) || 0,
          strength: n(r.cntr_str),
          rate: Number(String(r.pre_rt ?? "").replace(/[+,\s]/g, "")) || 0,
        }))
        .filter((r) => r.t.length >= 6 && r.price > 0);
      res.json({ code: bare, strength: ticks[0]?.strength ?? null, ticks });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 종목 한 장 요약 — 몸값(시총·회전율·체결강도)과 오늘 수급(개인·외국인·기관 세부·프로그램).
   * 조회 넷을 서버에서 합친다 — 화면이 따로 부르면 조각조각 뜬다.
   */
  router.get("/summary/:code", async (req, res, next) => {
    try {
      res.json(await stockSummary(client, req.params.code));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 장중 기준선 — VWAP · 시가갭 · 전일고저 · 장초반 30분.
   * 분봉 + 일봉 두 번 조회다. 개별종목 화면에서만 부른다.
   */
  router.get("/intraday/:code", async (req, res, next) => {
    try {
      res.json({ levels: await intradayLevels(client, req.params.code) });
    } catch (err) {
      next(err);
    }
  });

  // 분봉 차트 (ka10080)
  router.get("/chart/minute/:code", async (req, res, next) => {
    try {
      const tic = typeof req.query.tic_scope === "string" ? req.query.tic_scope : "1";
      const { data } = await client.request(CHART_RESOURCE, "ka10080", {
        stk_cd: req.params.code,
        tic_scope: tic,
        upd_stkpc_tp: "1",
      }, { noAl: true });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /*
   * 증권사 목표주가·투자의견 (한국투자증권). 키움에 없는 값이다.
   *
   * 현재가는 여기서 키움으로 받아 넘긴다 — 한투가 주는 건 의견을 낸 날의 전일종가라
   * 그걸로 괴리율을 재면 며칠 묵은 값이 나온다.
   */
  /*
   * 체결금액대별 매매비중 — 하루 거래를 체결 한 건의 금액 크기별로 쪼갠다.
   * 소액 구간이 사고 고액 구간이 팔면 개인이 받고 큰손이 던지는 중이다.
   */
  router.get("/trade-size/:code", async (req, res, next) => {
    try {
      res.json({ rows: await tradeSizeMix(client, req.params.code) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/opinion/:code", async (req, res, next) => {
    try {
      if (!hantooReady()) {
        res.status(503).json({ error: "한국투자증권 API 키가 설정되지 않았습니다" });
        return;
      }
      let price: number | null = null;
      try {
        /*
         * ⚠️ `cur_prc` 다 (2026-12-06 — 키움 공식 명세와 대조하다 찾음). 여기는 **키움 ka10001** 인데
         * 한투 필드 이름(`stk_prpr`)으로 읽고 있어서 현재가가 **늘 비었다** → 괴리율이 늘 「묵은 값」이었다.
         */
        const { data } = await client.request<{ cur_prc?: string }>(
          STKINFO_RESOURCE,
          "ka10001",
          { stk_cd: req.params.code },
        );
        const p = Math.abs(Number(String(data.cur_prc ?? "").replace(/[+,\s]/g, "")));
        if (Number.isFinite(p) && p > 0) price = p;
      } catch {
        // 현재가를 못 받아도 의견은 보여 준다 — 괴리율만 묵은 값이 된다
      }
      res.json(await analystOpinion(req.params.code, price));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 야후 심볼 차트 — 전광판의 미국 지수·원자재를 눌렀을 때.
   * 숫자 한 줄만 보면 「어디쯤인가」를 모른다.
   */
  /** 해외·환율·선물·코인 줄의 당일 선 — 야후 spark 배치, 3분 캐시 (2026-12-04 시황 개편, globalSparks.ts) */
  router.get("/global-sparks", async (req, res, next) => {
    try {
      const symbols = String(req.query.symbols ?? "").split(",").filter(Boolean);
      res.json({ sparks: await getGlobalSparks(symbols) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/yahoo-chart", async (req, res, next) => {
    try {
      const symbol = String(req.query.symbol ?? "").trim();
      if (!symbol) {
        res.status(400).json({ error: "symbol 이 필요합니다" });
        return;
      }
      const range = CHART_RANGES.includes(String(req.query.range))
        ? String(req.query.range)
        : "6mo";
      res.json(await yahooChart(symbol, range));
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- 네이버 테마 DB (2026-08-28) ---------------- */

  /** 저장된 테마 — 화면이 읽는 자리. 조회가 없다(파일에서 읽는다) */
  router.get("/naver-themes", async (_req, res, next) => {
    try {
      res.json(await loadThemes());
    } catch (err) {
      next(err);
    }
  });

  /** 요약 — 「언제 받은 것인가」 */
  router.get("/naver-themes/summary", async (_req, res, next) => {
    try {
      res.json(await themeSummary());
    } catch (err) {
      next(err);
    }
  });

  /** 받는 중인지 — 10분 넘게 걸리므로 화면이 진행률을 물어본다 */
  router.get("/naver-themes/progress", (_req, res) => {
    res.json(themeFetchProgress());
  });

  /**
   * 다시 받기 — **사람이 눌러야 돈다.**
   *
   * 테마 구성은 매일 바뀌는 값이 아니라 주 1회면 충분하다. 자동 스케줄을 걸어 두면
   * 쓰지도 않는 데이터를 매일 300장씩 받게 된다.
   * `limit` 은 시험용이다(앞에서 몇 개만).
   */
  router.post("/naver-themes/fetch", async (req, res, next) => {
    try {
      const limit = Number(req.query.limit) || undefined;
      // 기다리지 않는다 — 10분짜리 작업이라 응답을 붙들면 브라우저가 먼저 끊는다
      void fetchAllThemes({ limit }).catch(() => undefined);
      res.json({ started: true, limit: limit ?? null });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 테마 강도 — 분류는 파일, 숫자는 스냅샷. **조회가 0회다.**
   * 등락률·상승비율·연속성을 우리가 계산하므로 국내·ETF·미국이 같은 자로 재진다.
   */
  router.get("/theme-strength/:market", async (req, res, next) => {
    try {
      const m = req.params.market;
      const market = m === "us" ? "us" : m === "etf" ? "etf" : "kr";
      /* `?hidden=1` 은 **되살리는 화면만** 쓴다 — 평소 목록에는 숨긴 것이 안 온다 */
      const includeHidden = req.query.hidden === "1";
      const r = await themeStrength(market, { includeHidden });
      res.json({ ...r, hidden: await listHidden() });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **대세 테마 분석** (2026-10-08) — 기간을 주면 그 기간으로 다시 줄 세운다.
   *
   * MAP 은 오늘의 지도고 이쪽은 흐름이다. 「많이 오른 순」과 「종합 점수 순」 둘을 같이 준다 —
   * 관심이 쏠린 것과 찐으로 가는 것은 다른 물음이라 한 줄로 못 답한다.
   * 파일과 일봉 캐시만 쓰므로 **조회가 0회**다.
   */
  /**
   * **한눈에** (2026-10-08) — 시장 셋 × 기간 넷 × 줄 세우기 둘을 **한 번에**.
   *
   * 벤티지: "일일이 하나씩 클릭해서 봐야 돼 … 한눈에 보는 게 필요하다고."
   * 클릭해서 비교하게 만들면 사람은 비교를 안 한다. 전부 파일·캐시라 한 번에 내도 싸다.
   */
  router.get("/theme-trend-overview", async (req, res, next) => {
    try {
      const top = Math.min(Math.max(Number(req.query.top) || 5, 3), 10);
      res.json(await themeTrendOverview(top));
    } catch (err) {
      next(err);
    }
  });

  /**
   * **테마 추이 차트** (2026-12-15) — 테마마다 동일가중 지수(첫날 100)와 통계. 일봉 원장·파일·스냅샷만 써서 조회 0회.
   * `?source=mine|naver&days=60&imported=1`
   */
  /** 테마 구성종목 상세 (2026-12-19) — `?codes=a,b,c` (최대 120) · 기간 등락률 · 외국인·주포 수급(억) */
  router.get("/theme-members", async (req, res, next) => {
    try {
      const codes = String(req.query.codes ?? "").split(",").map((c) => c.trim()).filter((c) => /^[0-9A-Z]{6}$/.test(c));
      res.json({ rows: await themeMembers(client, codes) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/theme-chart", async (req, res, next) => {
    try {
      const source = req.query.source === "naver" ? "naver" : "mine";
      const want = Number(req.query.days) || 60;
      const days = ((CHART_DAYS as readonly number[]).includes(want) ? want : 60) as ChartDays;
      res.json(await themeChart(client, source, days, req.query.imported === "1"));
    } catch (err) {
      next(err);
    }
  });

  router.get("/theme-trend/:market", async (req, res, next) => {
    try {
      const m = req.params.market;
      const market = m === "us" ? "us" : m === "etf" ? "etf" : "kr";
      const want = Number(req.query.days) || 5;
      const days = (TREND_DAYS as readonly number[]).includes(want)
        ? (want as (typeof TREND_DAYS)[number])
        : 5;
      res.json(await themeTrend(market, days));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 테마 자금흐름 (2026-10-12) — ETF 자금흐름의 테마 판. 같은 잣대로 나란히 본다.
   * 전부 파일에서 읽어 조회 0회. 미국은 일봉 원장에 없어 안 받는다.
   */
  /*
   * 테마 구성종목 전용 길은 **걷어냈다** (2026-10-13). 자금흐름 표도 테마맵과 같은
   * `ConstituentSheet` 를 띄우고, 그 시트는 `/theme-strength` 로 받아 간다.
   */

  router.get("/theme-flow/:market", async (req, res, next) => {
    try {
      res.json(await themeFlow(req.params.market === "etf" ? "etf" : "kr"));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 테마 숨기기 / 되살리기 (2026-08-30).
   *
   * 네이버에서 긁어온 분류라 **지울 수는 없다** — 지워도 다음 동기화에 돌아온다.
   * 그래서 원본은 두고 가리개만 우리가 갖는다. 여기서 바꾸면 테마 DB·MAP·신호등이
   * 전부 따라온다(themeStrength 한 곳에서 거르므로).
   */
  router.put("/theme-hidden", async (req, res, next) => {
    try {
      const keys = (req.body?.keys ?? []) as string[];
      const hidden = Boolean(req.body?.hidden);
      /* 이름도 같이 받는다 — 나중에 그 테마가 사라져도 무엇이었는지 말할 수 있게 */
      const names = (req.body?.names ?? {}) as Record<string, string>;
      res.json({ hidden: await setHidden(Array.isArray(keys) ? keys : [], hidden, names) });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/theme-hidden", async (_req, res, next) => {
    try {
      res.json({ hidden: await clearHidden() });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 시장 렌즈 — 체온계(일봉 캐시로 소급 계산) + 테마 로테이션 + 미국 밤사이.
   * 장전 브리핑·마켓 브리핑·시장 흐름이 같은 판을 나눠 본다. 조회 0회.
   */
  router.get("/lens", async (_req, res, next) => {
    try {
      const [thermo, rotation, us] = await Promise.all([
        marketThermo(),
        themeRotation(),
        usOvernight(),
      ]);
      res.json({ thermo, rotation, us });
    } catch (err) {
      next(err);
    }
  });

  /** 테마 브리핑 — 국내·미국이 같은 이야기를 하는 짝과 「누가 앞서나」 */
  /*
   * 국내 테마 ↔ 미국 업종 다리 (2026-09-15, themeBridge.ts). **한 칸짜리 `/:no` 는 맨 뒤** — `/overnight` 이
   * 먹히지 않게(밟으면 안 되는 것 목록의 첫 줄).
   */
  router.get("/theme-bridge/overnight", async (_req, res, next) => {
    try {
      res.json(await overnightBridge());
    } catch (err) {
      next(err);
    }
  });
  router.get("/theme-bridge/pairs", async (_req, res, next) => {
    try {
      res.json(await bridgePairs());
    } catch (err) {
      next(err);
    }
  });
  router.get("/theme-bridge/us-industry/:code", async (req, res, next) => {
    try {
      res.json({ industry: await usIndustryTop(String(req.params.code)) });
    } catch (err) {
      next(err);
    }
  });
  router.get("/theme-bridge/:no", async (req, res, next) => {
    try {
      const no = Number(req.params.no);
      if (!Number.isInteger(no)) {
        res.status(400).json({ error: "테마 번호가 아닙니다" });
        return;
      }
      res.json({ bridge: await bridgeForTheme(no) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 시세분석(해외) — 미국 순위판 (2026-09-16, usRank.ts). 네이버 해외주식 거래소 목록을 합쳐 다시 줄 세운다.
   * kind: value(거래대금) · volume(거래량) · cap(시가총액) · up · down, ex: all · NASDAQ · NYSE · AMEX, minValue: 달러
   */
  router.get("/us-rank", async (req, res, next) => {
    try {
      const kinds = ["value", "volume", "cap", "up", "down", "popular"] as const;
      const kind = (kinds as readonly string[]).includes(String(req.query.kind)) ? (String(req.query.kind) as UsRankKind) : "value";
      const exRaw = String(req.query.ex ?? "all").toUpperCase();
      const ex = (["NASDAQ", "NYSE", "AMEX"].includes(exRaw) ? exRaw : "all") as UsExchange | "all";
      const minValue = Number(req.query.minValue ?? 0) || 0;
      const limit = Number(req.query.limit ?? 50) || 50;
      res.json(await usRank({ kind, ex, minValue, limit }));
    } catch (err) {
      next(err);
    }
  });

  /* 종목분석(해외) 묶음 (2026-09-17, usMarket.ts) — 업종 MAP(한투) · ETF 자금흐름(야후) · 인기·화제 · 실적·일정 */
  /* 돈의 흐름 「지금」 (2026-09-17, moneyNow.ts) — 판정 띠·돈이 가는 곳·사는 손·내 계좌·시간대 플랜. 60초 캐시, ?fresh=1 은 ↻ */
  router.get("/money-now", async (req, res, next) => {
    try {
      res.json(await moneyNow(client, { fresh: req.query.fresh === "1" }));
    } catch (err) {
      next(err);
    }
  });

  /* 오늘 VI 걸린 종목 전부 (ka10054, 60초 캐시) — 시세분석 표의 「오늘 VI」 표식 (2026-09-17) */
  router.get("/vi-today", async (_req, res, next) => {
    try {
      const m = await viTodayMap(client);
      res.json({ at: Date.now(), ok: m !== null, rows: m ? Object.fromEntries(m) : {} });
    } catch (err) {
      next(err);
    }
  });

  router.get("/us/sectors", async (_req, res, next) => {
    try {
      res.json(await usSectorMap());
    } catch (err) {
      next(err);
    }
  });
  router.get("/us/etf-flow", async (req, res, next) => {
    try {
      res.json(await usEtfFlow({ fresh: req.query.fresh === "1" }));
    } catch (err) {
      next(err);
    }
  });
  router.get("/us/buzz", async (_req, res, next) => {
    try {
      res.json(await usBuzz());
    } catch (err) {
      next(err);
    }
  });
  router.get("/us/events", async (req, res, next) => {
    try {
      const symbols = String(req.query.symbols ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      res.json(await usEvents(symbols));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 네이버 증권(개편판) 넷 (2026-09-16, naverMarket.ts) — 증시자금동향 · 시장 캘린더 · 리서치 보드.
   * (해외 인기 종목은 /us-rank?kind=popular)
   */
  /*
   * **시장 전체 공매도·대차잔고** (2026-11-27) — 조회 0회. 우리 원장(전종목 `ka10014`·`ka20068`)을
   * 더한 것이라, 여기서는 하루 한 번 세어 둔 파일을 그대로 준다. 자세한 사정은 `shortLoanMarket` 머리말.
   */
  router.get("/short-loan", async (_req, res, next) => {
    try {
      res.json(await shortLoanMarket(client));
    } catch (err) {
      next(err);
    }
  });

  router.get("/naver/deposit-trend", async (req, res, next) => {
    try {
      res.json(await depositTrend(Math.min(Math.max(Number(req.query.days ?? 60) || 60, 5), 120)));
    } catch (err) {
      next(err);
    }
  });
  router.get("/naver/calendar", async (req, res, next) => {
    try {
      const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      const ok = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
      const from = ok(req.query.from) ?? today;
      const to = ok(req.query.to) ?? new Date(Date.parse(from) + 13 * 86_400_000).toISOString().slice(0, 10);
      res.json(await marketCalendar(from, to));
    } catch (err) {
      next(err);
    }
  });
  /* 융합 셋 — AI 브리핑 · 종목토론 랭킹 · 네이버페이 이용자 랭킹 (2026-09-16) */
  router.get("/naver/briefing", async (_req, res, next) => {
    try {
      res.json(await naverBriefings());
    } catch (err) {
      next(err);
    }
  });
  router.get("/naver/discussion", async (_req, res, next) => {
    try {
      const d = await discussionRanking();
      const idx = await getStockIndex(client).catch(() => null);
      for (const it of d.items) it.name ??= idx?.get(it.code)?.name ?? null;
      res.json(d);
    } catch (err) {
      next(err);
    }
  });
  router.get("/naver/npay-rank", async (req, res, next) => {
    try {
      const kind = req.query.kind === "assetAmount" ? "assetAmount" : "earningRate";
      const age = (["all", "20", "30", "40", "50", "60"].includes(String(req.query.age)) ? String(req.query.age) : "all") as NpayAge;
      res.json(await npayRanking(kind, age, 20));
    } catch (err) {
      next(err);
    }
  });
  router.get("/naver/research", async (_req, res, next) => {
    try {
      const board = await researchBoard();
      /* 네이버 리서치는 종목코드만 주는 줄이 있다 — 키움 종목 목록으로 이름을 채운다(조회 0회, 캐시) */
      const idx = await getStockIndex(client).catch(() => null);
      const nm = (code: string | null) => (code && idx ? idx.get(code)?.name ?? null : null);
      for (const h of board.hot) h.name ??= nm(h.code);
      for (const arr of Object.values(board.latest)) for (const h of arr) h.name ??= nm(h.code);
      for (const g of [...board.goalUp, ...board.goalDown]) if (!g.name || g.name === g.code) g.name = nm(g.code) ?? g.name;
      res.json(board);
    } catch (err) {
      next(err);
    }
  });

  router.get("/theme-links", async (_req, res, next) => {
    try {
      res.json(await themeLinks());
    } catch (err) {
      next(err);
    }
  });

  /** 미국 테마만 다시 받기 — 63장 안팎이라 2분이면 끝난다 */
  router.post("/naver-themes/fetch-us", async (_req, res, next) => {
    try {
      void refreshUsThemes().catch(() => undefined);
      res.json({ started: true });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 일봉 캐시 다시 받기 — 10분쯤 걸린다(3,000종목 안팎, 초당 5건 제한).
   * 평소엔 장 마감 뒤 자동으로 돈다.
   */
  router.post("/daily-closes/build", async (_req, res, next) => {
    try {
      void buildCloses(client).catch(() => undefined);
      res.json({ started: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/daily-closes/progress", (_req, res) => {
    res.json(closesProgress());
  });

  /** 언제 받았고 몇 종목이 들어 있나 — 「—」가 뜰 때 원인을 가리려면 이게 있어야 한다 */
  router.get("/daily-closes/summary", async (_req, res, next) => {
    try {
      const s = await loadCloses();
      res.json({ builtAt: s.builtAt, total: Object.keys(s.closes).length });
    } catch (err) {
      next(err);
    }
  });

  /** ETF 목록 — **요청 한 번**이라 기다렸다 결과를 준다 */
  router.post("/naver-themes/fetch-etf", async (_req, res, next) => {
    try {
      res.json(await refreshEtfs());
    } catch (err) {
      next(err);
    }
  });

  /*
   * **미국 테마 MAP 의 타일 크기** (2026-12-07 — 벤티지: "국내맵 처럼 … 히트맵 형식으로도 보고").
   * 크기 = 최근 20거래일 **평균 거래대금(달러)**. 야후 일봉(1mo)의 종가×거래량 — crumb 가 필요 없다.
   * 오늘 하루 값으로 하면 미국 장 전엔 0 이라 지도가 흔들리므로 20일 평균을 쓴다. 6시간 캐시, 여섯 개씩.
   */
  const usSizeCache = new Map<string, { at: number; dv20: number | null }>();
  router.get("/us-theme-sizes", async (req, res, next) => {
    try {
      const syms = String(req.query.symbols ?? "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s))
        .slice(0, 80);
      const need = syms.filter((s) => {
        const h = usSizeCache.get(s);
        return !h || Date.now() - h.at > 6 * 3600_000;
      });
      for (let i = 0; i < need.length; i += 6) {
        await Promise.all(
          need.slice(i, i + 6).map(async (s) => {
            const c = await yahooChart(s, "1mo").catch(() => null);
            const bars = (c?.candles ?? []).filter((b) => b.close > 0 && b.volume > 0).slice(-20);
            const dv20 = bars.length > 0 ? bars.reduce((a, b) => a + b.close * b.volume, 0) / bars.length : null;
            usSizeCache.set(s, { at: Date.now(), dv20 });
          }),
        );
      }
      res.json({ sizes: Object.fromEntries(syms.map((s) => [s, usSizeCache.get(s)?.dv20 ?? null])) });
    } catch (err) {
      next(err);
    }
  });

  /*
   * 미국 ETF 구성종목 — 섹터 MAP 타일을 눌렀을 때 「무엇이 들었나」 (2026-08-27).
   * 「소프트웨어 +6%」만 봐서는 무엇이 밀어 올렸는지를 모른다. 하루 캐시다.
   */
  router.get("/us-etf-holdings", async (req, res, next) => {
    try {
      const symbol = String(req.query.symbol ?? "").trim();
      if (!symbol) {
        res.status(400).json({ error: "symbol 이 필요합니다" });
        return;
      }
      res.json(await usEtfHoldings(symbol));
    } catch (err) {
      next(err);
    }
  });

  /*
   * **섹터 ETF 한 장** — 설명·구성종목·섹터비중·뉴스 (2026-11-30).
   * 타일을 눌렀을 때만 부른다. 설명·구성종목은 하루, 뉴스는 10분 캐시다.
   */
  router.get("/us-etf-brief", async (req, res, next) => {
    try {
      const symbol = String(req.query.symbol ?? "").trim();
      if (!symbol) {
        res.status(400).json({ error: "symbol 이 필요합니다" });
        return;
      }
      res.json(await usEtfBrief(symbol));
    } catch (err) {
      next(err);
    }
  });

  /*
   * **주도섹터 띠의 뉴스** — 여러 심볼을 한 번에 (2026-11-30).
   *
   * 띠는 뉴스 몇 줄이면 된다. 위의 `us-etf-brief` 를 세 번 부르면 **띠를 그리려고
   * 구성종목까지 받는다.** 그래서 뉴스만 주는 입구를 따로 둔다.
   */
  router.get("/us-sector-news", async (req, res, next) => {
    try {
      const syms = String(req.query.symbols ?? "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 5); /* 띠는 셋이다. 다섯을 넘겨 부르는 쪽이 있으면 그쪽이 틀렸다 */
      if (syms.length === 0) {
        res.status(400).json({ error: "symbols 가 필요합니다" });
        return;
      }
      const rows = await Promise.all(syms.map((s) => etfNews(s, 4)));
      res.json(Object.fromEntries(syms.map((s, i) => [s, rows[i]])));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 네이버 컨센서스·추정치 (2026-09-24 네이버 맞대기 — 「우리에 없는 것」). 조회 0회, 6시간 캐시.
   *   /naver-outlook/:code    국내 — 추정 PER·EPS, 목표주가·의견, 다음 해 추정 매출·영업이익·순이익, 같은 업종
   *   /us-consensus/:symbol   미국 — 투자의견·목표주가 평균/최고/최저 (리피니티브)
   */
  /**
   * **업종 평균 PER·PBR** (2026-10-21) — `sectorValuation.ts` 머리말 참고.
   *
   * 받아오는 게 아니라 **우리가 집계한다**(어디서도 안 준다). 낡았으면 배경 수집을
   * 걸고 들고 있던 값을 바로 준다 — 첫 조회가 화면을 세우면 안 된다.
   */
  router.get("/sector-valuation/:code", async (req, res, next) => {
    try {
      res.json({ sector: await sectorValueOf(String(req.params.code)) });
    } catch (err) {
      next(err);
    }
  });
  /** 전 업종 — 업종 비교 화면을 만들 때 */
  router.get("/sector-valuation", async (_req, res, next) => {
    try {
      res.json(await allSectorValues());
    } catch (err) {
      next(err);
    }
  });

  router.get("/naver-outlook/:code", async (req, res, next) => {
    try {
      const outlook = await krOutlook(String(req.params.code));
      /*
       * **같은 업종 시세는 요청마다 새로 덮는다** (2026-10-08).
       *
       * 벤티지: "실시간 시세 반영은 안 되는 것 같다 … 지금 프리장 시세가 전혀 반영이
       * 안 되고 전날 종가 기준으로 보이거든."
       *
       * 분류(누가 같은 업종인가)는 `krOutlook` 이 6시간 캐시로 들고 있다 — 그건 하루에도
       * 안 바뀌는 값이다. 하지만 **시세를 그 캐시 안에서 채우면 여섯 시간 묵는다.**
       * 그래서 여기서 덮는다.
       *
       * `ka10095` 는 한 번에 50종목까지 받으므로 **조회는 한 번**이고, `alCode` 로 붙이면
       * KRX+NXT 통합이라 **프리장·애프터가 그대로** 들어온다(스냅샷은 정규장 기준이라 안 된다).
       * 실패하면 네이버 값 그대로 둔다 — 한 줄 때문에 화면 전체가 비면 안 된다.
       */
      if (outlook?.peers?.length) {
        try {
          const codes = outlook.peers.map((p) => p.code);
          const { data } = await client.request<Record<string, unknown>>(
            "/api/dostk/stkinfo",
            "ka10095",
            { stk_cd: codes.map((c) => alCode(c)).join("|") },
          );
          const live = new Map<string, { rate: number | null; price: number | null }>();
          for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
            const c = bare(r.stk_cd);
            if (!c) continue;
            live.set(c, {
              rate: toNum(r.flu_rt),
              price: Math.abs(toNum(r.cur_prc) ?? 0) || null,
            });
          }
          for (const p of outlook.peers) {
            const v = live.get(p.code);
            if (!v) continue;
            if (v.rate !== null) p.changeRate = v.rate;
            p.price = v.price;
          }
        } catch {
          /* 시세를 못 받아도 「누가 같은 업종인가」는 그대로 쓸모 있다 */
        }
      }
      res.json({ outlook });
    } catch (err) {
      next(err);
    }
  });
  /* 종목별 증권사 리포트 — 본문 요약·PDF·목표주가 변경 (2026-09-25, naverResearch.ts) */
  router.get("/reports/:code", async (req, res, next) => {
    try {
      res.json({ reports: await stockReports(String(req.params.code), Math.min(Number(req.query.limit) || 8, 20)) });
    } catch (err) {
      next(err);
    }
  });
  router.get("/us-consensus/:symbol", async (req, res, next) => {
    try {
      res.json({ consensus: await usConsensus(String(req.params.symbol)) });
    } catch (err) {
      next(err);
    }
  });

  /* 야간선물 차트 — 전광판의 그 줄을 눌렀을 때 */
  router.get("/futures-chart", async (req, res, next) => {
    try {
      const code = String(req.query.code ?? "").trim();
      if (!code) {
        res.status(400).json({ error: "code 가 필요합니다" });
        return;
      }
      const market = req.query.market === "F" ? "F" : "CM";
      /* `I` = 당일 분봉 (2026-09-01). 다른 TR 을 타므로 kospiFutures 가 갈라 준다 */
      const period = ["I", "D", "W", "M"].includes(String(req.query.period))
        ? (String(req.query.period) as "I" | "D" | "W" | "M")
        : "D";
      /* 월봉은 10년쯤 받아야 칸이 스물몇 개 나온다 — 상한을 800일에서 늘렸다 */
      const days = Math.min(Math.max(Number(req.query.days) || 120, 10), 4000);
      /*
       * **오늘 밤 야간 세션이 없는 날** (2026-09-23 21:28 — 벤티지: "야간선물 값이 안 움직이는데 이거 맞아 지금?").
       * 추석 전날이었다. 야간 파생은 **다음 거래일의 일부**라 다음 날이 휴장이면 열리지 않는데, 화면은 시·고·저·종이
       * 전부 같은 값(주간 정산가)인 채 아무 말이 없었다. 18:00 뒤에 다음 날이 휴장이면, 또는 06:00 전에 오늘이
       * 휴장이면 `nightClosed` 를 같이 보낸다 — 시트가 한 줄 적는다.
       *
       * ⚠️ 새벽 경계가 **05:00 이었다**(2026-11-12 고침). 세션은 06:00 까지라, 05~06시에는
       * 휴장일인데도 `nightClosed` 가 안 붙어 시트가 아무 말을 안 했다.
       */
      const kst = new Date(Date.now() + 9 * 3600_000);
      const hh = kst.getUTCHours();
      const dayAt = (d: number) => new Date(`${new Date(kst.getTime() + d * 86_400_000).toISOString().slice(0, 10)}T12:00:00+09:00`);
      const nightClosed =
        market === "CM" && ((hh >= 18 && !isTradingDay(dayAt(1))) || (hh < 6 && !isTradingDay(dayAt(0))));
      res.json({ code, market, period, nightClosed, ...(await futuresCandles(code, market, period, days)) });
    } catch (err) {
      next(err);
    }
  });

  /*
   * 해외종목 상세 — 관심종목(해외)·전광판·미국 테마 MAP 에서 종목을 눌렀을 때.
   * 국내는 누르면 열리는데 해외는 표에서 끊겼다.
   */
  router.get("/us-detail/:symbol", async (req, res, next) => {
    try {
      res.json(await usDetail(String(req.params.symbol).trim().toUpperCase()));
    } catch (err) {
      next(err);
    }
  });

  router.get("/us-chart/:symbol", async (req, res, next) => {
    try {
      const period = ["D", "W", "M"].includes(String(req.query.period))
        ? (String(req.query.period) as "D" | "W" | "M")
        : "D";
      res.json(await usCandles(String(req.params.symbol).trim().toUpperCase(), period));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 호가창 — 종목 상세와 종목분석이 **같은 것**을 쓴다.
   * 두 화면이 각자 그리면 언젠가 한쪽만 고쳐져 같은 종목이 다르게 보인다.
   */
  router.get("/orderbook/:code", async (req, res, next) => {
    try {
      res.json(await orderBook(client, String(req.params.code)));
    } catch (err) {
      next(err);
    }
  });

  /*
   * 거래원 — 창구별 매매. 시간대별은 키움이 안 줘서 **부를 때마다 한 점씩 쌓는다.**
   */
    /**
   * **거래원 자동 수집 현황** (2026-09-01) — 「지금 몇 종목을 알아서 쌓고 있나」.
   *
   * 이걸 안 보여 주면 사용자는 여전히 「내가 화면을 열어 둬야 쌓인다」고 믿는다.
   * 실제로 도는지, 무엇을 따라가는지 말해 줘야 한다.
   */
  router.get("/broker-auto", (_req, res) => {
    res.json(brokerAutoStatus());
  });

router.get("/broker-flow/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code);
      /*
       * `auto` — **이 종목은 서버가 따라가나** (2026-10-15). 화면이 외국계 밑에 적는 말이
       * 종목마다 달라야 해서다(`brokerAutoTracks` 에 까닭). 여기서 붙이는 이유는 순환
       * 참조 때문이다 — `brokerAuto` 가 `brokerFlow` 를 부르므로 그 반대로는 못 import 한다.
       */
      res.json({ ...(await brokerFlow(client, code)), auto: brokerAutoTracks(code) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
