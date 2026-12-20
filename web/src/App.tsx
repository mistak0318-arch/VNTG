import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { abortStock, api } from "./api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { RunningJobsBar } from "./components/RunningJobsBar";
import { QuickStockSearch } from "./components/QuickStockSearch";
import { NotifyBell } from "./components/NotifyBell";
/* 서버 메모리 칩 — 굼뜰 때 손으로 비운다 (2026-10-08) */
import { MemoryChip } from "./components/MemoryChip";
import { MobileClock } from "./components/MobileClock";
import { SysAssist } from "./components/SysAssist";
import { useBuildWatch } from "./useBuildWatch";
import { TabScroller } from "./components/TabScroller";
import { CustomThemePage } from "./pages/CustomThemePage";
import { ScreenerPage } from "./pages/ScreenerPage";
import { ScreenPage } from "./pages/ScreenPage";
import { PaperTradePage } from "./pages/PaperTradePage";
import { JournalPage } from "./pages/JournalPage";
import { CisPage } from "./pages/CisPage";
import { MemoPage } from "./pages/MemoPage";
/* 하루 루틴 (2026-11-30) — 매일 하던 것을 다시 매일 하게 하는 체크 달력 */
import { RoutinePage } from "./pages/RoutinePage";
/* 추적기 (2026-11-30) — 바구니별 성적을 나란히 */
import { TrackerPage } from "./pages/TrackerPage";
import { MiniPage } from "./pages/MiniPage";
import { BuzzSourcePage } from "./pages/BuzzSourcePage";
import { HeaderTicker } from "./components/HeaderTicker";
import { NaverBriefingBell } from "./components/NaverBriefingBell";
import { LiveDot } from "./components/LiveDot";
import { createHotkeyMatcher } from "./hotkey";
import { onMiniConfigChange, readMiniConfig } from "./miniConfig";
import { TabActiveContext } from "./tabActive";
import { TabTitleContext } from "./tabTitle";
import { SuperDashboardPage } from "./pages/SuperDashboardPage";
import { ListTrackPage } from "./pages/ListTrackPage";
/* 대세 테마 분석 — 기간별 흐름 (2026-10-08) */
import { ThemeTrendPage } from "./pages/ThemeTrendPage";
import { UsWatchPage } from "./pages/UsWatchPage";
import { UsScreenerPage } from "./pages/UsScreenerPage";
import { UsStockPage } from "./pages/UsStockPage";
import { UsSectorMapPage } from "./pages/UsSectorMapPage";
import { UsEventsPage } from "./pages/UsEventsPage";
import { UsEtfFlowPage } from "./pages/UsEtfFlowPage";
import { UsBuzzPage } from "./pages/UsBuzzPage";
import { FlowPage } from "./pages/FlowPage";
import { EtfSentimentPage } from "./pages/EtfSentimentPage";
import { EtfRankPage } from "./pages/EtfRankPage";
import { UsEtfHoldingsPage } from "./pages/UsEtfHoldingsPage";
import { ResearchPage } from "./pages/ResearchPage";
import { AskPage } from "./pages/AskPage";
import { MarketFlowPage } from "./pages/MarketFlowPage";
import { AccountInfoPage } from "./pages/AccountInfoPage";
import { AlgoPicksPage } from "./pages/AlgoPicksPage";
import { CalendarPage } from "./pages/CalendarPage";
import { ContinuousTradePage } from "./pages/ContinuousTradePage";
import { EtfPage } from "./pages/EtfPage";
import { DailyReportPage } from "./pages/DailyReportPage";
import { KiwoomWatchlistPage } from "./pages/KiwoomWatchlistPage";
import { ManualAccountPage } from "./pages/ManualAccountPage";
import { OrderPage } from "./pages/OrderPage";
import { MapPage } from "./pages/MapPage";
import { ThemeDbPage } from "./pages/ThemeDbPage";
import { MyPage } from "./pages/MyPage";
import { NewsPage } from "./pages/NewsPage";
import { TopicPage } from "./pages/TopicPage";
import { MarketBoardPage } from "./pages/MarketBoardPage";
import { JRadarPage } from "./pages/JRadarPage";
import { LeadersPage } from "./pages/LeadersPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ProgramTradePage } from "./pages/ProgramTradePage";
import { SettingsPage } from "./pages/SettingsPage";
import { SameNetTradeRankingPage } from "./pages/SameNetTradeRankingPage";
import { StockAnalysisPage } from "./pages/StockAnalysisPage";
import { StockDetail } from "./components/StockDetail";
import { CondSearchPage } from "./pages/CondSearchPage";
import { CloseBetPickPage } from "./pages/CloseBetPickPage";
import { StockDiscoveryPage } from "./pages/StockDiscoveryPage";
import { VolumeRankingPage } from "./pages/VolumeRankingPage";
import { BriefingPage } from "./pages/BriefingPage";
import { MorningPage } from "./pages/MorningPage";
import { useDragOrder } from "./useDragOrder";
import { useHashRoute } from "./useHashRoute";
import { SimAnalysisWindow } from "./components/SimAnalysisView";
import { useEdgeSwipe } from "./useEdgeSwipe";
import { applyOrder, parseSection, useMenuPrefs } from "./useMenuOrder";
import { useScreenLock } from "./useScreenLock";
import { ScreenLock } from "./components/ScreenLock";
import { ExcelChrome } from "./components/ExcelChrome";
import { useAppearance } from "./useAppearance";
import { useWideStock } from "./useWideStock";
import { BoardPage } from "./pages/BoardPage";
import { CornerToggle } from "./components/CornerToggle";
import { ScrollTopButton } from "./components/ScrollTopButton";
import { AuthExpiredBar } from "./components/AuthExpiredBar";
import { useStockFocus } from "./useStockFocus";
import { pushRecent } from "./useRecentStocks";
import { NotifyToasts } from "./components/NotifyToasts";
import { armAudio } from "./notifySound";
import { TelegramPage } from "./pages/TelegramPage";
import { ScopePage } from "./pages/ScopePage";
import { GuidePage } from "./pages/GuidePage";

type Tab =
  | "cis"
  | "morning"
  | "briefing"
  | "overview"
  | "marketBoard"
  | "leaders"
  | "report"
  | "map"
  | "themeTrend"
  | "themedb"
  | "program"
  | "news"
  | "topic"
  | "discovery"
  | "watchAi"
  | "scope"
  | "watchKiwoom"
  | "calendar"
  | "marketFlow"
  | "customTheme"
  | "signalScreen"
  | "condSearch"
  | "closeBetPick"
  | "jradar"
  | "signboard"
  | "superSignal"
  | "listTrack"
  | "journal"
  | "routine"
  | "tracker"
  | "memo"
  | "usWatch"
  | "ask"
  | "telegram"
  | "stockAnalysis"
  | "screener"
  | "usScreener"
  | "usStock"
  | "usSectorMap"
  | "usEvents"
  | "usEtfFlow"
  | "usBuzz"
  | "etfFlow"
  | "etfSentiment"
  | "etfRank"
  | "usEtfHoldings"
  | "research"
  | "volume"
  | "sameNet"
  | "continuous"
  | "etf"
  | "algo"
  | "account"
  | "manualAccount"
  | "paper"
  | "order"
  | "settings"
  | "board"
  | "guide"
  | "mini"
  | "boardWin";

/**
 * 사이드바 메뉴 구조. 그룹 아래에 항목을 추가하는 식으로 기능을 늘려간다.
 *
 * 메뉴가 스무 개 가까이 되면서 글자만으로는 원하는 걸 못 찾는다.
 * 그래서 그룹마다 색을 주고 항목마다 아이콘을 붙였다 — 글자를 읽기 전에
 * **모양과 색으로 먼저 덩어리를 찾고** 그 안에서 고르게 하려는 것이다.
 */
/**
 * **처음 열 때 어느 화면인가** (2026-11-16 — 벤티지: "시작화면이 왜 맨날 마켓 브리핑이야.
 * 시황 대시보드로 할 수 있게 해줘. 아니면 옵션에서 설정할 수 있게").
 *
 * 여태 `"briefing"` 이 코드에 박혀 있었다. 설정에서 고르게 하고, 안 고르면 예전 그대로다.
 *
 * ⚠️ `localStorage` 를 **동기로** 읽는다 — 서버 설정은 뜰 때 여기로 복사되므로
 * (`prefs.ts` 머리말) 두 번째 방문부터는 기기를 옮겨도 고른 값이 따라온다. 처음 켠
 * 기기에서는 사본이 아직 없어 기본값으로 뜬다. 그 한 번을 위해 화면을 늦추지 않는다.
 */
export const HOME_TAB_KEY = "vntg.home.tab";

export function homeTab(): string {
  try {
    const v = localStorage.getItem(HOME_TAB_KEY);
    return v && v.trim() ? v : "briefing";
  } catch {
    /* 사생활 보호 모드 등에서 막히면 예전 기본값 */
    return "briefing";
  }
}

