import { PAGE_SIZES, PAGE_SIZE_DEFAULT } from "../components/Pager";

/**
 * 실시간 오버레이를 얹을 줄 수의 상한.
 *
 * 서버 `/api/realtime/latest` 가 **읽기 전용일 때 120개까지** 받는다(`sub=0`). 더 보내도
 * 조용히 잘리므로 여기서 같은 수로 자른다 — 어디서 끊기는지 한 자리에 적어 둬야
 * 「300 조회에서 뒤쪽은 왜 안 움직이냐」에 답할 수 있다.
 */
const RT_OVERLAY_MAX = 120;
import { XrayPanel } from "../components/XrayPanel";
import { useSwipeTabs, visualOrder } from "../useSwipeTabs";
import { useSubscribedCodes } from "../useSubscribedCodes";
import { useViewingCodes } from "../useViewingCodes";
import { diffFromRate } from "../krxTick";
import { Freshness } from "../components/Freshness";
import { MiniSpark } from "../components/MiniSpark";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { removePref, setPref } from "../prefs";
import { api, fmtNum, type EtfExpand, type EtfExpandItem, type FlowSum, type RankResult, type RankSpecGroup, type SignboardDto } from "../api";
import { SignboardEditor } from "../components/SignboardEditor";
import { SuperMark } from "../useSuperMarks";
import { SameNetTradeRankingPage } from "./SameNetTradeRankingPage";
import { ContinuousTradePage } from "./ContinuousTradePage";
import { TopTradersTable } from "../components/TopTradersTable";
import { MiniCandle } from "../components/MiniCandle";
import { SortableTh, useSortableTable } from "../useSortableTable";
import { useViNow, useViToday } from "../useViNow";
import { ViMark, ViTodayMark } from "../components/ViMark";
import { fid, krxOverlayLive, krxRegularSession, useRealtime } from "../useRealtime";
import { afterMarketEra, krPhase } from "../marketSession";
import { etfOpenGroups, setEtfOpenGroup } from "../components/EtfExpandView";
import { YahooChartSheet, type ChartTarget } from "../components/overview/YahooChartSheet";
import { createPortal } from "react-dom";
import { SignboardLabelSheet } from "../components/SignboardLabelSheet";
import { sbColor } from "../signboardColors";
import { SignalCell, useSignalColumn } from "../components/SignalColumn";
import { BuzzDaysButtons, useBuzz } from "../components/BuzzBadge";
import { TableFontButtons, useTableFont } from "../components/TableFont";
import { ColumnGrip, useColumnWidths } from "../components/ColumnWidths";
import { useCardOrder } from "../useCardOrder";
import { splitEtfPages } from "../etfPages";
import { useAutoRefresh } from "../useAutoRefresh";
import { useRecentStocks } from "../useRecentStocks";
import { useStockFocus } from "../useStockFocus";

/**
 * 시세분석 — **실제로 보는 다섯 개를 앞에 세운다.**
 *
 * ## 왜 다시 짰나
 *
 * 예전엔 왼쪽 트리에 열두 개가 늘어서 있었다. 서버 명세를 그대로 그린 것이라
 * **만들기는 편했지만 쓰기는 불편했다** — 매번 트리를 훑어 같은 것을 찾게 된다.
 * 실제로 보는 것은 다섯이고 나머지는 가끔이다. 다섯을 탭으로 앞에 세우고
 * 나머지는 「그 밖에」에 그대로 둔다(쓰던 것을 지우지는 않는다).
 *
 * ## 거래소 — 거래대금은 통합, 가격은 KRX
 *
 * 2026-08-24 실측(삼성전자 하루치):
 *
 * | 거래소 | 거래대금 | 현재가 |
 * |---|---|---|
 * | KRX | 84,561억 | 257,000 |
 * | NXT | 52,463억 | 256,000 |
 * | **통합** | **137,023억** | 256,000 |
 *
 * 통합의 거래대금은 **정확히 합계**다(하루 거래가 NXT 프리 + KRX 정규 + NXT 애프터라
 * 합계가 맞다). 그런데 **가격은 NXT 최종가**를 준다.
 *
 * 그래서 기본은 통합이되 **서버가 가격만 KRX 로 덮어** 준다. KRX 만 보면 삼성전자
 * 거래대금이 84,561억으로 줄어 순위 자체가 틀어진다.
 *
 * ## 필터
 *
 * 백 줄을 눈으로 훑는 화면이었다. 실제로 보는 건 「거래대금 얼마 이상, 시총 어느 구간」
 * 인데 그걸 매번 머릿속으로 걸렀다.
 *
 * **거르는 일은 화면에서 한다** — 키움 순위 TR 은 조건을 거의 안 받고(받는 척하고 무시하는
 * 것도 있다), 무엇보다 서버에 다시 물으면 순위가 그 사이에 바뀐다. 받아 온 백 줄을
 * 그 자리에서 좁히는 게 빠르고 정확하다.
 *
 * 시가총액은 순위 TR 에 아예 없어서 **서버가 종목 목록(하루 캐시)에서 붙여 준다.**
 * 상장주식수 × 현재가다.
 */

const MARKETS = [
  { key: "000", label: "전체" },
  { key: "001", label: "코스피" },
  { key: "101", label: "코스닥" },
];

const EXCHANGES = [
  /* 애프터는 9/13 까지 NXT 뿐이었고 9/14 부터 KRX 애프터마켓이 함께 돈다 (2026-09-12) */
  { key: "3", label: "통합", hint: "하루 전체 — NXT 프리 + KRX 정규 + 애프터(9/14~ KRX·NXT) (가격은 KRX 기준으로 맞춥니다)" },
  { key: "1", label: "KRX", hint: "한국거래소" },
  { key: "2", label: "NXT", hint: "대체거래소 — 여기서만 움직인 종목이 있습니다" },
];

/** 거르는 조건 — 화면에 남는다(다음에 열어도 그대로) */
interface Filter {
  /** 거래대금 최소(억원) */
  minTv: number;
  /**
   * 고른 시가총액 구간들.
   *
   * **여기만 복수 선택이 뜻을 갖는다.** 거래대금·등락률은 「얼마 이상」이라 겹쳐 있어서
   * 둘을 고르면 느슨한 쪽만 남는다(100억↑ 과 500억↑ 을 같이 고르면 결국 100억↑ 이다).
   * 시가총액은 구간이 서로 안 겹치므로 「3천억 미만 **또는** 1조~10조」처럼
   * **중간을 빼고 양끝만** 보는 게 실제로 된다.
   *
   * 빈 배열이면 안 건다.
   */
  caps: string[];
  /** 등락률 최소(%). null 이면 안 건다 */
  minRate: number | null;
  /**
   * **회전율 최소(%)** — 거래량 ÷ 상장주식수.
   *
   * 거래대금과 같이 걸어야 뜻이 산다. 거래대금만 보면 큰 종목이 늘 위에 있는데,
   * 「500억 이상이면서 회전율 5% 이상」이면 **작은데도 크게 돈** 종목이 남는다.
   */
  minTurn: number | null;
  /** ETF·ETN·우선주를 뺀다 */
  commonOnly: boolean;
  /** ETF 만 본다 (2026-08-27) — 보통주만과는 상호배타다 */
  etfOnly: boolean;
  /**
   * **쌍끌이만** (2026-09-09 밤 — 벤티지 "외국인 5/10/20 주포 5/10/20 모두 매수우위인거
   * 추려볼 수 있게"). 여섯 값이 전부 순매수인 종목 — 두 손이 세 기간 내내 같은 쪽이다.
   */
  twinOnly: boolean;
  /** 외국인 세 칸만 (2026-09-11) — 실측에서 쌍끌이보다 넓고 성적은 같다 */
  fgn3Only: boolean;
}

const NO_FILTER: Filter = {
  minTv: 0,
  caps: [],
  minRate: null,
  minTurn: null,
  commonOnly: false,
  etfOnly: false,
  twinOnly: false,
  fgn3Only: false,
};
const FILTER_KEY = "vntg.screener.filter";

/** 거래대금 빠른 선택(억원) */
const TV_CHIPS = [0, 100, 300, 500, 1000, 3000];
/**
 * 시가총액 구간(억원).
 *
 * 「대형·중형·소형」은 거래소 분류가 따로 있지만 **연 1회 정기 변경**이라 지금
 * 감각과 다르다. 숫자로 끊는 게 헷갈리지 않는다.
 */
const CAP_CHIPS: { label: string; min: number; max: number }[] = [
  { label: "3천억 미만", min: 0, max: 3000 },
  { label: "3천억~1조", min: 3000, max: 10000 },
  { label: "1조~10조", min: 10000, max: 100000 },
  { label: "10조 이상", min: 100000, max: 0 },
];

/** 고른 구간 중 **하나라도** 맞으면 통과 */
function capOk(cap: number | null, picked: string[]): boolean {
  if (picked.length === 0) return true;
  if (cap === null) return false;
  return picked.some((label) => {
    const c = CAP_CHIPS.find((x) => x.label === label);
    if (!c) return false;
    return cap >= c.min && (c.max === 0 || cap <= c.max);
  });
}

function loadFilter(): Filter {
  try {
    const raw = localStorage.getItem(FILTER_KEY);
    if (raw) return { ...NO_FILTER, ...(JSON.parse(raw) as Partial<Filter>) };
  } catch {
    /* 저장된 게 깨졌으면 그냥 안 건 상태로 */
  }
  return NO_FILTER;
}

/**
 * **쌍끌이** — 외국인·주포가 5·10·20일 **여섯 칸 전부** 순매수인가 (2026-09-09).
 * 하나라도 모르면(원장 없음) 아니다 — 「모른다」를 「샀다」로 치지 않는다.
 */
/**
 * **외국인 세 칸** — 외국인이 5·10·20일 전부 순매수 (2026-09-11).
 *
 * 실측 29,570관측에서 **가르는 것은 이쪽**이었다. 신호등 초록과 겹칠 때 20일 초과수익
 * +3.2%p·승률 59%(하루 17.3개). 쌍끌이(주포까지 여섯 칸)는 +3.1 인데 하루 6.2개뿐이고
 * 5일은 음수다. 주포는 단독으로 −0.2 라 얹을수록 좁아지기만 한다.
 */

/**
 * 🧲 판정은 **서버 값**을 쓴다 (2026-09-16 점검 — 정의가 서버·웹 두 곳이었다). `dailyStore.twinFromSpans` 가
 * 붙여 보내는 `fgn3`/`twin` 이 있으면 그것, 없으면(옛 응답) 예전 계산으로 떨어진다.
 */
type TwinRow = { flow?: Record<string, FlowSum>; fgn3?: boolean; twin?: boolean };
function calcFgn3(flow: Record<string, FlowSum> | undefined): boolean {
  if (!flow) return false;
  for (const span of ["5", "10", "20"]) {
    const f = flow[span];
    if (!f || f.fgn === null || f.fgn <= 0) return false;
  }
  return true;
}
function isFgn3(r: TwinRow): boolean {
  return typeof r.fgn3 === "boolean" ? r.fgn3 : calcFgn3(r.flow);
}
function isTwin(r: TwinRow): boolean {
  if (typeof r.twin === "boolean") return r.twin;
  if (!calcFgn3(r.flow)) return false;
  for (const span of ["5", "10", "20"]) {
    const f = r.flow?.[span];
    if (!f || f.smart === null || f.smart <= 0) return false;
  }
  return true;
}

/**
 * 수량을 짧게 — 「5,880,190」은 「588만」 (2026-09-09 — 벤티지 "거래량도 좀 줄여도 되고").
 * 1억 넘으면 억, 1만 넘으면 만, 그 아래는 그대로. 정확한 수는 툴팁에.
 */
function shortQty(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e8) return `${sign}${(a / 1e8).toFixed(a >= 1e9 ? 0 : 1)}억`;
  if (a >= 1e4) return `${sign}${Math.round(a / 1e4).toLocaleString("ko-KR")}만`;
  return `${sign}${fmtNum(a)}`;
}

/** 억원을 짧게 — 1조가 넘으면 조로 */
function eok(v: number | null): string {
  if (v === null) return "-";
  /* 100조 아래는 소수 하나 — 「10.9조」와 「11조」는 다르다. 「.0」은 뗀다 */
  if (Math.abs(v) >= 10000) {
    const jo = v / 10000;
    return `${Math.abs(jo) >= 100 ? Math.round(jo).toLocaleString("ko-KR") : jo.toFixed(1).replace(/\.0$/, "")}조`;
  }
  return `${fmtNum(v)}억`;
}

/** 숨긴 탭 — 전역(기기를 넘나든다). 순서와 같은 층이라 같이 다녀야 한다 */
const TAB_HIDE_KEY = "vntg.screener.tabHide";

function cell(value: unknown, type?: string): { text: string; cls: string } {
  if (type === "text") return { text: String(value ?? ""), cls: "" };
  if (value === null || value === undefined) return { text: "-", cls: "" };
  const n = Number(value);
  if (!Number.isFinite(n)) return { text: "-", cls: "" };
  const sign = n > 0 ? "positive" : n < 0 ? "negative" : "";
  /* 등락률은 이 표의 주인공 — 색에 더해 굵게. 온 표가 빨갛던 시절엔 이게 파묻혔다 */
  if (type === "pct") return { text: `${n > 0 ? "+" : ""}${n.toFixed(2)}%`, cls: `scr-rate ${sign}` };
  /*
   * 늘 양수인 비율 — 체결강도·매수비율·집중률·한도소진율·신용비율 (2026-09-22).
   * `pct` 를 쓰면 **전부 `+118.00%` 빨강**이 되어 등락률과 구분이 안 간다. % 만 붙이고 색은 안 칠한다.
   */
  if (type === "ratio") return { text: `${n.toFixed(n >= 100 ? 0 : 1)}%`, cls: "" };
  // 가격은 부호로 색을 칠하지 않는다 (음수 표기는 하락을 뜻하는 키움 관행이라 헷갈린다)
  if (type === "price") return { text: fmtNum(Math.abs(n)), cls: "" };
  /*
   * ⚠️ 색은 **부호가 정보인 숫자**(순매수·대비 = signed)에만 (2026-08-25).
   * 예전엔 num 전부를 부호로 칠해서 거래대금·거래량·순위까지 죄다 빨갰다 —
   * KRX/NXT 를 고르면 표가 온통 빨가니 정작 등락률이 안 보였다.
   */
  if (type === "signed") return { text: fmtNum(n), cls: sign };
  return { text: fmtNum(n), cls: "" };
}

/**
 * 위에 세울 다섯 — 실제로 보던 것들.
 *
 * `rank` 는 서버 명세를 그리는 기존 machinery 를 그대로 쓴다.
 * `page` 는 이미 따로 있던 화면을 그대로 끼운다 — 같은 표를 두 벌 만들면
 * 한쪽만 고쳐지는 날이 온다.
 */
/** 순위 칸들 — 숫자 서너 자리라 좁게 둔다 */
const RANK_COLS = new Set(["now_rank", "pred_rank", "rank", "prev_rank", "rank_chg"]);

/**
 * 줄마다 얹는 수급의 기간 — **서버 `rankSpec.FLOW_SPANS` 와 같아야 한다.**
 * 서버가 안 주는 기간을 켜면 그 칸은 영영 빈다.
 *
 * 당일은 2026-11-29 에 들어왔다 (벤티지: "당일 얼마나 많이 샀는지가 다음날 매수에
 * 지표가 될 수 있으니깐"). 기본에도 넣는다 — 켜 달라고 한 것을 꺼 두고 내보낼 이유가 없다.
 * 같은 날 3일·60일까지 더해 **위 「기간」 줄과 같은 여섯 칸**이 됐다 (벤티지: "당일 3일 5일
 * 10일 20일 60일 동시선택 안되나?"). 기간 줄은 **순위를 매길 기간**이라 하나만 고르는 게
 * 맞고, 여러 기간을 **나란히 보는** 자리가 이 줄이다.
 *
 * 기본은 넷 그대로 — 여섯을 다 켜면 주체당 여섯 칸이라 표가 넓어진다. 켜고 끄는 건 사람 몫.
 */
const FLOW_SPAN_CHOICES = [1, 3, 5, 10, 20, 60];
const FLOW_SPAN_DEFAULT = [1, 5, 10, 20];
/** 1일은 「1일」보다 「당일」이 읽힌다 — 표 머리와 단추에 같은 말을 쓴다 */
const spanLabel = (n: number) => (n === 1 ? "당일" : `${n}일`);

/**
 * 시세분석 탭 (2026-09-02 개편).
 *
 * 벤티지: "시세분석에 위쪽에 이걸로 하자 — 거래대금 상위, 시가총액 상위,
 * 누적등락률 상위, 외국인순매수 상위 (기간 : 1일, 5일, 10일, 20일, 60일),
 * 주포 수매수 상위 (투신+연기금+사모) (기간 : 1일, 5일, 10일, 20일, 60일),
 * 수익률 상위고객"
 *
 * ## 새로 붙인 둘
 *
 * **외국인·주포 순매수 상위**는 전종목 일별 원장에서 세운다 — **조회 0회**다.
 * 키움 순위 TR 에도 투자자별 매매상위가 있지만 **그날 하루치**라 「닷새 동안
 * 누가 얼마나 샀나」를 못 묻는다. 그런데 실측에서 성적을 가른 것은 연속성이
 * 아니라 **기간 합계**였다.
 *
 * 기간(1·5·10·20·60일)은 서버 명세(`spec.choices`)가 들고 있어서 화면이 그걸
 * 읽어 단추를 그린다 — 목록을 양쪽에 적으면 갈라진다.
 *
 * ## 앞뒤로 나눈 이유
 *
 * 벤티지가 꼽은 여섯을 **앞에** 둔다. 나머지(동일 순매매·연속매매·등락률)는
 * 지우지 않고 뒤에 남긴다 — 원장을 쌓는 자리가 아니라 그냥 조회라 지울 이유가
 * 없고, 탭 순서는 어차피 끌어서 바꿀 수 있다(「기본 순서」 단추도 있다).
 */
/*
 * **전광판은 따로 메뉴** (2026-12-14 — 벤티지: "시세분석의 전광판 부분 따로 메뉴로 만들자").
 * 같은 화면 부품(이 파일)을 `signboardOnly` 로 띄운다 — 표·목록·접기·팝업·편집이 그대로 따라온다.
 * 시세분석 탭 줄에서는 빠진다.
 *
 * → **다시 시세분석 맨 앞에도** (2026-12-15 — 벤티지: "그 메뉴는 일단 냅두고 … 시세 분석에 맨 앞에 전광판이라는
 * 서브 메뉴 … 거기다가도 같이 넣어줘, 같이 보게"). 판(signboard.json)은 하나라 어느 쪽에서 고쳐도 같다.
 */
const SIGNBOARD_TAB = { key: "signboard", label: "전광판", kind: "rank" as const };
/* 관심종목 화면에 끼워 넣을 때(`watchEmbed`) — 탭 하나뿐 (2026-12-21) */
const WATCH_ONLY_TAB = { key: "watch", label: "관심종목", kind: "rank" as const };
export const SCREENER_TABS = [
  /*
   * **최근조회** (2026-09-22 — 벤티지: "거래대금 상위 앞부분에 최근조회 넣어서 내가 최근에 조회한
   * 목록 보이게 해줄래? 표구성은 거래대금 상위랑 동일하게"). 맨 앞이 제자리다 — 방금 보던 종목으로
   * 돌아가는 길이라 한 번 더 누르게 만들 이유가 없다.
   *
   * 목록은 이 브라우저의 localStorage 에 있고(`useRecentStocks`), 화면이 코드를 서버로 들고 가
   * 표를 입혀 받는다. 「순위·전일」 자리에는 **본 순서**가 들어간다 — 전일 순위는 뜻이 없다.
   */
  /*
   * **전광판** (2026-12-10 — 벤티지: 키움 관심종목 「주요섹터정리」처럼 노란 레이블 밑에 섹터 종목,
   * 레이블 옆에 평균 등락률·상승/하락 수. 「최근 종목 앞에」). 판은 서버 `signboard.json`.
   */
  SIGNBOARD_TAB,
  { key: "recent", label: "최근조회", kind: "rank" as const },
  /*
   * **관심종목 · ETF** (2026-12-01 — 벤티지: "거래대금 상위 앞에 관심종목중에서 현미경하고,
   * ETF 넣자. 그리고 시세분석에 관심종목 그룹 중 선택해서 넣어서 볼 수 있게 설정할 수 있는
   * 기능도 좀 넣어줘").
   *
   * 「현미경」은 관심종목의 **한 그룹**이다. 그래서 현미경 전용 탭을 따로 두지 않고
   * **그룹을 고르는 탭 하나**를 둔다 — 기본이 현미경이고, 다른 그룹도 같은 표로 본다.
   * 탭을 그룹 수만큼 늘리면 그룹을 하나 만들 때마다 탭 줄이 길어진다.
   *
   * 둘 다 최근조회가 뚫어 둔 **코드 기반 표**를 쓴다(서버 `codeTable`) — 같은 표·같은 열·
   * 같은 수급 칩. 새 조회를 두 벌 짜면 「거래대금 상위에는 있는데 여기만 없는 칸」이 생긴다.
   */
  { key: "watch", label: "관심종목", kind: "rank" as const },
  { key: "etf", label: "ETF", kind: "rank" as const },
  { key: "trade-value", label: "거래대금 상위", kind: "rank" as const },
  /*
   * 실시간 조회순위 (2026-09-09 — 벤티지 "나도 시세 분석에 넣어달라고 하려고 했어").
   * 키움 고객의 눈이 지금 어디 몰리는지 — 거래로 터지기 한 박자 앞의 신호일 때가 있다.
   */
  { key: "inquiry-rank", label: "실시간 조회순위", kind: "rank" as const },
  /* 키움이 20줄만 주므로 시간을 쌓아 그 밖을 본다 (2026-09-09 밤 — 벤티지 "한 50개 나오면") */
  { key: "inquiry-cum", label: "조회순위 누적", kind: "rank" as const },
  /* 키움 순위에는 없어서 시황 스냅샷으로 우리가 세운다 */
  { key: "market-cap", label: "시가총액 상위", kind: "rank" as const },
  /*
   * 정규장 대비 장외 (2026-09-14). 처음엔 KRX/NXT 괴리율로 붙였는데 벤티지: "이제 괴리율 계산을
   * KRX 나 NXT 기준에서 정규장·애프터장으로 해야 되지 않니? 지금 저건 의미가 없어 보이는데".
   * 맞다 — 애프터마켓이 생겨 16~20시엔 두 거래소가 다 살아 있어 차이가 0 에 붙는다. 기준을 **정규장
   * 종가**로 바꿨다. 아침은 NXT 프리가 앞 장 종가 대비, 저녁은 애프터가 오늘 종가 대비.
   */
  { key: "after-gap", label: "정규장 대비 장외", kind: "rank" as const },
  /* `rank` 로 옮겼다 (2026-09-02) — 그래야 필터·신호등·열순서가 같이 붙는다 */
  { key: "cumulative", label: "누적등락률 상위", kind: "rank" as const },
  /* 아래 둘은 전종목 원장에서 세운다 — 조회 0회, 기간을 마음대로 잡는다 */
  { key: "flow/fgn", label: "외국인 순매수 상위", kind: "rank" as const },
  { key: "flow/smart", label: "주포 순매수 상위", kind: "rank" as const },
  /*
   * 주포+외국인 (2026-09-09 — 벤티지 "주포순매수 + 외국인순매수 상위 이렇게 해주고").
   * 따로 보면 「주포가 사는데 외국인이 파는」 종목이 양쪽 상위에 다 오른다. 합으로 세우면
   * **두 손이 같은 쪽으로 미는** 종목만 위로 온다. 앞의 둘 바로 뒤가 제자리다.
   */
  { key: "flow/smartFgn", label: "주포+외국인 순매수 상위", kind: "rank" as const },
  /* X-Ray — 외국계 창구 순간체결 (2026-12-20, 책 「솔고바이오-2」) */
  { key: "xray", label: "X-Ray 외국계", kind: "page" as const },
  { key: "top-traders", label: "수익률 상위고객", kind: "page" as const },
  { key: "same-net", label: "기관/외국인 동일 순매매", kind: "page" as const },
  { key: "cont", label: "기관/외국인 연속매매", kind: "page" as const },
  { key: "flu-rate", label: "등락률 상위", kind: "rank" as const },
  { key: "etc", label: "그 밖에", kind: "tree" as const },
];

/**
 * **시간외 ±%** — 정규장 종가 대비 지금 값 (2026-12-04 — 벤티지: "정규장 지나서는 등락률 옆에 시간외에서
 * 몇프로 등락중인지 작은 글씨로"). 서버가 정규장 뒤에만 `regClose` 를 싣는다(afterPct.ts) — 장중엔 없다.
 * 실시간 가격이 오면 그것으로 다시 낸다. 0.00% 도 보인다(시간외에 안 움직였다는 것도 정보다).
 */
function AfterPct({ reg, px, etf }: { reg: unknown; px: number; etf?: boolean }) {
  const r = Number(reg);
  /* 2026-12-07 벤티지: 프리장(08~09시)엔 필요 없다 · ETF 는 애프터가 없다 */
  if (etf || krPhase() === "pre") return null;
  if (!(r > 0) || !(px > 0)) return null;
  const v = (px / r) * 100 - 100;
  return (
    <span className={`scr-after ${v > 0 ? "up" : v < 0 ? "down" : ""}`} title={`애프터 — 정규장 종가 ${r.toLocaleString("ko-KR")} 대비`}>
      애프터 {v > 0 ? "+" : ""}
      {v.toFixed(2)}%
    </span>
  );
}