export const MENU: {
  group: string;
  /** 그룹 구분용 강조색. 라벨 앞 막대와 활성 항목에 쓴다 */
  accent: string;
  items: { key: Tab; label: string; icon: string }[];
}[] = [
  {
    group: "시황",
    accent: "#4c8dff",
    items: [
      /*
        브리핑이 맨 앞이자 홈이다 — 요약(브리핑) → 상세(대시보드)의 순서.
        대시보드는 카드 13장을 파고드는 자리라 「열자마자 3초」용이 아니다.
      */
      /* 장전 브리핑룸 (2026-08-27) — 아침 루틴(일정·조간·미국 마감·슈퍼 변동·주요 채널)을 한 화면에 */
      { key: "morning", label: "장전 브리핑룸", icon: "🌅" },
      /*
       * 마켓 브리핑 + 시장 흐름 분석 = 한 메뉴 (2026-08-28 — 「시황분석 메뉴가 너무 많아」).
       * 브리핑이 첫 탭(홈), 맥박·로테이션·주도주·자금 흐름이 그 뒤 탭이다.
       * key 는 "briefing" 을 남겼다 — 홈 라우트·탭 복원·즐겨찾기가 이 키를 기억한다.
       */
      /* 전광판 (2026-09-07 밤) — 시황·브리핑을 합치려다 벤티지가 "합치니 더 이상해진다"로 되돌림. 셋 다 각자 메뉴 */
      { key: "marketBoard", label: "전광판", icon: "🟢" },
      /* 「돈의 흐름」 (2026-09-17) — 첫 탭 「지금」이 얼굴. 키(briefing)는 그대로라 저장된 배치·링크 안 깨짐 */
      { key: "briefing", label: "돈의 흐름", icon: "🌊" },
      { key: "overview", label: "시황 대시보드", icon: "📊" },
      /* 주도주 (2026-09-08) — 마켓브리핑 안 탭이었던 주도주 탐색을 단독 메뉴로. 판의 흐름·조용한 후보·성적까지 */
      { key: "leaders", label: "주도주", icon: "🏁" },
      { key: "report", label: "데일리 리포트", icon: "📰" },
      /*
       * **메뉴에서 뺐다** (2026-11-24 — 벤티지: "테마/업종 MAP 메뉴는 시황대시보드에
       * 합쳐졌으니 메뉴에서는 지우자고"). 시황 대시보드 ▸ MAP 탭이 **같은 페이지**를 띄운다.
       *
       * ⚠️ **라우트(`map`)는 남겨 둔다.** 저장된 탭·즐겨찾기·창 연동이 이 키를 기억하고
       * 있어서, 키를 없애면 그걸 들고 있던 사람의 화면이 빈다. 목록에서만 감추는 것이라
       * 되돌리려면 이 줄의 주석만 풀면 된다:
       *   { key: "map", label: "테마/업종 MAP", icon: "🗺️" },
       */
      /*
        대세 테마 분석 (2026-10-08) — MAP 바로 아래. MAP 이 **오늘의 지도**라면 이쪽은 **흐름**이다
        (벤티지: "이건 별도 메뉴로 가야 돼. 왜냐면 흐름을 보는 거기 때문에 기존의 맵이랑은 달라").
        붙여 두면 지도에서 눈에 띈 테마를 바로 기간으로 확인하게 된다.
      */
      { key: "themeTrend", label: "대세 테마 분석", icon: "🌊" },
      /* 테마 DB (2026-08-28) — 네이버 분류를 우리 눈금(등락률·상승비율·연속성)으로 다시 그린다 */
      { key: "themedb", label: "테마 DB", icon: "🧭" },
      { key: "program", label: "프로그램 매매", icon: "🤖" },
      /*
       * **「지금의 화제」로 합쳤다** (2026-11-26 — 벤티지: "뉴스랑 텔레그램 동향이랑 합쳐가지고
       * 재구성 해보자. 두개가 따로 있을 필요가 없네 … 지금 화제가 가장 앞에 가고 이게 이제
       * 지금의화제 메뉴가 되는거지").
       *
       * 한 메뉴 안에서 **화제(요약) → 지금(뉴스+채널 한 줄) → 뉴스 / 텔레그램** 차례다.
       * 옛 메뉴 둘(`news`·`telegram`)은 **목록에서만 감춘다** — 저장된 탭·즐겨찾기·창 연동이
       * 그 키를 기억하고 있어서 키째로 없애면 그걸 들고 있던 화면이 빈다(MAP 때와 같은 판단).
       */
      { key: "topic", label: "지금의 화제", icon: "📣" },
      /*
       * 리서치 (2026-09-16) — 뉴스가 「무슨 일이 있었나」이고 이건 「전문가들이 그걸
       * 어떻게 고쳐 잡았나」다(목표주가 변화·보고서가 몰린 산업).
       *
       * **「지금의 화제」 안 텔레그램 옆으로 들어갔다** (2026-11-30 — 벤티지: "시황에
       * 리서치 기능 지금의 화제에 합치자 텔레그램 옆에다가"). 라우트는 남긴다 —
       * 저장된 탭·즐겨찾기·창 연동과 하루 루틴의 링크가 이 키를 들고 있다.
       */
      /* { key: "research", label: "리서치", icon: "📑" }, */
      { key: "ask", label: "시황 질문하기", icon: "💬" },
    ],
  },
  {
    group: "종목 분석",
    accent: "#35c46a",
    items: [
      /*
       * **개별종목분석은 메뉴에서 뺐다** (2026-10-14 — 벤티지: "개별종목분석 메뉴는 이제
       * 의미가 없는 거 같다. 맨 위에 종목 검색에서 검색하고 누르면 개별종목분석 메뉴 말고
       * 종목상세 창을 띄워 줘. 다른 데도 개별종목분석으로 이동하는 거 있으면 종목상세 창으로").
       *
       * 이 화면은 종목상세 시트와 **같은 모듈**(`StockTabsSection`)을 쓴다. 다른 점은
       * 시트가 아니라 탭이라는 것뿐이었는데, 10/12~14 에 시트가 전체 화면 한 장이 되면서
       * 그 차이마저 없어졌다. 게다가 이쪽은 `splitTabs` 를 안 넘겨 **탭이 한 줄**이라
       * 「메모·엑셀에서는 서브메뉴가 위에만 보인다」의 정체가 바로 이 화면이었다.
       *
       * ⚠️ 경로(`stockAnalysis`)는 **남겨 둔다.** 이미 열어 둔 인앱 탭이 있으면 그게
       * 깨지면 안 된다. 들어가는 문만 닫는다.
       */
      // 다른 창에서 고른 종목을 따라 그리는 자리 — 모니터를 여러 대 쓸 때
      { key: "board", label: "보드 (창 연동)", icon: "🖥️" },
      /*
       * 보드 새창 (2026-09-02) — 미니창처럼 **탭 전환이 아니라 새 창**을 연다(#/board?win=1).
       * 모니터를 여러 대 쓸 때 보드 하나를 통째로 옆 화면에 두려는 것. 거기서 종목을
       * 고르면 그 창이 아니라 **본창**이 그 종목으로 간다 — 보드 창은 보드로 남는다.
       */
      { key: "boardWin", label: "보드 새창 열기", icon: "🗔" },
      /* J레이더 (2026-12-20) — 대세 테마·수급·차트·체결로 후보 3단 + 매도 전략·백테스트. 실전 투자용 */
      { key: "jradar", label: "J레이더", icon: "🎯" },
      { key: "screener", label: "시세분석", icon: "🔬" },
      /* 섹터 전광판 (2026-12-14 — 벤티지: "시세분석의 전광판 부분 따로 메뉴로") — 「전광판」(시장)과 이름이 겹쳐 「섹터」를 붙였다 */
      { key: "signboard", label: "섹터 전광판", icon: "🟨" },
      /* 종가 베팅 (2026-12-10 — 벤티지: "시세분석에 넣지 말고 종가 베팅이라는 메뉴 안에") — 체결강도·회전율·거래량 갱신·조회 상위·신고가 */
      { key: "closeBetPick", label: "종가 베팅", icon: "🌙" },
      /*
       * 조건 검색 (2026-09-01) — 증권사 조건검색식처럼 신호등 기준을 통과/미달로 쓴다.
       *
       * **시세분석 옆에 둔다** (벤티지: "조건 검색은 마이페이지 말고 종목 분석에").
       * 둘 다 **목록을 좁혀 후보를 만드는 자리**다 — 시세분석은 순위로 좁히고
       * 이건 조건으로 좁힌다. 마이페이지는 「내가 담아 둔 것」을 보는 자리라 성격이 다르다.
       */
      { key: "condSearch", label: "조건 검색", icon: "🧾" },
      { key: "volume", label: "거래상위", icon: "🔥" },
      { key: "sameNet", label: "동일순매매순위", icon: "🤝" },
      { key: "continuous", label: "연속매매현황", icon: "📈" },
      { key: "algo", label: "내 알고리즘", icon: "🧮" },
    ],
  },
  /*
   * ETF 분석 (2026-09-17 — 벤티지: "etf 분석 메뉴도 따로 만들자. 기존 것도 얘 하위로 넣고 메뉴 구성할 만한 거
   * 최대한 뽑아서"). 퇴직연금 판(기존 ETF)이 첫째, 나머지 넷은 재료가 이미 있던 것들 — 자금흐름·심리는 일봉
   * 캐시, 순위는 전체시세, 미국 구성종목은 야후 하루 캐시. 조회가 거의 안 는다. ETF 자금흐름(해외)는 해외 묶음에 둔다.
   */
  {
    group: "ETF 분석",
    accent: "#5ac48a",
    items: [
      /* ETF (2026-08-27) — 퇴직연금 판. 시세·NAV·괴리율 + ETF 만 골라낸 수급·연속 */
      { key: "etf", label: "ETF (퇴직연금 판)", icon: "🧺" },
      /*
       * 테마·ETF 자금흐름 (2026-10-12) — 한 메뉴 안에 두 탭(네이버 테마 / ETF).
       * ETF 는 담을 수 있는 그릇이고 테마는 더 촘촘한 지도다. 따로 두면 견주지 않게 된다.
       */
      { key: "etfFlow", label: "테마·ETF 자금흐름", icon: "💧" },
      { key: "etfSentiment", label: "레버리지·인버스 심리", icon: "⚖️" },
      { key: "etfRank", label: "ETF 순위 (괴리율·거래대금)", icon: "🏁" },
      { key: "usEtfHoldings", label: "미국 ETF 구성종목", icon: "🔎" },
    ],
  },
  /*
   * 종목분석(해외) (2026-09-17 — 벤티지: "종목분석(해외) 메뉴를 하나 만들고 그 아래에 시세분석(해외),
   * 그리고 추가하면 좋을 것들… 네이버·야후에서 뽑아 구성"). 국내 「종목 분석」의 미국판 — 순서도 국내와 짝:
   * 개별종목 → 순위판 → 업종 지도 → 일정 → 자금흐름 → 화제. 재료는 한투(업종)·야후(ETF·트렌딩·일정)·
   * 네이버(순위·인기·종목토론 USA). 신호등 점수엔 아무것도 안 들어간다 — 보는 자리다.
   */
  {
    group: "종목분석(해외)",
    accent: "#4f9cf5",
    items: [
      { key: "usStock", label: "개별종목분석(해외)", icon: "🧭" },
      /* 미국 순위판 — 거래대금·거래량·시가총액·상승·하락 (2026-09-16, usRank · 네이버 실시간) */
      { key: "usScreener", label: "시세분석(해외)", icon: "🌎" },
      { key: "usSectorMap", label: "업종 MAP(해외)", icon: "🗺️" },
      { key: "usEvents", label: "실적·일정(해외)", icon: "📅" },
      { key: "usEtfFlow", label: "ETF 자금흐름(해외)", icon: "💧" },
      { key: "usBuzz", label: "인기·화제(해외)", icon: "🗣️" },
    ],
  },
  {
    group: "마이페이지",
    accent: "#f5c542",
    items: [
      // 발굴을 맨 위에 — 관심종목은 이미 고른 것이고, 이건 고르는 자리다
      { key: "discovery", label: "종목발굴", icon: "⛏️" },
      { key: "watchAi", label: "관심종목 (VNTG)", icon: "⭐" },
      /*
       * 매수직전 (2026-09-07) — 관심종목 「현미경」 그룹의 관리 화면. 관심종목 바로
       * 아래: 관심종목에서 좁힌 것이 여기로 온다. 아이콘은 🧨 — 벤티지: "시세분석
       * 아이콘(🔬)이랑 현미경이랑 비슷하다. 좀 더 강렬하고 중요한 이미지로."
       */
      { key: "scope", label: "매수직전", icon: "🧨" },
      { key: "watchKiwoom", label: "관심종목 (키움연동)", icon: "🔖" },
      { key: "usWatch", label: "관심종목 (해외)", icon: "🌏" },
      { key: "customTheme", label: "내 태그", icon: "🎯" },
      { key: "signalScreen", label: "신호등 찾기", icon: "🚦" },
      /* 슈퍼신호등 검증 대시보드 (2026-08-26) — 걸린 것들이 그 뒤로 어떻게 됐나 */
      { key: "superSignal", label: "슈퍼신호등", icon: "🌟" },
      /*
       * 신호등 분석 (2026-08-31) — 목록별 단독 추적. 슈퍼신호등 바로 아래에 둔다:
       * 두 원장을 견주는 것이 이 화면의 목적이라 나란히 있어야 한다.
       */
      { key: "listTrack", label: "신호등 분석", icon: "🔬" },
      /*
       * 추적기 (2026-11-30) — 신호등 분석 바로 아래. 저쪽이 「한 목록이 그 뒤 어땠나」면
       * 이쪽은 **여러 조건을 한 자로 나란히** 재는 자리다(수급·신호등·그 교집합).
       */
      { key: "tracker", label: "추적기", icon: "🎯" },
      /*
       * 항해일지 (2026-08-31 · 2026-09-04 개명) — 시스가 굴리는 모의 계좌 넷.
       *
       * 옛 이름은 「CIS 일지」였다. 바꾼 이유는 두 가지다: ① 안에 「복기 노트」라는
       * 서브탭이 있어서 바로 아래 메뉴와 같은 이름이 두 번 나왔다 ② 계좌가 넷으로
       * 늘면서 **서로 다른 항로를 나란히 굴리는 자리**가 됐는데, 사람 이름(CIS)이
       * 앞에 붙어 있으면 그게 안 읽힌다. 신조는 그대로 CIS 의 것이고, 그건 화면
       * 머리의 신조 상자가 말한다.
       */
      { key: "cis", label: "항해일지", icon: "🧭" },
      { key: "journal", label: "복기 노트", icon: "📓" },
      /*
       * 하루 루틴 (2026-11-30) — 복기 노트 바로 아래. 복기가 「한 매매를 왜 그렇게
       * 했나」라면 이쪽은 「오늘 그걸 했나」다. 둘이 붙어 있어야 저녁에 한 번에 돈다.
       */
      { key: "routine", label: "하루 루틴", icon: "🗓️" },
      { key: "memo", label: "메모장", icon: "📝" },
      /* 「지금의 화제」 안으로 들어갔다 (2026-11-26). 라우트는 남긴다 — 위 주석 참고 */
      /* { key: "telegram", label: "텔레그램 동향", icon: "📡" }, */
      { key: "calendar", label: "캘린더", icon: "📅" },
    ],
  },
  {
    group: "계좌",
    accent: "#a97bd6",
    items: [
      // 모의투자를 맨 위에 — 실제 잔고보다 이쪽이 알고리즘을 증명하는 자리다
      { key: "paper", label: "모의투자", icon: "🧪" },
      { key: "account", label: "연동 계좌 (키움)", icon: "💳" },
      { key: "manualAccount", label: "수동 계좌", icon: "✏️" },
      /* 주문 (2026-09-03) — 맨 아래에. 들어갈 때 아이디·비밀번호를 한 번 더 묻는 유일한 메뉴다 */
      { key: "order", label: "주문", icon: "🧾" },
    ],
  },
  {
    group: "설정",
    accent: "#8b98a5",
    items: [
      { key: "settings", label: "API 사용량·설정", icon: "⚙️" },
      // 기능 설명서가 아니라 **순서와 이유**를 적는 자리다
      { key: "guide", label: "도움말", icon: "📖" },
      /*
       * 미니창 (2026-08-26) — 보던 페이지를 떠나지 않고 종목을 들여다보는 보조 팝업.
       * 이 항목만 탭 전환이 아니라 **새 작은 창**을 연다(#/mini).
       */
      { key: "mini", label: "미니창 열기", icon: "🪟" },
    ],
  },
];

/** 탭이 아니라 **새 창**을 여는 메뉴 — 열린 탭 목록에 안 들어가고 새 브라우저 탭으로도 안 연다 */
const POPUP_KEYS: ReadonlySet<string> = new Set(["mini", "boardWin"]);

/** 설정 화면이 메뉴 순서를 편집할 수 있도록 평평하게 내보낸다 */
export const MENU_ITEMS = MENU.flatMap((g) =>
  g.items.map((i) => ({ key: i.key as string, label: i.label, icon: i.icon, group: g.group })),
);

/**
 * 탭 이름의 재료 — **아이콘과 이름을 따로** 든다 (2026-09-14).
 *
 * 예전엔 둘을 미리 붙인 문자열만 가지고 있어서 **설정에서 바꿌 메뉴 이름을
 * 탭이 모르고** 원래 이름을 그렸다 — 사이드바는 「현미경」인데 탭은 「매수직전」.
 * 이름만 갈아끼우려면 재료가 나뉘어 있어야 한다.
 */
const TAB_PARTS = Object.fromEntries(
  MENU.flatMap((g) => g.items).map((i) => [i.key, { icon: i.icon, label: i.label }]),
) as Record<Tab, { icon: string; label: string }>;

/**
 * 메뉴에 실제로 있는 탭들. **알림의 「바로가기」도 이걸 본다** (2026-09-04) —
 * 없는 탭으로 보내면 아래에서 말없이 `overview` 로 떨어지는데, 그러면 링크가
 * 틀려도 아무도 모른다. 서버가 같은 목록을 들고 검사하고(`notifyCenter.KNOWN_TABS`),
 * 여기서 한 번 더 본다.
 */
export const VALID_TABS: ReadonlySet<string> = new Set<string>(
  MENU.flatMap((g) => g.items).map((i) => i.key),
);

/** 읽기 모드에서 조판(행간·한 줄 길이·본문 크기)을 바꿀 화면 — 글이 주인공인 다섯 (2026-09-19) */
const READING_TABS = new Set<Tab>(["topic", "news", "telegram", "report", "journal", "guide"]);