export function ScreenerPage({
  onSelectStock: openStock,
  signboardOnly = false,
  watchEmbed,
}: {
  onSelectStock?: (code: string, name: string) => void;
  /** 「섹터 전광판」 메뉴 — 전광판 탭 하나만, 탭 줄 없이 */
  signboardOnly?: boolean;
  /**
   * **관심종목 화면 안의 「시세표」** (2026-12-21 — 벤티지: "관심종목 메뉴는 보는 방법 개선좀 해줘
   * 시세분석 처럼"). 시세분석의 관심종목 탭을 그대로 끼워 넣는다 — 표·목록·간단히·한 단/두 단·
   * 수급 칸·흐름·분석모드가 다 따라온다. 그룹·상태 고르기는 관심종목 화면이 하고, 여기는
   * 그 결과(`codes`)만 받는다. `group` 이 null 이면 「전체」 — 구분선 띠는 그룹 안 차례에서만 뜻이 있어 안 긋는다.
   */
  watchEmbed?: { group: string | null; codes: string[] };
}) {
  const TABS = (
    signboardOnly ? [SIGNBOARD_TAB] : watchEmbed ? [WATCH_ONLY_TAB] : SCREENER_TABS
  ) as unknown as typeof SCREENER_TABS;
  /*
   * **분석모드** (2026-12-21 — 벤티지: "시세분석 메뉴에서 분석모드 라는 버튼 하나 만들어 주고 키보드로
   * 종목 왔다갔다 할 수 있게 해줘. 보드에 연동해서 하나씩 자세히 볼 수 있게").
   *
   * 켜면 줄을 눌러도 상세 시트가 안 뜨고 **종목 연동으로 보드에 보낸다**. ↑↓ 로 줄을 옮기면 옮길 때마다
   * 보낸다 — 옆 모니터의 보드창이 한 종목씩 따라온다. Enter 는 상세 시트, Esc 는 끄기.
   * 연동이 꺼져 있으면 켜 준다(보내도 받을 창이 없으면 아무 일도 안 일어난다).
   *
   * 줄을 찾는 것은 **DOM 의 `.clickable-row` 차례**다. 시세분석의 탭이 스물 가까이고 하위 화면마다 줄
   * 모양이 달라서, 줄 목록을 탭마다 따로 꺼내 오면 빠지는 탭이 생긴다. 보이는 차례 = 누를 차례다
   * (두 단이면 왼쪽 단을 다 내려간 뒤 오른쪽 단 — 순위 차례와 같다).
   */
  const link = useStockFocus();
  const [analysis, setAnalysis] = useState(false);
  const [cursor, setCursor] = useState<{ code: string; name: string } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const curIdx = useRef(-1);
  const onSelectStock = analysis
    ? (code: string, name: string) => {
        setCursor({ code, name });
        link.publish(code, name);
      }
    : openStock;
  const [groups, setGroups] = useState<RankSpecGroup[]>([]);
  /* 최근 본 종목 — 「최근조회」 탭이 쓴다 (2026-09-22). 어느 화면에서 골랐든 같은 목록이다 */
  const recent = useRecentStocks();
  const [tab, setTab] = useState<string>(signboardOnly ? "signboard" : watchEmbed ? "watch" : "trade-value");
  const [active, setActive] = useState("flu-rate");
  const [market, setMarket] = useState("000");
  /*
   * 기본은 **통합**이다 — 거래대금이 하루 전체(NXT 프리 + KRX 정규 + 애프터)라
   * 순위가 맞다. 2026-08-24 실측: 삼성전자 KRX 84,561억 + NXT 52,463억 = 통합 137,023억.
   * KRX 만 보면 순위 자체가 틀어진다.
   *
   * 애프터는 9/13 까지 NXT 뿐이고, **9/14 부터 16:00~20:00 KRX 애프터마켓이 더해진다**
   * (2026-09-12) — 그날부터 「KRX 만」 과 「통합」 의 차이가 더 벌어진다.
   *
   * ⚠️ 가격은 통합이 NXT 최종가를 주므로 **서버가 KRX 값으로 덮어** 준다.
   * 그래야 목록과 종목 상세가 같은 값을 말한다.
   */
  const [exchange, setExchange] = useState("3");
  /**
   * **명세가 열어 둔 파라미터** (2026-09-01) — 조회마다 다르다.
   *
   * 「장중 투자자별」이 `orgn_tp: "9000"` 에 묶여 있었고, 실측해 보니 그게
   * **외국인 순매도**였다. 이름은 「투자자별 매매상위」인데 내용은 하나였던 셈이라,
   * 무엇을 보는지 고를 수 있어야 한다.
   *
   * 조회를 바꾸면 비운다 — 다른 조회의 선택을 들고 가면 뜻이 없다.
   */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [data, setData] = useState<RankResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(loadFilter);
  /*
   * 필터가 하나라도 걸렸나. 아래쪽 `on`(필터 단추의 ● 표시)이 쓰던 판정을 위로
   * 올렸다 — 조회를 몇 개 받아올지 정하는 데 먼저 필요하다.
   */
  const filterOn =
    filter.minTv > 0 ||
    filter.caps.length > 0 ||
    filter.minRate !== null ||
    filter.minTurn !== null ||
    filter.commonOnly ||
    filter.etfOnly ||
    filter.twinOnly ||
    filter.fgn3Only;
  const [openFilter, setOpenFilter] = useState(false);

  const set = (patch: Partial<Filter>) => {
    const next = { ...filter, ...patch };
    setFilter(next);
    try {
      setPref(FILTER_KEY, JSON.stringify(next));
    } catch {
      /* 저장 못 해도 이번 화면에서는 걸린다 */
    }
  };

  /*
   * **몇 건 받고, 한 화면에 몇 개 볼까.**
   *
   * 둘은 다른 질문이다. 받는 건수는 「거래대금 150위까지 궁금하다」이고, 한 화면 개수는
   * 「한 번에 눈에 들어오는 양」이다. 300건을 받아 놓고 50개씩 보는 게 실제로 쓰는 방식이라
   * 하나로 묶으면 둘 중 하나를 포기하게 된다.
   *
   * 조회 건수를 늘리면 **연속조회가 그만큼 더 나간다**(100건에 한 번). 기본 100 은
   * 예전과 같아서, 안 건드리면 부하도 예전 그대로다.
   */
  const [limit, setLimit] = useState<number>(() => Number(localStorage.getItem("vntg.screener.limit")) || 100);
  /*
   * 자유 입력 칸의 글자 — limit 과 따로 둔다 (2026-08-25, 신호등 찾기와 같은 문법).
   * 글자마다 limit 을 바꾸면 타이핑마다 순위 TR 이 나간다. Enter·포커스아웃에서 확정.
   */
  const [limitText, setLimitText] = useState<string>(() => String(Number(localStorage.getItem("vntg.screener.limit")) || 100));
  const commitLimit = (raw: number) => {
    const n = Math.round(raw);
    // 서버 클램프(20~500)와 같은 값 — 화면과 서버가 다른 숫자를 말하면 안 된다
    const next = Number.isFinite(n) && n > 0 ? Math.min(500, Math.max(20, n)) : limit;
    setLimitText(String(next));
    if (next === limit) return;
    setLimit(next);
    try {
      localStorage.setItem("vntg.screener.limit", String(next));
    } catch {
      /* 저장 못 해도 이번 세션에는 바뀐다 */
    }
  };
  const [pageSize, setPageSize] = useState<number>(() => {
    const n = Number(localStorage.getItem("vntg.screener.pageSize"));
    return PAGE_SIZES.includes(n) ? n : PAGE_SIZE_DEFAULT;
  });
  const [page, setPage] = useState(0);
  /*
   * **보기: 표 / 목록** (2026-12-04 — 벤티지: 증권플러스·키움 관심 화면을 찍어 보내며 "이런 화면들이
   * 눈에 더 잘 들어오는데 … 모드 추가해볼 수 있겠어?").
   *
   * 표는 칸이 열댓 개라 많이 보지만, 폰에서 **한눈에 훑기**엔 이름·가격·등락이 크게 두 줄로 선
   * 증권사 목록이 낫다. 같은 줄(`drawn` — 거르기·정렬·쪽·실시간이 다 먹은 뒤)을 모양만 바꿔 그린다.
   * 새 조회는 없다. 기기마다 다를 수 있는 취향이라 이 브라우저에만 기억한다.
   */
  /*
   * **폰에서는 자주 안 만지는 단추를 접는다** (2026-12-04 — 벤티지: "상단에 메뉴들 이제 너무 많아서
   * 클릭하기도 힘드네 모바일에서는 개선 좀 해보자고"). 둘째 줄이 옆으로 넘기는 한 줄에 단추 스물다섯을
   * 싣고 있었다 — 찾으려면 몇 번을 밀어야 했다. 시장·조회 선택·건수만 남기고 나머지는 「⚙ 더보기」
   * 안으로. 펴면 옆으로 넘기지 않고 **여러 줄로 꺾어** 한눈에 보인다. PC 는 그대로.
   */
  /* 「⚙ 더보기」 펼침은 기억한다 — 탭·PC 에서도 접게 되면서(2026-12-04) 매번 다시 펴는 게 번거롭다 */
  const [moreOpen, setMoreOpenRaw] = useState(() => {
    try {
      return localStorage.getItem("vntg.scr.moreOpen") === "1";
    } catch {
      return false;
    }
  });
  const setMoreOpen = (f: (v: boolean) => boolean) =>
    setMoreOpenRaw((v) => {
      const n = f(v);
      try {
        localStorage.setItem("vntg.scr.moreOpen", n ? "1" : "0");
      } catch {
        /* 저장 못 해도 화면은 돈다 */
      }
      return n;
    });
  /* 「간단히」 (2026-12-15) — 한 줄짜리: 순위·이름·가로 봉·거래량·현재가·등락률 (토스 실시간 순위 모양) */
  const [view, setView] = useState<"table" | "list" | "simple">(() => {
    const v = localStorage.getItem("vntg.screener.view");
    return v === "list" || v === "simple" ? v : "table";
  });
  /*
   * **한 단 | 두 단** (2026-12-15 — 벤티지: "목록이나 간단히 보기 했을 때는 … 한 줄로 볼지 두 줄로 볼지").
   * 목록·간단히에만. 폰은 늘 한 단(CSS 가 막는다). 기본은 예전처럼 두 단.
   */
  const [listCols, setListCols] = useState<"1" | "2">(() => (localStorage.getItem("vntg.screener.cols") === "1" ? "1" : "2"));
  const pickCols = (v: "1" | "2") => {
    setListCols(v);
    try {
      localStorage.setItem("vntg.screener.cols", v);
    } catch {
      /* 저장 못 해도 이번엔 바뀐다 */
    }
  };
  /*
   * **표도 한 단 | 두 단** (2026-12-21 — 벤티지: "표도 1단 2단 옵션 넣어주고 시세분석의 시가총액 상위 부분만 이러고
   * 있는데 다른데도 적용되게 해줘"). 두 단은 시가총액 상위에만 걸려 있었다. 이제 모든 탭이 이 한 값을 따른다.
   * 넓은 화면(1100px~)에서만 뜻이 있다 — 좁으면 늘 한 단. 기본은 두 단(벤티지가 시총 화면을 보고 고른 모양).
   */
  const [tableCols, setTableCols] = useState<"1" | "2">(() => (localStorage.getItem("vntg.screener.tableCols") === "1" ? "1" : "2"));
  const pickTableCols = (v: "1" | "2") => {
    setTableCols(v);
    try {
      localStorage.setItem("vntg.screener.tableCols", v);
    } catch {
      /* 저장 못 해도 이번엔 바뀐다 */
    }
  };
  const pickView = (v: "table" | "list" | "simple") => {
    setView(v);
    try {
      localStorage.setItem("vntg.screener.view", v);
    } catch {
      /* 저장 못 해도 이번엔 바뀐다 */
    }
  };
  /**
   * **줄마다 얹는 수급의 기간들** (2026-09-09 — 벤티지 "수급 5일, 10일, 20일 외국인 기관
   * 주포 이런 애들 수급" → 저녁에 "외국인 주포 10일 20일도 추가하자").
   *
   * 어느 순위를 보든 「이 종목을 요 며칠 누가 샀나」가 옆에 붙는다. 서버가 원장에서
   * 더하므로 조회는 0회다. 처음엔 기간 하나를 골라 보게 했는데, 5·10·20일을 **나란히**
   * 놓고 견주는 게 쓰는 방식이었다 — 그래서 단추가 **켜고 끄는 것**이 됐고 기본은 셋 다다.
   * 폰에서 좁으면 끄면 된다. 어느 조회로 옮겨도 그대로다.
   */
  const [flowSpans, setFlowSpans] = useState<number[]>(() => {
    try {
      const got = JSON.parse(localStorage.getItem("vntg.screener.flows") ?? "null") as unknown;
      if (Array.isArray(got)) {
        const ok = got.filter((n): n is number => FLOW_SPAN_CHOICES.includes(n as number));
        /*
         * **옛 기본값은 「고른 적 없음」으로 본다** (2026-11-29). 당일을 새로 넣었는데,
         * 적어 둔 값이 정확히 옛 기본(5·10·20)이면 그건 사람이 고른 게 아니라 **그냥
         * 기본값이 굳은 것**이다 — 그대로 두면 당일 칸이 안 보여서 「넣어 줬다」가
         * 거짓말이 된다. 하나라도 손댄 흔적(다른 조합)이 있으면 그 뜻을 지킨다.
         */
        const isOldDefault = ok.length === 3 && [5, 10, 20].every((n) => ok.includes(n));
        if (ok.length > 0 && !isOldDefault) return ok.sort((a, b) => a - b);
      }
    } catch {
      /* 저장된 게 깨졌으면 기본 */
    }
    return [...FLOW_SPAN_DEFAULT];
  });
  /**
   * 주포를 **셋으로 펼쳐 보나** — 투신·연기금·사모 (벤티지 "기관은 주포순이니까 연기금,
   * 투신, 사모펀드 걔네들 수급 있는지 또 보여주면"). 기본은 접힘 — 외국인·주포 두
   * 칸이면 폰에서도 들어가고, 셋을 펼치면 표가 다섯 칸 넓어진다.
   */
  const [flowDetail, setFlowDetail] = useState<boolean>(() => localStorage.getItem("vntg.screener.flowDetail") === "1");
  /* 표 글자 크기 — 화면 하나에 값 하나, 모든 표에 (components/TableFont) */
  const font = useTableFont("vntg.screener.font");
  /* 신호등은 **켤 때만** — 목록을 여는 것만으로 백 종목을 평가하면 안 된다 */
  const [sigOn, setSigOn] = useState(false);
  /*
   * 당일 봉 (2026-09-22 — 벤티지: "등락률 옆에 봉 차트 보여줄 수 있어? 한눈에 당일 흐름 봉으로").
   * 순위 TR 이 시·고·저를 안 줘서 `ka10095` 를 따로 부른다(100줄이면 조회 두 번) — **켤 때만** 나간다.
   * 기본은 켜짐. 끄면 조회도 같이 멎는다.
   */
  const [candleOn, setCandleOn] = useState(() => localStorage.getItem("vntg.screener.candle") !== "0");
  /*
   * **장중 선** (2026-10-15 — 벤티지: "봉 옆에 미니스파크, 장중 흐름 그거 붙일 수
   * 있겠어?"). 봉은 네 숫자라 「어디까지 갔나」만 말하고 **순서를 못 말한다**.
   *
   * ⚠️ 이 칸은 **키움 조회를 한 건도 안 쓴다.** 서버가 거래대금 상위·관심종목을
   * 체결(`0B`)로 물고 30초에 한 점씩 이미 쌓고 있어서, 그 창고를 한 번에 읽어 온다
   * (`/api/realtime/sparks`). 그래서 봉과 달리 켜 둬도 조회가 안 는다.
   */
  const [sparkOn, setSparkOn] = useState(() => localStorage.getItem("vntg.screener.spark") !== "0");
  /*
   * **보일 탭 고르기** (2026-10-15 — 벤티지: "탭 순서 그 옆에 탭 구성 해가지고 내가
   * 선택해서 볼 수 있게끔. 지금 하나하나 더 붙이면 계속 늘어나니까… 탭 순서 및 구성,
   * 그러니까 하나로 해도 되겠다").
   *
   * 조회가 열넷이다. 쓰는 것은 사람마다 서넛인데 나머지가 늘 자리를 먹고, 폰에서는
   * 그 줄이 세 줄까지 간다. 순서만으로는 **안 쓰는 것이 사라지지 않는다.**
   *
   * 자리는 「탭 순서」 단추 **그 자리**다 — 벤티지 말대로 하나로 묶는다. 같은 것을
   * 만지는 두 단추를 나란히 두면 어느 쪽을 눌러야 할지 매번 고르게 된다.
   *
   * ⚠️ `setPref` 로 저장한다(`vntg.` 로 시작하므로 **전역**) — 순서가 이미 기기를
   * 넘나드는데 구성만 기기별이면, 폰에서 숨긴 탭이 PC 에서 튀어나와 순서가 어긋나 보인다.
   */
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(TAB_HIDE_KEY) ?? "[]") as unknown;
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  /* 전광판 메뉴에선 시세분석의 숨김 설정을 안 본다 — 하나뿐인 탭이 숨겨지면 갈 데가 없다 */
  const hideSet = new Set(signboardOnly || watchEmbed ? [] : hidden);
  /*
   * ⚠️ **지금 보고 있는 탭을 숨기면 갈 데가 없어진다.** 단추는 사라지는데 표는 그대로
   * 남아, 다시 그 탭으로 돌아올 길이 없는 화면이 된다. 숨겨진 순간 보이는 것 중
   * **맨 앞**으로 옮긴다(사람이 정한 순서의 맨 앞이다).
   */
  useEffect(() => {
    if (!hideSet.has(tab)) return;
    const first = [...TABS]
      .filter((t) => !hideSet.has(t.key))
      .sort((a, b) => tabOrder.orderOf(a.key) - tabOrder.orderOf(b.key))[0];
    if (first) setTab(first.key);
  }, [hidden, tab]);
  const toggleHidden = (key: string) => {
    setHidden((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      /* ⚠️ 전부 숨기면 들어갈 자리가 없어진다 — 마지막 하나는 못 숨긴다 */
      if (next.length >= TABS.length) return prev;
      try {
        setPref(TAB_HIDE_KEY, JSON.stringify(next));
      } catch {
        /* 저장 못 해도 이번 세션에는 먹는다 */
      }
      return next;
    });
  };
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const [editTabs, setEditTabs] = useState(false);
  /** 열 순서 편집 중 — 켜면 머리 칸에 ◀▶ 가 붙는다 */
  const [editCols, setEditCols] = useState(false);
  /** 신호등 색깔순 — 지금 쪽 안에서만 */
  const [sigSort, setSigSort] = useState<"desc" | "asc" | null>(null);
  /* 종목 상세 탭과 같은 훅 — 서버에 저장되어 기기가 달라도 같은 순서다 */
  /*
   * 칸 너비 — **조회마다 따로** 기억한다. 조회를 바꾸면 열 구성이 통째로 달라지므로
   * 하나로 묶으면 「거래대금 상위에서 넓힌 칸」이 「연속매매」의 엉뚱한 칸을 넓힌다.
   */
  /*
   * 저장 키를 `rank2.` 로 옮겼다 (2026-09-09 밤). `table-layout: fixed` 가 width 없이는
   * 안 먹던 것을 고치자, **여태 무시되던 옛 너비**(등락률 50px 같은 — NXT 두 줄이 생기기
   * 전에 끌어 둔 것)가 그대로 살아나 PC 에서 칸이 잘렸다. 옛 저장은 버리고 새로 시작한다.
   */
  const cw = useColumnWidths(`rank2.${tab}`);
  const tabOrder = useCardOrder(
    /* 전광판 메뉴는 따로 — 시세분석 탭 순서(서버 저장)를 건드리지 않게 */
    signboardOnly ? "signboard.tabs" : watchEmbed ? "watchEmbed.tabs" : "screener.tabs",
    TABS.map((t) => t.key),
  );

  /*
   * **TAB_FOLD — 앞 여섯만 펼친다** (2026-12-07 — 벤티지: "서브 메뉴들이 엄청 많잖아 … 위에가 커버리니까
   * 밑에가 좀 그렇거든. 자주 쓰는 6개 정도만 남기고 나머지는 더보기"). 탭이 열일곱이라 태블릿에서
   * 네 줄을 먹었다. 「자주 쓰는」은 사람이 정한 순서의 앞 여섯이다 — 순서는 이미 서버에 저장되는
   * 「탭 순서·구성」이 정하므로 따로 고르는 칸을 두지 않는다.
   */
  const [tabsOpen, setTabsOpen] = useState(false);
  /* 여섯 → 열 (2026-12-17 — 벤티지: "10개 정도 보이게 해줘 6개는 너무 작다") */
  const TAB_FOLD = 10;
  const liveTabs = TABS.filter((t) => !hideSet.has(t.key)).sort(
    (a, b) => tabOrder.orderOf(a.key) - tabOrder.orderOf(b.key),
  );
  const frontTabs = new Set(liveTabs.slice(0, TAB_FOLD).map((t) => t.key));
  const foldCount = Math.max(0, liveTabs.length - TAB_FOLD);
  /** 지금 그릴 명세 — 탭이 rank 면 탭 것, 「그 밖에」면 트리에서 고른 것 */
  const current = TABS.find((t) => t.key === tab);
  /*
   * 폰 — 본문 좌우 스와이프로 이웃 탭 (2026-08-28).
   * 12/15 에 한 번 뺐다가 바로 되살렸다 (벤티지: "스와이프 기능은 빼지 말자, 유지하자").
   */
  /* 실제 훅은 전광판 쪽 상태 밑에서 건다 — 전광판이면 쪽을 넘긴다(`swipe` 참고) */
  const rankKey = current?.kind === "rank" ? tab : active;

  useEffect(() => {
    api
      .rankSpecs()
      .then((r) => setGroups(r.groups))
      .catch((e: Error) => setError(e.message));
  }, []);

  /*
   * 조회를 한 번 부른다.
   *
   * `quiet` 는 **스스로 다시 받을 때** 쓴다 — 그때 로딩을 띄우면 이십 초마다 표가
   * 깜빡이고, 읽던 자리를 놓친다. 값만 조용히 갈아끼운다.
   */
  /*
   * 필터가 걸리면 **넉넉히 받아 온다** (2026-08-31 — "필터 걸면 그 필터 걸어서
   * 나온 화면의 100개를 보여주는게 맞지 않냐").
   *
   * 「거래대금 상위 100 중 보통주」가 아니라 **「보통주 중 거래대금 상위 100」**이
   * 보고 싶은 것이다. 백 건을 받아 놓고 깎으면 보통주 필터에 65 건으로 줄어,
   * 정작 66~100 등 보통주는 화면에 오지도 못한다.
   *
   * 필터가 걸리면 **천장(500)까지 받는다**. 세 배만 부를까 하다가 재 보니
   * 100건 343ms / 300건 395ms / 500건 416ms 였다 — 서버가 이미 연속조회로
   * 모아 두는 터라 더 부르는 값이 거의 공짜다. 아낄 이유가 없으면 채우는 쪽이 낫다.
   * 그래도 조건이 빡세면 못 채우는데, 그건 표 아래에 사정을 적어 준다.
   */
  const fetchLimit = filterOn ? 500 : limit;

  /*
   * 「최근조회」가 서버로 들고 갈 코드 (2026-09-22).
   *
   * 목록은 이 브라우저에만 있다(`useRecentStocks` — localStorage). 문자열로 굳혀서 deps 에 넣는다:
   * 배열을 그대로 넣으면 렌더마다 새 배열이라 **10초 자동 새로고침이 매 렌더마다 다시 걸린다.**
   */
  /*
   * ⚠️ **「최근조회」를 볼 때만 deps 에 넣는다** (2026-09-22).
   *
   * 그냥 넣었더니, 종목을 하나 누를 때마다 최근 목록이 바뀌고 → 이 문자열이 바뀌고 →
   * **보고 있던 거래대금 상위까지 통째로 다시 조회**했다. 다른 탭에서는 빈 문자열로 굳혀
   * 목록이 어떻게 바뀌든 흔들리지 않게 한다.
   */
  const recentCodes = rankKey === "recent" ? recent.recent.map((r) => r.code).join(",") : "";

  /*
   * **관심종목 탭 — 어느 그룹을 볼까** (2026-12-01).
   *
   * 기본은 **현미경**이다. 벤티지가 콕 집어 말한 그룹이고, 「매수 직전」을 모아 두는
   * 자리라 시세분석에서 제일 먼저 보고 싶을 곳이다. 없으면 첫 그룹으로 떨어진다.
   * 고른 그룹은 이 기기에 남는다.
   */
  const [wGroups, setWGroups] = useState<string[]>([]);
  /* 끼워 넣었을 때 — 관심종목 화면에서 담기·빼기·그룹 바꾸기를 하면 다시 받는다 */
  const embedKey = watchEmbed ? `${watchEmbed.group ?? "*"}|${watchEmbed.codes.join(",")}` : "";
  const [wItems, setWItems] = useState<
    { code: string; name: string; divider?: boolean; groups: string[]; order?: Record<string, number> }[]
  >([]);
  const [wGroup, setWGroup] = useState<string>(() => localStorage.getItem("vntg.screener.watchGroup") ?? "현미경");
  useEffect(() => {
    if (rankKey !== "watch") return;
    let alive = true;
    void api
      .watchGroups()
      .then((r) => alive && setWGroups(r.groups))
      .catch(() => undefined);
    void api
      .watchlist()
      /* 구분선도 받는다 (2026-12-04) — 목록 보기에서 키움처럼 띠로 그린다. 종목 수·조회에는 안 넣는다 */
      .then((r) =>
        alive &&
        setWItems(r.items.map((i) => ({ code: i.code, name: i.name, divider: i.divider, groups: i.groups, order: i.order }))),
      )
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [rankKey, embedKey]);
  /* 고른 그룹이 사라졌으면(이름 바꿈·삭제) 첫 그룹으로 — 빈 표를 띄워 놓고 이유를 안 말하면 고장으로 보인다 */
  const wGroupEff = watchEmbed
    ? (watchEmbed.group ?? "")
    : wGroups.length > 0 && !wGroups.includes(wGroup)
      ? wGroups[0]
      : wGroup;
  const embedSet = watchEmbed ? new Set(watchEmbed.codes) : null;
  /* 그룹 안의 차례를 그대로 — 거기서 손으로 세워 둔 순서가 곧 뜻이다. 구분선도 그 차례 안에 있다 */
  const wOrdered =
    rankKey !== "watch"
      ? []
      : embedSet
        ? (() => {
            /* 관심종목 화면이 거른 종목만, 그 화면의 차례로. 전체(그룹 없음)면 구분선은 뺀다 */
            const g = watchEmbed?.group ?? null;
            const pool = wItems.filter((i) =>
              i.divider ? g !== null && i.groups.includes(g) : embedSet.has(i.code),
            );
            return g === null
              ? pool
              : pool.sort((a, b) => (a.order?.[g] ?? 9999) - (b.order?.[g] ?? 9999));
          })()
        : wItems
            .filter((i) => i.groups.includes(wGroupEff))
            .sort((a, b) => (a.order?.[wGroupEff] ?? 9999) - (b.order?.[wGroupEff] ?? 9999));
  /*
   * **ETF 펼치기** (2026-12-04 — 벤티지: "시세 분석 메뉴에서 관심 종목에 ETF 선택했을 때 펼치기 메뉴 보여줘.
   * 노란띠가 이제 ETF 이름이 되는 거고 그 아래가 이제 구성 종목 … ETF 자체가 섹터를 나타내는 거니까
   * 전체 섹터를 그 화면에서 볼 수 있도록").
   *
   * 관심종목 화면의 펼치기(`EtfExpandView`, 12-02)와 **같은 재료**를 쓴다 — 구성종목은 서버
   * `/watchlist/etf-expand`(네이버 상위 10, 6시간 캐시, 키움 0회). 시세는 **이 화면의 조회를 그대로** 탄다:
   * ETF 와 구성종목 코드를 한 자루에 담아 넘기면 봉·흐름·시간외·실시간이 다른 탭과 똑같이 붙는다.
   * 이름에 ETF 가 든 그룹에서만 단추가 나온다. 켠 상태는 이 기기에 남는다.
   */
  /* 어느 그룹에서든 (2026-12-07 — 벤티지: "시세 분석 메뉴에서도 똑같은 로직으로"). 서버가 그룹 안 ETF 만 골라 준다.
     켠 상태는 그룹마다, 관심종목 화면과 같은 자루(`etfOpenGroups`) */
  /* 끼워 넣었을 땐 펼치기를 관심종목 화면 쪽 단추가 맡는다 — 두 군데서 켜면 헷갈린다 */
  const etfGroup = rankKey === "watch" && !!wGroupEff && !watchEmbed;
  const [etfOpenSet, setEtfOpenSet] = useState<Set<string>>(() => etfOpenGroups());
  const etfOpen = etfOpenSet.has(wGroupEff);
  const setEtfOpen = (v: boolean) => setEtfOpenSet(new Set(setEtfOpenGroup(wGroupEff, v)));
  const etfOn = etfGroup && etfOpen;
  const [etfX, setEtfX] = useState<EtfExpand | null>(null);
  /* ETF 펼치기의 미국 구성종목을 누르면 해외종목 시트 (2026-12-07) */
  const [usChart, setUsChart] = useState<ChartTarget | null>(null);
  const [etfErr, setEtfErr] = useState<string | null>(null);
  useEffect(() => {
    if (!etfOn) return;
    let alive = true;
    setEtfErr(null);
    void api
      .etfExpand(wGroupEff, false)
      .then((r) => alive && setEtfX(r))
      .catch((e: Error) => alive && setEtfErr(e.message));
    return () => {
      alive = false;
    };
  }, [etfOn, wGroupEff]);
  /* 받은 것이 지금 그룹의 것일 때만 쓴다 — 그룹을 막 바꿨으면 옛 그룹 띠가 앉지 않게 */
  const etfRaw = etfOn && etfX && etfX.group === wGroupEff ? etfX.etfs : null;
  /*
   * **ETF 를 쪽으로 나눈다** (2026-12-04 — 벤티지: "굉장히 많은 ETF를 넣을 수도 있으니까 너무 많은 경우
   * 1페이지, 2페이지, 3페이지 나눠서 … 종목 더 많이 담아서 보여줄 수도 있고").
   *
   * 조회는 한 번에 **200종목까지**(서버 /rank 천장, ka10095 50개씩 네 번). ETF 를 차례대로 담다가 ETF 자신 +
   * 구성종목(겹치는 건 한 칸)이 200 을 넘기 직전에 쪽을 끊는다 — 구성종목 열 개씩 **온전히** 보이고, ETF 39개면
   * 세 쪽쯤이다. 쪽을 넘기면 그 쪽 종목만 새로 조회한다(키움 부담은 쪽 하나만큼).
   * 예전(같은 날 한 시간)엔 200칸을 ETF 마다 돌아가며 채워 상위 6~7개로 깎았다 — 그건 걷어냈다.
   */
  const etfPages = etfRaw ? splitEtfPages(etfRaw) : null;
  const [etfPageRaw, setEtfPage] = useState(0);
  const etfPage = etfPages ? Math.min(etfPageRaw, Math.max(0, etfPages.length - 1)) : 0;
  /* 그룹을 바꾸면 첫 쪽부터 */
  useEffect(() => setEtfPage(0), [wGroupEff]);
  const etfBlocks = etfPages ? (etfPages[etfPage] ?? []).map((b) => ({ ...b, total: b.items.length })) : null;
  const watchCodes = etfBlocks
    ? [...new Set(etfBlocks.flatMap((b) => [b.code, ...b.items.filter((it) => !it.us).map((it) => it.code)]))].join(",")
    : wOrdered
        .filter((i) => !i.divider)
        .map((i) => i.code)
        .join(",");
  /*
   * **구분선은 「그 다음 종목 앞」에 선다** (2026-12-04 — 벤티지: "관심종목에는 띠 삽입 이런거 넣어서
   * 키움처럼 각 섹터 구분할 수 있게"). 구분선은 관심종목 화면에서 이미 넣고 옮길 수 있었다 — 시세분석만
   * 그걸 버리고 있었다. 종목 코드 → 그 앞에 그을 띠 이름. 맨 끝에 홀로 남은 구분선은 그을 자리가 없다.
   */
  const divBefore = new Map<string, string>();
  {
    let pending: string | null = null;
    for (const i of wOrdered) {
      if (i.divider) pending = i.name ?? "";
      else if (pending !== null) {
        divBefore.set(i.code, pending);
        pending = null;
      }
    }
  }
  /* ── 전광판 (2026-12-10) — 쪽 하나씩 조회한다. 같은 종목이 여러 레이블에 있어도 조회는 한 번 ── */
  const sbOn = rankKey === "signboard";
  const [sb, setSb] = useState<SignboardDto | null>(null);
  const [sbErr, setSbErr] = useState<string | null>(null);
  const [sbEdit, setSbEdit] = useState(false);
  /** 레이블 차례 — 정해 둔 순서 · 평균 등락률 높은 순 · 거래대금 합 큰 순. 이 기기에 남는다 */
  const [sbOrder, setSbOrderRaw] = useState<"manual" | "rate" | "tv">(() => {
    const v = localStorage.getItem("vntg.scr.sbOrder");
    return v === "rate" || v === "tv" ? v : "manual";
  });
  /*
   * **다른 탭은 업종으로 묶는다** (2026-12-10 — 벤티지: "이거 필터랑 상위3개 시세분석 각 서브메뉴에도 달아주자").
   * 레이블이 없는 탭이라 키움 업종명(ka10099)으로 띠를 만든다 — 정렬·접기·상위 3 은 전광판과 같은 부품.
   */
  /* (같은 날) 업종은 굵어서 네이버 테마로 바꿨다 — 「업종으로 묶기」를 골라 두었던 기기도 테마로 */
  const [grpBy, setGrpByRaw] = useState<"none" | "theme">(() =>
    ["sector", "theme"].includes(localStorage.getItem("vntg.scr.group") ?? "") ? "theme" : "none",
  );
  const setGrpBy = (v: "none" | "theme") => {
    setGrpByRaw(v);
    try {
      localStorage.setItem("vntg.scr.group", v);
    } catch {
      /* 이번엔 그대로 */
    }
  };
  const setSbOrder = (v: "manual" | "rate" | "tv") => {
    setSbOrderRaw(v);
    try {
      localStorage.setItem("vntg.scr.sbOrder", v);
    } catch {
      /* 이번엔 그 순서 */
    }
  };
  /*
   * **접은 레이블** (2026-12-10 — 벤티지: "레이블 접었다 폈다 할수있게도 하자. 레이블만 보고도 알수있게끔").
   * 접어도 띠의 평균·상승/하락 수는 그대로 센다 — 띠만 늘어놓고 섹터 흐름을 읽는 쓰임이다. 이 기기에 남는다.
   */
  const [sbFold, setSbFold] = useState<Set<string>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem("vntg.scr.sbFold") ?? "[]") as unknown;
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  });
  const saveFold = (next: Set<string>) => {
    setSbFold(next);
    try {
      localStorage.setItem("vntg.scr.sbFold", JSON.stringify([...next]));
    } catch {
      /* 못 적어도 이번엔 접힌 채 */
    }
  };
  const toggleFold = (id: string) => {
    const n = new Set(sbFold);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    saveFold(n);
  };
  const [sbPageRaw, setSbPageRaw] = useState(() => Number(localStorage.getItem("vntg.scr.sbPage") ?? 0) || 0);
  const sbPage = sb ? Math.min(sbPageRaw, Math.max(0, sb.pages.length - 1)) : 0;
  const setSbPage = (k: number) => {
    setSbPageRaw(k);
    try {
      localStorage.setItem("vntg.scr.sbPage", String(k));
    } catch {
      /* 못 적어도 이번엔 그 쪽 */
    }
  };
  /*
   * **레이블 자리까지 데려간다** (2026-12-23 — 벤티지: "그 레이블 위치로 포커스 까지 이동해야지 지금은 … 페이지로만
   * 이동하니깐 찾기가 힘들어"). 쪽을 바꾸면 종목이 뒤늦게 채워져 위쪽이 늘어나고 레이블이 밀린다 — 한 번만 굴리면
   * 엉뚱한 데 선다. 자리가 멎을 때까지 따라가고, 사람이 손을 대면 바로 놓는다.
   */
  const sbGoStop = useRef<(() => void) | null>(null);
  const goLabel = (id: string) => {
    sbGoStop.current?.();
    const t0 = Date.now();
    let lastH = -1;
    let still = 0;
    let lit: HTMLElement | null = null;
    const hands = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      clearInterval(timer);
      hands.forEach((h) => window.removeEventListener(h, stop, true));
      sbGoStop.current = null;
    };
    const timer = setInterval(() => {
      const el = [...document.querySelectorAll<HTMLElement>(`[data-sb="${CSS.escape(id)}"]`)].find((x) => x.offsetParent !== null);
      if (el) {
        /* 위쪽 높이가 그대로면 멎은 것 — 화면 좌표가 아니라 목록 맨 앞에서 잰 거리로 본다 */
        const first = document.querySelector<HTMLElement>("[data-sb]") ?? el;
        const h = Math.round(el.getBoundingClientRect().top - first.getBoundingClientRect().top);
        still = h === lastH ? still + 1 : 0;
        if (h !== lastH) el.scrollIntoView({ block: "start", behavior: "auto" });
        lastH = h;
        /* 자리가 멎은 뒤에 반짝인다 — 쪽이 바뀌면 줄이 새로 그려져 먼저 켠 반짝임이 사라진다 */
        if (still >= 2 && lit !== el) {
          lit = el;
          (el.querySelector<HTMLElement>(".sb-band") ?? el).animate(
            [{ boxShadow: "inset 0 0 0 3px #ff4d5e" }, { boxShadow: "inset 0 0 0 3px transparent" }],
            { duration: 700, iterations: 4 },
          );
        }
      }
      if (still >= 15 || Date.now() - t0 > 6000) stop();
    }, 120);
    hands.forEach((h) => window.addEventListener(h, stop, true));
    sbGoStop.current = stop;
  };
  useEffect(() => () => sbGoStop.current?.(), []);
  useEffect(() => {
    if (!sbOn || sb) return;
    let alive = true;
    void api
      .signboard()
      .then((r) => alive && setSb(r))
      .catch((e: Error) => alive && setSbErr(e.message));
    return () => {
      alive = false;
    };
  }, [sbOn, sb]);
  const sbSections = sbOn && sb ? (sb.pages[sbPage]?.sections ?? []) : null;
  /*
   * **모두 접으면 한 판** (2026-12-11 — 벤티지: "모두 접기 했을때에는 다른거 레이블도 한페이지에서 다 볼수있게.
   * 펼치면 다시 나눠지고. 접었을때 좀 더 잘보이게 칸을 좀 더 늘려주던지").
   * 쪽마다 띠만 남기면 쪽을 넘겨 가며 봐야 했다. 판 전체 레이블이 다 접혀 있으면 쪽 구분 없이 타일로 깐다.
   * 재료는 🔥상위 셋과 같은 `signboard/top`(30초) — 키움 조회는 늘지 않는다. 타일을 누르면 그 쪽으로 가서 그 레이블만 편다.
   */
  const sbAllIds = sbOn && sb ? sb.pages.flatMap((p) => p.sections.map((x) => x.id)) : [];
  const sbOverview = sbAllIds.length > 0 && sbAllIds.every((id) => sbFold.has(id));
  /*
   * **전광판에서는 쪽을 넘긴다** (2026-12-15 — 벤티지: "전광판으로 갔을 때에는 스와이프 하면은 1쪽, 2쪽, 3쪽 …
   * 섹터 전광판에서도"). 스와이프 순서에서 「전광판」 한 칸을 쪽 수만큼 펼친다 — 끝 쪽에서 더 밀면 시세분석의
   * 옆 탭으로 넘어가고, 옆 탭에서 밀어 들어오면 가까운 쪽 끝으로 들어온다. 섹터 전광판 메뉴는 탭이 하나라 쪽만 돈다.
   * 「모두 접기」 중엔 쪽이 없으므로 펼치지 않는다.
   */
  const sbSwipePages = sb && !sbOverview && sb.pages.length > 1 ? sb.pages.length : 0;
  const swipeOrder = visualOrder(TABS.map((t) => t.key), tabOrder.orderOf).flatMap((k) =>
    k === "signboard" && sbSwipePages > 0 ? Array.from({ length: sbSwipePages }, (_, i) => `sb:${i}`) : [k],
  );
  const swipe = useSwipeTabs({
    order: swipeOrder,
    current: tab === "signboard" && sbSwipePages > 0 ? `sb:${sbPage}` : tab,
    onChange: (k) => {
      if (k.startsWith("sb:")) {
        setSbPage(Number(k.slice(3)));
        if (tab !== "signboard") setTab("signboard");
      } else setTab(k);
    },
  });
  /** 한 판에서 누른 레이블 — 팝업으로 그 레이블 종목 등락률 (2026-12-11) */
  const [sbPop, setSbPop] = useState<string | null>(null);
  const sbPopAt = (() => {
    if (!sbPop || !sb) return null;
    for (let pi = 0; pi < sb.pages.length; pi++) {
      const sec = sb.pages[pi].sections.find((x) => x.id === sbPop);
      if (sec) return { page: pi, pageName: sb.pages[pi].name, sec };
    }
    return null;
  })();
  /* 판 전체 레이블 평균 — 「등락률 상위 레이블 셋」(2026-12-10). 서버가 30초 묶어 두므로 30초마다 */
  const [sbTop, setSbTop] = useState<Awaited<ReturnType<typeof api.signboardTop>>["labels"] | null>(null);
  useEffect(() => {
    if (!sbOn || !sb) return;
    let alive = true;
    const pull = () =>
      void api
        .signboardTop()
        .then((r) => alive && setSbTop(r.labels))
        .catch(() => undefined);
    pull();
    const t = setInterval(pull, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [sbOn, sb]);
  /*
   * 한 판(모두 접힘)에서 팝업이 열려 있으면 **그 레이블 종목만** 받는다 (2026-12-14) — 팝업 줄을 시세분석 목록 줄
   * 그대로(실시간·봉·애프터) 그리려면 표 조회 길에 올라타야 한다. 한 판의 타일은 서버 평균(30초)을 쓰므로 잃는 게 없다.
   */
  const sbCodes =
    sbOverview && sbPopAt
      ? [...new Set(sbPopAt.sec.codes)].join(",")
      : sbSections
        ? [...new Set(sbSections.flatMap((x) => x.codes))].join(",")
        : "";
  const watchIdx = new Map(wOrdered.filter((i) => !i.divider).map((i, k) => [i.code, k] as const));
  /*
   * ── 옛 응답이 새 화면에 앉지 않게 (2026-12-03) ──
   *
   * 벤티지 폰: ETF 탭을 눌렀는데 제목은 「거래대금 상위」이고 SK하이닉스·삼성전자가 떠 있었다.
   * 새 조회를 보내면서 **옛 표를 그대로 두고**, 응답이 올 때까지 그 표가 새 탭 이름 아래 앉아
   * 있었던 것이다. 게다가 세대 번호가 없어 **늦게 온 이전 탭의 응답이 새 탭 값을 덮어쓸** 수도 있었다.
   *
   *   · `genRef` — 마지막으로 보낸 조회만 받아들인다. 늦게 온 것은 버린다.
   *   · `dataKey` — 지금 표가 **어느 조회의 값인지**. 화면의 조회와 다르면 표를 흐리게 하고
   *     「○○ 불러오는 중」을 띄운다. 지우지는 않는다 — 깜빡이며 빈 화면이 되는 것보다 낫다.
   *   · `receivedAt`·`failedAt` — 신선도(「n초 전」·갱신 실패).
   */
  const queryKey = [rankKey, market, exchange, fetchLimit, JSON.stringify(chosen), candleOn, recentCodes, watchCodes, sbCodes].join("|");
  const genRef = useRef(0);
  const [dataKey, setDataKey] = useState<string | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const fetchRank = useCallback(
    (quiet = false) => {
      const gen = ++genRef.current;
      if (!quiet) setLoading(true);
      setError(null);
      api
        .rank(
          rankKey,
          market,
          exchange,
          fetchLimit,
          chosen,
          candleOn,
          recentCodes ? recentCodes.split(",") : sbOn ? (sbCodes ? sbCodes.split(",") : []) : watchCodes ? watchCodes.split(",") : undefined,
        )
        .then((r) => {
          if (gen !== genRef.current) return; // 늦게 온 옛 조회 — 버린다
          setData(r);
          setDataKey(queryKey);
          setReceivedAt(Date.now());
          setFailedAt(null);
        })
        .catch((e: Error) => {
          if (gen !== genRef.current) return;
          /* 값이 있으면 지우지 않고 「갱신 실패」만 — 처음부터 없으면 오류로 */
          setFailedAt(Date.now());
          if (!quiet) setError(e.message);
        })
        .finally(() => {
          if (gen === genRef.current) setLoading(false);
        });
    },
    [rankKey, market, exchange, fetchLimit, chosen, candleOn, recentCodes, watchCodes, sbOn, sbCodes, queryKey],
  );
  /** 표가 지금 화면의 조회 값이 아닌가 — 탭·시장을 막 바꿨을 때 */
  const switching = data !== null && dataKey !== null && dataKey !== queryKey;

  useEffect(() => {
    fetchRank();
  }, [fetchRank]);

  /*
   * 장중에는 스스로 다시 받는다 — 순위는 계속 뒤집히는 값이다.
   * 10초 (2026-08-25, 20초에서) — 300건이어도 연속조회 3콜/10초 = TR 한도의 6%다.
   * 가격·등락률은 아래 실시간 오버레이가 1.5초로 덧씌우므로, 이 주기는 **순위 재편**만 맡는다.
   */
  const auto = useAutoRefresh(() => fetchRank(true), {
    storeKey: "vntg.auto.screener",
    intervalMs: 10_000,
  });

  /* 조회가 바뀌면 첫 장으로 — 3쪽을 보다가 다른 순위로 갔는데 3쪽이면 빈 화면이 뜬다 */
  useEffect(() => {
    setPage(0);
  }, [rankKey, market, exchange, limit, pageSize, filter]);

  /* 조회를 바꾸면 선택도 비운다 — 다른 조회의 `orgn_tp` 를 들고 가면 뜻이 없다 */
  useEffect(() => {
    setChosen({});
  }, [rankKey]);

  const cols = data?.spec.columns ?? [];
  const all = data?.rows ?? [];

  /*
   * 열 순서 — **조회마다 따로**, 탭·칸너비와 같은 훅(서버 저장, 기기 공유).
   * 종목명은 sticky 첫 칸이라 못 옮긴다. 표는 CSS order 로는 못 세우므로
   * (머리와 몸이 같은 순서여야 한다) 배열을 실제로 다시 세운다.
   */
  /*
   * **칸 순서는 모든 조회가 하나로** (2026-12-04 — 벤티지: "이 순서를 기본값으로 세팅해줘. 다른 데도 계속
   * 초기화 돼버리네 … 내가 바꿔놓으면 그게 전역 설정으로 다른 데 다 설정되도록").
   * 예전엔 `rank.cols.<조회>` 로 조회마다 따로라 다른 탭에 가면 코드 순서로 보였다. 이제 `rank.cols` 하나 —
   * 한 조회에서 옮기면 그 칸들이 있는 모든 조회가 따른다(없는 칸 자리는 `merge` 가 지킨다).
   * 기본값은 벤티지가 맞춰 둔 「등락률 → 현재가 → 거래대금 → 거래량」. 봉·흐름은 늘 등락률 옆에 붙는다.
   * 이 넷이 차지하던 자리 안에서만 바꿔 끼워, 다른 칸의 자리는 코드 그대로다.
   */
  const colKeys = cols.filter((c) => c.key !== "stk_nm").map((c) => c.key);
  const PREF_COLS = ["flu_rt", "cur_prc", "trde_prica", "trde_qty"];
  const prefIn = PREF_COLS.filter((k) => colKeys.includes(k));
  let prefI = 0;
  const colKnown = colKeys.map((k) => (PREF_COLS.includes(k) ? prefIn[prefI++] : k));
  const colOrder = useCardOrder("rank.cols", colKnown, undefined, { merge: true });
  const orderedCols = [...cols.filter((c) => c.key !== "stk_nm")].sort(
    (a, b) => colOrder.orderOf(a.key) - colOrder.orderOf(b.key),
  );

  /*
   * 거르기. **못 재는 값으로는 안 거른다** — 시가총액이 null 인 종목(상장주식수를
   * 못 찾은 것)을 「조건 미달」로 버리면 조용히 사라진다. 조건을 켠 항목에 대해
   * 값이 없으면 그때만 뺀다.
   */
  /*
   * ⚠️ **이 조회가 낼 수 없는 값으로는 거르지 않는다.**
   *
   * 회전율 필터를 켜 둔 채 시가총액 상위로 가면 그 조회에는 회전율이 없어서 **전부
   * 걸러졌다** — 빈 표가 뜨고 이유는 화면에 없었다. 필터는 조회를 옮겨도 남는 값이라
   * (그게 편한 점이기도 하다) 낼 수 없는 항목은 그 조회에서만 조용히 쉰다.
   */
  const hasTurnCol = all.some((r) => r.turn !== null);
  const hasCapCol = all.some((r) => r.cap !== null);
  const hasTvCol = all.some((r) => r.tv !== null);

  /*
   * **최근조회는 거르지 않는다** (2026-09-23 — 벤티지: "검색해서 본 종목에 대해서는 또 안나오네?").
   * 거르기 조건은 탭을 옮겨도 남는데(그게 편한 점), 최근조회는 「내가 연 종목」의 목록이지 조건 검색이
   * 아니다. 거래대금 상위에서 켜 둔 「거래대금 ≥ N억」·「보통주만」이 검색으로 연 작은 종목·ETF 를
   * 조용히 지웠다 — 목록에는 있는데 표에 없으니 「안 쌓인다」로 보였다.
   */
  /*
   * **거르지 않는 탭들.** 「거래대금 ≥ N억·보통주만」은 조건 검색을 위한 것인데, 이 셋은
   * **내가 정한 목록**이거나(최근조회·관심종목) **그 자체가 모집단**이다(ETF). 켜 둔 조건이
   * 내 관심종목의 작은 종목·ETF 를 조용히 지우면 「안 담겼나」로 보인다 (2026-09-23 최근조회
   * 때 겪은 그대로다). ETF 는 `commonOnly`(보통주만) 하나로 통째로 사라진다.
   */
  const noFilter = rankKey === "recent" || rankKey === "watch" || rankKey === "etf" || rankKey === "signboard";
  const rows = all.filter((r) => {
    if (noFilter) return true;
    if (filter.commonOnly && !r.common) return false;
    if (filter.etfOnly && !r.etf) return false;
    if (filter.twinOnly && !isTwin(r)) return false;
    if (filter.fgn3Only && !isFgn3(r)) return false;
    if (hasTvCol && filter.minTv > 0 && (r.tv === null || r.tv < filter.minTv)) return false;
    if (hasCapCol && !capOk(r.cap, filter.caps)) return false;
    if (filter.minRate !== null) {
      const rate = Number(r.flu_rt ?? r.jmp_rt);
      if (!Number.isFinite(rate) || rate < filter.minRate) return false;
    }
    /* 상장주식수를 못 찾아 회전율이 없는 종목은, 이 조건을 켰을 때만 뺀다 */
    if (hasTurnCol && filter.minTurn !== null && (r.turn === null || r.turn < filter.minTurn)) {
      return false;
    }
    return true;
  });

  /*
   * 거른 뒤 **앞에서 limit 만큼** 자른다 — 위에서 넉넉히 받아 온 나머지는 여기서
   * 버린다. 자르는 기준은 받아 온 **원래 순서**(그 조회의 순위)다. 정렬하기 전에
   * 잘라야 「보통주 중 거래대금 상위 100」이 된다 — 정렬한 뒤에 자르면 열 이름을
   * 누를 때마다 표에 담기는 종목 자체가 바뀐다.
   */
  /*
   * ⚠️ **관심종목은 자르지 않는다** (2026-12-04 — 벤티지 태블릿: ETF 펼치기에서 방산·화장품·현대차그룹 띠
   * 밑이 비었다). 관심종목은 순위가 아니라 **내가 고른 목록**이고, 펼치기 한 쪽은 200종목까지인데
   * 「조회 100」에 걸려 뒤쪽 ETF 의 종목이 조용히 잘려 나갔다. 천장은 서버(/rank 200)가 이미 진다.
   */
  const capped = rows.length > limit && rankKey !== "watch" && rankKey !== "signboard" ? rows.slice(0, limit) : rows;
  /* 필터가 천장(500)에 막혀 limit 을 못 채웠나 — 표 아래에 사정을 적는다 */
  const short = filterOn && capped.length < limit && (data?.rows?.length ?? 0) >= fetchLimit;

  const hasCap = hasCapCol;
  const hasTurn = hasTurnCol;
  /*
   * **거래대금은 어느 조회에나 붙는다** — 명세가 `trde_prica` 칸을 이미 그리는 조회
   * (거래대금 상위·누적등락률)는 빼고. 거래량만 주는 조회는 어림값(거래량 × 현재가)이라
   * 표 아래 「어림값」 줄이 그걸 말한다.
   */
  const hasTvExtra = hasTvCol && !cols.some((c) => c.key === "trde_prica");
  /*
   * 장중 선을 **한 번에** 받는다 — 줄마다 부르면 요청이 100개다. 안 쌓인 종목은
   * 서버가 빼고 주므로 그 줄은 빈칸이 된다. 표가 새로 오면 같이 새로 받는다.
   */
  /* 화면에 보이는 줄을 소켓에 붙인다 (2026-10-21) — 줄마다 ref 를 달면 저절로 돈다 */
  const viewRef = useViewingCodes();
  /*
   * **붙었는데 조용한 것**과 **안 붙은 것**을 가른다 (2026-10-21).
   * 초록불은 「90초 안에 틱이 왔나」라서, 거래가 없는 종목은 붙어 있어도 안 켜졌다.
   */
  const subbed = useSubscribedCodes();
  const sparkCodes = sparkOn ? all.map((r) => r.code).filter(Boolean).slice(0, 220).join(",") : "";
  useEffect(() => {
    if (!sparkCodes) {
      setSparks({});
      return;
    }
    let dead = false;
    fetch(`/api/realtime/sparks?items=${encodeURIComponent(sparkCodes)}`)
      .then((r) => r.json() as Promise<{ lines?: Record<string, number[]> }>)
      .then((j) => !dead && setSparks(j.lines ?? {}))
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [sparkCodes]);

  /* 봉 칸 — 켜 뒀고 실제로 값이 온 줄이 있을 때만 (2026-09-22) */
  const hasCandle = candleOn && all.some((r) => r.cd != null);
  /* 선 칸 — 켜 뒀고 **한 줄이라도** 쌓인 것이 있을 때만. 다 비면 칸 자체를 안 만든다 */
  const hasSpark = sparkOn && all.some((r) => (sparks[r.code]?.length ?? 0) >= 2);
  /* 원장이 있는 줄이 하나라도 있어야 수급 칸을 그린다 — 전부 null 이면 빈 칸만 늘어난다 */
  const hasFlow = all.some((r) => Object.values(r.flow ?? {}).some((f) => (f?.days ?? 0) > 0));
  /** 수급 주체 — 접힘이면 외국인·주포 둘, 펼치면 사이에 투신·연기금·사모 */
  const FLOW_SUBJECTS: { key: keyof Omit<FlowSum, "days">; label: string }[] = flowDetail
    ? [
        { key: "fgn", label: "외국인" },
        { key: "trust", label: "투신" },
        { key: "pen", label: "연기금" },
        { key: "samo", label: "사모" },
        { key: "smart", label: "주포" },
      ]
    : [
        { key: "fgn", label: "외국인" },
        { key: "smart", label: "주포" },
      ];
  /**
   * 실제 칸 = 주체 × 켜 둔 기간. 주체별로 기간이 붙어 있어야 「외국인 5·10·20」을
   * 한눈에 견준다 — 기간별로 주체를 묶으면 눈이 표를 가로질러야 한다.
   */
  const FLOW_COLS = FLOW_SUBJECTS.flatMap((sub) =>
    flowSpans.map((span) => ({
      key: `f_${sub.key}_${span}`,
      sub: sub.key,
      span,
      label: `${sub.label} ${spanLabel(span)}`,
    })),
  );
  const flowOf = (r: { flow?: Record<string, FlowSum> }, sub: keyof Omit<FlowSum, "days">, span: number) => {
    const f = r.flow?.[String(span)];
    return { v: f ? f[sub] : null, days: f?.days ?? 0 };
  };

  /*
   * **좁으면 접는다** (2026-09-09 밤 — 벤티지 "다이나믹 구조로 만들어서 어느 창에서도
   * 잘 보이게 할 순 없을까? 화면이 좁으면 외국인 5/10/20 합쳐가지고 +/- 표시하고 …
   * 한 화면에 모두 들어오게끔. 잘리는 정보 없이").
   *
   * 표를 담는 칸의 폭을 재서(ResizeObserver), 칸을 다 펼치면 넘칠 때는 수급을 **주체당
   * 한 칸**으로 접는다 — 「외국인 + + −」처럼 5·10·20일 부호 셋. 값은 툴팁에. 접힌
   * 모드에선 손으로 정한 폭(`col-fixed`)도 끈다 — 잘리는 것보다 자동이 낫다.
   */
  const wrapRef = useRef<HTMLDivElement | null>(null);
  /*
   * 시가총액 상위 두 단은 **실제로 나란히 설 때만** (2026-12-08 — 벤티지: "틀고정이 거래대금 상위에만
   * 걸려있네. 모든 탭에 걸어놔줘"). 1100px 아래에선 두 표가 위아래로 쌓이기만 해서 쪼갤 이유가 없었고,
   * 쪼갠 표는 틀고정을 껐다. 이제 좁으면 한 표(틀고정), 넓으면 두 단을 한 상자에서 같이 굴린다.
   */
  const [twoCol, setTwoCol] = useState(() => window.matchMedia("(min-width: 1100px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1100px)");
    const on = () => setTwoCol(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  /*
   * 틀고정 켬/끔 (2026-12-09 — 벤티지: "모바일에서는 틀고정 기능 꺼주라 화면도 작은데 답답하네
   * 아니면 켰다 껐다 하는 거 더보기 설정에 넣어주는 게 낫겠다"). 기기마다 따로 기억하고,
   * 한 번도 안 골랐으면 폰(768px 아래)은 끔·그 위는 켬.
   */
  const [freeze, setFreezeRaw] = useState(() => {
    try {
      const v = localStorage.getItem("vntg.scr.freeze");
      if (v === "1" || v === "0") return v === "1";
    } catch {}
    return window.matchMedia("(min-width: 768px)").matches;
  });
  const setFreeze = (n: boolean) => {
    setFreezeRaw(n);
    try {
      localStorage.setItem("vntg.scr.freeze", n ? "1" : "0");
    } catch {}
  };
  const [wrapW, setWrapW] = useState(0);
  useEffect(() => {
    /*
     * ⚠️ 감싸개가 아니라 **그 부모**를 잰다. 넓은 화면의 `.data-table-wrap` 은
     * `width: max-content` 라 표 자신의 폭이다 — 그걸 재면 접은 표는 늘 「좁다」가 된다.
     */
    const el = wrapRef.current?.parentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((ents) => {
      for (const e of ents) setWrapW(Math.round(e.contentRect.width));
    });
    ro.observe(el);
    setWrapW(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
    /* 탭이 바뀌면 표가 다시 만들어진다 — 그때 다시 잰다 */
  }, [rankKey, data, view]);
  /* 다 펼쳤을 때 필요한 폭 — 기본 칸 너비의 합(대략) */
  const fullNeed =
    190 +
    (sigOn ? 40 : 0) +
    cols.filter((c) => c.key !== "stk_nm").length * 84 +
    (hasCandle ? 34 : 0) +
    (hasSpark ? 50 : 0) +
    (hasTvExtra ? 84 : 0) +
    (hasTurn ? 60 : 0) +
    (hasCap ? 84 : 0) +
    (hasFlow ? FLOW_COLS.length * 84 + 52 : 0);
  const flowCompact = hasFlow && wrapW > 0 && wrapW < fullNeed;
  /**
   * 접힌 칸을 **누르면 그 주체만 펼친다** (벤티지 "+- 표시는 누르면 상세히 보이는 구조로,
   * 다시 누르면 작아지고"). 펼친 주체는 5·10·20일 세 칸이 되고, 다시 누르면 부호 셋으로.
   */
  const [openSubs, setOpenSubs] = useState<Set<string>>(() => new Set());
  const toggleSub = (k: string) =>
    setOpenSubs((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  /** 접힌 모드에서 실제로 그릴 수급 칸들 — 주체마다 「부호 셋 한 칸」 또는 「기간 세 칸」 */
  type FlowView = { kind: "tri"; sub: (typeof FLOW_SUBJECTS)[number] } | { kind: "col"; col: (typeof FLOW_COLS)[number] };
  const FLOW_VIEW: FlowView[] = flowCompact
    ? FLOW_SUBJECTS.flatMap((sub): FlowView[] =>
        openSubs.has(sub.key)
          ? FLOW_COLS.filter((c) => c.sub === sub.key).map((col): FlowView => ({ kind: "col", col }))
          : [{ kind: "tri", sub }],
      )
    : FLOW_COLS.map((col): FlowView => ({ kind: "col", col }));
  /**
   * 켜 둔 기간의 **부호들** — 「+ + −」. 모르면 「·」.
   *
   * ⚠️ 예전엔 `[5, 10, 20]` 이 박혀 있어서 **켜고 끈 기간을 안 따라갔다.** 당일을 넣으면서
   * (2026-11-29) 드러났다 — 당일만 켜 둬도 접힌 칸은 5·10·20 을 보여 줬을 것이다.
   * 펼친 칸과 접힌 칸이 다른 말을 하면 접는 뜻이 없다.
   */
  const signTriple = (r: { flow?: Record<string, FlowSum> }, sub: keyof Omit<FlowSum, "days">) =>
    flowSpans.map((span) => {
      const { v } = flowOf(r, sub, span);
      return { span, v, s: v == null ? "·" : v > 0 ? "+" : v < 0 ? "−" : "0" };
    });
  /** 억원 — 부호를 앞에 단다. 순매수(+)·순매도(−)가 곧 정보다 */
  const eokSigned = (v: number | null | undefined): string => {
    if (v == null) return "-";
    if (v === 0) return "0";
    return `${v > 0 ? "+" : "−"}${eok(Math.abs(v))}`;
  };
  /*
   * 정렬.
   *
   * 키움이 준 **순위 그대로**가 기본이다 — 「거래대금 상위」는 이미 거래대금순이고
   * 그게 이 조회의 뜻이다. 열 이름을 누르면 그때만 다시 세운다.
   *
   * ⚠️ **이 화면에 온 것 안에서만** 다시 세운다. 시가총액순으로 누른다고
   * 시장 전체의 시총 순위가 나오는 게 아니다 — 거래대금 상위 100 중 시총이 큰 순서다.
   * 그 둘은 다른 질문이라 표 아래에 적어 둔다.
   *
   * 필터가 걸렸으면 그 100 은 **거른 뒤의 100** 이다(위 `capped` 참고). 정렬은
   * 자른 뒤에 하므로, 열 이름을 눌러도 표에 담긴 종목은 그대로고 순서만 바뀐다.
   */
  /*
   * 실시간 오버레이 (2026-08-25) — **현재가·등락률을 1.5초로.**
   *
   * 순위 조회는 10초마다지만 가격은 그보다 빨리 움직인다. 거래대금 상위는 스케줄러가
   * 이미 웹소켓으로 물고 있으므로(낮 국면 190종목) **읽기 전용**으로 최신값만 얹는다 —
   * 키움 호출도, 구독 정원도 안 는다. 값이 없는 줄(구독 밖)은 REST 값 그대로다.
   *
   * ⚠️ 통합일 때만. KRX/NXT 를 콕 집어 보는 중이면 실시간(통합 최신가)을 덮는 게
   * 거짓말이 된다 — 그 화면은 그 거래소의 값을 보겠다는 뜻이다.
   *
   * ## 정렬보다 **먼저** 얹는다 (2026-10-26)
   *
   * 벤티지: "등락률별로 정렬하려고 보니까 이게 먹지도 않네" — 프리장 08:33.
   *
   * 안 먹은 게 아니라 **다른 숫자로 세우고 있었다.** 칸에 보이는 등락률은 이 오버레이가
   * 얹은 실시간 값인데, 정렬은 `r.flu_rt`(조회가 준 값)를 봤다. `/api/rank/market-cap` 의
   * `flu_rt` 는 시황 스냅샷의 `changeRate` 라, 프리장엔 **어제 것**이다(같은 줄의
   * 거래대금 7.5조가 10/23 하루치인 것도 같은 까닭). 그래서 화면에는 -0.27 / 0.00 /
   * +0.39 가 아무 순서로 늘어섰다 — 어제 등락률순으로는 맞게 서 있었던 것이다.
   *
   * 고치는 자리는 비교 함수가 아니라 **줄 그 자체**다. 얹은 값을 줄에 넣고 나면 칸·요약·
   * 정렬이 전부 같은 숫자를 본다. `rateOf` 가 "등락률을 꺼내는 단 하나의 자리"라고
   * 적어 둔 그 뜻이 정렬에는 닿지 않고 있었다.
   *
   * ⚠️ 구독 대상이 `shown`(보는 쪽)에서 `capped`(거른 전부)로 바뀌었다. 정렬은 쪽을
   * 나누기 **전**에 하므로, 보는 쪽만 실시간이면 그 쪽만 제 값으로 서고 나머지는 옛 값으로
   * 서서 **쪽을 넘길 때마다 순서가 달라진다.** 서버 상한이 120개라(`sub=0`) 그 위는
   * 조회 값 그대로이고, 그 줄은 **화면에도 조회 값이 뜨므로** 보는 것과 세우는 것은 여전히
   * 같다. 조회가 100 이면(기본) 전부 덮인다.
   */
  const liveOn = (!data?.spec.exchange || exchange === "3") && krxOverlayLive();
  const rt = useRealtime(
    liveOn ? capped.slice(0, RT_OVERLAY_MAX).map((r) => `0B:${r.code}`) : [],
    1500,
    { readOnly: true },
  );
  const liveOf = (code: string): { price: number; rate: number | null } | null => {
    if (!liveOn) return null;
    if (!rt.healthy) return null;
    const v = rt.values[`0B:${code}`];
    /* (2026-09-11 저녁) 90 → 30 으로 줄였다가 되돌렸다. 조용한 종목이 30초마다 실시간↔조회로 깜빡였다.
     * 스트림이 죽는 것은 이제 `rt.healthy` 가 서버 `beat` 로 35초 안에 잡는다 — 그게 진짜 안전장치다 */
    if (!v || Date.now() - v.at > 90_000) return null;
    const p = fid(v, "10");
    if (p === null || p === 0) return null;
    return { price: Math.abs(p), rate: fid(v, "12") };
  };
  /*
   * 얹은 값을 **줄에 넣는다.** 이 뒤로는 `flu_rt`·`cur_prc` 가 곧 화면에 뜨는 값이라,
   * 머리 칸을 눌러 세우면 보이는 대로 선다. 실시간이 없는 줄은 손대지 않는다.
   */
  const cappedLive = capped.map((r) => {
    const lv = liveOf(r.code);
    if (!lv) return r;
    return { ...r, cur_prc: lv.price, ...(lv.rate == null ? {} : { flu_rt: lv.rate }) };
  });
  const sort = useSortableTable(cappedLive);
  /*
   * **조회를 옮기면 정렬은 원래 순서로** (2026-09-23 — 벤티지: "최근조회 탭에서는 조회순으로 보여줘야지
   * 거래대금 순으로 정렬하니깐 내가 최근에 조회한게 밑으로 내려가네"). 머리를 눌러 건 정렬이 훅에 남아
   * 다음 탭까지 따라갔다 — 최근조회의 「본 순서」가 거래대금 ▼ 에 덮였다. 조회마다 제 순서(순위)가
   * 있으니 옮기면 그 순서로 시작하고, 정렬은 그 표에서 다시 건다.
   */
  const { reset: resetSort } = sort;
  useEffect(() => {
    resetSort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rankKey]);

  /*
   * 한 장씩 잘라 그린다. **거른 뒤·정렬한 뒤**에 자른다 — 거르기 전에 자르면
   * 「1쪽에 조건에 맞는 게 없다」가 되고, 정렬 전에 자르면 1쪽만 정렬된 꼴이 된다.
   */
  const pageCount = Math.max(1, Math.ceil(sort.sorted.length / pageSize));
  const pageAt = Math.min(page, pageCount - 1);
  const shown = sort.sorted.slice(pageAt * pageSize, (pageAt + 1) * pageSize);
  /* 지금 쪽만 평가한다 — 안 볼 것을 미리 계산할 이유가 없다 */
  const signals = useSignalColumn(shown.map((r) => r.code), sigOn);
  /*
   * 뉴스·텔레그램 24시간 수 — **모든 순위**, 지금 보이는 쪽만 (2026-09-09 밤 — 벤티지
   * "시세분석 전 메뉴에 적용해줘"). 처음엔 조회순위 스무 줄에만 붙였다.
   */
  const buzz = useBuzz(shown.map((r) => r.code));

  /*
   * NXT 서브 줄은 **정규장(09:00~15:30)엔 숨긴다** (2026-08-26 — 「정규장 돌아가는데
   * 나타났다 사라졌다 헷갈린다」). 목록은 통합 숫자 하나면 되고, NXT 가 궁금하면
   * 종목을 누르면 상세에 있다. 프리·애프터·마감(NXT 가 그날의 주인공인 시간)엔
   * 보여 준다.
   *
   * ⚠️ **2026-09-01 까지 그 반대로 돌았다.** `!krxOverlayLive()` 를 썼는데 그 함수는
   * 08:00~20:10(프리·애프터 포함)이라, **NXT 가 주인공인 시간에 오히려 숨었다.**
   * 벤티지: "8시 지나서 장 마감했으면 NXT 장마감 시세를 보여줘야지 왜 KRX 장마감
   * 시세로 바뀌지?" — 말과 코드가 정반대였던 것이다.
   */
  /* 프리장(08~09시)엔 이 줄을 안 쓴다 (2026-12-07 — 벤티지: "프리장은 뭐 필요 없을 것 같거든") */
  const showNxtSub = !krxRegularSession() && krPhase() !== "pre";
  /*
   * 그 줄의 이름 (2026-09-15). 서버가 싣는 값은 **통합 최종가**다. 9/13 까지 저녁의 통합은 곧 NXT 였지만
   * 9/14 부터 16:00~20:00 은 KRX 애프터도 같이 돌아 **두 시장 중 마지막 체결**이 된다 — 「NXT」라고
   * 적으면 KRX 애프터 값을 NXT 라고 부르는 셈이다. 아침 프리(08:00~09:00)는 여전히 NXT 뿐이다.
   */
  const evening = afterMarketEra() && krPhase() !== "pre";
  /*
   * **이름은 「애프터」다** (2026-10-15 밤 — 벤티지: "이제 시간외가 아니라 애프터겠지?").
   * 맞다. 9/14 부터 16:00~20:00 은 KRX 애프터마켓이라 「장외」·「시간외」는 옛 제도의 말이다.
   * 아침 프리(08:00~09:00)는 여전히 NXT 뿐이라 그때는 NXT 로 둔다.
   */
  const subLabel = evening ? "애프터" : "NXT";
  const subTitle = evening ? "애프터 최종가 — KRX 애프터·NXT 중 마지막 체결" : "NXT 최종가 — 프리장 포함";
  /*
   * **지금 VI 걸린 종목** (2026-09-14 — 벤티지: "전체를 나타내는 표 … 거기서도 VI 기간 동안
   * VI 다라고 표시를 좀 해 놨으면"). 종목과 무관한 시장 전체 정보라 훅 하나가 받아 나눠 준다
   * (`useViNow`) — 호가창과 **같은 값**을 본다.
   */
  const viNow = useViNow(liveOn);
  const viToday = useViToday();

  /*
   * 등락률을 꺼내는 **단 하나의 자리**. 표의 칸과 위의 요약이 여기만 본다.
   *
   * ⚠️ 전에는 둘이 따로 꺼냈다 — 표는 `Number.isFinite(...) ? ... : null`,
   * 요약은 `Number(r.flu_rt ?? r.jmp_rt)`. 같은 뜻으로 쓴 두 줄이었지만
   * 다루는 값이 달라, 표엔 100줄이 다 떴는데 요약은 65 만 세는 일이 났다
   * (2026-08-31 — "화면에는 항상 100개에 대한 등락률이 나와야지").
   * 한 곳에서 꺼내면 그 어긋남이 **생길 수가 없다**.
   *
   * 실시간이 덮은 줄은 실시간 값이 먼저다. jmp_rt 는 등락률 상위 계열이 쓴다.
   */
  const rateOf = (r: (typeof shown)[number]): number | null => {
    const lv = liveOf(r.code);
    if (lv?.rate != null) return lv.rate;
    const n = Number(r.flu_rt ?? r.jmp_rt);
    return Number.isFinite(n) ? n : null;
  };

  /*
   * 지금 이 쪽에 뜬 종목들의 **등락 요약** (2026-08-31 — "몇개 상승 몇개 하락
   * 상한가 하한가 이렇게. 그냥 참고용으로 알게").
   *
   * ⚠️ **보이는 것만 센다** — 거른 뒤·정렬한 뒤·잘라낸 뒤인 `shown` 이다.
   * 「거래대금 상위 100 중 이 쪽 50」의 요약이지 시장 전체의 등락이 아니라,
   * 쪽을 넘기면 숫자도 바뀐다. 그게 이 줄의 뜻이다(툴팁에 적어 둔다).
   *
   * 등락률은 표와 **같은 자리**에서 가져온다 — 실시간이 덮은 줄은 실시간 값으로.
   * 표엔 +2% 인데 요약은 어제 값으로 세면 그 자리에서 틀린 게 보인다.
   *
   * 상승·하락·보합 **셋뿐이다** (2026-08-31 — "기호니깐 헷갈리네"). ▲▼ 기호와
   * 상한·하한 꼬리표를 같이 달았더니 한 줄에 숫자가 다섯 개라 읽는 데 품이 들었다.
   * 참고용으로 곁눈질하는 자리에 그만한 값을 치를 이유가 없다.
   */
  const tally = (() => {
    let up = 0, down = 0, flat = 0, none = 0;
    for (const r of shown) {
      const rate = rateOf(r);
      /*
       * 못 읽은 줄은 **어느 쪽도 아니다** — 보합으로 넣으면 없는 보합이 생긴다.
       * 표에도 「-」로 뜨는 그 줄이라, 화면과 요약이 같은 것을 말한다.
       */
      if (rate === null) { none++; continue; }
      if (rate > 0) up++;
      else if (rate < 0) down++;
      else flat++;
    }
    return { up, down, flat, none };
  })();

  /*
   * 색깔순은 **이 쪽 안에서** 다시 세운다. 평가한 것이 이 쪽뿐이라 그 밖은 셀 수가 없다.
   * 평가가 아직인 줄은 늘 아래로 — 위에 섞이면 초록이 몇 개인지 세다가 헷갈린다.
   */
  const RANK: Record<string, number> = { green: 3, yellow: 2, red: 1, unknown: 0 };
  const drawn =
    sigOn && sigSort
      ? [...shown].sort((a, b) => {
          const av = signals[a.code] ? RANK[signals[a.code].level] ?? 0 : -1;
          const bv = signals[b.code] ? RANK[signals[b.code].level] ?? 0 : -1;
          if (av === bv) return 0;
          if (av < 0) return 1;
          if (bv < 0) return -1;
          return sigSort === "desc" ? bv - av : av - bv;
        })
      : shown;
  /*
   * **전광판 묶음** (2026-12-10) — 레이블마다 그 밑 종목과 평균·상승/하락 수. 목록·표가 같이 쓴다.
   * 머리를 눌러 정렬했으면 **레이블 안에서** 그 순서로 선다(레이블을 넘나들면 띠가 거짓말이 된다).
   */
  const grpOn = !sbOn && !etfOn && grpBy === "theme";
  /*
   * **네이버 테마로 묶기.** 한 종목이 테마 여럿에 든다(삼성전자는 열 개가 넘는다). 띠마다 다 넣으면 같은 줄이
   * 열 번 나오므로 **한 종목은 한 테마에만** — 지금 이 표에서 종목을 가장 많이 품은 테마부터 차례로 가져간다
   * (탐욕적 묶기). 그래서 같은 종목도 탭에 따라 다른 테마로 갈 수 있다 — 「지금 이 목록의 무리」가 뜻이다.
   * 혼자 남는 종목(그 테마에 이 표 종목이 하나뿐)은 「기타」로.
   */
  const grpCodes = grpOn ? sort.sorted.map((r) => r.code) : [];
  const grpKey = [...grpCodes].sort().join(",");
  const [themeOf, setThemeOf] = useState<Record<string, string[]>>({});
  const [themeSize, setThemeSize] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!grpOn || !grpKey) return;
    const need = grpKey.split(",").filter((c) => !(c in themeOf));
    if (need.length === 0) return;
    let alive = true;
    void api
      .themesOf(need)
      .then((r) => {
        if (!alive) return;
        setThemeOf((prev) => {
          const n = { ...prev };
          for (const c of need) n[c] = r.themes[c] ?? [];
          return n;
        });
        setThemeSize((prev) => ({ ...prev, ...r.sizes }));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grpOn, grpKey]);
  const grpSections = grpOn
    ? (() => {
        const left = new Set(grpCodes);
        const groups: { id: string; label: string; codes: string[] }[] = [];
        for (;;) {
          const cnt = new Map<string, number>();
          for (const c of left) for (const t of themeOf[c] ?? []) cnt.set(t, (cnt.get(t) ?? 0) + 1);
          /*
           * 점수 = 이 표에서 든 수 ÷ √(테마 전체 크기). 수만 세면 「자율주행차」처럼 넓은 테마가 삼성전자·
           * 하이닉스·현대차를 한 띠에 삼켰다(실측). 크기로 나누면 「조선」「은행」「S7」 같은 좁은 무리가 먼저 선다.
           */
          let best: string | null = null;
          let bestS = 0;
          for (const [t, n] of cnt) {
            if (n < 2) continue;
            const sc = n / Math.sqrt(themeSize[t] ?? 50);
            if (sc > bestS) [best, bestS] = [t, sc];
          }
          if (!best) break;
          const codes = grpCodes.filter((c) => left.has(c) && (themeOf[c] ?? []).includes(best!));
          codes.forEach((c) => left.delete(c));
          groups.push({ id: `테:${best}`, label: best, codes });
        }
        /* 기본 순서 = 탭 순위에서 먼저 나온 종목이 든 테마부터 */
        const first = new Map(grpCodes.map((c, k) => [c, k] as const));
        groups.sort((a, b) => (first.get(a.codes[0]) ?? 0) - (first.get(b.codes[0]) ?? 0));
        const rest = grpCodes.filter((c) => left.has(c));
        if (rest.length) groups.push({ id: "테:기타", label: "기타", codes: rest });
        return groups;
      })()
    : null;
  const blockSrc = sbSections ?? grpSections;
  const sbBlocks = blockSrc
    ? (() => {
        const byCode = new Map(sort.sorted.map((x) => [x.code, x] as const));
        const pos = new Map(sort.sorted.map((x, k) => [x.code, k] as const));
        const blocks = blockSrc.map((sec) => {
          let rows = sec.codes.map((c) => byCode.get(c)).filter((x): x is NonNullable<typeof x> => !!x);
          if (sort.sortKey && sort.sortDir) rows = [...rows].sort((a, b) => (pos.get(a.code) ?? 0) - (pos.get(b.code) ?? 0));
          const rates = rows.map((x) => rateOf(x)).filter((x): x is number => x != null);
          return {
            id: sec.id,
            label: sec.label,
            /* 띠 색 (2026-12-14) — 전광판 레이블만. 테마 묶음은 없다 */
            color: "color" in sec ? (sec as { color?: string }).color : undefined,
            rows,
            avg: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null,
            up: rates.filter((x) => x > 0).length,
            dn: rates.filter((x) => x < 0).length,
            /* 레이블 거래대금 합(억) — 겹치는 종목은 레이블마다 센다(그 섹터의 돈이다) */
            tv: rows.reduce((n, x) => n + (typeof x.tv === "number" ? x.tv : 0), 0),
          };
        });
        /* 레이블 정렬 (2026-12-10 — 벤티지: "레이블 정렬기준도 넣어줘 등락률이라던지 거래대금이라던지") */
        if (sbOrder === "rate") blocks.sort((a, b) => (b.avg ?? -999) - (a.avg ?? -999));
        else if (sbOrder === "tv") blocks.sort((a, b) => b.tv - a.tv);
        return blocks;
      })()
    : null;
  const sbBand = (b: NonNullable<typeof sbBlocks>[number]) => (
    <>
      <span className="sb-band-cv">{sbFold.has(b.id) ? "▸" : "▾"}</span>
      <span className="sb-band-nm">{b.label}</span>
      <span className="sb-band-st num">
        <span className="up">▲{b.up}</span>
        <span className="down">▼{b.dn}</span>
        {sbOrder === "tv" && <span className="sb-band-tv">{eok(b.tv)}</span>}
        <b className={`scr-li-div-rt ${b.avg == null ? "" : b.avg > 0 ? "up" : b.avg < 0 ? "down" : ""}`}>
          {b.avg == null ? "-" : `${b.avg > 0 ? "+" : ""}${b.avg.toFixed(2)}%`}
        </b>
      </span>
    </>
  );
  /*
   * **목록 한 줄** — 시세분석 목록과 전광판 레이블 팝업이 같이 쓴다 (2026-12-14 — 벤티지: 팝업을 "시세분석의 이런식으로").
   * 실시간·봉·흐름선·애프터·거래대금·표식이 한 자리에서 나온다. 두 군데 따로 그리면 언젠가 한쪽만 고쳐진다.
   */
  const liRow = (r: (typeof sort.sorted)[number], key: string, rankLabel: ReactNode, isWeight = false, withFlow = false) => {
    const hasChart = hasCandle || hasSpark;
      const lv = liveOf(r.code);
      const rate = rateOf(r);
      const rc = rate === null ? "" : rate > 0 ? "positive" : rate < 0 ? "negative" : "";
      const px = lv?.price ?? Math.abs(Number(r.cur_prc));
      const diff = diffFromRate(px, rate, { etf: !!r.etf });
      const line = sparks[r.code];
      const sBase = rate != null && rate > -100 && px > 0 ? px / (1 + rate / 100) : null;
      /* 봉의 종가도 실시간으로 — 표의 봉 칸과 같은 손질 */
      const cd =
        r.cd && lv && lv.price > 0
          ? { ...r.cd, c: lv.price, h: Math.max(r.cd.h, lv.price), l: Math.min(r.cd.l, lv.price) }
          : r.cd;
      /* 흐름 선이 있으면 선, 없어도 봉은 — 「오늘 어떻게 온 등락률인가」. 칸에도, 좁은 폰에선 이름 아랫줄에도 */
      const chartIn = (
        <>
          {hasCandle && <MiniCandle d={cd} />}
          {hasSpark && (
            <span className="scr-li-spark">
              {line && line.length >= 2 && <MiniSpark line={line} base={sBase} />}
            </span>
          )}
        </>
      );
      return (
        <Fragment key={key}>
          <div
            ref={viewRef(r.code)}
            data-code={r.code}
            className={`scr-li${onSelectStock ? " clickable-row" : ""}`}
            data-dir={rate === null || rate === 0 ? undefined : rate > 0 ? "up" : "down"}
            onClick={() => onSelectStock?.(r.code, r.name)}
          >
            {sigOn && (
              <span className="scr-li-sig" onClick={(e) => e.stopPropagation()}>
                <SignalCell code={r.code} name={r.name} signal={signals[r.code]} onSelectStock={onSelectStock} />
              </span>
            )}
            <div className="scr-li-name">
              {/* 이름은 **혼자 한 줄** — 표식이 이름을 밀어내 「셀트…」가 되던 것 (12-04 벤티지 폰) */}
              <b className="scr-li-n1" title={r.name}>
                {/* 실시간 표시는 이름 앞에 (2026-12-09) */}
                {lv ? (
                  <span className="uw-live-dot scr-nm-dot" title="키움 실시간" />
                ) : (
                  subbed.has(r.code) && <span className="uw-live-dot idle scr-nm-dot" title="소켓에 붙어 있음 — 아직 체결 없음" />
                )}
                {r.name}
              </b>
              <div className="scr-li-n2">
                {/* 펼치기에선 순위 대신 ETF 안의 비중 */}
                <span className="num" title={isWeight ? "ETF 안에서의 비중" : undefined}>{rankLabel}</span>
                {/* 종목코드는 뺐다 (2026-12-15 — 벤티지: "이것 때문에 마크가 옆으로 밀리잖아 … 종목 상세 들어가서 보면 되지") */}
                {/* 표식은 작게, 이름 아래로 */}
                <span className="scr-li-marks">
                  <SuperMark code={r.code} />
                  {viNow.get(r.code) && <ViMark vi={viNow.get(r.code)!} compact />}
                  {!viNow.get(r.code) && viToday.get(r.code) && <ViTodayMark v={viToday.get(r.code)!} />}
                  {isFgn3(r) && <i className={`scr-fgn3${isTwin(r) ? " twin" : ""}`}>{isTwin(r) ? "🧲🧲" : "🧲"}</i>}
                  {r.enteredAt && <i className="scr-new">NEW</i>}
                  {buzz.badge(r.code, r.name)}
                </span>
              </div>
            </div>
            {hasChart && <div className="scr-li-chart">{chartIn}</div>}
            <div className="scr-li-rt num">
              {/* 퍼센트 둘은 봉 옆 가운데로 (2026-12-04 — 벤티지: "퍼센티지가 가운데에 오는게 낫지않을까? 봉 옆에") */}
              <div className={`scr-li-r1 ${rc}`}>
                {rate === null ? "-" : `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`}
                <AfterPct reg={(r as Record<string, unknown>).regClose} px={px} etf={!!r.etf} />
              </div>
              {/* 둘째 줄 = 거래대금 · 전일 대비 (2026-12-04 — 벤티지: "3줄이니깐 … 높이 좀 줄일래?
                  거래대금을 다른데에 표시해봐"). 오른쪽은 현재가·대비 두 줄로 끝난다.
                  「전일」은 우리가 낸 **전일 거래대금 대비**(prevTradeValue.ts) — 키움 칸이 틀려서 걷어냈다 */}
              <div className="scr-li-r2" title={r.tvEst ? "어림값 — 거래량 × 현재가" : typeof r.pvr === "number" ? `거래대금 · 전일 거래대금 대비 ${r.pvr > 0 ? "+" : ""}${Math.round(r.pvr)}%` : "거래대금"}>
                {r.tv === null ? " " : `${r.tvEst ? "≈" : ""}${eok(r.tv)}`}
                {typeof r.pvr === "number" && (
                  <span className={`scr-li-pv ${r.pvr > 0 ? "up" : r.pvr < 0 ? "down" : ""}`}>
                    {" "}
                    {r.pvr > 0 ? "+" : ""}
                    {Math.round(r.pvr)}%
                  </span>
                )}
              </div>
            </div>
            <div className={`scr-li-px num${px >= 1_000_000 ? " lp" : ""}`}>
              {/*
               * 좁은 폰에선 흐름선을 **가격 칸 배경에 옅게** (2026-12-10 — 벤티지: 등락률 뒤 → "가격 뒤가 낫겠다,
               * 지금은 너무 가려지네"). 등락률 칸은 세 줄(등락률·애프터·거래대금)이라 선이 글자를 덮었다.
               * 가격 칸은 두 줄이고 오른쪽 정렬이라 왼쪽이 비어 선이 보인다. CSS 가 좁은 폰에서만 켠다.
               */}
              {hasSpark && line && line.length >= 2 && (
                <span className="scr-li-rtbg" aria-hidden>
                  <MiniSpark line={line} base={sBase} />
                </span>
              )}
              <div className={`scr-li-p1 ${rc}`}>
                {px > 0 ? fmtNum(px) : "-"}
              </div>
              <div className={`scr-li-p2 ${rc}`}>
                {diff !== null && diff !== 0 ? `${diff > 0 ? "▲" : "▼"}${fmtNum(Math.abs(diff))}` : " "}
              </div>
            </div>
            {withFlow && (
              <div className="scr-li-flow num">
                <span className="scr-li-fl k">
                  <span>외국인</span>
                  <span>주포</span>
                </span>
                {flowSpans.map((span) => {
                  const f = flowOf(r, "fgn", span);
                  const s = flowOf(r, "smart", span);
                  const both = (f.v ?? 0) > 0 && (s.v ?? 0) > 0;
                  const c = (v: number | null) => (v == null ? "pt-n" : v > 0 ? "positive" : v < 0 ? "negative" : "");
                  return (
                    <span
                      key={span}
                      className={`scr-li-fl${both ? " both" : ""}`}
                      title={
                        f.v == null && s.v == null
                          ? "원장에 없는 종목입니다"
                          : `${spanLabel(span)} 순매수 합(억원)${f.days < span ? ` — 원장이 ${f.days}일치뿐이라 ${f.days}일 합` : ""}${both ? " · 외국인·주포 둘 다 순매수" : ""}`
                      }
                    >
                      <span className={c(f.v)}>{eokSigned(f.v)}</span>
                      <span className={c(s.v)}>{eokSigned(s.v)}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </Fragment>
      );
  };
  /*
   * **간단히 — 한 줄** (2026-12-15 — 벤티지: 토스 「실시간 순위」 캡처를 보고 "저 한 줄짜리로 … 봉 가로로 표시해가지고
   * … 거래량이랑 등락률이랑 가격이랑 봉 차트 그리고 종목명").
   *
   * 가로 봉의 자는 **전일 종가를 가운데(0%)로 둔 좌우 같은 폭**이고, 그 폭은 지금 보이는 줄들의 가장 큰 고·저 등락으로
   * 맞춘다(최소 ±3%, 최대 ±30%). 그래서 줄끼리 봉 길이·자리를 그대로 견줄 수 있다 — 줄마다 제 고저로 늘리면
   * 모든 봉이 꽉 차서 아무것도 안 말한다. 색은 세로 봉과 같은 시가 대비(양봉 빨강·음봉 파랑).
   */
  const siScale = (() => {
    let m = 3;
    for (const r of sort.sorted) {
      const d = r.cd;
      if (!d || !(d.pc > 0)) continue;
      m = Math.max(m, Math.abs((d.h - d.pc) / d.pc) * 100, Math.abs((d.l - d.pc) / d.pc) * 100);
    }
    return Math.min(30, m);
  })();
  const siRow = (r: (typeof sort.sorted)[number], key: string, rankLabel: ReactNode) => {
    const lv = liveOf(r.code);
    const rate = rateOf(r);
    const rc = rate === null ? "" : rate > 0 ? "positive" : rate < 0 ? "negative" : "";
    const px = lv?.price ?? Math.abs(Number(r.cur_prc));
    const cd =
      r.cd && lv && lv.price > 0
        ? { ...r.cd, c: lv.price, h: Math.max(r.cd.h, lv.price), l: Math.min(r.cd.l, lv.price) }
        : r.cd;
    /* 거래량 — 실시간 누적(FID 13)이 있으면 그것 */
    const live = liveOn && rt.healthy ? rt.values[`0B:${r.code}`] : undefined;
    /* 거래대금(억) — 목록 보기와 같은 r.tv (2026-12-15 벤티지: "거래량 말고 거래대금 억단위로") */
    const tvTxt = r.tv === null ? "-" : `${r.tvEst ? "≈" : ""}${eok(r.tv)}`;
    return (
      <div
        key={key}
        ref={viewRef(r.code)}
        data-code={r.code}
        className={`scr-si${onSelectStock ? " clickable-row" : ""}`}
        onClick={() => onSelectStock?.(r.code, r.name)}
      >
        <span className="scr-si-rk num">{rankLabel}</span>
        <b className="scr-si-nm" title={`${r.name} ${r.code}`}>
          {lv && <span className="uw-live-dot scr-nm-dot" title="키움 실시간" />}
          {r.name}
        </b>
        <span className="scr-si-cd">
          <HCandle d={cd} scale={siScale} />
        </span>
        {/* 순서: 봉 → 등락률 → 가격 → 거래대금 (12-15 벤티지) */}
        <span className={`scr-si-rt num ${rc}`}>{rate === null ? "-" : `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`}</span>
        <span className={`scr-si-px num ${rc}${px >= 1_000_000 ? " lp" : ""}`}>{px > 0 ? fmtNum(px) : "-"}</span>
        <span className="scr-si-vol num" title="거래대금">{tvTxt}</span>
      </div>
    );
  };
  /* 팝업 줄 — 이번 조회가 팝업 코드의 것일 때만(탭을 막 연 순간의 옛 표는 안 쓴다). 등락률 높은 순 */
  const popRows =
    sbPopAt && !switching && dataKey !== null
      ? (() => {
          /* 레이블에 넣은 순서 그대로 (12-15 벤티지: "정렬도 내가 한 정렬로") — 예전엔 등락률순이었다 */
          const at = new Map(sbPopAt.sec.codes.map((c, i) => [c, i] as const));
          return sort.sorted.filter((r) => at.has(r.code)).sort((a, b) => (at.get(a.code) ?? 0) - (at.get(b.code) ?? 0));
        })()
      : null;
  const estimated = capped.some((r) => r.tvEst);
  const on = filterOn;

  /* 스와이프 훅도 같은 상자를 쥔다 — 둘 다 받게 묶는다(매번 새 함수면 그릴 때마다 null 이 들어간다) */
  const swipeRef = swipe.ref;
  const rootSet = useCallback(
    (el: HTMLDivElement | null) => {
      rootRef.current = el;
      swipeRef(el);
    },
    [swipeRef],
  );
  /* ── 분석모드 키보드 (위 `analysis` 머리말) ── */
  const startAnalysis = () => {
    if (!link.on) link.toggle(true);
    setAnalysis(true);
    curIdx.current = -1;
  };
  const stopAnalysis = () => {
    setAnalysis(false);
    setCursor(null);
    curIdx.current = -1;
    rootRef.current?.querySelectorAll(".scr-cursor").forEach((el) => el.classList.remove("scr-cursor"));
  };
  useEffect(() => {
    if (!analysis) return;
    const rows = (): HTMLElement[] =>
      [...(rootRef.current?.querySelectorAll<HTMLElement>(".clickable-row") ?? [])].filter(
        (el) => el.offsetParent !== null,
      );
    const mark = (el: HTMLElement | undefined) => {
      rootRef.current?.querySelectorAll(".scr-cursor").forEach((x) => x !== el && x.classList.remove("scr-cursor"));
      el?.classList.add("scr-cursor");
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        /* 팝업이 떠 있으면 그것부터 닫힌다(`useEscClose`) — 분석모드는 다음 ESC 에 */
        if (document.documentElement.dataset.sheet) return;
        stopAnalysis();
        return;
      }
      if (e.key === "Enter") {
        if (cursor) {
          e.preventDefault();
          openStock?.(cursor.code, cursor.name);
        }
        return;
      }
      const step =
        e.key === "ArrowDown" || e.key === "j" ? 1
        : e.key === "ArrowUp" || e.key === "k" ? -1
        : e.key === "PageDown" ? 10
        : e.key === "PageUp" ? -10
        : 0;
      if (!step) return;
      const list = rows();
      if (list.length === 0) return;
      e.preventDefault();
      /* 지금 자리 — 표시된 줄(종목 코드)이 먼저, 없으면(코드를 안 단 하위 화면) 기억한 번호 */
      let at = cursor ? list.findIndex((el) => el.dataset.code === cursor.code) : -1;
      if (at < 0) at = list.findIndex((el) => el.classList.contains("scr-cursor"));
      if (at < 0) at = curIdx.current;
      const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, at + step));
      curIdx.current = next;
      const el = list[next];
      mark(el);
      el.scrollIntoView({ block: "nearest" });
      el.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, cursor, openStock]);
  /* 표가 새로 그려져도(10초 자동 새로고침) 표시가 남게 — 코드를 단 줄은 다시 칠한다 */
  useEffect(() => {
    if (!analysis || !cursor) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`.clickable-row[data-code="${cursor.code}"]`);
    if (el && !el.classList.contains("scr-cursor")) {
      rootRef.current?.querySelectorAll(".scr-cursor").forEach((x) => x.classList.remove("scr-cursor"));
      el.classList.add("scr-cursor");
    }
  });

  return (
    <div
      {...swipe}
      ref={rootSet}
      className={`scr-root ${font.className}${analysis ? " scr-analysis" : ""}`} style={font.style}>
      {/* 실제로 보는 다섯이 앞이다 — 트리를 매번 훑지 않게 */}
      {/* 폰에서는 한 줄로 세우고 옆으로 넘긴다 — 컨트롤이 표를 밀어내지 않게 */}
      <div className="filter-row scr-tabs ctl-ribbon">
        {/*
          탭 순서는 사람이 정한다. 자주 쓰는 조회는 사람마다 다른데 여덟 개나 되니
          늘 쓰는 게 뒤에 있으면 매번 눈으로 훑어야 한다. 종목 상세 탭과 **같은 훅**이라
          서버에 저장되어 기기가 달라도 같은 순서다.

          JSX 를 재배열하지 않고 CSS `order` 만 준다 — 배열을 흔들면 리액트가 칸을
          다시 만든다.
        */}
        {TABS.map((t) => {
          const off = hideSet.has(t.key);
          /* 숨긴 탭은 평소엔 아예 없다. 편집 중에만 흐리게 보여 줘야 되살릴 수 있다 */
          if (off && !editTabs) return null;
          if (signboardOnly || watchEmbed) return null; /* 탭 하나 — 단추를 그릴 이유가 없다 */
          /* 앞 여섯만 (아래 TAB_FOLD 머리말). 지금 보는 탭은 뒤에 있어도 늘 보인다 */
          if (!editTabs && !tabsOpen && t.key !== tab && !frontTabs.has(t.key)) return null;
          return (
          <button
            key={t.key}
            className={`filter-btn ${tab === t.key ? "active" : ""}${off ? " tab-off" : ""}${tabOrder.drag.cls(t.key)}`}
            style={{ order: tabOrder.orderOf(t.key) }}
            onClick={() => {
              if (editTabs) toggleHidden(t.key);
              else {
                setTab(t.key);
                setTabsOpen(false);
              }
            }}
            title={editTabs ? (off ? "눌러서 다시 보이기" : "눌러서 숨기기") : undefined}
            {...tabOrder.drag.props(t.key)}
          >
            {editTabs && <span className="tab-eye">{off ? "✕" : "👁"}</span>}
            {t.label}
            {editTabs && (
              <>
                <span
                  className="dt-move"
                  role="button"
                  title="앞으로"
                  onClick={(e) => {
                    e.stopPropagation();
                    tabOrder.move(t.key, -1);
                  }}
                >
                  ◀
                </span>
                <span
                  className="dt-move"
                  role="button"
                  title="뒤로"
                  onClick={(e) => {
                    e.stopPropagation();
                    tabOrder.move(t.key, 1);
                  }}
                >
                  ▶
                </span>
              </>
            )}
          </button>
          );
        })}
        {!editTabs && foldCount > 0 && (
          <button
            className={`filter-btn scr-tabs-more${tabsOpen ? " active" : ""}`}
            style={{ order: 996 }}
            onClick={() => setTabsOpen((v) => !v)}
            title="자주 쓰는 여섯 말고 나머지 조회 — 순서는 「탭 순서·구성」에서 바꿉니다"
          >
            {tabsOpen ? "접기 ▴" : `더보기 ▾ ${foldCount}`}
          </button>
        )}
        {current?.kind === "page" && (
        <button
          className={`filter-btn scr-an-btn${analysis ? " active" : ""}`}
          style={{ order: 996.5 }}
          onClick={() => (analysis ? stopAnalysis() : startAnalysis())}
          title="분석모드 — ↑↓ 로 종목을 옮기면 연동된 보드가 따라옵니다. Enter 상세 · Esc 끄기"
        >
          🔎 분석모드
        </button>
        )}
        {/* 뉴스·텔레 며칠 안 — 시세분석·현미경의 모든 표에 한 값 (2026-09-10) */}
        <span className="scr-pc-only" style={{ order: 997, display: "inline-flex" }}>
          <BuzzDaysButtons />
        </span>
        {/* 글자 크기 — 시세분석의 모든 표에 한 값 */}
        <span className="scr-pc-only" style={{ order: 998, display: "inline-flex" }}>
          <TableFontButtons font={font} />
        </span>
        {/* 더보기를 펼쳤을 때·편집 중에만 — 앞 여섯을 고르는 길이 여기다 (2026-12-07) */}
        {(tabsOpen || editTabs) && (
        <button
          className={`filter-btn dt-edit${editTabs ? " active" : ""}`}
          style={{ order: 999 }}
          onClick={() => {
            setEditTabs((v) => !v);
            setTabsOpen(false);
          }}
          title="자주 보는 조회를 앞으로 옮기고, 안 쓰는 것은 숨깁니다"
        >
          {editTabs ? "끝" : "탭 순서·구성"}
        </button>
        )}
      </div>
      {analysis && (
        <div className="scr-an-bar">
          <b>🔎 분석모드</b>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 종목 이동 (<kbd>PgUp</kbd>
            <kbd>PgDn</kbd> 10칸) · 줄을 누르면 보드로 · <kbd>Enter</kbd> 상세 · <kbd>Esc</kbd> 끄기
          </span>
          {cursor && <span className="scr-an-cur">지금 보드: <b>{cursor.name}</b></span>}
          {!link.on && <span className="scr-an-warn">종목 연동이 꺼져 있습니다</span>}
          <button
            className="filter-btn"
            onClick={() =>
              window.open(
                `${window.location.pathname}#/board?win=1`,
                "vntg-board",
                "width=1400,height=900,resizable=yes,scrollbars=yes",
              )
            }
            title="보드를 새 창으로 — 옆 모니터에 두고 보세요. 이미 떠 있으면 그 창을 씁니다"
          >
            보드창 열기
          </button>
          <button className="filter-btn" onClick={stopAnalysis}>
            끄기
          </button>
        </div>
      )}
      {editTabs && (
        <div className="table-note">
          <b>길게 눌러 끌거나</b> 이름 옆 <b>◀ ▶</b> 로 옮깁니다. <b>탭을 누르면 숨겨집니다</b>
          (숨긴 것은 여기서만 흐리게 보이고, 다시 누르면 돌아옵니다 — 마지막 하나는 못 숨깁니다).
          순서와 구성 모두 서버에 저장되어 <b>다른 기기에서도 같습니다</b>.
          {tabOrder.customized && (
            <button className="filter-btn dt-reset" onClick={tabOrder.reset}>
              원래대로
            </button>
          )}
        </div>
      )}

      {tab === "same-net" && <SameNetTradeRankingPage onSelectStock={onSelectStock ?? (() => {})} />}
      {tab === "cont" && <ContinuousTradePage onSelectStock={onSelectStock ?? (() => {})} />}
      {tab === "top-traders" && <TopTradersTable onSelectStock={onSelectStock} />}
      {tab === "xray" && <XrayPanel onSelectStock={onSelectStock} />}

      {current?.kind !== "page" && (
        /*
          ⚠️ 격자가 늘 `178px 1fr` 이었다. 그런데 트리는 「그 밖에」에서만 그리므로,
          다른 탭에서는 표가 **178px 칸에 갇혔다** — 1025px 화면에서 표가 178px 안에
          들어앉고 옆의 831px 이 통째로 비어 있었다. 열 이름이 「전/일/순/위」처럼
          세로로 쪼개져 보이던 게 그것이다. 해상도 문제로 보였지만 칸 문제였다.
        */
        <div className={`screener${tab === "etc" ? "" : " no-tree"}`}>
          {/* 「그 밖에」일 때만 트리를 편다 — 다섯 탭에서는 자리만 먹는다 */}
          {tab === "etc" && (
            <aside className="scr-tree">
              {groups.map((g) => (
                <div className="scr-group" key={g.group}>
                  <div className="scr-group-name">{g.group}</div>
                  {g.items.map((it) => (
                    <button
                      key={it.key}
                      className={`scr-item${active === it.key ? " active" : ""}`}
                      onClick={() => setActive(it.key)}
                    >
                      {it.label}
                    </button>
                  ))}
                </div>
              ))}
            </aside>
          )}

      <div className="scr-main">
        {/*
          **어느 관심종목 그룹을 볼까** (2026-12-01). 시장 단추 **위**에 둔다 —
          이 탭에서는 「어느 그룹이냐」가 「코스피냐 코스닥이냐」보다 먼저 정해지는 물음이다.

          ⚠️ 처음엔 칩으로 깔았다가 **한 줄 고르개로 바꿨다** (같은 날 저녁 — 벤티지:
          "관심종목 이렇게 포도알 처럼 나오는데 ui 개편 좀 해줘").

          그룹이 **열세 개**였다. 칩으로 깔면 폰에서 다섯 줄을 먹고, 정작 보러 온 표가
          화면 밖으로 밀려난다 — 고르개가 표보다 커진 것이다. 칩은 서넛일 때 좋은 꼴이지
          열셋일 때의 꼴이 아니다.

          고르개 하나면 **늘 한 줄**이고, 폰에서는 눌렀을 때 뜨는 native 목록이 열셋을
          한 번에 펼쳐 준다 — 칩 다섯 줄을 눈으로 훑는 것보다 빠르다. 담긴 수는 이름 옆에
          적어 둔다(눌러 보기 전에 「거기 몇 개 있나」가 보여야 고를 수 있다).
        */}
        {sbOn && (
          <div className="filter-row scr-wg sb-bar">
            {!sb && !sbErr && <span className="pt-n">전광판을 불러오는 중…</span>}
            {sbErr && <span className="pt-n">전광판을 못 받았습니다 — {sbErr}</span>}
            {sb &&
              sb.pages.map((pg, k) => (
                <button
                  key={pg.id}
                  className={`filter-btn${k === sbPage && !sbOverview ? " active" : ""}`}
                  onClick={() => {
                    setSbPage(k);
                    /* 한 판(모두 접힘)에서 쪽을 누르면 그 쪽을 펴서 보여 준다 — 안 그러면 눌러도 그대로라 고장처럼 보인다 */
                    if (sbOverview) {
                      const n = new Set(sbFold);
                      for (const x of pg.sections) n.delete(x.id);
                      saveFold(n);
                    }
                  }}
                  title={pg.sections.map((x) => x.label).join(" · ")}
                >
                  {pg.name}
                </button>
              ))}
            {sb && (
              <button
                className={`filter-btn${sbEdit ? " active" : ""}`}
                onClick={() => {
                  if (sbEdit) return setSbEdit(false);
                  /* 편집은 **새 판에서** 시작한다 — 들고 있던 판은 다른 기기에서 고치기 전 것일 수 있다 (2026-12-17) */
                  void api
                    .signboard()
                    .then((r) => setSb(r))
                    .catch(() => undefined)
                    .finally(() => setSbEdit(true));
                }}
                title="쪽·레이블·종목 넣고 빼기"
              >
                ✎ 편집
              </button>
            )}
            {sbSections && sbSections.length > 0 && (
              <button
                className="filter-btn"
                onClick={() => {
                  /* 판 전체를 접고 편다 — 다 접히면 모든 쪽 레이블이 한 판 타일로 (2026-12-11) */
                  const n = new Set(sbFold);
                  for (const id of sbAllIds) {
                    if (sbOverview) n.delete(id);
                    else n.add(id);
                  }
                  saveFold(n);
                }}
                title={sbOverview ? "모든 레이블을 펼쳐 쪽마다 나눠 봅니다" : "모든 쪽의 레이블을 접어 한 화면 타일로 봅니다 — 타일을 누르면 그 레이블만 펼쳐집니다"}
              >
                {sbOverview ? "⌄ 모두 펼치기" : "⌃ 모두 접기"}
              </button>
            )}
            {sb && sb.pages.length > 0 && (
              <select
                className="group-select sb-order"
                value={sbOrder}
                onChange={(e) => setSbOrder(e.target.value as "manual" | "rate" | "tv")}
                title="레이블 차례 — 종목 줄 순서는 표 머리를 눌러 바꿉니다"
              >
                <option value="manual">정한 순서</option>
                <option value="rate">등락률순</option>
                <option value="tv">거래대금순</option>
              </select>
            )}
            {sb && sb.pages.length === 0 && <span className="pt-n">쪽이 없습니다 — 「편집」에서 만드세요.</span>}
            {sb && (sb.missing?.length ?? 0) > 0 && (
              <span className="pt-n" title={sb.missing!.map((m) => `${m.page} › ${m.label} › ${m.name}`).join(" / ")}>
                처음 채울 때 못 찾은 종목 {sb.missing!.length}개: {sb.missing!.map((m) => m.name).join(", ")} — 「편집」에서 검색해 넣어 주세요
              </span>
            )}
          </div>
        )}
        {/* 다른 탭 — 업종 묶기·정렬·접기 (2026-12-10) */}
        {!sbOn && data && !etfOn ? (
          <div className="filter-row scr-wg sb-bar">
            <select
              className="group-select sb-order"
              value={grpBy}
              onChange={(e) => setGrpBy(e.target.value as "none" | "theme")}
              title="네이버 테마로 묶으면 테마마다 노란 띠(평균 등락률·상승/하락 수)가 서고, 위에 상위 3 테마가 뜹니다. 한 종목은 이 표에서 가장 큰 무리 하나에만 듭니다"
            >
              <option value="none">묶지 않기</option>
              <option value="theme">테마로 묶기</option>
            </select>
            {grpOn && (
              <select className="group-select sb-order" value={sbOrder} onChange={(e) => setSbOrder(e.target.value as "manual" | "rate" | "tv")}>
                <option value="manual">기본 순서</option>
                <option value="rate">등락률순</option>
                <option value="tv">거래대금순</option>
              </select>
            )}
            {grpSections && grpSections.length > 0 && (
              <button
                className="filter-btn"
                onClick={() => {
                  const ids = grpSections.map((x) => x.id);
                  const allFolded = ids.every((id) => sbFold.has(id));
                  const n = new Set(sbFold);
                  for (const id of ids) {
                    if (allFolded) n.delete(id);
                    else n.add(id);
                  }
                  saveFold(n);
                }}
              >
                {grpSections.every((x) => sbFold.has(x.id)) ? "⌄ 모두 펼치기" : "⌃ 모두 접기"}
              </button>
            )}
          </div>
        ) : null}
        {grpOn && sbBlocks && (() => {
          /* 이 탭에 뜬 종목만으로 센다. 한 종목뿐인 업종은 평균이 곧 그 종목이라 뺀다 */
          const top = sbBlocks
            .filter((b): b is typeof b & { avg: number } => b.avg != null && b.rows.length >= 2 && b.label !== "기타")
            .sort((a, b) => b.avg - a.avg)
            .slice(0, 3);
          if (top.length === 0) return null;
          return (
            <div className="sb-top">
              <span className="sb-top-k">🔥 상위</span>
              {top.map((l, k) => (
                <button
                  key={l.id}
                  className="sb-top-i"
                  title={`${l.rows.length}종목 · ▲${l.up} ▼${l.dn}`}
                  onClick={() => {
                    if (sbFold.has(l.id)) toggleFold(l.id);
                    goLabel(l.id);
                  }}
                >
                  <b>{k + 1}</b> <span className="sb-top-nm">{l.label}</span>{" "}
                  <span className={l.avg > 0 ? "up" : l.avg < 0 ? "down" : ""}>
                    {l.avg > 0 ? "+" : ""}
                    {l.avg.toFixed(2)}%
                  </span>
                </button>
              ))}
            </div>
          );
        })()}
        {sbOn && sbTop && (() => {
          /* 보는 쪽 레이블은 화면 값(실시간 먼저)으로 덮는다 — 띠 숫자와 위 숫자가 어긋나지 않게 */
          const live = new Map((sbBlocks ?? []).map((b) => [b.id, b] as const));
          const top = sbTop
            .map((l) => {
              const b = live.get(l.id);
              return b && b.rows.length > 0 ? { ...l, avg: b.avg, up: b.up, dn: b.dn } : l;
            })
            .filter((l): l is typeof l & { avg: number } => l.avg != null && l.n > 0)
            .sort((a, b) => b.avg - a.avg)
            .slice(0, 3);
          if (top.length === 0) return null;
          return (
            <div className="sb-top">
              <span className="sb-top-k">🔥 상위</span>
              {top.map((l, k) => (
                <button
                  key={l.id}
                  className="sb-top-i"
                  title={`${l.pageName} · ▲${l.up} ▼${l.dn} — 누르면 그 레이블로`}
                  onClick={() => {
                    setSbPage(l.page);
                    if (sbFold.has(l.id)) toggleFold(l.id);
                    goLabel(l.id);
                  }}
                >
                  <b>{k + 1}</b> <span className="sb-top-nm">{l.label.replace(/\s*\(.*\)\s*$/, "")}</span>{" "}
                  <span className={l.avg > 0 ? "up" : l.avg < 0 ? "down" : ""}>
                    {l.avg > 0 ? "+" : ""}
                    {l.avg.toFixed(2)}%
                  </span>
                </button>
              ))}
            </div>
          );
        })()}
        {sbOn && sbPopAt && (
          <SignboardLabelSheet
            label={sbPopAt.sec.label}
            pageName={sbPopAt.pageName}
            color={sbPopAt.sec.color}
            total={sbPopAt.sec.codes.length}
            rates={popRows ? popRows.map((r) => rateOf(r)) : null}
            fontClass={font.className}
            fontStyle={font.style}
            body={
              popRows ? (
                /* 종목을 누르면 상세로 가니 팝업은 닫는다(줄의 onClick 뒤에 거품으로) */
                <div onClick={() => setSbPop(null)} className={`scr-list sbl-scr${hasCandle || hasSpark ? " has-chart" : ""}${hasCandle ? " has-candle" : ""}${hasSpark ? " has-spark" : ""}`}>
                  {popRows.map((r, i) => liRow(r, `pop-${r.code}`, i + 1))}
                </div>
              ) : null
            }
            onClose={() => setSbPop(null)}
            onOpenInPage={() => {
              setSbPage(sbPopAt.page);
              const n = new Set(sbFold);
              n.delete(sbPopAt.sec.id);
              saveFold(n);
              setSbPop(null);
              goLabel(sbPopAt.sec.id);
            }}
          />
        )}
        {sbOn && sb && sbEdit && (
          <SignboardEditor
            key={sb.updatedAt ?? ""}
            board={sb}
            pageIdx={sbPage}
            nameOf={(c) => data?.rows.find((r) => r.code === c)?.name ?? c}
            onSave={async (b, k) => {
              try {
                const saved = await api.signboardSave(b);
                setSb(saved);
                setSbPage(k);
              } catch (e) {
                /* 다른 화면에서 판이 바뀌었으면 새 판을 받아 편집기를 그 판으로 다시 연다(key=updatedAt) */
                if (/다른 화면에서 판이 바뀌/.test((e as Error).message)) {
                  const fresh = await api.signboard().catch(() => null);
                  if (fresh) {
                    setSb(fresh);
                    window.alert((e as Error).message);
                    return;
                  }
                }
                throw e;
              }
            }}
            onClose={() => setSbEdit(false)}
          />
        )}
        {rankKey === "watch" && !watchEmbed && (
          <div className="filter-row scr-wg">
            <span className="scr-wg-lab">관심종목 그룹</span>
            {wGroups.length === 0 ? (
              <span className="pt-n">그룹을 불러오는 중…</span>
            ) : (
              <select
                className="group-select scr-wg-sel"
                value={wGroupEff}
                onChange={(e) => {
                  setWGroup(e.target.value);
                  try {
                    localStorage.setItem("vntg.screener.watchGroup", e.target.value);
                  } catch {
                    /* 못 적어도 이번 화면에서는 그 그룹으로 본다 */
                  }
                }}
              >
                {wGroups.map((g) => (
                  <option key={g} value={g}>
                    {g} ({wItems.filter((i) => !i.divider && i.groups.includes(g)).length})
                  </option>
                ))}
              </select>
            )}
            {/*
              **비어 있으면 그렇다고 말한다.** 「매수직전 0」 같은 그룹을 고르면 표가 통째로
              비는데, 그냥 비워 두면 「고장인가」를 묻게 된다.
            */}
            {etfGroup && (
              <button
                className={`filter-btn${etfOpen ? " active" : ""}`}
                onClick={() => setEtfOpen(!etfOpen)}
                title="ETF 마다 노란 띠를 긋고 그 밑에 구성종목(비중 상위 10)을 펼칩니다 — ETF 하나가 섹터 하나"
              >
                {etfOpen ? "⌃ 접기" : "⌄ 펼치기"}
              </button>
            )}
            {etfOn && etfPages && etfPages.length > 1 && (
              <span className="scr-etf-pages">
                {etfPages.map((pg, k) => (
                  <button
                    key={k}
                    className={`filter-btn${k === etfPage ? " active" : ""}`}
                    onClick={() => setEtfPage(k)}
                    title={`${k + 1}쪽 — ${pg.map((b) => b.name).join(" · ")}`}
                  >
                    {k + 1}쪽
                  </button>
                ))}
                <span className="pt-n">
                  ETF {etfPages.reduce((n, pg) => n + pg.length, 0)}개 중 {etfPages.slice(0, etfPage).reduce((n, pg) => n + pg.length, 0) + 1}~
                  {etfPages.slice(0, etfPage + 1).reduce((n, pg) => n + pg.length, 0)}
                </span>
              </span>
            )}
            {etfOn && etfErr && <span className="pt-n">구성종목을 못 받았습니다 — {etfErr}</span>}
            {etfOn && !etfBlocks && !etfErr && <span className="pt-n">구성종목 불러오는 중…</span>}
            {etfOn && etfX?.empty && <span className="pt-n">{etfX.empty}</span>}
            {wGroups.length > 0 && watchCodes === "" && !etfOn && (
              <span className="pt-n">이 그룹엔 담긴 종목이 없습니다 — 다른 그룹을 골라 보세요.</span>
            )}
          </div>
        )}
        <div className={`filter-row ctl-ribbon${moreOpen ? " more-open" : ""}`}>
          {MARKETS.map((m) => (
            <button
              key={m.key}
              className={`filter-btn ${market === m.key ? "active" : ""}`}
              onClick={() => setMarket(m.key)}
            >
              {m.label}
            </button>
          ))}
          {data?.spec.exchange && (
            <span className="scr-more">
              <span className="news-scope-sep" />
              {EXCHANGES.map((e) => (
                <button
                  key={e.key}
                  className={`filter-btn ${exchange === e.key ? "active" : ""}`}
                  onClick={() => setExchange(e.key)}
                  title={e.hint}
                >
                  {e.label}
                </button>
              ))}
            </span>
          )}
          {/*
            **명세가 열어 둔 선택** (2026-09-01) — 조회마다 다르다.
            지금은 「장중 투자자별」의 방향(순매수/순매도)과 투자자(투신·연기금…)다.
          */}
          {/*
            선택이 둘 이상이면 **제 줄**을 준다 (2026-09-10). 새 순위(상하한가·거래량 급증·매물대…)는
            선택이 두세 개라 시장·거래소 단추 사이에 끼면 이름표가 줄 끝에 홀로 남았다.
          */}
          {(data?.spec.choices ?? []).map((ch) => (
            <span key={ch.param} className={`filter-row${(data?.spec.choices?.length ?? 0) >= 2 ? " scr-choice-line" : ""}`}>
              <span className="news-scope-sep" />
              <span className="pt-n">{ch.label}</span>
              {ch.options.map((o) => (
                <button
                  key={o.value}
                  className={`filter-btn ${(chosen[ch.param] ?? data?.chosen?.[ch.param] ?? ch.def) === o.value ? "active" : ""}`}
                  onClick={() => setChosen((p) => ({ ...p, [ch.param]: o.value }))}
                >
                  {o.label}
                </button>
              ))}
            </span>
          ))}
          {/*
            건수 표시. 필터가 걸리면 **거른 것 / 받아 온 것**이다 — 받아 온 쪽은
            필터 때문에 세 배로 부른 수라 limit 과 다르다. 「65 / 300건」처럼 뜬다.
          */}
          {data && (
            <span className="breadth-count">
              {on ? `${capped.length} / ${all.length}건` : `${all.length}건`}
            </span>
          )}
          {/*
            천장에 막혀 못 채운 경우. 500 건까지 뒤졌는데도 조건에 맞는 게 limit 에
            모자라면, 화면이 적은 이유가 필터 탓인지 천장 탓인지 알 길이 없다.
          */}
          {/* 접어 둔 단추를 편다 — 폰·탭·PC 모두 (2026-12-04) */}
          <button
            className={`filter-btn scr-more-btn${moreOpen ? " active" : ""}`}
            onClick={() => setMoreOpen((v) => !v)}
            title="거래소·자동·신호등·봉·흐름·조회 건수·수급·필터·글자 크기…"
          >
            {moreOpen ? "⚙ 접기" : "⚙ 더보기"}
            {!moreOpen && (on || sigOn) ? " ●" : ""}
          </button>
          {short && (
            <span className="scr-idle" title="서버가 한 번에 주는 상한이 500건입니다">
              {all.length}건까지 뒤져 {capped.length}건
            </span>
          )}
          {/*
            **쉬고 있는 필터를 말해 준다.** 안 그러면 「거래대금 500억↑ 을 켜 뒀는데
            왜 다 나오지」가 된다 — 조용히 무시하는 것도 조용히 거르는 것만큼 나쁘다.
          */}
          {data &&
            (() => {
              const idle: string[] = [];
              if (!hasTvCol && filter.minTv > 0) idle.push("거래대금");
              if (!hasTurnCol && filter.minTurn !== null) idle.push("회전율");
              if (!hasCapCol && filter.caps.length > 0) idle.push("시가총액");
              return idle.length > 0 ? (
                <span className="scr-idle" title="이 조회는 그 값을 주지 않습니다">
                  {idle.join("·")} 필터는 쉽니다
                </span>
              ) : null;
            })()}
          {/*
            스스로 갱신 스위치. 순위는 장중에 계속 뒤집히는 값이라 새로고침을 누르러
            오게 하면 안 된다. 장이 닫혀 있으면 켜져 있어도 쉰다.
          */}
          <span className="scr-more">
          {/* 폰에서는 첫 줄의 뉴스 일수·글자 크기·탭 순서가 여기로 온다 */}
          <span className="scr-mobile-only">
            <BuzzDaysButtons />
          </span>
          <span className="scr-mobile-only">
            <TableFontButtons font={font} />
          </span>
          <button
            className={`filter-btn dt-edit scr-mobile-only${editTabs ? " active" : ""}`}
            onClick={() => setEditTabs((v) => !v)}
          >
            {editTabs ? "탭 편집 끝" : "탭 순서·구성"}
          </button>
          <button
            className={`filter-btn${freeze ? " active" : ""}`}
            onClick={() => setFreeze(!freeze)}
            title="틀고정 — 표 머리줄을 위에 붙여 두고 표 안에서 굴립니다. 끄면 페이지째 내려갑니다"
          >
            틀고정 {freeze ? "켬" : "끔"}
          </button>
          <button
            className={`refresh-auto${auto.on ? " on" : ""}`}
            onClick={auto.toggle}
            title={
              auto.on
                ? auto.marketOpen
                  ? "장중에는 20초마다 스스로 다시 받습니다 — 눌러서 끄기"
                  : "켜져 있지만 장이 닫혀 쉬는 중입니다"
                : "스스로 다시 받게 하기"
            }
          >
            {auto.on ? (auto.marketOpen ? "⟳ 자동" : "⟳ 자동(대기)") : "⟳ 자동 꺼짐"}
          </button>
          <button
            className={`filter-btn ${sigOn ? "active" : ""}`}
            onClick={() => setSigOn((v) => !v)}
            title="지금 보고 있는 쪽만 평가합니다 — 처음엔 좀 걸립니다"
          >
            🚦 신호등 {sigOn ? "끄기" : "켜기"}
          </button>
          {/* 당일 봉 — 켤 때만 시·고·저를 받는다(100줄이면 조회 두 번). 끄면 조회도 멎는다 */}
          <button
            className={`filter-btn ${candleOn ? "active" : ""}`}
            onClick={() =>
              setCandleOn((v) => {
                localStorage.setItem("vntg.screener.candle", v ? "0" : "1");
                return !v;
              })
            }
            title={
              candleOn && !hasCandle && all.length > 0 && !loading
                ? "봉을 켰지만 이번 응답엔 봉이 없었습니다 — 서버가 1.2초 안에 못 받으면 봉 없이 먼저 보냅니다. 다음 새로고침에 붙습니다. 계속 이러면 키움 시세 조회가 막힌 것"
                : "등락률 옆에 당일 봉(시·고·저·현재가). 켤 때만 시세를 더 받습니다 — 100줄이면 조회 두 번"
            }
          >
            {/* 켰는데 칸이 안 보이면 이유를 단추가 말한다 — 전엔 칸만 조용히 사라졌다 (2026-09-23 전수검토 (나)) */}
            📊 봉 {candleOn ? (!hasCandle && all.length > 0 && !loading ? "끄기 · 아직" : "끄기") : "켜기"}
          </button>
          {/*
            장중 흐름 선 (2026-10-15) — **조회를 안 쓴다.** 서버가 이미 쌓아 둔 체결
            시계열을 한 번에 읽을 뿐이라, 봉과 달리 켜 둬도 키움 조회가 안 는다.
          */}
          <button
            className={`filter-btn ${sparkOn ? "active" : ""}`}
            onClick={() =>
              setSparkOn((v) => {
                localStorage.setItem("vntg.screener.spark", v ? "0" : "1");
                return !v;
              })
            }
            title={
              sparkOn && !hasSpark && all.length > 0 && !loading
                ? "선을 켰지만 이 목록엔 쌓인 종목이 없습니다 — 서버는 거래대금 상위·관심종목만 체결로 물고 있습니다(장 시작 뒤 30초부터 쌓입니다)"
                : "봉 옆에 장중 흐름 선. 서버가 쌓아 둔 것을 읽기만 해서 **조회를 안 씁니다** — 안 쌓인 종목은 빈칸"
            }
          >
            〰️ 흐름 {sparkOn ? (!hasSpark && all.length > 0 && !loading ? "끄기 · 아직" : "끄기") : "켜기"}
          </button>
          {/*
            받을 건수. 늘리면 연속조회가 그만큼 더 나가므로 **기본은 예전과 같은 100** 이다.
            안 건드리면 부하도 예전 그대로다.
          */}
          <span className="scr-page-k">조회</span>
          {[100, 300, 500].map((n) => (
            <button
              key={n}
              className={`filter-btn ${limit === n ? "active" : ""}`}
              onClick={() => commitLimit(n)}
              title={n === 100 ? "예전과 같습니다" : `연속조회 ${Math.ceil(n / 100)}번 — 쪽으로 나눠 보므로 화면 부담은 같습니다`}
            >
              {n}
            </button>
          ))}
          {/*
            자유 입력 (신호등 찾기와 같은 문법) — 버튼 셋이 정답일 리 없다. 20~500.
            ⚠️ 확정은 Enter·포커스아웃에서만 — 글자마다 확정하면 「3」을 치는 순간
            조회가 나가고, 「30」에서 또 나간다. 순위 TR 을 타이핑 속도로 부르면 안 된다.
          */}
          <input
            className="pt-input short"
            type="number"
            inputMode="numeric"
            min={20}
            max={500}
            value={limitText}
            onChange={(e) => setLimitText(e.target.value)}
            onBlur={() => commitLimit(Number(limitText))}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitLimit(Number(limitText));
            }}
            title="상위 몇 위까지 받을지 — 20~500, Enter 로 확정"
          />
          <span className="pt-n">위까지</span>
          {/* 수급 기간 — 줄마다 붙는 외국인·주포 순매수의 합산 기간. 어느 조회에서나 같다 */}
          <span className="news-scope-sep" />
          <span className="scr-page-k" title="줄마다 붙는 외국인·주포 순매수를 며칠 더할지 — 전종목 원장에서, 조회 0회">
            수급
          </span>
          {FLOW_SPAN_CHOICES.map((n) => (
            <button
              key={n}
              className={`filter-btn ${flowSpans.includes(n) ? "active" : ""}`}
              onClick={() => {
                /* 켜고 끈다 — 마지막 하나는 못 끈다(수급 칸이 통째로 사라지면 뭘 눌러야 돌아오는지 모른다) */
                const next = flowSpans.includes(n)
                  ? flowSpans.length > 1
                    ? flowSpans.filter((x) => x !== n)
                    : flowSpans
                  : [...flowSpans, n].sort((a, b) => a - b);
                setFlowSpans(next);
                try {
                  localStorage.setItem("vntg.screener.flows", JSON.stringify(next));
                } catch {
                  /* 저장 못 해도 이번 세션에는 바뀐다 */
                }
              }}
              title={
                n === 1
                  ? "켜고 끕니다 — 가장 최근 거래일 하루치입니다. 오늘 수급은 마감 뒤 정리(16시쯤)에 들어옵니다"
                  : "켜고 끕니다 — 주체마다 이 기간 칸이 붙습니다"
              }
            >
              {spanLabel(n)}
            </button>
          ))}
          <button
            className={`filter-btn ${flowDetail ? "active" : ""}`}
            onClick={() => {
              const next = !flowDetail;
              setFlowDetail(next);
              try {
                localStorage.setItem("vntg.screener.flowDetail", next ? "1" : "0");
              } catch {
                /* 저장 못 해도 이번 세션에는 바뀐다 */
              }
            }}
            title="주포(투신+연기금+사모)를 셋으로 펼쳐 봅니다"
          >
            {flowDetail ? "주포 접기" : "주포 펼치기"}
          </button>
          {/* 필터는 접어 둔다 — 늘 펴 두면 표가 화면 밖으로 밀린다 */}
          <button
            className={`filter-btn ${on ? "active" : ""}`}
            onClick={() => setOpenFilter(!openFilter)}
            title="거래대금·시가총액으로 좁혀 봅니다"
          >
            {openFilter ? "필터 ▲" : "필터 ▼"}
            {on ? " ●" : ""}
          </button>
          {/* 열 순서 — 자주 보는 값(등락률·거래대금)을 앞으로. 조회마다 따로 저장된다 */}
          <button
            className={`filter-btn ${editCols ? "active" : ""}`}
            onClick={() => setEditCols((v) => !v)}
            title="머리 칸의 ◀▶ 로 열 자리를 옮깁니다 — 조회마다 따로, 서버에 저장됩니다"
          >
            {editCols ? "칸 순서 끝" : "칸 순서"}
          </button>
          </span>
        </div>
        {editCols && (
          <div className="table-note">
            머리 칸의 <b>◀ ▶</b> 로 열을 옮깁니다. <b>조회마다 따로</b> 저장되어 다른
            기기에서도 같은 순서입니다. 종목명은 고정 첫 칸이라 못 옮깁니다.
            {colOrder.customized && (
              <button className="filter-btn dt-reset" onClick={colOrder.reset}>
                원래대로
              </button>
            )}
          </div>
        )}

        {openFilter && (
          <div className="scr-filter">
            <div className="scr-f-row">
              <span className="st-cfg-k">거래대금</span>
              {TV_CHIPS.map((v) => (
                <button
                  key={v}
                  className={`filter-btn ${filter.minTv === v ? "active" : ""}`}
                  onClick={() => set({ minTv: v })}
                >
                  {v === 0 ? "전체" : `${fmtNum(v)}억↑`}
                </button>
              ))}
              <input
                className="scr-f-num"
                type="number"
                inputMode="numeric"
                placeholder="직접"
                value={filter.minTv || ""}
                onChange={(e) => set({ minTv: Math.max(0, Number(e.target.value) || 0) })}
              />
              <span className="pt-n">억 이상</span>
            </div>

            <div className="scr-f-row">
              <span className="st-cfg-k">시가총액</span>
              {/* 여기만 복수 선택 — 구간이 안 겹쳐서 「또는」이 뜻을 갖는다 */}
              <button
                className={`filter-btn ${filter.caps.length === 0 ? "active" : ""}`}
                onClick={() => set({ caps: [] })}
                disabled={!hasCap}
              >
                전체
              </button>
              {CAP_CHIPS.map((c) => (
                <button
                  key={c.label}
                  className={`filter-btn ${filter.caps.includes(c.label) ? "active" : ""}`}
                  onClick={() =>
                    set({
                      caps: filter.caps.includes(c.label)
                        ? filter.caps.filter((x) => x !== c.label)
                        : [...filter.caps, c.label],
                    })
                  }
                  disabled={!hasCap}
                  title="여러 구간을 같이 고를 수 있습니다"
                >
                  {c.label}
                </button>
              ))}
            </div>

            {/*
              회전율 — **거래대금과 짝**이다. 거래대금만 걸면 큰 종목만 남고,
              회전율만 걸면 거래가 거의 없는 종목이 몇 주 돌아도 높게 나온다.
            */}
            <div className="scr-f-row">
              <span className="st-cfg-k">회전율</span>
              {[null, 1, 3, 5, 10, 20].map((v) => (
                <button
                  key={String(v)}
                  className={`filter-btn ${filter.minTurn === v ? "active" : ""}`}
                  onClick={() => set({ minTurn: v })}
                  disabled={!hasTurn}
                  title={
                    v === null
                      ? undefined
                      : `상장주식의 ${v}% 이상이 오늘 손바뀜한 종목`
                  }
                >
                  {v === null ? "전체" : `${v}%↑`}
                </button>
              ))}
              {!hasTurn && <span className="pt-n">상장주식수를 못 찾아 못 냅니다</span>}
            </div>

            <div className="scr-f-row">
              <span className="st-cfg-k">등락률</span>
              {[null, 0, 3, 5, 10].map((v) => (
                <button
                  key={String(v)}
                  className={`filter-btn ${filter.minRate === v ? "active" : ""}`}
                  onClick={() => set({ minRate: v })}
                >
                  {v === null ? "전체" : `+${v}%↑`}
                </button>
              ))}
              <span className="news-scope-sep" />
              <button
                className={`filter-btn ${filter.commonOnly ? "active" : ""}`}
                onClick={() => set({ commonOnly: !filter.commonOnly, etfOnly: false })}
                title="거래대금 상위는 KODEX·TIGER 같은 ETF와 우선주가 늘 위에 있습니다"
              >
                보통주만
              </button>
              {/* ETF 판(지수·섹터 자금)만 따로 본다 — 보통주만과 동시에 켜면 공집합이라 상호배타 */}
              <button
                className={`filter-btn ${filter.etfOnly ? "active" : ""}`}
                onClick={() => set({ etfOnly: !filter.etfOnly, commonOnly: false })}
                title="ETF 만 남깁니다 — 지수·섹터로 돈이 어디로 도는지 볼 때"
              >
                ETF만
              </button>
              <span className="news-scope-sep" />
              {/*
                **외인 세 칸**을 먼저 둔다 (2026-09-11 실측). 표본 29,570관측에서 신호등 초록과
                겹칠 때 20일 초과수익 +3.2%p·승률 59%(하루 17.3개)로, 쌍끌이(+3.1·하루 6.2개)와
                성적은 같은데 후보가 세 배다. 5일도 외인3 은 +0.7 인데 쌍끌이는 −0.1 이다.
                쌍끌이 단추는 그대로 둔다 — 더 좁게 보고 싶을 때가 있다.
              */}
              <button
                className={`filter-btn ${filter.fgn3Only ? "active" : ""}`}
                onClick={() => set({ fgn3Only: !filter.fgn3Only, twinOnly: false })}
                title={[
                  "외국인이 5·10·20일 세 칸 전부 순매수인 종목만 남깁니다.",
                  "실측(29,570관측): 신호등 초록과 겹칠 때 20일 초과수익 +3.2%p·승률 59%. 쌍끌이(여섯 칸)와 성적은 같은데 후보가 세 배입니다.",
                  "단독 신호는 아닙니다 — 신호등 빨강과 겹치면 힘이 없습니다.",
                ].join("\n\n")}
              >
                🧲 외인 3칸만
              </button>
              <button
                className={`filter-btn ${filter.twinOnly ? "active" : ""}`}
                onClick={() => set({ twinOnly: !filter.twinOnly, fgn3Only: false })}
                title="외국인 5·10·20일 + 주포 5·10·20일 여섯 칸이 전부 순매수인 종목만 — 더 좁게 봅니다"
              >
                🧲🧲 쌍끌이만
              </button>
              {on && (
                <button className="filter-btn" onClick={() => set(NO_FILTER)}>
                  초기화
                </button>
              )}
            </div>

            <div className="table-note">
              {/*
                정렬은 **여기 온 백 종목 안에서만** 다시 세운다. 이걸 안 적으면
                「시가총액순으로 눌렀는데 왜 삼성전자가 없냐」가 된다.
              */}
              열 이름을 누르면 <b>이 목록 안에서</b> 다시 세웁니다 — 거래대금 상위 100 중
              시총이 큰 순서지, 시장 전체의 시총 순위가 아닙니다.
              <br />
              코스피·코스닥은 위의 <b>시장</b>에서 고릅니다(키움에 그대로 물어보는 값입니다).
              시가총액은 <b>상장주식수 × 현재가</b>로 낸 값입니다 — 순위 조회에는 시가총액이
              없어서 종목 목록에서 붙입니다.
              {estimated && (
                <>
                  {" "}
                  ⚠️ 이 조회는 거래대금을 안 주므로 <b>거래량 × 현재가로 어림</b>합니다(평균단가가
                  아니라 현재가로 곱한 값이라 정확하지 않습니다).
                </>
              )}
            </div>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}
        {loading && !data && <div className="empty">불러오는 중…</div>}

        {data && (
          <>
            <h3 className="section-heading">
              {/* 분석모드는 표 제목 맨 앞 (2026-12-22 — 벤티지가 짚은 자리). 탭 줄에는 하위 화면 탭에서만 */}
              <button
                style={{ marginRight: 8 }}
                className={`filter-btn scr-an-btn${analysis ? " active" : ""}`}
                onClick={() => (analysis ? stopAnalysis() : startAnalysis())}
                title="분석모드 — ↑↓ 로 종목을 옮기면 연동된 보드가 따라옵니다. Enter 상세 · Esc 끄기"
              >
                🔎 분석모드
              </button>
              {/* 탭을 막 바꿨으면 **새 탭 이름** — 옛 표의 이름을 새 탭 아래 두면 그게 거짓말이다 (2026-12-03) */}
              {switching ? current?.label ?? data.spec.label : data.spec.label}
              {switching ? (
                <span className="scr-switching-tag">불러오는 중… 아래는 이전 화면</span>
              ) : (
                /* 이 표가 언제 값인가 — 자동이면 10초마다 오므로 30초 넘으면 노랑 */
                <span className="scr-fresh">
                  <Freshness at={receivedAt} everyMs={auto.on ? 10_000 : undefined} failedAt={failedAt} loading={loading} />
                </span>
              )}
              {/*
                칸 너비를 건드린 뒤에만 뜬다 — 안 건드렸으면 되돌릴 게 없다.
                이 버튼이 없으면 잘못 끌었을 때 되돌릴 길이 없어서 아예 못 끌게 된다.
              */}
              <span className="scr-view" role="group" aria-label="보기">
                <button
                  className={`filter-btn${view === "table" ? " active" : ""}`}
                  onClick={() => pickView("table")}
                  title="표 — 칸을 많이 봅니다(수급·회전율·시총…)"
                >
                  표
                </button>
                <button
                  className={`filter-btn${view === "list" ? " active" : ""}`}
                  onClick={() => pickView("list")}
                  title="목록 — 이름·가격·등락을 크게 두 줄로(증권사 관심 화면처럼)"
                >
                  목록
                </button>
                <button
                  className={`filter-btn${view === "simple" ? " active" : ""}`}
                  onClick={() => pickView("simple")}
                  title="간단히 — 한 줄에 이름·가로 봉·거래량·가격·등락률"
                >
                  간단히
                </button>
              </span>
              {view === "table" && twoCol && (
                <span className="scr-view scr-colpick" role="group" aria-label="단">
                  <button className={`filter-btn${tableCols === "1" ? " active" : ""}`} onClick={() => pickTableCols("1")} title="한 단 — 표를 넓게">
                    한 단
                  </button>
                  <button
                    className={`filter-btn${tableCols === "2" ? " active" : ""}`}
                    onClick={() => pickTableCols("2")}
                    title="두 단 — 반으로 갈라 나란히. 칸이 많으면 각 단 안에서 옆으로 밉니다"
                  >
                    두 단
                  </button>
                </span>
              )}
              {view !== "table" && (
                <span className="scr-view scr-colpick" role="group" aria-label="단">
                  <button className={`filter-btn${listCols === "1" ? " active" : ""}`} onClick={() => pickCols("1")} title="한 단 — 줄을 넓게">
                    한 단
                  </button>
                  <button className={`filter-btn${listCols === "2" ? " active" : ""}`} onClick={() => pickCols("2")} title="두 단 — 한 화면에 더 많이">
                    두 단
                  </button>
                </span>
              )}
              {view === "table" && cw.customized && (
                <button className="filter-btn dt-reset" onClick={cw.reset} title="칸 너비를 기본으로">
                  칸 너비 원래대로
                </button>
              )}
              {shown.length > 0 && !switching && (
                <span
                  className="scr-tally"
                  title={
                    `지금 보이는 표 기준입니다 — 거르기·정렬·쪽 넘김에 따라 바뀝니다. ` +
                    `시장 전체의 등락이 아닙니다.` +
                    (tally.none > 0
                      ? ` 등락률이 안 오는 ${tally.none}종목(표에 「-」)은 세지 않았습니다.`
                      : "")
                  }
                >
                  {/*
                    앞의 숫자는 **화면에 뜬 줄 수**다 (2026-08-31 — "화면에는 항상
                    100개에 대한 등락률이 나와야지"). 필터를 걸어 100줄이 남았으면
                    그 100줄을 설명해야 한다.

                    셋의 합이 여기에 떨어지는 것은 `rateOf` 하나로 표의 칸과 요약이
                    같은 값을 보기 때문이다. 표에 숫자가 뜬 줄은 반드시 셋 중 하나로
                    세어진다 — 표엔 뜨는데 요약은 안 세는 일이 구조적으로 없다.
                  */}
                  <span className="scr-tally-n">{shown.length}종목</span>
                  <span>
                    상승 <b className="positive">{tally.up}</b>
                  </span>
                  <span>
                    하락 <b className="negative">{tally.down}</b>
                  </span>
                  <span>
                    보합 <b>{tally.flat}</b>
                  </span>

                </span>
              )}
            </h3>
            {(() => {
              if (sbOverview) {
                /* 모두 접힘 — 판 전체 레이블 타일. 보는 쪽은 화면 값(실시간)으로 덮어 띠·위 숫자와 맞춘다 */
                if (!sbTop) return <div className="sbo-empty">레이블 평균을 모으는 중…</div>;
                const live = new Map((sbBlocks ?? []).map((b) => [b.id, b] as const));
                const tiles = sbTop.map((l) => {
                  const b = live.get(l.id);
                  return b && b.avg != null ? { ...l, avg: b.avg, up: b.up, dn: b.dn, n: b.rows.length } : l;
                });
                const colorOf = new Map((sb?.pages ?? []).flatMap((p) => p.sections.map((x) => [x.id, x.color] as const)));
                /*
                 * 타일 다이어트 (2026-12-15 — 벤티지: "등락률도 눈에 잘 안 띄고 박스도 너무 크다").
                 * 이름은 한 줄(괄호 속 ETF 이름은 떼고 툴팁에), 등락률과 ▲▼ 를 한 줄에. 바탕은 옅게만 물들여
                 * 파란 숫자가 파란 바탕에 묻히지 않게 하고, 숫자는 테마의 밝은 등락색(--red/--blue)으로.
                 */
                const tile = (l: (typeof tiles)[number], showPage: boolean, rank?: number) => {
                  const a = l.avg;
                  const k = a == null ? 0 : Math.min(1, Math.abs(a) / 3);
                  const bg = a == null || a === 0 ? undefined : a > 0 ? `rgba(220,38,38,${0.04 + k * 0.12})` : `rgba(37,99,235,${0.04 + k * 0.12})`;
                  const short = l.label.replace(/\s*\(.*\)\s*$/, "") || l.label;
                  const breadth = l.up + l.dn > 0 ? (l.up / (l.up + l.dn)) * 100 : 50;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      className={`sbo-tile${rank ? " top" : ""}`}
                      style={{ background: bg, borderLeft: `4px solid ${sbColor(colorOf.get(l.id)).edge}` }}
                      title={`${l.pageName} · ${l.label} — 누르면 종목별 등락률 팝업`}
                      onClick={() => setSbPop(l.id)}
                    >
                      <span className="sbo-nm">
                        {rank && <b className="sbo-rk">{rank}</b>}
                        {short}
                      </span>
                      <span className="sbo-r2">
                        <b className={`sbo-rt ${a == null ? "" : a > 0 ? "up" : a < 0 ? "down" : ""}`}>
                          {a == null ? "-" : `${a > 0 ? "+" : ""}${a.toFixed(2)}%`}
                        </b>
                        <span className="sbo-st">
                          <span className="up">▲{l.up}</span>
                          <span className="down">▼{l.dn}</span>
                          <span className="sbo-n">/{l.n}</span>
                        </span>
                      </span>
                      {showPage && <span className="sbo-pg">{l.pageName}</span>}
                      <i className="sbo-bar">
                        <i style={{ width: `${breadth}%` }} />
                      </i>
                    </button>
                  );
                };
                /* 맨 위 상위 3 — 다른 시세분석 탭의 「🔥 상위」처럼 (12-15 벤티지: "top3 레이블도 위에") */
                const top3 = tiles
                  .filter((l): l is typeof l & { avg: number } => l.avg != null && l.n > 0)
                  .sort((x, y) => y.avg - x.avg)
                  .slice(0, 3);
                const top3El =
                  top3.length > 0 ? (
                    <section className="sbo-page sbo-top3">
                      <h4 className="sbo-ph">🔥 상위 3</h4>
                      <div className="sbo-grid three">{top3.map((l, i) => tile(l, true, i + 1))}</div>
                    </section>
                  ) : null;
                if (sbOrder !== "manual") {
                  /* 등락률순 — 쪽을 넘어 한 줄로. 거래대금은 판 전체 값이 없어 등락률로 세운다 */
                  const sorted = [...tiles].sort((x, y) => (y.avg ?? -999) - (x.avg ?? -999));
                  return (
                    <div className="sbo">
                      {top3El}
                      {sbOrder === "tv" && <div className="sbo-note">모두 접힌 판은 거래대금 합이 없어 등락률순으로 세웠습니다</div>}
                      <div className="sbo-grid">{sorted.map((l) => tile(l, true))}</div>
                    </div>
                  );
                }
                return (
                  <div className="sbo">
                    {top3El}
                    {(sb?.pages ?? []).map((p, pi) => {
                      const ts = tiles.filter((l) => l.page === pi);
                      if (ts.length === 0) return null;
                      return (
                        <section key={p.id} className="sbo-page">
                          <h4 className="sbo-ph">{p.name}</h4>
                          <div className="sbo-grid">{ts.map((l) => tile(l, false))}</div>
                        </section>
                      );
                    })}
                  </div>
                );
              }
              /*
               * 시가총액 상위 — 넓은 화면에서 **반으로 갈라 2단** (2026-08-27 —
               * "태블릿·PC 에선 표의 공백이 너무 크거든"). 열이 적은 조회라 오른쪽이
               * 통째로 놀았다. 순위는 왼단 위→아래 → 오른단. 좁은 화면에선 CSS 가
               * 도로 한 단으로 쌓는다(폰은 예전 그대로).
               * ⚠️ 클래스는 scr-two — scr-split 은 NXT 서브줄이 선점(grep 확인).
               */
              if (view === "list" || view === "simple" || etfBlocks) {
                /*
                 * **목록 보기** — 증권사 관심 화면의 문법: 왼쪽 이름(위 크게)·코드(아래 작게),
                 * 가운데 지금 흐름(있으면), 오른쪽 현재가(위)·대비(아래), 맨 끝 등락률(위)·거래대금(아래).
                 * 값은 표와 **같은 자리**에서 꺼낸다 — `liveOf`·`rateOf`·`diffFromRate`. 표엔 +2% 인데
                 * 목록은 다른 값이면 그 자리에서 틀린 게 보인다.
                 * 정렬은 표에서 건 그대로 따라온다(머리 칸이 없으니 여기서 새로 걸 수는 없다).
                 */
                const base = pageAt * pageSize;
                /*
                 * 구분선 띠는 **관심종목의 손 순서 그대로 볼 때만** 긋는다. 머리를 눌러 등락률순으로 세웠으면
                 * 「반도체」 띠 밑에 바이오가 올 수 있다 — 그때 띠는 거짓말이다.
                 */
                const natural =
                  rankKey === "watch" &&
                  !(sigOn && sigSort) &&
                  drawn.every((r, i) => i === 0 || (watchIdx.get(r.code) ?? -1) > (watchIdx.get(drawn[i - 1].code) ?? -1));
                const hasChart = hasCandle || hasSpark;
                /*
                 * 그릴 차례 — 띠와 줄을 한 줄로 늘어놓는다. 보통은 관심종목 구분선 띠(손 순서일 때만).
                 * **ETF 펼치기**면 ETF 마다 노란 띠(이름·지금 등락률) → 그 밑에 구성종목(비중 순). 같은 종목이
                 * 두 ETF 에 들어 있으면 두 번 나온다 — 키움 화면도 그렇고, 섹터마다 따로 읽는 게 뜻이다.
                 * 펼치기는 쪽을 나누지 않는다(띠가 쪽 경계에서 잘리면 섹터가 끊긴다).
                 */
                type Seq =
                  | { band: string; sub?: string; rate?: number | null; up?: number; dn?: number; sb?: boolean; sbId?: string; color?: string; key: string }
                  | { r: (typeof drawn)[number]; label?: string; key: string }
                  /* 미국 구성종목 (2026-12-07) — 국내 조회에 없으므로 서버가 붙인 야후 시세로 그린다 */
                  | { us: EtfExpandItem; label?: string; key: string };
                const seq: Seq[] = [];
                if (sbBlocks) {
                  /* 전광판 — 레이블마다 노란 띠(평균·상승/하락 수), 그 밑에 종목. 시장 단추에 걸러진 종목은 빠진다 */
                  for (const b of sbBlocks) {
                    seq.push({ band: b.label, rate: b.avg, up: b.up, dn: b.dn, sb: true, sbId: b.id, color: b.color, key: `sb-${b.id}` });
                    if (!sbFold.has(b.id)) for (const rr of b.rows) seq.push({ r: rr, key: `${b.id}-${rr.code}` });
                  }
                } else if (etfBlocks) {
                  const byCode = new Map(sort.sorted.map((x) => [x.code, x] as const));
                  for (const b of etfBlocks) {
                    const er = byCode.get(b.code);
                    const band: { band: string; sub?: string; rate?: number | null; key: string } = {
                      band: b.name,
                      rate: er ? rateOf(er) : b.rate,
                      key: `etf-${b.code}`,
                    };
                    seq.push(band);
                    let shownN = 0;
                    for (const it of b.items) {
                      if (it.us) {
                        shownN += 1;
                        seq.push({ us: it, label: it.weight != null ? `${it.weight.toFixed(1)}%` : undefined, key: `${b.code}-${it.code}` });
                        continue;
                      }
                      const rr = byCode.get(it.code);
                      if (rr) {
                        shownN += 1;
                        seq.push({ r: rr, label: it.weight != null ? `${it.weight.toFixed(1)}%` : undefined, key: `${b.code}-${it.code}` });
                      }
                    }
                    /*
                     * 띠의 「상위 n」은 **실제로 그린 줄 수** (2026-12-04 — 벤티지: "열 종목도 안 되는 애들").
                     * 해외주식·채권·현금처럼 국내 시세 조회에 안 잡히는 구성종목, 시장 단추(코스피/코스닥)에
                     * 걸러진 종목은 빠진다 — 몇 개가 왜 빠졌는지 적는다. 조용히 「상위 10」이라 적고 7줄만 그리지 않는다.
                     */
                    const missing = b.items.length - shownN;
                    band.sub =
                      b.error ??
                      (b.items.length === 0
                        ? "구성종목 없음"
                        : `상위 ${shownN}${missing > 0 ? ` · ${missing}개는 국내 시세 없음(해외·채권 등)${market !== "000" ? "·시장 단추" : ""}` : ""}`);
                  }
                } else {
                  drawn.forEach((r, i) => {
                    const div = natural ? divBefore.get(r.code) : undefined;
                    if (div !== undefined) seq.push({ band: div || " ", key: `div-${r.code}-${i}` });
                    seq.push({ r, key: `${r.code}-${i}` });
                  });
                }
                let rowI = -1;
                /*
                 * **한 단이면 남는 오른쪽에 외국인·주포 수급** (2026-12-28 — 벤티지: "목록보기 한단으로 하면
                 * 오른쪽이 많이 비잖아. 여기에 외국인 주포 수급 넣으면"). 윗줄 외국인·아랫줄 주포라 같은 기간이
                 * 위아래로 붙는다. 표에 쓰려고 이미 받은 값이라 조회는 0회. 좁으면 긴 기간부터 CSS 가 숨긴다.
                 */
                const withFlow = listCols === "1" && view !== "simple" && hasFlow && wrapW >= 640;
                const flowAsOf = withFlow ? all.reduce((m, r) => ((r.flowAsOf ?? "") > m ? r.flowAsOf! : m), "") : "";
                return (
                  <>
                  <div className={`scr-list cols${listCols}${withFlow ? " with-flow" : ""}${view === "simple" ? " simple" : ""}${hasChart ? " has-chart" : ""}${hasCandle ? " has-candle" : ""}${hasSpark ? " has-spark" : ""}`} ref={wrapRef}>
                    {withFlow && (
                      <div className="scr-li scr-li-head">
                        {sigOn && <span className="scr-li-sig" />}
                        <span className="scr-li-hk">
                          순매수(억) {flowAsOf ? `${flowAsOf.slice(4, 6)}/${flowAsOf.slice(6, 8)} 마감 기준` : "마감 기준"}
                        </span>
                        <div className="scr-li-flow">
                          <span className="scr-li-fl k" />
                          {flowSpans.map((span) => (
                            <span key={span} className="scr-li-fl" title={span === 1 ? "가장 최근 마감일 하루치 — 오늘 것은 마감 뒤(16시쯤) 들어옵니다" : undefined}>
                              {span === 1 ? "1일" : spanLabel(span)}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {seq.map((q) => {
                      if ("band" in q) {
                        return (
                          q.sb ? (
                            <div key={q.key} className="scr-li-div etf sb-band" role="button" data-sb={q.sbId} style={q.color ? { background: sbColor(q.color).bg } : undefined} onClick={() => toggleFold(q.sbId ?? "")}>
                              {sbBand(sbBlocks!.find((x) => x.id === q.sbId)!)}
                            </div>
                          ) :
                          <div key={q.key} className={`scr-li-div${q.rate !== undefined ? " etf" : ""}`} role="separator">
                            {q.band}
                            {q.rate != null && (
                              <span className={`scr-li-div-rt ${q.rate > 0 ? "up" : q.rate < 0 ? "down" : ""}`}>
                                {" "}
                                {q.rate > 0 ? "+" : ""}
                                {q.rate.toFixed(2)}%
                              </span>
                            )}
                            {q.sub && <span className="scr-li-div-sub"> · {q.sub}</span>}
                          </div>
                        );
                      }
                      if ("us" in q) {
                        const u = q.us;
                        const urc = u.rate == null ? "" : u.rate > 0 ? "positive" : u.rate < 0 ? "negative" : "";
                        return (
                          <div
                            key={q.key}
                            className="scr-li clickable-row"
                            data-dir={u.rate == null || u.rate === 0 ? undefined : u.rate > 0 ? "up" : "down"}
                            onClick={() => setUsChart({ kind: "usStock", symbol: u.code, label: u.name, hintRate: u.rate })}
                          >
                            {sigOn && <span className="scr-li-sig" />}
                            <div className="scr-li-name">
                              <b className="scr-li-n1" title={u.name}>
                                {"\u{1F1FA}\u{1F1F8}"} {u.code}
                              </b>
                              <div className="scr-li-n2">
                                <span className="num" title="ETF 안에서의 비중">{q.label ?? ""}</span>
                                <span>{u.name}</span>
                              </div>
                            </div>
                            {hasChart && <div className="scr-li-chart" />}
                            <div className="scr-li-rt num">
                              <div className={`scr-li-r1 ${urc}`}>
                                {u.rate == null ? "-" : `${u.rate > 0 ? "+" : ""}${u.rate.toFixed(2)}%`}
                              </div>
                              <div className="scr-li-r2">미국</div>
                            </div>
                            <div className="scr-li-px num">
                              <div className={`scr-li-p1 ${urc}`}>{u.price == null ? "-" : `$${u.price.toFixed(2)}`}</div>
                              <div className="scr-li-p2"> </div>
                            </div>
                          </div>
                        );
                      }
                      const r = q.r;
                      const i = ++rowI;
                      const rec = r as Record<string, unknown>;
                      const now = Number(rec.now_rank ?? rec.rank);
                      const rankNo = Number.isFinite(now) && now > 0 ? now : base + i + 1;
                      return view === "simple" ? siRow(r, q.key, q.label ?? rankNo) : liRow(r, q.key, q.label ?? rankNo, q.label != null, withFlow);
                    })}
                  </div>
                  {/* 끝까지 내려 읽은 자리에서 바로 다음 쪽으로 — 위로 다시 올라가지 않게 */}
                  {etfBlocks && etfPages && etfPages.length > 1 && (
                    <div className="filter-row scr-etf-pages bottom">
                      {etfPages.map((_, k) => (
                        <button
                          key={k}
                          className={`filter-btn${k === etfPage ? " active" : ""}`}
                          onClick={() => {
                            setEtfPage(k);
                            wrapRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
                          }}
                        >
                          {k + 1}쪽
                        </button>
                      ))}
                    </div>
                  )}
                  </>
                );
              }
              /* 전광판 표 — 레이블 차례대로 줄을 펴고, 레이블 첫 줄 앞에 띠 줄을 끼운다 (2026-12-10) */
              /* 접힌 레이블은 줄이 없으니 띠가 다음 줄 앞에 몰린다 — 한 자리에 여럿, 맨 끝에 남는 것은 표 끝에 */
              const sbBandAt = new Map<number, NonNullable<typeof sbBlocks>[number][]>();
              const tDrawn: typeof drawn = [];
              if (sbBlocks) {
                for (const b of sbBlocks) {
                  sbBandAt.set(tDrawn.length, [...(sbBandAt.get(tDrawn.length) ?? []), b]);
                  if (!sbFold.has(b.id)) tDrawn.push(...b.rows);
                }
              } else tDrawn.push(...drawn);
              const bandRows = (bs: NonNullable<typeof sbBlocks>[number][] | undefined) =>
                (bs ?? []).map((b) => (
                  <tr key={`sb-${b.id}`} className="sb-tr-band" data-sb={b.id} onClick={() => toggleFold(b.id)}>
                    <td colSpan={99}>
                      <div className="scr-li-div etf sb-band" style={b.color ? { background: sbColor(b.color).bg } : undefined}>{sbBand(b)}</div>
                    </td>
                  </tr>
                ));
              const splitTwo = tableCols === "2" && drawn.length > 10 && twoCol && !sbBlocks;
              const half = Math.ceil(drawn.length / 2);
              const parts = splitTwo ? [drawn.slice(0, half), drawn.slice(half)] : [tDrawn];
              /*
               * 순위를 **종목명 앞에 얇게** (2026-08-27 사용자 지정) — 거래대금 상위는
               * 순위·전일순위 칸을 표에서 빼서 이름 앞 접두로, 시가총액 상위는 줄
               * 번호(쪽·단 오프셋 반영)로 센다. 칸 두 개가 줄어 표가 홀쭉해진다.
               */
              /*
               * 조회순위도 같은 방식 (2026-09-10 — 벤티지: "실시간 조회순위 순위 나타내는 거 거래대금
               * 상위랑 같은 방식으로 바꿔줘 그래야 옆에 정보를 더 보지"). 순위·변동 두 칸을 빼고
               * 「3 전5」— 변동(+2)은 직전 집계 순위로 되돌려 적는다.
               */
              /* → 08:30 "순위 있는 애들 앞에 얘기한대로 표시해주고": 명세 표 전부다. 순위 칸이 없으면 줄 번호 */
              const inlineRank = true;
              const pageBase = pageAt * pageSize;
              const shownCols = inlineRank
                ? orderedCols.filter((c) => !RANK_COLS.has(c.key))
                : orderedCols;
              /*
               * **봉은 등락률 바로 옆** (2026-09-22 — 벤티지: "기초 설정에서 봉을 등락률 바로 옆에 놔줘").
               * 칸 순서를 끌어 옮겨도 등락률을 따라다닌다. 등락률 칸이 없는 조회(수익률 상위고객 등)에서는
               * 예전처럼 맨 뒤에 붙인다.
               */
              const candleAfter = shownCols.some((c) => c.key === "flu_rt") ? "flu_rt" : null;
              /*
               * **봉도 거래소 단추를 따른다** (2026-09-22 — 벤티지: "저거 옵션 선택하면 봉 모양
               * 바뀌게도 구현가능한가? 통합 krx nxt 따로 말야"). 서버가 `exchange` 그대로 `ka10095`
               * 접미를 고른다(`_AL`/없음/`_NX`) — 조회 수는 안 늘어난다.
               *
               * 어느 거래소로 그린 봉인지 **머리 칸 툴팁에 적는다.** 같은 종목이 통합에선 양봉,
               * KRX 단독에선 음봉일 수 있다(SK스퀘어 9/22: 통합 시가 1,146,000 = NXT 08:00 첫 틱,
               * KRX 시가 1,189,000 = 갭 개장가) — 모양이 달라 보일 때 이유를 바로 알게.
               */
              const candleVenue =
                !data?.spec.exchange || exchange === "3" ? "통합(KRX+NXT)" : exchange === "1" ? "KRX 단독" : "NXT 단독";
              const candleTh = (
                <SortableTh
                  key="cd"
                  columnKey="cd"
                  label="봉"
                  /* 정렬은 일중 변동폭(고−저) — 「오늘 많이 흔들린 것」이 위로 */
                  accessor={(r: (typeof rows)[number]) => (r.cd && r.cd.l > 0 ? ((r.cd.h - r.cd.l) / r.cd.l) * 100 : -Infinity)}
                  sort={sort}
                  className="num-narrow"
                  thProps={{ title: `당일 봉 · ${candleVenue} 기준 — 세로는 오늘 고가~저가, 색은 시가 대비` }}
                />
              );
              const sparkTh = (
                <SortableTh
                  key="sp"
                  columnKey="sp"
                  label="흐름"
                  /* 정렬은 **지금이 오늘 고가~저가 중 어디쯤인가** — 고점 부근이 위로 */
                  accessor={(r: (typeof rows)[number]) => {
                    const l = sparks[r.code];
                    if (!l || l.length < 2) return -Infinity;
                    const lo = Math.min(...l), hi = Math.max(...l);
                    return hi > lo ? ((l[l.length - 1] - lo) / (hi - lo)) * 100 : 50;
                  }}
                  sort={sort}
                  className="num-narrow"
                  thProps={{ title: "장중 흐름 — 서버가 체결로 쌓아 둔 선(30초 간격). 점선은 전일 종가. 안 쌓인 종목은 빈칸입니다" }}
                />
              );
              /** 셀 배열에 봉 칸을 끼워 넣는다 — 안쪽 `return` 들을 안 건드리려고 뒤에서 자른다 */
              const spliceCandle = (cells: React.ReactNode[], r: (typeof rows)[number]): React.ReactNode[] => {
                if (!hasCandle && !hasSpark) return cells;
                /*
                 * **봉의 종가도 실시간으로** (2026-09-22). `cd` 는 `ka10095` 값이라 최대 20초 늦다 —
                 * 옆 칸 등락률은 1.5초 실시간인데 봉만 늦으면 또 둘이 다른 얘기를 한다.
                 * 실시간이 붙은 줄은 그 값을 종가로 쓰고, **고·저도 거기까지 늘린다** — 안 늘리면
                 * 새 고가를 찍은 종목의 몸통이 봉 밖으로 삐져나온다.
                 */
                const lv = liveOf(r.code);
                const d =
                  r.cd && lv && lv.price > 0
                    ? { ...r.cd, c: lv.price, h: Math.max(r.cd.h, lv.price), l: Math.min(r.cd.l, lv.price) }
                    : r.cd;
                const extras: React.ReactNode[] = [];
                if (hasCandle) {
                  extras.push(
                    <td key="cd" className="dcd-cell">
                      <MiniCandle d={d} />
                    </td>,
                  );
                }
                if (hasSpark) {
                  /* 기준선은 등락률로 되돌린 전일 종가 — 표의 % 와 같은 자리에서 나온 값이다 */
                  const rate = rateOf(r);
                  const px = lv?.price ?? Math.abs(Number(r.cur_prc));
                  const base = rate != null && rate > -100 && px > 0 ? px / (1 + rate / 100) : null;
                  extras.push(
                    <td key="sp" className="dcd-cell">
                      <MiniSpark line={sparks[r.code]} base={base} />
                    </td>,
                  );
                }
                const i = candleAfter === null ? -1 : shownCols.findIndex((c) => c.key === candleAfter);
                if (i < 0) return [...cells, ...extras];
                return [...cells.slice(0, i + 1), ...extras, ...cells.slice(i + 1)];
              };
              const tableOf = (part: typeof drawn, rankOff = 0) => (
              <>
              {/*
                **칸 너비를 내가 정한다.**

                이 표는 열이 열댓 개다. 종목명 칸이 넓게 잡혀 있으면 회전율·시가총액이
                오른쪽으로 밀려 가로로 한참 스크롤해야 한다. 그런데 **어느 칸이 중요한지는
                그날 무엇을 보느냐마다 다르다** — 코드가 정해 줄 값이 아니다.

                머리 칸 오른쪽 가장자리를 끌면 바뀌고, 서버에 저장되어 기기가 달라도 같다.
                조회를 바꾸면 열 구성이 통째로 달라지므로 **조회마다 따로** 기억한다.
              */}
              <table className={`data-table${cw.customized && !flowCompact ? " col-fixed" : ""}${switching ? " scr-switching" : ""}`}>
                <colgroup>
                  {sigOn && <col style={{ width: "2.4rem" }} />}
                  {/* 종목명은 넓게, 순위 칸은 좁게 — 폭을 정한 표에서 안 정한 칸의 기본값 */}
                  <col style={cw.styleOf("stk_nm", 190)} />
                  {shownCols.map((c) => (
                    <Fragment key={`cg_${c.key}`}>
                    <col
                      key={c.key}
                      style={cw.styleOf(
                        c.key,
                        /*
                         * 순위는 좁게, 현재가·등락률은 NXT 두 줄이 들어가게, 나머지 84.
                         * **가격 칸은 다 96** (2026-09-14) — 「정규장 대비 장외」의 정규장 종가(`base`)가 84 에 갇혀
                         * 206,000 이 「06,000」 으로 앞자리가 종목명 칸 밑에 먹혔다(벤티지 폰). 값이 오른쪽 정렬이라
                         * 넘치면 왼쪽으로 새고 붙박이 종목명 칸이 덮는다. 형이 price 인 칸은 현재가와 같은 폭을 준다.
                         */
                        RANK_COLS.has(c.key) ? 48 : c.key === "cur_prc" || c.key === "flu_rt" || c.type === "price" ? 96 : 84,
                      )}
                    />
                    {/* 봉은 **등락률 바로 옆**에 (2026-09-22 벤티지 지시) — 칸 순서를 바꿔도 따라다닌다 */}
                    {hasCandle && c.key === candleAfter && <col style={{ width: 34 }} />}
                    {hasSpark && c.key === candleAfter && <col style={{ width: 50 }} />}
                    </Fragment>
                  ))}
                  {hasCandle && candleAfter === null && <col style={{ width: 34 }} />}
                  {hasSpark && candleAfter === null && <col style={{ width: 50 }} />}
                  {hasTvExtra && <col style={cw.styleOf("tv")} />}
                  {hasTurn && <col style={cw.styleOf("turn")} />}
                  {hasCap && <col style={cw.styleOf("cap")} />}
                  {hasFlow &&
                    FLOW_VIEW.map((v) =>
                      v.kind === "tri" ? (
                        <col key={`c_${v.sub.key}`} style={{ width: "4.6rem" }} />
                      ) : (
                        <col key={v.col.key} style={flowCompact ? {} : cw.styleOf(v.col.key)} />
                      ),
                    )}
                  {hasFlow && <col style={cw.styleOf("twin", 52)} />}
                </colgroup>
                <thead>
                  <tr>
                    {sigOn && (
                      /*
                        머리를 누르면 **색깔로 줄을 세운다.** 초록이 위로 오는 게 기본이라
                        「볼 만한 게 뭔가」가 첫 화면에 모인다.

                        ⚠️ **지금 쪽 안에서만** 세운다. 신호등은 보이는 쪽만 평가하므로
                        전체를 세우려 하면 평가 안 된 줄이 대부분이라 아무 뜻이 없다.
                        그걸 화면에 적어 둔다 — 안 적으면 「초록이 이것뿐인가」로 읽는다.
                      */
                      <th
                        className={`sig-th sortable-th${sigSort ? " active" : ""}`}
                        onClick={() =>
                          setSigSort((v) => (v === null ? "desc" : v === "desc" ? "asc" : null))
                        }
                        title="이 쪽 안에서 색깔순으로 — 초록 먼저 → 빨강 먼저 → 원래대로"
                      >
                        🚦{sigSort === "desc" ? "▾" : sigSort === "asc" ? "▴" : ""}
                      </th>
                    )}
                    <th className="sticky-col">
                      종목명
                      <ColumnGrip cw={cw} k="stk_nm" />
                    </th>
                    {shownCols.map((c) => (
                      <Fragment key={`th_${c.key}`}>
                      <SortableTh
                        columnKey={c.key}
                        label={c.label}
                        /* 끌어서 열 자리 옮기기 — 화살표(칸 순서 모드)와 같은 저장으로 떨어진다 */
                        thProps={colOrder.drag.props(c.key)}
                        /* 순위 칸은 숫자 서너 자리면 충분하다 — 폰에서 자리를 아낀다 */
                        className={`${RANK_COLS.has(c.key) ? "num-narrow" : ""}${colOrder.drag.cls(c.key)}`}
                        accessor={(r: (typeof rows)[number]) => {
                          const v = r[c.key];
                          if (c.type === "text") return String(v ?? "");
                          const n = Number(v);
                          return Number.isFinite(n) ? n : -Infinity;
                        }}
                        sort={sort}
                        extra={
                          <>
                            {/* 열 순서 편집 — 화살표는 정렬 클릭과 섞이면 안 되므로 전파를 막는다 */}
                            {editCols && (
                              <>
                                <span
                                  className="dt-move"
                                  role="button"
                                  title="왼쪽으로"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    colOrder.move(c.key, -1);
                                  }}
                                >
                                  ◀
                                </span>
                                <span
                                  className="dt-move"
                                  role="button"
                                  title="오른쪽으로"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    colOrder.move(c.key, 1);
                                  }}
                                >
                                  ▶
                                </span>
                              </>
                            )}
                            <ColumnGrip cw={cw} k={c.key} />
                          </>
                        }
                      />
                      {/* 봉은 **등락률 바로 옆** (2026-09-22 벤티지 지시) — 칸 순서를 바꿔도 따라다닌다 */}
                      {hasCandle && c.key === candleAfter && candleTh}
                      {hasSpark && c.key === candleAfter && sparkTh}
                      </Fragment>
                    ))}
                    {hasCandle && candleAfter === null && candleTh}
                    {hasSpark && candleAfter === null && sparkTh}
                    {/* 걸러 보는 기준이면 표에도 있어야 한다 */}
                    {hasTvExtra && (
                      <SortableTh
                        columnKey="tv"
                        label="거래대금"
                        accessor={(r: (typeof rows)[number]) => r.tv ?? -Infinity}
                        sort={sort}
                        extra={<ColumnGrip cw={cw} k="tv" />}
                      />
                    )}
                    {hasTurn && (
                      <SortableTh
                        columnKey="turn"
                        label="회전율"
                        accessor={(r: (typeof rows)[number]) => r.turn ?? -Infinity}
                        sort={sort}
                        extra={<ColumnGrip cw={cw} k="turn" />}
                      />
                    )}
                    {hasCap && (
                      <SortableTh
                        columnKey="cap"
                        label="시가총액"
                        accessor={(r: (typeof rows)[number]) => r.cap ?? -Infinity}
                        sort={sort}
                        extra={<ColumnGrip cw={cw} k="cap" />}
                      />
                    )}
                    {/*
                      수급 — N거래일 순매수 합(억). 머리에 기간을 적어 둔다 —
                      「외국인 +120억」만 있으면 하루치인지 한 달치인지 알 길이 없다.
                    */}
                    {hasFlow &&
                      FLOW_VIEW.map((v) =>
                        v.kind === "tri" ? (
                          <SortableTh
                            key={`c_${v.sub.key}`}
                            columnKey={`c_${v.sub.key}`}
                            label={v.sub.label}
                            /* 순매수인 기간 수 — 셋 다 + 인 종목이 위로 */
                            accessor={(r: (typeof rows)[number]) =>
                              signTriple(r, v.sub.key).filter((x) => x.s === "+").length
                            }
                            sort={sort}
                            className="num-narrow"
                            extra={
                              <span
                                className="dt-move"
                                role="button"
                                title="5·10·20일 세 칸으로 펼치기"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleSub(v.sub.key);
                                }}
                              >
                                ▸
                              </span>
                            }
                          />
                        ) : (
                          <SortableTh
                            key={v.col.key}
                            columnKey={v.col.key}
                            label={v.col.label}
                            accessor={(r: (typeof rows)[number]) => flowOf(r, v.col.sub, v.col.span).v ?? -Infinity}
                            sort={sort}
                            extra={
                              flowCompact ? (
                                /* 펼친 주체의 마지막 칸에 「접기」 */
                                v.col.span === flowSpans[flowSpans.length - 1] ? (
                                  <span
                                    className="dt-move"
                                    role="button"
                                    title="부호 셋으로 접기"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleSub(v.col.sub);
                                    }}
                                  >
                                    ◂
                                  </span>
                                ) : undefined
                              ) : (
                                <ColumnGrip cw={cw} k={v.col.key} />
                              )
                            }
                          />
                        ),
                      )}
                    {/* 쌍끌이 — 여섯 칸을 눈으로 훑지 않아도 되게 끝에 한 칸 */}
                    {hasFlow && (
                      <SortableTh
                        columnKey="twin"
                        label="🧲"
                        thProps={{ title: "🧲 외국인 5·10·20일 세 칸 전부 순매수 · 🧲🧲 거기에 주포까지(쌍끌이). 눌러서 위로 모읍니다" }}
                        accessor={(r: (typeof rows)[number]) => (isTwin(r) ? 2 : isFgn3(r) ? 1 : 0)}
                        sort={sort}
                        className="num-narrow"
                        extra={<ColumnGrip cw={cw} k="twin" />}
                      />
                    )}
                  </tr>
                </thead>
                <tbody>
                  {/*
                    **줄 아무 데나 눌러도 상세가 열린다.**

                    이름 글자만 눌러야 열리게 두었더니, 거래대금이나 등락률을 보다가
                    누르면 아무 일도 안 났다 — 거래상위·연속매매·동일순매매는 이미
                    줄 전체가 눌린다. **같은 표인데 화면마다 다르면 그때마다 다시 배운다.**

                    신호등 칸은 자기 동작(색 정렬·상세)이 따로 있으므로 `stopPropagation`
                    으로 막는다. 여기서 안 막으면 신호등을 눌렀는데 상세가 열린다.
                  */}
                  {part.map((r, i) => (
                    <Fragment key={`${r.code}-${i}`}>
                    {bandRows(sbBandAt.get(i))}
                    <tr
                      /*
                       * **보이는 줄을 실시간에 붙인다** (2026-10-21 — 벤티지: "내 화면에
                       * 보이는 애들, 걔네를 실시간으로 붙이는 거야"). 스크롤이 멈추면
                       * 그 자리의 종목만 서버에 알린다 — `useViewingCodes` 주석 참고.
                       */
                      ref={viewRef(r.code)}
                      data-code={r.code}
                      className={onSelectStock ? "clickable-row" : ""}
                      onClick={() => onSelectStock?.(r.code, r.name)}
                    >
                      {sigOn && (
                        <td className="sig-td" onClick={(e) => e.stopPropagation()}>
                          <SignalCell
                            code={r.code}
                            name={r.name}
                            signal={signals[r.code]}
                            onSelectStock={onSelectStock}
                          />
                        </td>
                      )}
                      {/* 이름이 길면 잘린다(CSS) — 전체는 마우스를 올려서 본다 */}
                      <td className="sticky-col" title={r.name}>
                        {/* 순위 — 칸 대신 이름 앞 접두. 전일 순위는 그 옆 잔글씨 */}
                        {inlineRank &&
                          (() => {
                            const rec = r as Record<string, unknown>;
                            const now = Number(rec.now_rank ?? rec.rank);
                            const rankNo = Number.isFinite(now) && now > 0 ? now : pageBase + rankOff + i + 1;
                            const chg = Number(rec.rank_chg);
                            const prevN =
                              rec.pred_rank != null || rec.prev_rank != null
                                ? Number(rec.pred_rank ?? rec.prev_rank)
                                : Number.isFinite(chg) && Number.isFinite(now)
                                  ? now + chg
                                  : NaN;
                            return (
                              <span
                                className="scr-rank-pre num"
                                title={Number.isFinite(prevN) && prevN > 0 ? `전일 ${prevN}위` : undefined}
                              >
                                {rankNo}
                                {Number.isFinite(prevN) && prevN > 0 && <i>전{prevN}</i>}
                              </span>
                            );
                          })()}
                        {/* 줄 전체가 눌리므로 여기선 글자만 — 버튼 모양은 남겨 둔다(눌리는 자리라는 표) */}
                        {/*
                          실시간 표시는 **이름 앞에** (2026-12-09 — 벤티지: "실시간 표시 종목명 앞에 조그맣게
                          넣어줘 바로 알 수 있게"). 현재가 칸 끝에 있으면 폰에선 눈이 거기까지 안 간다.
                        */}
                        {liveOf(r.code) ? (
                          <span className="uw-live-dot scr-nm-dot" title="키움 실시간 — 틱이 들어오는 중 (1.5초)" />
                        ) : (
                          subbed.has(r.code) && (
                            <span
                              className="uw-live-dot idle scr-nm-dot"
                              title="소켓에 붙어 있습니다 — 아직 체결이 없어 값이 안 바뀝니다(거래가 없는 것이지 고장이 아닙니다)"
                            />
                          )
                        )}
                        <span className="link-btn">{r.name}</span>
                        {/* 슈퍼신호등 표식 — 어느 화면에서든 같은 종목에 같은 표시 */}
                        <SuperMark code={r.code} />
                        {/*
                          🧲 **이름 옆에도** (2026-09-11 — 벤티지 "쌍끌이 마크가 밖에서도 보여야지?").
                          끝 칸은 가로로 밀려 안 보인다 — 표식은 이름 옆에 있어야 표식이다.
                          🧲 외국인 세 칸 · 🧲🧲 거기에 주포까지(쌍끌이).
                        */}
                        {/* VI — 걸려 있는 동안만. 왜 체결이 안 되는지를 표가 말해야 한다 (2026-09-14) */}
                        {viNow.get(r.code) && <ViMark vi={viNow.get(r.code)!} compact />}
                        {/* 풀렸어도 오늘 걸렸으면 흐린 표 — 표를 볼 때 마침 걸려 있는 일은 드물다 (2026-09-17) */}
                        {!viNow.get(r.code) && viToday.get(r.code) && <ViTodayMark v={viToday.get(r.code)!} />}
                        {isFgn3(r) && (
                          <i
                            className={`scr-fgn3${isTwin(r) ? " twin" : ""}`}
                            title={
                              isTwin(r)
                                ? "쌍끌이 — 외국인·주포가 5·10·20일 여섯 칸 전부 순매수"
                                : "외국인이 5·10·20일 세 칸 전부 순매수 — 실측에서 신호등 초록과 겹칠 때 20일 +3.2%p·승률 59%"
                            }
                          >
                            {isTwin(r) ? "🧲🧲" : "🧲"}
                          </i>
                        )}
                        {/* 시장이 「전체」면 어느 시장인지가 정보다 */}
                        {market === "000" && r.mkt && <i className="scr-mkt">{r.mkt}</i>}
                        {/*
                          조회순위 — **새로 진입**. 직전 응답에 없던 종목이다. 순위 변동(±N)은
                          이미 있던 종목의 얘기라, 눈이 새로 몰린 곳은 이것으로 본다.
                        */}
                        {r.enteredAt && (
                          <i
                            className="scr-new"
                            title={`${Math.max(0, Math.round((Date.now() - new Date(r.enteredAt).getTime()) / 60_000))}분 전 목록에 들어옴`}
                          >
                            NEW
                          </i>
                        )}
                        {/* 뉴스·텔레그램 24시간 수 — 누르면 팝업에서 읽는다 */}
                        {buzz.badge(r.code, r.name)}
                      </td>
                      {spliceCandle(
                        shownCols.map((c) => {
                          const v = cell(r[c.key], c.type);
                          /*
                           * 거래대금은 **어디서 돌았는지**까지 보여준다.
                           *
                           * 하루 거래는 NXT 프리(08~09시) + KRX 정규 + NXT 애프터 셋이다.
                           * 합계만 적으면 「이 종목이 NXT 에서 돈 게 절반」 같은 걸 놓친다 —
                           * 삼성전자는 오늘 137,023억 중 52,462억(38%)이 NXT 였다.
                           *
                           * ⚠️ 서브 줄은 **NXT 몫이 있을 때만** (2026-08-25). NXT 에서 안 돈
                           * 종목까지 「KRX 27,238」을 달아 주니 통합인데 KRX 만 줄줄이
                           * 보였다 — 합계가 곧 KRX 인 종목은 굵은 값 하나면 끝난 얘기다.
                           */
                          /*
                           * (2026-09-11 숫자 점검) 예전엔 `tvKrx` 가 있을 때만 이 가지를 탔다 — 09시 전이나
                           * 거래소를 KRX·NXT 로 고르면 `tvKrx` 가 없어 **키움 원값(백만원)** 이 그대로 찍혔다.
                           * 같은 칸이 아침엔 12,818,335, 장중엔 12.8조 였다. 이제 `tv`(억)만 있으면 늘 억·조로 적는다.
                           */
                          if (c.key === "trde_prica" && r.tv !== null) {
                            const nxt = r.tvKrx !== null ? r.tv - r.tvKrx : 0;
                            /*
                             * 통합만 (2026-08-26 — 「서브줄까지 적으니 표가 굵어진다」).
                             * KRX/NXT 분해는 툴팁으로 내리고, 자세한 건 종목 상세 몫이다.
                             */
                            return (
                              <td
                                key={c.key}
                                className="num"
                                title={
                                  nxt > 0 && r.tvKrx !== null
                                    ? `KRX ${fmtNum(r.tvKrx)}억 · NXT ${fmtNum(nxt)}억`
                                    : undefined
                                }
                              >
                                {/* 1조 넘으면 「10.9조」 — 「108,531억」은 자리만 먹는다 (벤티지 2026-09-09) */}
                                <b>{eok(r.tv)}</b>
                              </td>
                            );
                          }
                          /*
                           * 현재가·등락률 — **실시간이 있으면 그 값이 먼저다**(●이 그 표시).
                           * 없으면 REST 값(통합은 KRX 기준으로 맞춘 것). 저녁의 NXT
                           * 애프터 값은 작은 줄로 — 해외 관심종목의 시간외 괄호와 같은 문법.
                           */
                          if (c.key === "cur_prc") {
                            const lv = liveOf(r.code);
                            return (
                              <td key={c.key} className="num">
                                {/* 실시간 점은 이름 앞으로 옮겼다 (2026-12-09) */}
                                {/* price stands out over cap/volume, colored by day change (2026-12-06) */}
                                <b className={`scr-px${(() => { const rt = rateOf(r); return rt == null || rt === 0 ? "" : rt > 0 ? " up" : " down"; })()}`}>
                                  {lv ? fmtNum(lv.price) : v.text}
                                </b>
                                {showNxtSub && r.nxtPrice != null && !lv && !r.etf && (
                                  <i className="scr-split" title={subTitle}>
                                    {subLabel} {fmtNum(r.nxtPrice)}
                                  </i>
                                )}
                              </td>
                            );
                          }
                          if (c.key === "flu_rt") {
                            const lv = liveOf(r.code);
                            const rate = rateOf(r); /* 요약과 **같은 자리**에서 꺼낸다 */
                            const rc = rate === null ? "" : rate > 0 ? "positive" : rate < 0 ? "negative" : "";
                            /*
                             * **등락률 밑에 대비(원)** (2026-10-15 — 벤티지: "키움처럼 밑에
                             * 등락률 밑에 얼마 빠진 건지 금액 좀 조그만 글씨로").
                             *
                             * % 만 보면 **싼 주식과 비싼 주식이 같은 크기로 보인다** — −5% 가
                             * 900원인지 21,500원인지는 들고 있는 사람에게 전혀 다른 일이다.
                             * 조회 응답에 대비 칸이 없어 현재가와 등락률에서 되돌려 낸다
                             * (`diffFromRate` — 호가 단위로 반올림해야 키움과 맞는다).
                             * 실시간이 덮은 줄은 그 값으로 — 위 % 와 같은 자리에서 꺼낸다.
                             */
                            const diff = diffFromRate(lv?.price ?? Number(r.cur_prc), rate, { etf: !!r.etf });
                            return (
                              <td key={c.key} className={`num scr-rate ${rc}`}>
                                {rate === null ? "-" : `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`}
                                {diff !== null && diff !== 0 && (
                                  <i className={`scr-diff ${rc}`} title="전일 대비 (현재가와 등락률로 낸 값 — 호가 단위에 맞춤)">
                                    {diff > 0 ? "▲" : "▼"}
                                    {fmtNum(Math.abs(diff))}
                                  </i>
                                )}
                                {/*
                                  **애프터 줄은 「애프터에서 움직인 폭」이다** (2026-10-15 밤 —
                                  벤티지: "장외는 시간외에서 등락률을 표시하는 게 맞을 듯").

                                  여태 `nxtRate` 를 그대로 적었는데 그건 **전일 대비**라,
                                  애프터에 한 틱도 안 움직인 종목이 위 등락률과 **똑같은 숫자**를
                                  한 번 더 보여 줬다(SK하이닉스 −12.76% / 장외 −12.76%).
                                  같은 수를 두 번 적는 칸은 자리만 먹는다.

                                  알고 싶은 것은 **정규장이 끝난 뒤에 무슨 일이 있었나**다.
                                  그건 「애프터 최종가 ÷ 정규장 종가」로 바로 나온다 — 서버에
                                  둘 다 와 있으므로 조회도 안 는다. 안 움직였으면 0.00% 가
                                  뜨는데, 그것도 **정보**다(「애프터에 아무 일 없었다」).
                                */}
                                {/* 애프터 줄은 하나만 (2026-12-07 — 벤티지: "애프터까지 세 줄이 되냐? … 정규장 마감하고 애프터 등락률만").
                                    「시간외」(AfterPct)와 이 줄이 같은 것을 두 값으로 적고 있었다. 실시간 가격이 있으면 그 값으로 낸다. ETF 는 애프터가 없다 */}
                                {showNxtSub && !r.etf && (r.nxtPrice != null || lv?.price != null || Number(r.regClose) > 0) && (() => {
                                  /*
                                   * ⚠️ **분모는 `cur_prc` 가 아니라 정규장 종가다** (2026-10-16 고침).
                                   *
                                   * 10/15 에 「정규장 종가 대비」로 바꾸면서 분모를 `cur_prc` 로 썼는데,
                                   * 그건 **「KRX 의 지금 값」**이고 16:00 뒤에는 그것도 애프터 체결가다.
                                   * 그래서 애프터에 실제로 움직인 종목도 늘 **0.00%** 로 찍혔다 —
                                   * SK스퀘어가 시세분석 0.00% · 종목상세 −0.51% 로 갈린 것이 그것이다.
                                   * 이제 서버가 15:40 에 찍은 **정규장 종가**(`regClose`)를 같이 준다.
                                   */
                                  const reg = Math.abs(Number(r.regClose));
                                  /*
                                   * 시가총액·최근조회·관심종목·수급 순위처럼 **우리가 세운 표**는 KRX 짝 조회가 없어 `nxtPrice` 가
                                   * 안 온다 — 그 표의 `cur_prc` 가 이미 통합 최신가다(서버 afterPct.ts 가 regClose 를 붙인 근거).
                                   * 12/07 「시간외」 줄을 걷으면서 그 표들만 애프터가 사라졌다 (벤티지: "시가총액이나 이런 메뉴에서는 왜").
                                   */
                                  const after = Math.abs(Number(lv?.price ?? r.nxtPrice ?? r.cur_prc));
                                  /* 기준이 없으면 예전처럼 전일 대비로 — 지어내지 않는다 (실시간뿐이면 안 적는다) */
                                  const pct = reg > 0 && after > 0 ? ((after - reg) / reg) * 100 : r.nxtRate != null && lv?.price == null ? Number(r.nxtRate) : null;
                                  if (pct === null || !Number.isFinite(pct)) return null;
                                  const basis = reg > 0 && after > 0 ? "정규장 종가 대비" : "전일 대비";
                                  return (
                                    <i
                                      className={`scr-split ${pct > 0 ? "positive" : pct < 0 ? "negative" : ""}`}
                                      title={`${subLabel} ${basis} — ${subTitle}`}
                                    >
                                      {subLabel} {pct > 0 ? "+" : ""}
                                      {pct.toFixed(2)}%
                                    </i>
                                  );
                                })()}
                              </td>
                            );
                          }
                          /* 거래량·잔량 같은 수량은 만·억으로 줄인다 — 정확한 수는 툴팁 */
                          const qtyLike = c.type === "num" && /qty|_req$/.test(c.key);
                          const qn = qtyLike ? Number(r[c.key]) : NaN;
                          return (
                            <td
                              key={c.key}
                              className={`num ${v.cls}${RANK_COLS.has(c.key) ? " num-narrow" : ""}`}
                              title={qtyLike && Number.isFinite(qn) ? fmtNum(qn) : undefined}
                            >
                              {qtyLike && Number.isFinite(qn) ? shortQty(qn) : v.text}
                            </td>
                          );
                        }),
                        r,
                      )}
                      {hasTvExtra && (
                        <td className="num" title={r.tvEst ? "어림값 — 거래량 × 현재가" : undefined}>
                          {r.tv === null ? "-" : `${r.tvEst ? "≈" : ""}${eok(r.tv)}`}
                        </td>
                      )}
                      {hasTurn && (
                        <td className={`num ${r.turn !== null && r.turn >= 5 ? "positive" : "pt-n"}`}>
                          {r.turn === null ? "-" : `${r.turn.toFixed(r.turn >= 10 ? 0 : 1)}%`}
                        </td>
                      )}
                      {hasCap && <td className="num pt-n">{eok(r.cap)}</td>}
                      {hasFlow &&
                        FLOW_VIEW.map((v) => {
                          if (v.kind === "tri") {
                            const tri = signTriple(r, v.sub.key);
                            return (
                              <td
                                key={`c_${v.sub.key}`}
                                className="num num-narrow scr-tri"
                                title={`${tri.map((x) => `${spanLabel(x.span)} ${eokSigned(x.v)}`).join(" · ")} — 눌러서 펼치기`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleSub(v.sub.key);
                                }}
                              >
                                {tri.map((x) => (
                                  <b key={x.span} className={x.s === "+" ? "positive" : x.s === "−" ? "negative" : "pt-n"}>
                                    {x.s}
                                  </b>
                                ))}
                              </td>
                            );
                          }
                          const f = v.col;
                          const { v: val, days } = flowOf(r, f.sub, f.span);
                          return (
                            <td
                              key={f.key}
                              className={`num ${val == null ? "pt-n" : val > 0 ? "positive" : val < 0 ? "negative" : ""}`}
                              /* 원장이 얕으면 그만큼만 더한 것 — 「20일」이라 적고 12일을 재면 거짓말이다 */
                              title={
                                val == null
                                  ? "원장에 없는 종목입니다"
                                  : days < f.span
                                    ? `원장이 ${days}일치라 ${days}일 합입니다`
                                    : `${f.label} 순매수 합 (억원)${flowCompact ? " — 눌러서 접기" : ""}`
                              }
                              onClick={
                                flowCompact
                                  ? (e) => {
                                      e.stopPropagation();
                                      toggleSub(f.sub);
                                    }
                                  : undefined
                              }
                            >
                              {eokSigned(val)}
                              {val != null && days < f.span && <i className="scr-split">{days}일</i>}
                            </td>
                          );
                        })}
                      {hasFlow && (
                        <td
                          className="num num-narrow scr-twin"
                          title={
                            isTwin(r)
                              ? "쌍끌이 — 외국인·주포가 5·10·20일 여섯 칸 전부 순매수"
                              : isFgn3(r)
                                ? "외국인이 5·10·20일 세 칸 전부 순매수"
                                : undefined
                          }
                        >
                          {/* 🔥 는 쏠림 경보가 이미 쓰는 글자다 — 표식을 🧲 로 통일했다 (2026-09-11) */}
                          {isTwin(r) ? "🧲🧲" : isFgn3(r) ? "🧲" : ""}
                        </td>
                      )}
                    </tr>
                    </Fragment>
                  ))}
                  {bandRows(sbBandAt.get(part.length))}
                </tbody>
              </table>
              </>
              );
              /*
               * 두 단은 **단마다 제 상자에서 굴린다** (2026-12-21 — 벤티지: "두단 넣은거 … 지금은 또 안된다고 하네. 좋은 방법
               * 좀 생각해봐"). 예전엔 바깥 상자 하나가 두 단을 같이 굴리고 각 단은 clip 이라, 반 폭을 넘는 칸이 **잘려
               * 사라졌다**(시가총액도 「주포」가 잘려 있었다). 이제 각 단이 틀고정 상자라 머리줄·종목명은 붙은 채로
               * 넘치는 칸은 그 단 안에서 옆으로 민다. 왼단·오른단은 다른 종목이라 따로 굴러도 어긋날 게 없다.
               */
              return (
                <div className={splitTwo ? "scr-two" : undefined}>
                  {parts.map((p, k) => (
                    <div className={`data-table-wrap${freeze ? " scr-freeze" : ""}`} key={k} ref={k === 0 ? wrapRef : undefined}>
                      {tableOf(p, k === 0 ? 0 : parts[0].length)}
                    </div>
                  ))}
                </div>
              );
            })()}

            {/*
              쪽 넘기기. **한 쪽에 몇 개**는 받는 건수와 다른 질문이라 따로 둔다 —
              300건을 받아 놓고 50개씩 보는 게 실제로 쓰는 방식이다.
              한 쪽에 다 들어가면 줄 자체를 안 그린다.
            */}
            {sort.sorted.length > 0 && (
              <div className="filter-row scr-pager">
                <span className="scr-page-k">한 쪽에</span>
                {PAGE_SIZES.map((n) => (
                  <button
                    key={n}
                    className={`filter-btn ${pageSize === n ? "active" : ""}`}
                    onClick={() => {
                      setPageSize(n);
                      try {
                        localStorage.setItem("vntg.screener.pageSize", String(n));
                      } catch {
                        /* 저장 못 해도 이번 세션에는 바뀐다 */
                      }
                    }}
                  >
                    {n}
                  </button>
                ))}
                {pageCount > 1 && !etfBlocks && !sbBlocks && (
                  <>
                    <span className="news-scope-sep" />
                    <button
                      className="filter-btn"
                      onClick={() => setPage(pageAt - 1)}
                      disabled={pageAt === 0}
                    >
                      ‹ 앞
                    </button>
                    <span className="breadth-count">
                      {pageAt + 1} / {pageCount}쪽
                      <b className="pt-n">
                        {" "}
                        ({pageAt * pageSize + 1}~{Math.min((pageAt + 1) * pageSize, sort.sorted.length)}위)
                      </b>
                    </span>
                    <button
                      className="filter-btn"
                      onClick={() => setPage(pageAt + 1)}
                      disabled={pageAt >= pageCount - 1}
                    >
                      뒤 ›
                    </button>
                  </>
                )}
              </div>
            )}

            {all.length === 0 && (
              <div className="empty">
                조회 결과가 없습니다. 장 시간에만 값이 들어오는 항목일 수 있습니다.
              </div>
            )}
            {all.length > 0 && rows.length === 0 && (
              <div className="empty">
                필터에 걸리는 종목이 없습니다 — <b>{all.length}건</b>이 전부 걸러졌습니다.
                조건을 풀어 보세요.
              </div>
            )}
            {noFilter && on && (
              <div className="table-note">
                거르기 조건은 이 탭에서 쉽니다 —{" "}
                {rankKey === "watch"
                  ? "내가 담은 것을 전부 보여 줍니다."
                  : rankKey === "etf"
                    ? "ETF 는 「보통주만」 하나로 통째로 사라집니다."
                    : "최근조회는 연 종목을 전부 보여 줍니다."}
              </div>
            )}
            {data.spec.note && <div className="table-note">{data.spec.note}</div>}
          </>
        )}
          </div>
        </div>
      )}
      {buzz.sheet(onSelectStock)}
      {usChart && createPortal(<YahooChartSheet target={usChart} onClose={() => setUsChart(null)} />, document.body)}
    </div>
  );
}

/**
 * **가로 봉** (2026-12-15) — 「간단히」 보기의 한 줄 안에 눕힌 당일 봉.
 * 가운데 세로 점선 = 전일 종가(0%), 왼쪽이 내림·오른쪽이 오름. `scale` 은 좌우 끝의 등락률(%).
 * 꼬리 = 저가~고가, 몸통 = 시가~현재가. 색은 시가 대비(세로 `MiniCandle` 과 같은 관례).
 */
function HCandle({ d, scale }: { d: { o: number; h: number; l: number; c: number; pc: number } | null | undefined; scale: number }) {
  const W = 64;
  const H = 14;
  if (!d || !(d.pc > 0) || !(d.h > 0) || !(d.l > 0) || d.h < d.l) return <span className="dcd-none">-</span>;
  const x = (v: number) => {
    const p = ((v - d.pc) / d.pc) * 100;
    return Math.max(0.5, Math.min(W - 0.5, W / 2 + (p / scale) * (W / 2 - 1)));
  };
  const up = d.c !== d.o ? d.c > d.o : d.c >= d.pc;
  const b0 = Math.min(x(d.o), x(d.c));
  const b1 = Math.max(x(d.o), x(d.c));
  return (
    <svg className={`hcandle ${up ? "dcd-up" : "dcd-down"}`} width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <line x1={W / 2} x2={W / 2} y1={0} y2={H} className="hc-zero" />
      <line x1={x(d.l)} x2={x(d.h)} y1={H / 2} y2={H / 2} className="hc-wick" />
      <rect x={b0} y={3} width={Math.max(1.5, b1 - b0)} height={H - 6} className="hc-body" />
    </svg>
  );
}