export default function App() {
  /*
   * **맨 윗줄 높이를 재서 CSS 에 준다** (2026-12-04 — 벤티지 태블릿: "위에 탭이랑 뒷부분 공간이 좀 벌어져서
   * 뒤에가 보인다"). 그 밑에 붙는 탭바·표 머리가 `top: 2.85rem` 고정이었는데 윗줄은 아이콘 줄(28px)+여백이라
   * 글자 크기·기기마다 높이가 달라 몇 px 틈이 났다. 잰 값을 `--strip-h` 로 — 없으면 예전 2.85rem.
   */
  /* 콜백 ref — 윗줄이 로그인 뒤 늦게 붙어도 그때 잰다 */
  const stripRo = useRef<ResizeObserver | null>(null);
  const stripRef = useCallback((el: HTMLDivElement | null) => {
    stripRo.current?.disconnect();
    stripRo.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const put = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) document.documentElement.style.setProperty("--strip-h", `${Math.round(h)}px`);
    };
    put();
    stripRo.current = new ResizeObserver(put);
    stripRo.current.observe(el);
  }, []);
  /* 홈 = 브리핑. 앱을 열면 「오늘 시장이 어떤가」부터 — 파고들기는 대시보드로 */
  const { route, navigate } = useHashRoute(homeTab());
  /* 새 번들이 올라왔는데 이 탭이 옛것인지 — 폰 PWA 탭이 아침에 연 채 남는다 (2026-09-03) */
  const build = useBuildWatch();
  /*
   * 보드 새창인가 — `#/board?win=1` (2026-09-02). 한 번만 읽는다: `navigate` 가
   * 해시를 다시 쓰면서 `win` 을 떨구기 때문에 매번 읽으면 첫 이동에 본창으로 변한다.
   */
  /**
   * 백테스트 분석 새 창 — `#/simwin?rule=<id>&days=<n>` (2026-09-05).
   *
   * 보드 새창과 같은 틀이다. 규칙 **id 만** 주소로 넘긴다 — 창 사이로 객체를 못 넘기고,
   * 넘길 수 있다 해도 넘긴 순간 두 창의 규칙이 갈릴 수 있다. id 로 넘기면 이 창이
   * 서버에서 지금 규칙을 다시 읽으므로 **늘 저장된 그것**을 본다.
   */
  const [simWin] = useState(() => {
    if (route.tab !== "simwin") return null;
    const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
    const rule = q.get("rule");
    return rule ? { rule, days: Number(q.get("days")) || 250 } : null;
  });

  const [boardWin] = useState(
    () => route.tab === "board" && /[?&]win=1(&|$)/.test(window.location.hash),
  );
  const [navOpen, setNavOpen] = useState(false);
  const { prefs } = useMenuPrefs();
  /* 자리를 비웠을 때 화면을 가린다 — 기기마다 따로 켠다 */
  const lock = useScreenLock();
  const appearance = useAppearance();
  /* 키 리스너가 늘 최신 설정을 보게 — 리스너를 다시 걸지 않으려고 ref 로 든다 (2026-09-04) */
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  /*
   * 모서리에서 안쪽으로 밀면 메뉴 (2026-08-28) — **민 쪽에서 나온다** (2026-08-29).
   * ☰ 는 한 손으로 들었을 때 엄지가 제일 안 닿는 구석이라, 폰에서는 이쪽이 본길이다.
   *
   * 연 방향은 **이번 열기에만** 쓴다 — 설정값(navSide)을 건드리면 PC 배치까지
   * 따라 움직인다. ☰ 로 열 때는 설정값 그대로다.
   */
  const [navFrom, setNavFrom] = useState<"left" | "right" | null>(null);
  useEdgeSwipe({
    open: navOpen,
    onOpen: (side) => {
      setNavFrom(side);
      setNavOpen(true);
    },
  });
  const excel = appearance.theme === "excel";
  /* 메모 모드 (2026-09-07) — 엑셀과 같은 급의 위장. 둘 중 하나면 동그란 메뉴 버튼을 내린다 */
  const note = appearance.theme === "note";
  /*
   * 읽기 모드 (2026-10-07) — 도구 칸에서 바로 켜고 끈다.
   * ⚠️ `disguised` 에는 **안 넣는다.** 엑셀·메모는 「남이 봤을 때 주식 화면이 아닌 척」하는
   * 위장이라 동그란 메뉴 버튼까지 감추지만, 읽기 모드는 그냥 읽기 좋은 테마다.
   */
  const reading = appearance.theme === "reading";
  /*
   * **종목상세 넓게 보기** (2026-10-12 — 벤티지: "모바일은 여전히 답답한데 모바일에서는
   * 증권플러스 화면이랑 비슷하게 구성해서 보여주는 옵션 주면 안 되나").
   *
   * 폰에서 시트는 이미 화면 폭을 다 쓴다 — 그러니 폭을 넓힌 1단계가 폰에는 아무 도움이
   * 안 됐다. 폰의 답답함은 **구조**다. 바닥에서 올라온 상자가 화면 아래 92%만 덮고,
   * 위쪽은 가려진 본 화면이 비치고, 모서리는 둥글고, 그 안에 칸을 전부 세로로 쌓는다.
   * 증권플러스는 **전체 화면 한 장**이고 탭으로 하나씩 보여 준다.
   *
   * 끄고 켤 수 있게 둔다 — 모양 취향은 사람마다 다르고, 무엇보다 **되돌릴 길이 있어야**
   * 새 모양을 마음 놓고 써 본다. 기기마다 다른 값이라 로컬이다(글자 크기와 같은 층).
   */
  /*
   * **스위치는 설정 안으로, 값은 한 번 새 구성으로** (2026-11-05 — 벤티지: "종목상세
   * 옛구성으로 새구성으로 하는거 이걸 설정안에 집어 넣으라는 얘기야. 그리고 지금은
   * 새구성으로 고정시켜 놓고").
   *
   * 10/12 에 「마음 놓고 써 보라」고 스위치를 달았고, 10/14 에 기본을 새 모양으로 뒤집으며
   * **옛 모양으로 돌아가는 비상구**로 사이드바 「도구」 칸에 남겨 뒀다. 3주 지나 두 가지가
   * 드러났다.
   *
   * ① **비상구가 딴 데서 터졌다.** 벤티지: "집에서는 화면 구성 이렇게 잘 나오거든? 근데
   *    회사에서는 왜 옛날 화면으로 나오는지 모르겠다." 값이 `localStorage` 라 **기기마다
   *    따로** 남는다 — 회사 기기에서 언젠가 눌린 `"0"` 이 거기에만 박혀 있었다. 기본값이
   *    새 모양이어도 **명시적으로 끈 기기는 영영 옛 모양**이고, 본인은 누른 기억이 없다.
   * ② 날마다 쓰는 자리(사이드바)에 **날마다 안 쓰는 스위치**가 나와 있었다.
   *
   * 그래서 스위치는 설정 › 화면으로 옮기고(`AppearancePanel`), 여기서는 **한 번만** 옛
   * 값을 치운다. 아래 `WIDE_RESET_KEY` 가 그 「한 번」을 기억한다 — 안 그러면 설정에서
   * 옛 모양을 고른 사람이 새로고침할 때마다 되돌려진다.
   */
  const wideStock = useWideStock();
  /*
   * ⚠️ **note 는 더 이상 여기 없다** (2026-10-22). 이 플래그는 「동그란 메뉴 단추를
   * 감출 만큼 위장인가」를 뜻하는데, 메모 모드는 껍데기를 걷어내면서 **평소 화면 구성
   * 그대로**가 됐다. 메뉴 단추까지 감추면 메모 모드를 끄러 갈 길이 사라진다.
   */
  const disguised = excel;
  /* 창들을 한 프로그램처럼 묶는다 — 꺼져 있으면 아무 일도 안 한다 */
  const focus = useStockFocus();
  /* 첫 클릭에 소리 장치를 깨운다 — 자동재생 정책 때문에 사용자 몸짓 안에서여야 한다 (2026-09-08) */
  useEffect(() => armAudio(), []);
  /* 위장을 끌 때 돌아갈 곳 — 위장이 아니었던 마지막 테마 */
  const prevTheme = useRef<"dark" | "light">("dark");
  useEffect(() => {
    if (appearance.theme === "dark" || appearance.theme === "light") prevTheme.current = appearance.theme;
  }, [appearance.theme]);

  /*
   * 설정에서 정한 순서·숨김을 입힌다.
   * 숨긴 항목은 사이드바에서만 빠지고 주소로는 여전히 열린다 — 숨겼다고 기능을 막을 이유는 없다.
   */
  const label = (key: string, fallback: string) => prefs.labels[key]?.trim() || fallback;

  /*
   * 탭 줄도 **내가 바꾸어 놓은 이름**을 따른다 (2026-09-14 — 벤티지: "메뉴명
   * 변경했는데 탭에는 이전 이름 그대로 나오네"). 사이드바만 `prefs.labels` 를 보고
   * 탭은 코드에 박힌 이름을 그려서 둘이 따로 놀았다. 아이콘은 원래 것을 그대로 둔다 —
   * 바꿔 놓는 것은 이름뿐이고, 그림까지 바뀌면 눈이 찾던 표식을 잃는다.
   */
  const tabLabel = (key: string) => {
    const part = TAB_PARTS[key as Tab];
    if (!part) return key;
    return `${part.icon} ${label(key, part.label)}`;
  };

  /*
   * 항목을 내가 지정한 영역으로 옮기고, 영역·이름도 내가 정한 것으로 갈아끼운다.
   * 새로 만든 영역은 MENU 에 없으므로 여기서 만들어 준다 — 없으면 그리로 옮긴 메뉴가
   * 사이드바에서 통째로 사라진다.
   */
  const flat = MENU.flatMap((g) =>
    g.items.map((i) => ({ ...i, group: prefs.groupOf[i.key] ?? g.group, accent: g.accent })),
  );
  const groupNames = [
    ...new Set([...MENU.map((g) => g.group), ...prefs.extraGroups, ...Object.values(prefs.groupOf)]),
  ];
  const accentOf = new Map(MENU.map((g) => [g.group, g.accent]));

  const menu = applyOrder(
    groupNames.map((g) => ({ key: g })),
    prefs.order,
  )
    .map((g) => ({
      group: g.key,
      label: label(g.key, g.key),
      accent: accentOf.get(g.key) ?? "#8b98a5",
      items: applyOrder(
        flat.filter((i) => i.group === g.key),
        prefs.order,
      )
        .filter((i) => !prefs.hidden.includes(i.key))
        .map((i) => ({ ...i, label: label(i.key, i.label) })),
    }))
    .filter((g) => g.items.length > 0);

  /*
   * 자주 쓰는 메뉴.
   *
   * 메뉴가 스물다섯을 넘으면서 매번 목록을 훑게 됐다. 순서를 바꿔 봐야 자주 쓰는 건
   * 대여섯인데 그것들이 그룹마다 흩어져 있어 소용이 없었다.
   * **그룹을 무시하고 맨 위에** 세운다 — 아래 원래 자리에도 그대로 남는다(찾을 때 헷갈리면 안 된다).
   */
  const favorites = prefs.favorites
    .filter((key) => !key.startsWith("#")) // 섹션 구분은 항목이 아니다
    .map((key) => flat.find((i) => i.key === key))
    .filter((i): i is (typeof flat)[number] => Boolean(i))
    .map((i) => ({ ...i, label: label(i.key, i.label) }));

  /*
   * 자주 쓰는 메뉴의 렌더 순서 — 섹션 구분(`#이름`) 포함 (2026-08-27).
   * 즐겨찾기가 열 개를 넘으면서 "어디에 뭐가 있는지"가 안 보였다 — 설정에서
   * 구분을 끼워 넣으면 사이드바에 작은 소제목으로 나뉜다.
   */
  const favEntries = prefs.favorites
    .map((key) => {
      if (key.startsWith("#")) {
        const s = parseSection(key)!;
        return { type: "sec" as const, key, name: s.name, color: s.color };
      }
      const it = flat.find((i) => i.key === key);
      return it
        ? { type: "item" as const, key, item: { ...it, label: label(it.key, it.label) } }
        : null;
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);

  // 주소창에 이상한 값이 들어와도 화면이 비지 않도록 방어
  /* 옛 키 구조조정 — 시장 흐름 분석은 마켓 브리핑과 합쳤다 (2026-08-28) */
  const routedTab = route.tab === "marketFlow" ? "briefing" : route.tab;
  const tab = (VALID_TABS.has(routedTab as Tab) ? routedTab : "overview") as Tab;

  /*
   * 엑셀 모드의 시트 탭.
   *
   * 장식으로 「Sheet1 Sheet2」를 적을 수도 있었지만, 그러면 화면 아래 한 줄을
   * 아무 일도 안 하는 데 쓰게 된다. 어차피 엑셀에서도 시트 탭이 하는 일은
   * **화면을 옮기는 것**이라, 자주 쓰는 메뉴를 걸어 두면 모양과 쓸모가 같이 산다.
   * 자주 쓰는 메뉴를 안 정했으면 그룹마다 첫 항목을 세운다 — 탭 줄이 비면 안 된다.
   */
  const sheetSource = favorites.length > 0 ? favorites : menu.map((g) => g.items[0]).filter(Boolean);
  const sheets = sheetSource.slice(0, 8).map((i) => ({ key: i.key as string, label: i.label }));
  if (!sheets.some((s) => s.key === tab)) {
    const here = flat.find((i) => i.key === tab);
    if (here) sheets.unshift({ key: tab, label: label(tab, here.label) });
  }

  const selected = route.stock;

  /*
   * 종목을 고르면 **상세 시트를 띄우고, 열려 있는 다른 창에도 알린다.**
   *
   * 화면마다 따로 붙이지 않고 여기 한 곳에 둔다 — 종목을 고르는 길은 전부
   * 이 함수를 지나므로, 새 화면을 만들어도 연동이 저절로 따라온다.
   * 연동이 꺼져 있으면 `publish` 가 스스로 아무 일도 하지 않는다.
   *
   * ## ⚠️ 시트가 맞는 자리와 아닌 자리 (2026-09-01)
   *
   * 한때 이걸 `openAnalysis` 로 합쳐 **모든 곳에서** 개별종목분석으로 보냈다가
   * 곧바로 되돌렸다. 벤티지: "아니 근데 시세분석에서 각 종목 클릭하면 왜
   * 개별종목분석으로 가? 팝업으로 안뜨고?" · "종목발굴에서만 그거 뜨지 말게
   * 하라는거였는데".
   *
   * 화면 성격이 정반대라서다:
   *
   *   · **목록을 훑는 자리**(시세분석 · 순위 · 관심종목 · 테마) — 하나 보고
   *     **목록으로 돌아와야** 한다. 시트는 닫으면 보던 목록이 그대로 있다.
   *     탭을 옮기면 돌아오는 데 뒤로가기가 필요하다.
   *   · **종목 하나를 보는 자리**(종목발굴) — 이미 상세를 펼쳐 놓았는데
   *     시트가 그 위를 덮으면 방해만 된다. 그래서 거기만 예외다(아래 렌더 조건).
   *
   * ETF 구성종목 팝업(8/25)을 남긴 이유도 정확히 같다 — 닫으면 ETF 화면 그대로.
   */
  function onSelectStock(code: string, name: string) {
    /*
     * **떠나는 종목의 조회를 끊는다** (2026-10-08). 벤티지: "방금 오래걸린 이후에 다른 종목들
     * 누르면 또 오래걸린다" · "이전의 오래걸린 상태가 이후의 동작에 영향을 미치는 구조인지도 봐야겠다."
     *
     * 그 구조가 맞았다. 종목을 옮겨도 앞 종목의 조회는 **서버에서 계속 돈다** — 화면만 바뀌고
     * 요청은 취소되지 않는다. 아무도 안 보는 그 일이 서버 자리를 쥐고 메모리를 계속 쓰니
     * heap 이 안 내려가고, 다음에 누른 종목이 그 상태를 그대로 물려받는다(실측: 줄 84까지 쌓임).
     *
     * 서버의 과부하 관문은 연결이 끊기면 자리를 놓는다(`res.on("close")`). 여기서 끊어 주면
     * 그 자리가 **즉시** 풀린다. 상세를 여는 문이 이것 하나뿐이라 여기 한 줄이면 전부 따라온다.
     */
    const prev = selected?.code;
    if (prev && prev !== code) abortStock(prev);
    navigate({ stock: { code, name } });
    focus.publish(code, name);
    /*
     * **최근 본 종목에 쌓는다** (2026-09-22 — 벤티지: "시세조회 다른 탭에서 삼성전기 조회하고
     * 나서 최근조회 탭 가서 보는데 삼성전기가 안뜨네?").
     *
     * 여태 `recent.push` 는 **검색창에서 고를 때만** 불렸다. 표에서 눌러 여는 길에는 없어서
     * 시세분석으로 훑어본 종목은 목록에 안 남았다. 이 함수가 상세를 여는 **단 하나의 문**이라
     * 여기 한 줄이면 시세분석·전광판·주도주·뉴스·관심종목이 전부 따라온다.
     */
    pushRecent(code, name);
  }

  /** 종목 상세(모달) → 개별종목분석 페이지로. 종목은 유지한 채 탭만 옮긴다 */
  function openAnalysis(code: string, name: string) {
    /*
     * 새 종목은 **맨 위부터** (2026-08-27 — "포커스가 중간에 잡혀 있네").
     * 인앱 탭이 생기면서 창 스크롤이 탭끼리 공유돼, 스크롤 내린 채 종목을
     * 누르면 분석 화면이 중간부터 보였다. 기억해 둔 자리도 0으로 지운다.
     */
    scrollMemo.current.stockAnalysis = 0;
    navigate({ tab: "stockAnalysis", stock: { code, name } });
    window.scrollTo(0, 0);
    focus.publish(code, name);
    setNavOpen(false);
    setNavFrom(null);
  }

  function go(next: Tab) {
    // 메뉴를 옮기면 열려 있던 종목 상세는 닫는다
    navigate({ tab: next, stock: null });
    setNavOpen(false); // 모바일에서 항목을 고르면 드로어를 닫는다
    setNavFrom(null);
  }

  /*
   * 인앱 탭 (2026-08-26 — 「브라우저 탭처럼, 메뉴 옮겨도 보던 게 안 날아가게」).
   *
   * 연 페이지들을 **언마운트하지 않고 숨긴다** — 스크롤·필터·입력이 그대로 산다.
   * 활성 탭은 여전히 해시가 정한다(새로고침·뒤로가기 그대로). 숨은 탭의 실시간
   * 구독은 useRealtime 이 TabActiveContext 를 보고 놓는다(소켓 정원 보호).
   * 폴링 fetch 는 계속 돌지만 대부분 서버 캐시를 읽는 것이라 키움 호출은 안 는다.
   *
   * 탭 목록은 sessionStorage — **창마다 따로**다(보드용 창이 본창 탭을 물려받으면 안 된다).
   */
  const [openTabs, setOpenTabs] = useState<Tab[]>(() => {
    try {
      const raw = sessionStorage.getItem("vntg.openTabs");
      const saved = raw ? (JSON.parse(raw) as string[]) : [];
      const valid = saved.filter((t): t is Tab => VALID_TABS.has(t as Tab));
      return valid.length > 0 ? valid : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem("vntg.openTabs", JSON.stringify(openTabs));
    } catch {
      /* 무시 */
    }
  }, [openTabs]);
  /*
   * **앱 탭바 높이도 잰다** (2026-12-04 — 벤티지 태블릿: "쭉 내리면은 위에 탭이 또 안 보이거든… 언제 어디서든
   * 다른 탭으로 이동해서 볼 수 있게"). 화면 안의 소분류 탭(시황의 요약·시장·미국…)이 앱 탭바 **바로 밑**에
   * 붙으려면 그 높이를 알아야 한다. 탭이 하나라 탭바가 없거나 「탭바 고정」을 껐으면 0.
   */
  const hasAppTabs = openTabs.length > 1;
  useEffect(() => {
    const root = document.documentElement;
    const el = hasAppTabs ? document.querySelector<HTMLElement>(".main-inner > .tabscroll") : null;
    const put = () => {
      const h = el && root.dataset.tabs === "sticky" ? el.getBoundingClientRect().height : 0;
      root.style.setProperty("--apptabs-h", `${Math.round(h)}px`);
    };
    put();
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(put);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasAppTabs]);
  /*
   * 활성 탭은 늘 목록에 있게 — 없으면 뒤에 붙인다. 상한은 없다(2026-08-27 —
   * 「이것저것 누르다 보니 이전 탭이 사라져서 히스토리가 날아가네」). 비활성 탭은
   * 실시간 구독을 놓고(TabActiveContext) 폴링도 서버 캐시 위주라, 자연 상한
   * (= 메뉴 개수)까지는 열려 있어도 부담이 없다.
   */
  useEffect(() => {
    if (POPUP_KEYS.has(tab)) return;
    setOpenTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
  }, [tab]);

  /* 사이드바 그룹 접기 — 기기별(localStorage). 27인치와 폰의 메뉴 사정은 다르다 */
  const [navFold, setNavFold] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("vntg.nav.fold") ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  /**
   * **기본은 접힘** (2026-09-22 — 벤티지: "메뉴들 내가 접어놧는데 자꾸 펴지네. 기본 접힘으로
   * 세팅해줘. 즐겨찾기만 딱 보이게").
   *
   * 예전엔 저장된 값이 없으면 `undefined` → 펼침이었다. 그래서 앱 데이터가 지워지거나 다른
   * 기기에서 열면 **여덟 묶음이 통째로 펴진 채** 시작했다 — 접는 건 사람이 매번 다시 해야 했다.
   * 이제 **적어 둔 적이 없으면 접힘**이다. 자주 쓰는 메뉴는 묶음 밖이라 늘 보인다.
   */
  const navFolded = (group: string): boolean => navFold[group] ?? true;
  function toggleNavFold(group: string) {
    setNavFold((prev) => {
      const next = { ...prev, [group]: !(prev[group] ?? true) };
      try {
        localStorage.setItem("vntg.nav.fold", JSON.stringify(next));
      } catch {
        /* 저장 못 해도 이번 세션에는 접힌다 */
      }
      return next;
    });
  }

  /* 탭 순서 끌어서 바꾸기 (2026-08-27) — 순서 자리마다 쓰는 공용 훅 그대로.
     저장은 openTabs 가 이미 하고 있다(sessionStorage) — 순서만 바꿔 주면 끝. */
  const tabDrag = useDragOrder(openTabs, (next) => setOpenTabs(next as Tab[]));

  /*
   * 사이드바 N 배지 (2026-08-27 — 「신규 메시지 왔다는 걸 알 수 있게」).
   *   텔레그램 동향: 받은 방에 안 읽은 메시지가 있으면 N (로그 방은 운영 소음이라 제외)
   *   슈퍼신호등: 당일 수집이 끝났는데 아직 안 들어가 봤으면 N
   *              + 추적 종목의 당일 상승/하락 수(▲▼)는 N 과 별개로 상시
   *   데일리 리포트: 새 판이 발행됐는데 아직 안 읽었으면 N
   * 확인(그 메뉴에 들어가면)한 것은 기기별(localStorage)로 적어 배지를 끈다.
   * 1분 폴링(가벼운 라우트만 — 파일 읽기 수준) + 방을 읽으면 즉시(vntg:tg-read).
   */
  const [navN, setNavN] = useState({ telegram: false, superSignal: false, report: false });
  const [superUD, setSuperUD] = useState<{ up: number; down: number } | null>(null);
  /** 신호등 분석 배지 — 슈퍼신호등과 같은 자로 잰 당일 상승/하락 */
  const [listUD, setListUD] = useState<{ up: number; down: number } | null>(null);
  const superRunRef = useRef<string | null>(null);
  const reportRef = useRef<string | null>(null);
  const refreshNavN = useCallback(() => {
    /* 보고 있는 화면의 새 소식은 이미 확인한 것 — 배지를 켜는 대신 본 것으로 적는다 */
    const seeing = (key: string, val: string): boolean => {
      if (location.hash.slice(1) !== key) return false;
      try {
        localStorage.setItem(`vntg.seen.${key}`, val);
      } catch {
        /* 못 적으면 다음에 또 켜질 뿐 */
      }
      return true;
    };
    void api
      .tgRooms()
      .then((r) => {
        const on = r.rooms.some((x) => x.channel !== "log" && x.unread > 0);
        setNavN((p) => (p.telegram === on ? p : { ...p, telegram: on }));
      })
      .catch(() => undefined);
    void api
      .signalSuperStatus()
      .then((r) => {
        superRunRef.current = r.lastRunDate;
        const on =
          !!r.lastRunDate &&
          !seeing("superSignal", r.lastRunDate) &&
          r.lastRunDate !== localStorage.getItem("vntg.seen.superSignal");
        setNavN((p) => (p.superSignal === on ? p : { ...p, superSignal: on }));
        setSuperUD(r.up !== null && r.down !== null ? { up: r.up, down: r.down } : null);
      })
      .catch(() => undefined);
    /*
     * 신호등 분석 배지 — 슈퍼신호등과 **같은 자**(전종목 스냅샷 엿보기)로 잰다.
     * 두 메뉴가 다른 방식으로 세면 나란히 놓고 볼 수가 없다.
     */
    void api
      .listTrack()
      .then((r) => {
        setListUD(r.up !== null && r.down !== null ? { up: r.up, down: r.down } : null);
      })
      .catch(() => undefined);
    void api
      .reportStatus()
      .then((r) => {
        reportRef.current = r.latest;
        const on =
          !!r.latest &&
          !seeing("report", r.latest) &&
          r.latest !== localStorage.getItem("vntg.seen.report");
        setNavN((p) => (p.report === on ? p : { ...p, report: on }));
      })
      .catch(() => undefined);
  }, []);
  /**
   * **사이드바가 없는 창은 배지도 안 센다** (2026-11-27 — 벤티지: "mini창 모드에서도 내가
   * 선택한 메뉴의 패킷만 들어오는 건지 체크 좀 해봐. 회사 관제망에서 감시하고 있어서").
   *
   * 재 보니 아니었다. 미니창·보드 새창·버즈 원문 창은 **사이드바를 아예 안 그리는데**,
   * 배지 폴링은 1분마다 네 군데(`tg-feed/rooms` · `signal/super/status` ·
   * `signal/list-track` · `report/status`)를 계속 물었다 — **보지도 않을 N 때문에
   * 분당 4건.**
   *
   * 까닭은 바로 아래 미니창 갈림길에 적혀 있는 그대로다: 「훅은 전부 위에서 이미
   * 돌았으므로」. 순서는 안 흔들렸는데 **조회가 같이 따라왔다.** 곁창은 「곁눈질하라고
   * 띄운 창」이라 알림을 받을 자리가 아니다 — 본창이 그 일을 한다.
   *
   * ⚠️ 그리는 쪽이 아니라 **부르는 쪽**을 막는다. 화면에서만 숨기면 조회는 그대로 나간다.
   */
  const sideWindow = route.tab === "mini" || route.tab === "buzzSource" || boardWin || !!simWin;
  useEffect(() => {
    if (sideWindow) return;
    refreshNavN();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refreshNavN();
    }, 60_000);
    window.addEventListener("vntg:tg-read", refreshNavN);
    return () => {
      clearInterval(t);
      window.removeEventListener("vntg:tg-read", refreshNavN);
    };
  }, [refreshNavN, sideWindow]);
  /* 그 메뉴에 들어가면 확인 — 최신분을 본 것으로 적고 배지를 끈다 */
  useEffect(() => {
    const seenVal = tab === "superSignal" ? superRunRef.current : tab === "report" ? reportRef.current : null;
    if (tab !== "superSignal" && tab !== "report") return;
    if (seenVal) {
      try {
        localStorage.setItem(`vntg.seen.${tab}`, seenVal);
      } catch {
        /* 무시 */
      }
    }
    setNavN((p) => (p[tab] ? { ...p, [tab]: false } : p));
  }, [tab]);
  /** 메뉴 항목에 N 을 달지 — 자주 쓰는 메뉴 줄에도 같이 단다 */
  const navNOf = (key: Tab) =>
    key === "telegram"
      ? navN.telegram
      : key === "superSignal"
        ? navN.superSignal
        : key === "report"
          ? navN.report
          : false;

  /*
   * 탭별 스크롤 기억 (2026-08-27) — 창 스크롤은 하나뿐이라 탭을 갈아타면
   * **남의 스크롤 자리**에서 시작했다(종목 눌렀더니 분석 화면이 중간부터).
   * 브라우저 탭처럼: 보던 자리를 탭마다 적어 두고, 돌아오면 그 자리로,
   * 처음 여는 탭은 맨 위로.
   */
  const scrollMemo = useRef<Record<string, number>>({});
  useEffect(() => {
    const onScroll = () => {
      scrollMemo.current[tab] = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [tab]);
  useEffect(() => {
    window.scrollTo(0, scrollMemo.current[tab] ?? 0);
  }, [tab]);

  function closeTab(t: Tab) {
    setOpenTabs((prev) => {
      const next = prev.filter((x) => x !== t);
      if (t === tab) {
        // 활성 탭을 닫으면 옆 탭으로 — 브라우저와 같은 감각
        const fallback = next[next.length - 1] ?? "briefing";
        navigate({ tab: fallback, stock: null });
      }
      return next;
    });
  }

  /** 탭 모두 닫기 — 지금 보고 있는 탭 하나만 남긴다(보던 화면까지 날리면 그게 또 사고) */
  function closeAllTabs() {
    if (!window.confirm("열려 있는 모든 탭을 닫을까요?\n지금 보고 있는 화면만 남습니다.")) return;
    setOpenTabs(POPUP_KEYS.has(tab) ? [] : [tab]);
  }

  /** 탭 키 → 페이지. 인앱 탭이 열린 것들을 전부 이걸로 그린다 */
  function renderPage(t: Tab) {
    switch (t) {
      case "marketBoard": return <MarketBoardPage onSelectStock={onSelectStock} />;
      case "leaders": return <LeadersPage onSelectStock={onSelectStock} />;
      case "briefing": return <MarketFlowPage onSelectStock={onSelectStock} />;
      case "morning": return <MorningPage />;
      case "overview": return <OverviewPage onSelectStock={onSelectStock} />;
      case "report": return <DailyReportPage onSelectStock={onSelectStock} />;
      case "map": return <MapPage onSelectStock={onSelectStock} />;
      case "themeTrend": return <ThemeTrendPage onSelectStock={onSelectStock} />;
      case "themedb": return <ThemeDbPage onSelectStock={onSelectStock} />;
      case "program": return <ProgramTradePage />;
      case "topic": return <TopicPage onSelectStock={onSelectStock} />;
      case "news": return <NewsPage onSelectStock={onSelectStock} />;
      case "discovery": return <StockDiscoveryPage onOpenAnalysis={onSelectStock} />;
      case "watchAi": return <MyPage onSelectStock={onSelectStock} />;
      case "scope": return <ScopePage onSelectStock={onSelectStock} />;
      case "watchKiwoom": return <KiwoomWatchlistPage onSelectStock={onSelectStock} />;
      case "customTheme": return <CustomThemePage onSelectStock={onSelectStock} />;
      case "signalScreen": return <ScreenPage onSelectStock={onSelectStock} />;
      case "condSearch": return <CondSearchPage onSelectStock={onSelectStock} />;
      case "closeBetPick": return <CloseBetPickPage onSelectStock={onSelectStock} />;
      case "jradar": return <JRadarPage onSelectStock={onSelectStock} />;
      case "superSignal": return <SuperDashboardPage onSelectStock={onSelectStock} />;
      case "listTrack": return <ListTrackPage onSelectStock={onSelectStock} />;
      case "cis": return <CisPage onSelectStock={onSelectStock} />;
      case "journal": return <JournalPage onSelectStock={onSelectStock} />;
      case "routine": return <RoutinePage />;
      case "tracker": return <TrackerPage />;
      case "memo": return <MemoPage onSelectStock={onSelectStock} />;
      case "usWatch": return <UsWatchPage />;
      /* 옛 키 — 합치기 전 즐겨찾기·링크가 남아 있어도 같은 화면이 뜬다 */
      case "marketFlow": return <MarketFlowPage onSelectStock={onSelectStock} />;
      case "ask": return <AskPage />;
      case "calendar": return <CalendarPage />;
      case "telegram": return <TelegramPage onSelectStock={onSelectStock} />;
      case "screener": return <ScreenerPage onSelectStock={onSelectStock} />;
      case "signboard": return <ScreenerPage key="signboard" signboardOnly onSelectStock={onSelectStock} />;
      case "usScreener": return <UsScreenerPage />;
      case "usStock": return <UsStockPage />;
      case "usSectorMap": return <UsSectorMapPage />;
      case "usEvents": return <UsEventsPage />;
      case "usEtfFlow": return <UsEtfFlowPage />;
      case "usBuzz": return <UsBuzzPage />;
      case "research": return <ResearchPage onSelectStock={onSelectStock} />;
      case "stockAnalysis": return <StockAnalysisPage stock={selected} onSelectStock={openAnalysis} />;
      case "volume": return <VolumeRankingPage onSelectStock={onSelectStock} />;
      case "sameNet": return <SameNetTradeRankingPage onSelectStock={onSelectStock} />;
      case "etf": return <EtfPage onSelectStock={onSelectStock} />;
      case "etfFlow": return <FlowPage onSelectStock={onSelectStock} />;
      case "etfSentiment": return <EtfSentimentPage />;
      case "etfRank": return <EtfRankPage onSelectStock={onSelectStock} />;
      case "usEtfHoldings": return <UsEtfHoldingsPage />;
      case "continuous": return <ContinuousTradePage onSelectStock={onSelectStock} />;
      case "algo": return <AlgoPicksPage onSelectStock={onSelectStock} />;
      case "paper": return <PaperTradePage onSelectStock={onSelectStock} />;
      case "account": return <AccountInfoPage onSelectStock={onSelectStock} />;
      case "manualAccount": return <ManualAccountPage onSelectStock={onSelectStock} />;
      case "order": return <OrderPage onSelectStock={onSelectStock} />;
      case "board": return <BoardPage onSelectStock={onSelectStock} />;
      case "settings": return <SettingsPage />;
      case "guide": return <GuidePage />;
      default: return null;
    }
  }

  /**
   * 메뉴를 **새 브라우저 탭**으로 (2026-08-26 — 「메뉴 옮기면 보던 게 초기화된다」).
   * Ctrl(⌘)+클릭 또는 휠 클릭. 해시 라우팅이라 새 탭이 그 메뉴로 바로 열리고,
   * 원래 탭의 화면·상태는 그대로 남는다 — 탭마다 세션이 산다.
   */
  function openInNewTab(key: Tab) {
    window.open(`${window.location.pathname}#/${key}`, "_blank");
  }

  /** 미니창 — 작은 팝업으로 보조 화면(#/mini)을 연다. 같은 이름이라 하나만 뜬다 */
  function openMini() {
    window.open(
      `${window.location.pathname}#/mini`,
      "vntg-mini",
      "width=560,height=880,resizable=yes,scrollbars=yes",
    );
    setNavOpen(false);
    setNavFrom(null);
  }

  /**
   * **주문 미니창** (2026-09-07) — 벤티지: "o 빠르게 세 번 누르면 주문 메뉴 뜨도록.
   * 미니창 모드로 해서 빠르게 주문 넣을 수 있게."
   * 미니창과 **같은 창 이름**이다 — 미니창이 떠 있으면 그 창이 주문으로 바뀌고, 없으면
   * 새로 뜬다. 창이 둘이 되면 어느 쪽에 주문을 넣었는지 헷갈린다.
   */
  function openMiniOrder() {
    window.open(
      `${window.location.pathname}#/mini?screen=order`,
      "vntg-mini",
      "width=560,height=880,resizable=yes,scrollbars=yes",
    );
    setNavOpen(false);
    setNavFrom(null);
  }

  /**
   * 보드 새창 (2026-09-02) — 보드를 통째로 새 창에. 같은 이름이라 하나만 뜬다.
   * `win=1` 은 「사이드바 없이 보드만 그려라」는 표시다 — 아래 `boardWin` 참고.
   */
  function openBoardWin() {
    window.open(
      `${window.location.pathname}#/board?win=1`,
      "vntg-board",
      "width=1400,height=900,resizable=yes,scrollbars=yes",
    );
    setNavOpen(false);
    setNavFrom(null);
  }

  /*
   * 미니창 단축키 (2026-08-26) — 화면잠금 단축키와 같은 방식.
   * 설정 > 화면 > 미니창에서 조합을 고른다(기본 Ctrl+M). 미니창 자신(#/mini)에서는
   * 안 듣는다 — 이미 미니창인데 또 열 이유가 없다.
   */
  useEffect(() => {
    if (route.tab === "mini") return;
    /*
     * 2026-09-02 — 판정을 `hotkey.ts` 로 옮기고 **보드 새창**을 같은 리스너에 얹었다.
     * 연타(m 세 번)는 누른 시각을 기억해야 해서 판정기가 상태를 든다 — 그래서 한 번
     * 만들어 두고 리스너 안에서 계속 부른다. 설정은 `get` 으로 매번 읽으니 설정
     * 화면에서 바꾸면 다음 키부터 새 조합으로 듣는다.
     *
     * 보드 새창 안에서는 보드 단축키를 안 듣는다 — 같은 이름의 창을 자기 자신에서
     * 열면 **자기가 새로고침**된다.
     */
    let cfg = readMiniConfig();
    const off = onMiniConfigChange(() => {
      cfg = readMiniConfig();
    });
    const isMini = createHotkeyMatcher(() => cfg.hotkey);
    const isBoard = createHotkeyMatcher(() => (boardWin ? "off" : cfg.boardHotkey));
    /* 주문 미니창 — 미니창 자신(#/mini)에서는 안 듣는다. 이미 그 창이다 */
    const isOrder = createHotkeyMatcher(() => (route.tab === "mini" ? "off" : cfg.orderHotkey));
    /*
     * 사이드바 보이기·숨기기 (2026-09-04) — 벤티지: "[ 세 번은 보이기, ] 세 번은 숨기기".
     * 판정기는 설정을 `get` 으로 매번 읽으므로 여기서 최신 값을 들여다본다 —
     * ref 로 읽어야 설정을 바꿔도 리스너를 다시 걸 필요가 없다.
     */
    const isShowSide = createHotkeyMatcher(() => appearanceRef.current.sidebarShowKey);
    const isHideSide = createHotkeyMatcher(() => appearanceRef.current.sidebarHideKey);
    const onKey = (e: KeyboardEvent) => {
      if (isMini(e)) {
        e.preventDefault();
        openMini();
        return;
      }
      if (isBoard(e)) {
        e.preventDefault();
        openBoardWin();
        return;
      }
      if (isOrder(e)) {
        e.preventDefault();
        openMiniOrder();
        return;
      }
      /* 보이기 = 자동숨김 끄기. 이미 붙어 있으면 아무 일도 없다(누른 티는 안 난다) */
      if (isShowSide(e)) {
        e.preventDefault();
        appearanceRef.current.set({ sidebarAuto: false });
        return;
      }
      if (isHideSide(e)) {
        e.preventDefault();
        appearanceRef.current.set({ sidebarAuto: true });
        /* 드로어가 열려 있었다면 같이 닫는다 — 숨기랬는데 덮개가 남으면 안 숨은 것이다 */
        setNavOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
    // openMini·openBoardWin 은 안정적(참조만 씀) — route.tab 이 mini 로/에서 바뀔 때만 다시 건다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.tab, boardWin]);

  /** 메뉴 클릭 공통 — 미니창은 팝업, Ctrl/휠 클릭은 새 브라우저 탭, 나머지는 전환 */
  function navClick(e: React.MouseEvent, key: Tab) {
    if (key === "mini") {
      openMini();
      return;
    }
    if (key === "boardWin") {
      openBoardWin();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      openInNewTab(key);
      return;
    }
    go(key);
  }

  // 드로어가 열려 있을 때 배경 스크롤 방지
  useEffect(() => {
    document.body.style.overflow = navOpen ? "hidden" : "";
    /* 서랍이 열리면 떠 있던 판(알림 등)은 닫힌다 — 둘이 겹쳐 뜰 이유가 없다 (2026-09-09) */
    if (navOpen) window.dispatchEvent(new CustomEvent("vntg:nav-open"));
    return () => {
      document.body.style.overflow = "";
    };
  }, [navOpen]);

  /*
   * 미니창(#/mini) — 사이드바 없이 종목 조회 전용 화면만 그린다.
   * 훅은 전부 위에서 이미 돌았으므로 여기서 갈라져도 순서가 안 흔들린다.
   */
  /*
   * 버즈 원문 창(#/buzzSource?term=…) — 사이드바 없이 **글만** 그린다 (2026-08-31).
   * 미니창과 같은 자리에서 갈라진다. 훅은 위에서 다 돌았으니 순서가 안 흔들린다.
   */
  /*
   * **새 번들 알림줄은 곁창에도 있어야 한다** (2026-12-01 — 벤티지: "미니창에서 시세분석
   * 붙여있는데 거기서 종목 클릭하니깐 종목상세가 구버전으로 나오더라").
   *
   * 구버전이 맞았다. 미니창·보드창·버즈창·분석창은 아래에서 **본창 `return` 앞에 갈라져**
   * 나가는데, 알림줄이 본창 쪽에만 박혀 있었다. 그래서 그 창들은 **새 번들이 올라온 것을
   * 영영 모른다** — 열어 둔 채로 두는 창이라(옆 모니터) 하루 종일 옛 코드가 돈다.
   * 하룻밤에 배포를 열 번 하면 미니창만 아침 코드를 들고 있는 셈이다.
   *
   * 한 번 만들어 다섯 갈래가 **같은 것을 쓴다.** 창마다 따로 적으면 또 한 곳이 빠진다.
   */
  const buildBar = build.stale ? (
    <div className="build-bar" role="status">
      {/*
        폰에서는 뒷말을 접는다 (2026-09-04) — 벤티지: "모바일에서는 폰트가 많아서인지
        깨져 가지고 되게 큰 동그라미로 글자가 튀어나와 있어." 알약 모양(radius 999px)에
        긴 문장이 두세 줄로 접히면서 커다란 덩어리가 됐다. 폰은 「새 버전이 올라왔어」까지만.
        미니창도 좁으니 같은 규칙에 걸려 짧게 뜬다.
      */}
      <span className="build-msg">
        새 버전이 올라왔어<span className="build-long"> — 새로고침해야 새 기능이 보인다</span>
      </span>
      <button type="button" onClick={() => window.location.reload()}>새로고침</button>
      <button type="button" className="x" onClick={build.dismiss} title="나중에">✕</button>
    </div>
  ) : null;

  if (route.tab === "buzzSource") {
    return (
      <div className="mini-root">
        {buildBar}
        <BuzzSourcePage />
      </div>
    );
  }

  /*
   * 보드 새창(#/board?win=1) — 사이드바 없이 **보드만** 그린다 (2026-09-02).
   *
   * 여기서 종목을 고르면 이 창이 아니라 **연 창(opener)** 이 그 종목으로 간다 —
   * 보드 창은 보드로 남아야 옆 모니터에 둔 뜻이 있다. 연 창이 닫혔으면 이 창에서 연다.
   */
  /* 분석 새 창 — 사이드바 없이 분석만. 옆 모니터에 두라고 만든 창이다 */
  if (simWin) {
    return (
      <div className="mini-root">
        {buildBar}
        <SimAnalysisWindow ruleId={simWin.rule} days={simWin.days} />
      </div>
    );
  }

  if (boardWin) {
    const toOpener = (code: string, name: string) => {
      const op = window.opener as Window | null;
      if (op && !op.closed) {
        /* 종목 상세는 어느 탭 위에서든 뜨는 모달이라 **연 창이 보던 탭을 그대로** 두고 종목만 얹는다 */
        const curTab = op.location.hash.replace(/^#\/?/, "").split("?")[0] || "briefing";
        const params = new URLSearchParams({ code, name });
        op.location.hash = `#/${curTab}?${params.toString()}`;
        op.focus();
        focus.publish(code, name);
        return;
      }
      onSelectStock(code, name);
    };
    return (
      <div className="mini-root">
        {buildBar}
        <BoardPage onSelectStock={toOpener} />
      </div>
    );
  }

  if (route.tab === "mini") {
    return (
      <>
        {/*
          **미니창도 잠근다** (2026-09-09 — 벤티지 "미니창도 ctrl + q 누르면 잠기게 해줘").
          `useScreenLock` 은 위에서 이미 돌고 있어 단축키는 미니창에서도 들렸다 —
          그런데 덮개(`ScreenLock`)가 본창 갈래에만 있어서 **잠겼는데 아무 일도 안 났다.**
          미니창이야말로 곁에 띄워 두는 창이라 자리를 뜰 때 가려져야 하는 쪽이다.
        */}
        {lock.locked && <ScreenLock onUnlock={lock.unlock} />}
        {buildBar}
        <MiniPage
          stock={route.stock}
          onSelect={(code, name) => navigate({ stock: { code, name } })}
          onClear={() => navigate({ stock: null })}
        />
      </>
    );
  }

  return (
    <div className="layout">
      {/*
        잠금은 **맨 앞에** 둔다. 뒤 화면을 완전히 덮어야 가리는 뜻이 있다.
        반투명이면 계좌 잔고가 비친다.
      */}
      {lock.locked && <ScreenLock onUnlock={lock.unlock} />}
      {/* 체결 토스트 — 잠금보다 뒤, 본문보다 앞. 잠긴 화면 위에 체결 내용이 뜨면 안 된다 */}
      {!lock.locked && <NotifyToasts />}
      {/* 엑셀 껍데기 — 리본·행번호·시트탭. 잠금보다는 뒤, 본문보다는 앞 */}
      {excel && (
        <ExcelChrome
          sheets={sheets}
          current={tab}
          onGo={(k) => go(k as Tab)}
          onMenu={() => setNavOpen(true)}
        />
      )}
      {/*
        **메모 모드의 껍데기는 걷어냈다** (2026-10-22 — 벤티지: "메모모드 들어가면 탭이
        안보이니깐 답답하다 맨위에 저 메모라고 쓴거 지우고 그냥 메모모드에서도 다른데랑
        똑같이 화면구성 나오게 해줘 색감만 메모모드인걸로 하고 말야").

        「‹ 폴더 / 메모 / 완료」 머리줄과 제목 줄이 102px 를 먹으면서 **인앱 탭 띠를
        그대로 덮고 있었다.** 10/16 에 시트가 떠 있는 동안만 치웠는데, 가려지는 것은
        시트일 때만이 아니었다.

        남는 것은 **색감**(`html` 에 grayscale + 종이 톤)뿐이다. 위장의 값어치 대부분은
        거기서 나오고 — 폰을 곁눈질해서 알아보는 것은 빨강·파랑 숫자판이지 머리줄 글자가
        아니다 — 가짜 머리줄은 **쓰던 길을 막는 값**만 치르고 있었다.

        나가는 길은 메뉴의 「메모 모드 끄기」다. 이제 탭 띠·모바일 헤더·메뉴 단추가 평소대로
        서 있으므로 그 길이 늘 열려 있다(아래 `disguised` 에서 note 를 뺀 것도 그 때문).
      */}

      {/*
        메뉴 여는 동그란 버튼.

        **`.main` 밖에 둔다.** 안에 두면 `.main` 이 만든 쌓임 맥락에 갇혀서,
        버튼의 z-index 를 아무리 올려도 바깥의 엑셀 껍데기 아래로 칠해진다 —
        실제로 그래서 엑셀 모드 왼쪽 위에서 버튼이 사라졌다.

        **엑셀 모드에서는 아예 안 띄운다.** 동그란 플로팅 버튼은 엑셀에 없는 물건이라,
        리본을 아무리 잘 그려도 그것 하나로 위장이 깨진다. 그 모드에서는 리본의
        「파일」 탭이 같은 일을 한다.

        **끌 수도 있다** (2026-10-15, 설정 「메뉴 버튼」). 폰에서는 본문 오른쪽 아래를
        가리는 일이 있는데, 이 버튼이 메뉴로 가는 **유일한 길이 아니라서** 꺼도 된다 —
        모서리에서 안쪽으로 밀면(`useEdgeSwipe`) 같은 메뉴가 민 쪽에서 나온다.
      */}
      {!disguised && appearance.navFab && (
        <CornerToggle
          onOpen={() => setNavOpen(true)}
          label="메뉴 열기"
          side={appearance.navSide}
          onSide={(s) => appearance.set({ navSide: s })}
        />
      )}
      <aside className={`sidebar${navOpen ? " open" : ""}${navOpen && navFrom ? ` from-${navFrom}` : ""}`}>
        {/* 회사에서도 열기 때문에 이름을 중립적으로 둔다 */}
        <div className="sidebar-brand">
          VNTG
          {/*
            미니창 — **이름 옆** (2026-09-09, 벤티지: "저기 빨간색 친 부분에 미니창 열기
            버튼 하나 만들자. 어디서든 열수있게").

            같은 것이 맨 아래 「도구」에도 있다. 그런데 미니창은 **보던 화면을 떠나지 않고**
            곁에 띄우는 창이라, 쓰고 싶어지는 순간은 늘 다른 일을 하던 중이다. 그때마다
            메뉴를 끝까지 내려야 했다 — 항목이 마흔 줄이 넘는다.

            아래 것을 옮기지 않고 **둘 다 둔다.** 아래는 「도구 목록에서 찾는 길」이고
            여기는 「손이 먼저 가는 길」이다. 여는 함수(`openMini`)는 하나라 갈릴 것이 없다.
          */}
          <button
            type="button"
            className="brand-mini"
            onClick={() => openMini()}
            title="미니창 열기 — 보던 화면은 그대로 두고 곁창으로 종목을 봅니다"
            aria-label="미니창 열기"
          >
            🪟
          </button>
        </div>
        <nav className="sidebar-nav">
          {favorites.length > 0 && (
            <div className="nav-group nav-fav">
              <div className="nav-group-label">자주 쓰는 메뉴</div>
              {favEntries.map((e) =>
                e.type === "sec" ? (
                  /*
                   * 섹션 구분 — 설정에서 끼워 넣은 소제목.
                   * 색을 정했으면 글자와 밑줄에 같이 입힌다. 색이 없으면 메뉴 항목과
                   * 구분이 안 돼서 그냥 또 하나의 메뉴처럼 보였다 (2026-08-28).
                   */
                  <div
                    className={`nav-fav-sec${e.color ? " tinted" : ""}`}
                    key={e.key}
                    style={e.color ? { color: e.color, borderColor: e.color } : undefined}
                  >
                    {e.name}
                  </div>
                ) : (
                  <button
                    key={`fav-${e.key}`}
                    className={`nav-item${tab === e.key ? " active" : ""}`}
                    onClick={(ev) => navClick(ev, e.item.key)}
                    onAuxClick={(ev) => {
                      if (ev.button === 1) openInNewTab(e.item.key);
                    }}
                    title="Ctrl+클릭 또는 휠 클릭: 새 브라우저 탭으로 — 보던 화면이 유지됩니다"
                  >
                    <span className="nav-icon" aria-hidden="true">{e.item.icon}</span>
                    {/* nav-label 로 감싼다 — 맨 텍스트면 말줄임·정렬이 본 메뉴와 달라진다 */}
                    <span className="nav-label">{e.item.label}</span>
                    {e.key === "superSignal" && superUD && (
                      <em className="nav-ud" title="추적 중 종목의 당일 상승/하락">
                        <span className="positive">▲{superUD.up}</span>
                        <span className="negative">▼{superUD.down}</span>
                      </em>
                    )}
                    {e.key === "listTrack" && listUD && (
                      <em className="nav-ud" title="추적 중 종목의 당일 상승/하락">
                        <span className="positive">▲{listUD.up}</span>
                        <span className="negative">▼{listUD.down}</span>
                      </em>
                    )}
                    {navNOf(e.item.key) && <em className="nav-n">N</em>}
                  </button>
                ),
              )}
            </div>
          )}
          {menu.map((g) => (
            <div
              className={`nav-group${navFolded(g.group) ? " folded" : ""}`}
              key={g.group}
              style={{ "--accent": g.accent } as CSSProperties}
            >
              {/*
                그룹 접기 (2026-08-27 — "메뉴가 너무 많아졌으니 접었다 펼 수 있게").
                라벨을 누르면 접힌다. 접힌 채로도 **지금 활성인 항목은 보인다** —
                내가 어디 있는지까지 숨기면 길을 잃는다. 상태는 기기별(localStorage).
              */}
              <button
                type="button"
                className="nav-group-label nav-group-toggle"
                onClick={() => toggleNavFold(g.group)}
                title={navFolded(g.group) ? "펼치기" : "접기"}
              >
                {g.label}
                <span className="nav-fold-caret">{navFolded(g.group) ? "▸" : "▾"}</span>
              </button>
              {g.items
                .filter((item) => !navFolded(g.group) || tab === item.key)
                .map((item) => (
                <button
                  key={item.key}
                  className={`nav-item${tab === item.key ? " active" : ""}`}
                  onClick={(e) => navClick(e, item.key)}
                  onAuxClick={(e) => {
                    if (e.button === 1 && !POPUP_KEYS.has(item.key)) openInNewTab(item.key);
                  }}
                  title={
                    item.key === "mini"
                      ? "작은 팝업 창으로 종목을 조회합니다 — 보던 페이지는 그대로"
                      : item.key === "boardWin"
                        ? "보드를 새 창으로 띄웁니다 — 거기서 고른 종목은 이 창이 보여줍니다"
                        : "Ctrl+클릭 또는 휠 클릭: 새 브라우저 탭으로 — 보던 화면이 유지됩니다"
                  }
                >
                  <span className="nav-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="nav-label">{item.label}</span>
                  {item.key === "superSignal" && superUD && (
                    <em className="nav-ud" title="추적 중 종목의 당일 상승/하락">
                      <span className="positive">▲{superUD.up}</span>
                      <span className="negative">▼{superUD.down}</span>
                    </em>
                  )}
                  {item.key === "listTrack" && listUD && (
                    <em className="nav-ud" title="추적 중 종목의 당일 상승/하락">
                      <span className="positive">▲{listUD.up}</span>
                      <span className="negative">▼{listUD.down}</span>
                    </em>
                  )}
                  {navNOf(item.key) && <em className="nav-n">N</em>}
                </button>
              ))}
            </div>
          ))}

          {/*
            도구 버튼들 — 원래 사이드바 맨 바닥(margin-top: auto)에 붙여 뒀는데,
            PC처럼 세로가 긴 화면에선 메뉴와 뚝 떨어져 손이 안 갔다(2026-08-26).
            설정 그룹 바로 아래로 올려 메뉴 흐름 안에서 같이 스크롤되게 한다.
          */}
          <div className="nav-group">
            <div className="nav-group-label">도구</div>
            {/*
              연동은 **보내는 창에서도 켜야** 한다. 받는 창만 켜 두고 왜 안 되냐고
              하기 쉬운 자리라, 켜져 있을 때 눈에 띄게 표시한다.
            */}
            <button
              className={`nav-item foot-btn${focus.on ? " active" : ""}`}
              onClick={() => focus.toggle(!focus.on)}
              title={focus.on ? "종목 연동 끄기" : "종목 연동 켜기 — 다른 창과 종목을 맞춥니다"}
            >
              <span className="nav-icon">📡</span>
              <span className="nav-label">{focus.on ? "종목 연동 켜짐" : "종목 연동"}</span>
            </button>
            {/*
              ⚠️ **종목상세 옛/새 모양 스위치는 설정 › 화면으로 옮겼다** (2026-11-05).
              여기 있던 까닭은 읽기·엑셀과 같았다(보다가 답답해서 바꾸는 것). 그런데 3주
              써 보니 **날마다 쓰는 자리에 날마다 안 쓰는 스위치**였고, 무심코 눌린 값이
              그 기기에만 남아 「회사에서만 옛 화면」이 됐다. 자세한 사정은 위 `wideStock`.
            */}
            {/*
              읽기 모드도 **여기서 바로** (2026-10-07). 벤티지: "설정에서 읽기모드도 여기에
              넣어줘 엑셀모드 위쪽에 넣어줘 바로 설정할 수 있게".

              엑셀·메모와 같은 이유다 — 긴 글(뉴스·공시·복기 노트·가이드)을 만났을 때
              켜는 것이라, 설정 화면까지 들어갔다 와야 하면 정작 그 순간에 안 쓰게 된다.
              되돌리는 방식도 같다(직전 다크/라이트를 기억).
            */}
            <button
              className="nav-item foot-btn"
              onClick={() =>
                appearance.set({ theme: reading ? (prevTheme.current ?? "dark") : "reading" })
              }
              title={reading ? "읽기 모드 끄기" : "읽기 모드 — 긴 글을 오래 읽을 때"}
            >
              <span className="nav-icon">📖</span>
              <span className="nav-label">{reading ? "읽기 모드 끄기" : "읽기 모드"}</span>
            </button>
            {/*
              엑셀 모드는 **급할 때 눌러야** 뜻이 있다. 설정 화면까지 들어가야 한다면
              정작 필요한 순간에 못 쓴다. 직전 테마를 기억해 두고 되돌린다 —
              껐을 때 늘 다크로 가면 라이트를 쓰던 사람은 매번 다시 고쳐야 한다.
            */}
            <button
              className="nav-item foot-btn"
              onClick={() =>
                appearance.set({ theme: excel ? (prevTheme.current ?? "dark") : "excel" })
              }
              title={excel ? "엑셀 모드 끄기" : "엑셀 모드"}
            >
              <span className="nav-icon">📊</span>
              <span className="nav-label">{excel ? "엑셀 모드 끄기" : "엑셀 모드"}</span>
            </button>
            {/* 메모 모드 — 폰용 위장. 같은 자리에 같은 방식으로 (2026-09-07) */}
            <button
              className="nav-item foot-btn"
              onClick={() =>
                appearance.set({ theme: note ? (prevTheme.current ?? "dark") : "note" })
              }
              title={note ? "메모 모드 끄기" : "메모 모드"}
            >
              <span className="nav-icon">📝</span>
              <span className="nav-label">{note ? "메모 모드 끄기" : "메모 모드"}</span>
            </button>
            {/*
              누르면 **바로** 잠긴다. 예전엔 비밀번호를 안 정했으면 설정으로 보냈는데,
              자리를 뜨려고 누른 사람에게 설정 화면을 띄우는 건 아무 도움이 안 된다.
              비밀번호가 네 자리로 고정되면서 그 갈림길 자체가 없어졌다.
            */}
            <button className="nav-item foot-btn lock-btn" onClick={lock.lock} title="화면 잠그기">
              <span className="nav-icon">🔒</span>
              <span className="nav-label">화면 잠그기</span>
            </button>
          </div>
        </nav>
      </aside>

      {/* 맨 위로 — 길게 내려간 화면에서만 뜬다. 어느 메뉴에서든 같은 자리 (2026-08-29) */}
      <ScrollTopButton />

      {navOpen && (
        <div
          className="nav-backdrop"
          onClick={() => {
            setNavOpen(false);
    setNavFrom(null);
            setNavFrom(null); // 다음에 ☰ 로 열면 설정값 자리로 돌아간다
          }}
        />
      )}

      <div className="main">
        {/*
          맨 윗줄 하나 (2026-09-10 — 벤티지: "시계를 좀 줄이고 내가 체크한 저것들을 위로 올리면 어때?
          모바일 모드에서만 pc모드도 되면 좋고"). 폰에서 머리(제목·시계)와 아이콘 줄(🔍🔔●●🧹)이 두 줄이던 걸
          **한 줄**로 — 아이콘이 앞, 시계는 작게 오른쪽 끝. 제목은 탭 줄이 이미 말해 주므로 뺀다.
          PC 도 같은 줄이다(머리글은 원래 안 보였고, 시계만 오른쪽 끝에 작게 얹힌다).
          어느 화면에서든 종목으로 바로 — 접혀 있으면 한 줄이다. 우측엔 탭 모두 닫기(탭이 쌓였을 때만).
        */}
        <div className="top-strip" ref={stripRef}>
          <div className="qss-row">
            <QuickStockSearch onPick={onSelectStock} />
            {/*
              알림 종 (2026-08-31) — 검색창과 **같은 줄**에 둔다. 벤티지가
              「검색하면 밑에 나오는 창처럼」이라고 한 그 모양을 그대로 쓰려는 것이라,
              두 드롭다운이 나란히 있는 편이 읽기도 낫다.
            */}
            <NotifyBell />
            {/* 코스피·코스닥 + 상승/하락 종목수 + 시장 신호등 — 종 옆 빈자리 (2026-09-02). 누르면 시황 */}
            <HeaderTicker onGo={() => go("overview")} />
            {/* 네이버 AI 시황 🤖 (2026-09-17) — 지수 단추 옆. 어느 화면에서든 한 번 눌러 최근 여섯 개, 새 글이면 NEW */}
            <NaverBriefingBell />
            {/*
              실시간 표시 (2026-09-04) — **어느 화면에서든 같은 자리**에 둔다.
              멈춘 값으로 주문을 내는 것이 이 도구에서 가장 비싼 실수라, 값이 아니라
              **값의 출처**를 늘 눈에 둔다. 종목을 보고 있으면 그 종목 기준으로 판단한다.
            */}
            <LiveDot code={selected?.code} name={selected?.name} />
            {openTabs.length > 1 && (
              <button
                className="qss-close-tabs"
                onClick={closeAllTabs}
                title="열려 있는 탭을 모두 닫습니다 — 지금 화면만 남아요"
              >
                🧹<span className="qss-close-label"> 탭 모두 닫기</span> ({openTabs.length})
              </button>
            )}
            {/*
              **서버 메모리** (2026-10-08) — 벤티지: "모니터 3개에 보드 창을 연동해서 쓰고…
              캐시 지우기나 메모리 비우기 같은 버튼을 만들던가".

              보드를 세 창에 띄우고 종목연동을 쓰면 종목 하나에 화면 셋이 같은 길을 동시에
              연다. 요청이 3배라 봉우리도 3배다. 자동 복구는 78% 를 넘어야 도는데 그 아래에서도
              굼뜬 구간이 있어서, **눈으로 보고 직접 누를 자리**를 늘 보이는 곳에 둔다.
              설정까지 들어가야 하면 정작 굼뜰 때 못 쓴다 — 엑셀 모드를 도구 칸에 꺼낸 것과 같은 이유다.
            */}
            <MemoryChip />
          </div>
          <header className="mobile-header">
            <span className="mobile-title">{tabLabel(tab)}</span>
            {/* 시각 — 작게, 오른쪽 끝 (2026-09-10 벤티지: "시간을 맨 위에 써줘 강조표시로" → "시계를 좀 줄이고") */}
            <MobileClock />
          </header>
        </div>

        {/*
          읽기 모드(2026-09-19)가 **글이 주인공인 화면에만** 조판을 걸 수 있게 표식을 단다.
          다른 테마에서는 아무 일도 하지 않는다 — `reading.css` 만 이 속성을 본다.
        */}
        <div className="main-inner" {...(READING_TABS.has(tab) ? { "data-read": "1" } : {})}>
          {/* 인증이 끊기면 앱 전체가 값을 못 받는다 — 화면을 옮겨도 계속 보여야 한다 */}
          <AuthExpiredBar />

          {/* 돌고 있는 작업 — 어느 화면에 있든 뜬다 */}
          <RunningJobsBar />

          {/*
            인앱 탭바 (2026-08-26) — 연 메뉴들이 브라우저 탭처럼 쌓인다.
            탭이 하나면 안 그린다 — 기능을 안 쓰는 사람에게는 예전 화면 그대로다.
            상한이 없어지며 넘칠 수 있게 됐다(2026-08-27) — 종목상세와 같은
            TabScroller 로 휠 가로 스크롤·좌우 버튼·활성 탭 끌어오기를 준다.
          */}
          {openTabs.length > 1 && (
            <TabScroller className="app-tabs" activeKey={tab}>
              {openTabs.map((t) => (
                <span
                  key={t}
                  className={`app-tab${t === tab ? " active" : ""}${tabDrag.cls(t)}`}
                  {...tabDrag.props(t)}
                >
                  <button className="app-tab-go" onClick={() => go(t)} title={tabLabel(t)}>
                    {tabLabel(t)}
                  </button>
                  <button
                    className="app-tab-x"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(t);
                    }}
                    title="탭 닫기"
                  >
                    ×
                  </button>
                </span>
              ))}
            </TabScroller>
          )}

          {/*
            열린 탭들을 **전부 마운트한 채** 활성만 보인다 — 상태(스크롤·필터·입력)가 산다.
            화면 하나가 터져도 앱이 통째로 내려앉지 않게 탭마다 ErrorBoundary 로 감싼다.
            숨은 탭의 실시간은 TabActiveContext=false 를 본 useRealtime 이 놓는다.
          */}
          {(openTabs.includes(tab) ? openTabs : [...openTabs, tab]).map((t) => (
            <div key={t} className="app-tabpane" hidden={t !== tab}>
              <TabActiveContext.Provider value={t === tab}>
                {/* 화면 안의 큰 제목도 바꾼 이름을 따른다 — 아이콘은 화면이 제 것을 쓴다 */}
                <TabTitleContext.Provider value={TAB_PARTS[t] ? label(t, TAB_PARTS[t].label) : null}>
                  <ErrorBoundary where={tabLabel(t)} resetKey={t}>
                    {renderPage(t)}
                  </ErrorBoundary>
                </TabTitleContext.Provider>
              </TabActiveContext.Provider>
            </div>
          ))}
        </div>
      </div>

      {/*
        시트를 안 띄우는 두 화면:
          · 개별종목분석 — 종목을 페이지 안에서 직접 보여준다
          · 종목발굴 — 상세를 인라인으로 펼쳐 놓은 화면이라 덮으면 방해다 (2026-09-01)
      */}
      {selected && tab !== "stockAnalysis" && tab !== "discovery" && (
        <ErrorBoundary where="종목 상세" resetKey={selected.code}>
        <StockDetail
          code={selected.code}
          name={selected.name}
          onClose={() => navigate({ stock: null })}
          onSelectStock={onSelectStock}
          wide={wideStock}
        />
        </ErrorBoundary>
      )}

      {/* 시스 — 어느 화면에서든 우하단. 설정 › 화면에서 끌 수 있다 (2026-09-03) */}
      <ErrorBoundary where="시스" resetKey="sys">
        <SysAssist focus={selected ? { code: selected.code, name: selected.name } : null} onSelectStock={onSelectStock} />
      </ErrorBoundary>

      {buildBar}
    </div>
  );
}
