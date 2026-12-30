import { useEffect, useState } from "react";
import { FONTS, FONT_SCALES, GLOBAL_KEY, useAppearance, WIDTHS } from "../useAppearance";
import { setWideStock, useWideStock } from "../useWideStock";
import { SIDEBAR_HOTKEYS, type Hotkey } from "../hotkey";
import { AboutPanel } from "../components/AboutPanel";
import { pushGlobalSnapshot, setPref } from "../prefs";
import { api, fmtNum, type ProviderUsage, type UsageTotals } from "../api";
import { useTabActive } from "../tabActive";
import { RefreshBar } from "../components/RefreshBar";
import { AiModelPanel } from "../components/AiModelPanel";
import { AlertConfigPanel } from "../components/AlertConfigPanel";
import { NotifySoundPanel } from "../components/NotifySoundPanel";
import { KeywordAlertPanel } from "../components/KeywordAlertPanel";
import { DisclosureAlertPanel } from "../components/DisclosureAlertPanel";
import { PickAutoPanel } from "../components/PickAutoPanel";
import { CollapsibleCard } from "../components/CollapsibleCard";
import { ReportSchedulePanel } from "../components/ReportSchedulePanel";
import { ChartConfigPanel } from "../components/ChartConfigPanel";
import { MenuOrderPanel } from "../components/MenuOrderPanel";
import { CardOrderPanel } from "../components/CardOrderPanel";
import { ScreenLockPanel } from "../components/ScreenLockPanel";
import { MENU_ITEMS } from "../App";
import { HomeTabPanel } from "../components/HomeTabPanel";
import { ChannelCollectPanel } from "../components/ChannelCollectPanel";
import { SignalConfigPanel } from "../components/SignalConfigPanel";
import { RegimePanel } from "../components/RegimePanel";
import { LeaderConfigPanel } from "../components/LeaderConfigPanel";
import { TelegramOverviewPanel } from "../components/TelegramOverviewPanel";
import { SubTabOrderPanel } from "../components/SubTabOrderPanel";
import { MiniConfigPanel } from "../components/MiniConfigPanel";
import { CondAutoConfigPanel } from "../components/CondAutoConfigPanel";
import { LoginSettingsPanel } from "../components/LoginSettingsPanel";
import { McpConnectPanel } from "../components/McpConnectPanel";
import { RiverWritePanel } from "../components/RiverWritePanel";
import { BuzzConfigPanel } from "../components/BuzzConfigPanel";
import { NaverSyncPanel } from "../components/NaverSyncPanel";
import { DataRetentionPanel } from "../components/DataRetentionPanel";
import { UniversePanel } from "../components/UniversePanel";
import { AfterClosePanel } from "../components/AfterClosePanel";
import { LedgerResetPanel } from "../components/LedgerResetPanel";
import { LedgerArchivePanel } from "../components/LedgerArchivePanel";
import { RealtimeStatusPanel } from "../components/RealtimeStatusPanel";
import { SysConfigPanel } from "../components/SysConfigPanel";

interface KeyInfo {
  name: string;
  configured: boolean;
}

/** 사용률에 따라 색을 바꿔 한도 임박을 눈에 띄게 */
function rateColor(rate: number | null): string {
  if (rate === null) return "var(--muted)";
  if (rate >= 90) return "var(--red)";
  if (rate >= 70) return "#f5c542";
  return "var(--green)";
}

/**
 * 설정 탭.
 *
 * 카드 열한 개가 한 화면에 쌓여 있으니 찾는 게 일이었다. 성격이 전혀 다른 것들이
 * 섞여 있었다 — 화면 꾸미기와 API 비용을 같은 목록에서 스크롤로 찾을 이유가 없다.
 */
type SettingsTab = "display" | "analysis" | "publish" | "cost" | "archive" | "security" | "about";

const SETTINGS_TABS: { key: SettingsTab; label: string; hint: string }[] = [
  { key: "display", label: "화면", hint: "메뉴 순서 · 테마 · 글꼴" },
  { key: "analysis", label: "분석 기준", hint: "신호등 기준 · 주도주/교차 기준 · AI 모델" },
  { key: "publish", label: "발행·알림", hint: "리포트 일정 · 채널 수집 · 시그널" },
  { key: "cost", label: "비용·상태", hint: "AI 비용 · API 사용량 · 키 상태" },
  /* 보관함 (2026-09-02) — 선 긋기로 보관한 옛 원장을 옛 기준값과 함께 계속 쫓아간다 */
  { key: "archive", label: "보관함", hint: "선 긋기로 보관한 옛 편입 — 옛 기준도 지금 원장과 같은 자로 계속 쫓아간다" },
  /* 화면 잠금(가리개)과 달리 이쪽은 **서버로 들어오는 문**이라 따로 세운다 */
  { key: "security", label: "보안", hint: "로그인 · 2단계 인증 · 기기 관리 · 서버 문단속" },
  /* 정보 (2026-09-04) — 벤티지: "버전별로 기록 좀 해줘. 뭘 발행했고 했는지" */
  { key: "about", label: "정보", hint: "지금 돌고 있는 판 · 무엇을 언제 바꿨나" },
];

export function SettingsPage() {
  const appearance = useAppearance();
  /* 종목상세 모양 — App 과 **같은 값**을 본다 (어긋나면 `wide` prop 과 화면이 갈린다) */
  const wide = useWideStock();
  /** 전체 설정 저장/불러오기의 결과 한 줄 */
  const [globalMsg, setGlobalMsg] = useState<string | null>(null);
  const [tab, setTab] = useState<SettingsTab>("display");

  const [usage, setUsage] = useState<ProviderUsage[]>([]);
  const [day, setDay] = useState("");
  const [history, setHistory] = useState<{ day: string; counts: Record<string, number> }[]>([]);
  const [totals, setTotals] = useState<UsageTotals | null>(null);
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [isMock, setIsMock] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [u, h, k, t] = await Promise.all([
        api.apiUsage(),
        api.apiUsageHistory(14),
        api.apiKeys(),
        api.apiUsageTotals(30).catch(() => null),
      ]);
      setUsage(u.providers);
      setDay(u.day);
      setHistory(h.history);
      setTotals(t);
      setKeys(k.keys);
      setIsMock(k.isMock);
    } catch (err) {
      setError(err instanceof Error ? err.message : "알 수 없는 오류");
    } finally {
      setLoading(false);
    }
  }

  /* 숨은 탭에서는 안 묻는다 (2026-09-22) — 탭은 `display:none` 이라 열어 둔 수만큼 배가된다 */
  const tabActive = useTabActive();
  useEffect(() => {
    if (!tabActive) return;
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [tabActive]);

  return (
    <div>
      <nav className="detail-tabs">
        {SETTINGS_TABS.map((t) => (
          <button
            key={t.key}
            className={`detail-tab${tab === t.key ? " active" : ""}`}
            onClick={() => setTab(t.key)}
            title={t.hint}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <p className="page-note">{SETTINGS_TABS.find((t) => t.key === tab)?.hint}</p>

      {tab === "about" && <AboutPanel />}

      {/*
        시작 화면 (2026-11-16 — 벤티지: "시작화면이 왜 맨날 마켓 브리핑이야. 시황
        대시보드로 할 수 있게 해줘. 아니면 옵션에서 설정할 수 있게"). 메뉴 순서 바로
        위다 — 둘 다 「어느 화면을 얼마나 자주 보나」를 정하는 자리라 붙여 둔다.
      */}
      {tab === "display" && (
      <CollapsibleCard
        id="homeTab"
        scope="global"
        title="시작 화면"
        hint="앱을 처음 열 때 어느 메뉴로 갈지 — 주소에 화면이 적혀 있으면(새로고침·링크) 그쪽이 우선입니다."
      >
        <HomeTabPanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="menuOrder"
        scope="global"
        title="메뉴 순서·표시"
        hint="사이드바 메뉴를 원하는 순서로 바꾸고 안 쓰는 것은 숨깁니다."
      >
        <MenuOrderPanel items={MENU_ITEMS} />
      </CollapsibleCard>
      )}

      {/* 시스 도우미 (2026-09-03) — 켜기/끄기 · 기본 모드. 모델은 AI 모델 카드 */}
      {tab === "display" && (
      <CollapsibleCard
        id="sysAssist"
        scope="global"
        title="시스 (플로팅 도우미)"
        hint="우하단 💬 버튼 — 종목·시장·ETF·뉴스·텔레그램을 한 번에 긁어 보여주고, AI 모드는 정리까지."
      >
        <SysConfigPanel />
      </CollapsibleCard>
      )}

      {/*
        카드 배치는 여기 있어야 한다.
        예전엔 대시보드 탭 바에 「배치」 버튼이 늘 붙어 있었는데, 한 번 정하면 끝나는 값이
        매일 보는 화면의 맨 윗줄을 차지할 이유가 없다.
      */}
      {tab === "display" && (
      <CollapsibleCard
        id="cardOrder"
        scope="global"
        title="시황 카드 순서"
        hint="시황 대시보드의 카드를 원하는 차례로 놓습니다."
      >
        <CardOrderPanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="subTabOrder"
        scope="global"
        title="서브탭·섹션 순서"
        hint="각 메뉴의 서브탭과 데일리 리포트 섹션을 원하는 차례로 놓습니다."
      >
        <SubTabOrderPanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="miniConfig"
        scope="global"
        title="미니창 · 보드 새창"
        hint="미니창 상단 버튼 1~7에 어떤 화면을 물릴지, 미니창·보드 새창을 여는 단축키를 정합니다."
      >
        <MiniConfigPanel />
      </CollapsibleCard>
      )}

      {/* 조건식 자동 실행 (2026-10-26) — 분석 탭. 돌리는 일은 9/16 부터 있었고 손잡이가 없었다 */}
      {tab === "analysis" && (
      <CollapsibleCard
        id="condAuto"
        scope="global"
        title="조건식 자동 실행"
        hint="⏰ 켜 둔 조건식을 마감 뒤 한 바퀴 돌려 새로 걸린 종목만 알립니다. 켜고 끄기·돌릴 시각을 정합니다."
      >
        <CondAutoConfigPanel />
      </CollapsibleCard>
      )}

      {tab === "analysis" && (
      <CollapsibleCard
        id="buzzConfig"
        scope="global"
        title="버즈 · 키워드 흐름 기준"
        hint="텔레그램 버즈와 뉴스 키워드가 함께 쓰는 자 — 얼마나 예민하게 잡을지"
      >
        <BuzzConfigPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="naverSync"
        scope="global"
        title="네이버 동기화"
        hint="네이버에서 스스로 긁어오는 것들 — 목록 · 주기 · 끄기 · 지금 실행"
      >
        <NaverSyncPanel />
      </CollapsibleCard>
      )}

      {/*
        **신호등 모집단** (2026-09-01) — 어느 목록을 쓸지 사람이 고른다.

        벤티지: "신호등에 넣을 수 있는 그룹을 내가 고르는 거고, 고르고 나면
        신호등 찾기에서 그게 보이는 거지."

        「분석 기준」에 둔다 — 신호등 기준 바로 옆이라야 「무엇을, 어디서 찾나」가
        한자리에서 읽힌다.
      */}
      {tab === "analysis" && (
        <CollapsibleCard
          id="universePick"
          scope="global"
          title="신호등 모집단"
          hint="어느 목록에서 찾을까 · 목록마다 며칠 기준으로 볼까"
        >
          <UniversePanel />
        </CollapsibleCard>
      )}

      {tab === "cost" && (
      <CollapsibleCard
        id="realtimeStatus"
        scope="global"
        title="실시간 상태"
        hint="구독 · 받은 값 · 거절 — 「연결됨인데 값이 안 온다」를 여기서 봅니다"
      >
        <RealtimeStatusPanel />
      </CollapsibleCard>
      )}

      {/*
        **마감 뒤 정리** (2026-09-01) — 무엇이 언제 돌았고, 손으로 다시 돌린다.
        데이터 보관 바로 위에 둔다 — 「무엇이 쌓이나」와 「그게 언제 쌓이나」는 한 쌍이다.
      */}
      {tab === "cost" && (
        <CollapsibleCard
          id="afterClose"
          scope="global"
          title="마감 뒤 정리"
          hint="일봉 → 원장 → 장세 → 추적기 → 신호등 분석 → 슈퍼신호등 → 교차 → 수출입 → 실적 캐시 → 표본 (9단계) · 손으로도 돌린다"
        >
          <AfterClosePanel />
          <LedgerResetPanel />
        </CollapsibleCard>
      )}

      {/*
        **선 긋기는 보관함 맨 위에도** (2026-09-03 — 벤티지: "원장에 선긋기 기능이 안보이는데
        없앤건가?"). 없앤 게 아니라 비용·상태 › 마감 뒤 정리(접힌 카드) 안에만 있어서 못 찾았다.
        선을 그으면 여기(보관함)로 옮겨 오니 두 자리가 한 탭에 있는 게 맞다. 마감 뒤 정리에도 그대로 둔다.
      */}
      {tab === "archive" && (
        <CollapsibleCard
          id="ledgerReset"
          scope="global"
          title="원장에 선 긋기"
          hint="지금까지의 편입을 보관함으로 옮기고 새로 센다 — 기준을 바꿨을 때"
        >
          <LedgerResetPanel />
        </CollapsibleCard>
      )}
      {tab === "archive" && (
        <CollapsibleCard
          id="ledgerArchive"
          scope="global"
          title="원장 보관함"
          hint="선 긋기 전 편입들의 그 뒤 성적 · 그때의 신호등 옵션값 · 지금 원장과 나란히"
        >
          <LedgerArchivePanel />
        </CollapsibleCard>
      )}

      {tab === "cost" && (
      <CollapsibleCard
        id="dataRetention"
        scope="global"
        title="데이터 보관"
        hint="무엇이 얼마나 쌓였나 · 며칠까지 둘까 · 정리하면 얼마가 빠지나"
      >
        <DataRetentionPanel />
      </CollapsibleCard>
      )}

      {tab === "security" && (
      <CollapsibleCard
        id="loginAuth"
        scope="global"
        title="로그인"
        hint="이 서버에 들어오는 문입니다. 아이디·비밀번호와 새 기기 확인 방식을 정합니다."
      >
        <LoginSettingsPanel />
      </CollapsibleCard>
      )}

      {tab === "security" && (
      <CollapsibleCard
        id="mcpConnect"
        scope="global"
        title="클로드 연결"
        hint="클로드 앱이 이 앱의 시세·수급·뉴스를 읽게 하는 전용 통로입니다. 열쇠를 만들어야 열리고, 쓰기는 아래 「리버 쓰기 허용」에서 켠 것만 됩니다."
      >
        <McpConnectPanel />
      </CollapsibleCard>
      )}

      {tab === "security" && (
      <CollapsibleCard
        id="riverWrite"
        scope="global"
        title="리버 쓰기 허용"
        hint="리버(클로드)가 일지·관심종목·메모·설정을 고칠 수 있게 갈래별로 켭니다. 기본은 전부 꺼짐이고, 고친 것은 여기서 되돌립니다. 주문은 못 합니다."
      >
        <RiverWritePanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="screenLock"
        scope="device"
        title="화면 잠금"
        hint="자리를 비운 사이 화면을 가립니다. 이 기기에만 저장됩니다."
      >
        <ScreenLockPanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="chartConfig"
        scope="global"
        title="차트"
        hint="이동평균선·볼린저 밴드·매물대·말풍선을 내 방식대로 맞춥니다."
      >
        <ChartConfigPanel />
      </CollapsibleCard>
      )}

      {/*
        발송 전수 현황이 맨 위 (2026-08-26) — 텔레그램으로 나가는 여덟 갈래의 설정이
        설정·텔레그램 동향·.env 세 곳에 흩어져 있어, 「뭐가 어디로 가는지」부터
        한 자리에서 보이게 한다. 각 행이 해당 설정의 위치를 안내한다.
      */}
      {tab === "publish" && (
      <CollapsibleCard
        id="telegramOverview"
        title="텔레그램 발송 한눈에"
        hint="무엇이 언제 어느 방으로 가는지 — 발송 전체 지도"
        defaultOpen
      >
        <TelegramOverviewPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="reportSchedule"
        scope="global"
        title="리포트 발행 일정"
        hint="언제 몇 판을 낼지 직접 정합니다. 판을 추가·삭제할 수 있습니다."
      >
        <ReportSchedulePanel />
      </CollapsibleCard>
      )}

      {tab === "analysis" && (
      <CollapsibleCard
        id="aiModels"
        scope="global"
        title="AI 모델"
        hint="데일리 리포트·채널 요약에 어떤 모델을 쓸지 고릅니다."
      >
        <p className="page-note">
          용도마다 <b>호출 빈도가 달라서</b> 같은 모델이라도 월 비용이 몇 배씩 벌어집니다.
          품질이 중요한 것만 좋은 모델을 쓰고 나머지는 저렴한 쪽으로 두는 게 요령입니다.
        </p>
        <AiModelPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="channels"
        scope="global"
        title="구독 채널 수집 (텔레그램)"
        hint="구독 채널을 읽어 여러 채널이 동시에 말하는 것을 뽑아냅니다."
      >
        <p className="page-note">
          내가 구독 중인 텔레그램 채널을 읽어서 <b>여러 채널이 동시에 말하고 있는 것</b>을
          뽑아냅니다. 채널 하나가 떠드는 건 노이즈지만, 열 개가 같은 종목을 말하면 신호입니다.
        </p>
        <ChannelCollectPanel />
      </CollapsibleCard>
      )}

      {/* 체결 알림 — 이 기기에서 어떻게 울릴지 (2026-09-08). 텔레그램(어디로 보낼까)과 층이 다르다 */}
      {tab === "publish" && (
      <CollapsibleCard
        id="notifySound"
        scope="device"
        title="체결 알림 (이 기기)"
        hint="체결되면 화면에 띄우고 소리·진동으로 알립니다. 기기마다 따로 정합니다."
      >
        <NotifySoundPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="alerts"
        scope="global"
        title="관심종목 시그널 (텔레그램)"
        hint="장중에 관심종목이 조건에 걸리면 시그널 방으로 알립니다."
      >
        <p className="page-note">
          장중에 관심종목이 조건에 걸리면 텔레그램 시그널 방으로 알립니다.
          알림은 많아지면 무시하게 되므로, 기준값을 올려 <b>덜 울리게</b> 맞추는 게 요령입니다.
        </p>
        <AlertConfigPanel />
      </CollapsibleCard>
      )}

      {/* 2026-08-27 — 텔레그램 동향 메뉴에서 이사 온 설정들 ("설정이랑 기능이랑 섞여 있잖아") */}
      {tab === "publish" && (
      <CollapsibleCard
        id="tgKeyword"
        scope="global"
        title="내 관심 키워드 알림 (텔레그램)"
        hint="내 종목·키워드가 채널에서 언급되면 바로 알립니다."
      >
        <KeywordAlertPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="tgDisclosure"
        scope="global"
        title="공시 알림 (텔레그램)"
        hint="내 종목 공시가 뜨면 바로 알립니다."
      >
        <DisclosureAlertPanel />
      </CollapsibleCard>
      )}

      {tab === "publish" && (
      <CollapsibleCard
        id="tgPick"
        scope="global"
        title="채널 선별 발송 (텔레그램)"
        hint="AI 없이 원문 그대로 자동 발송 — 비용 없음."
      >
        <PickAutoPanel />
      </CollapsibleCard>
      )}

      {tab === "analysis" && (
      <CollapsibleCard
        id="signal"
        scope="global"
        title="신호등 기준"
        hint="종목명 옆 신호등이 켜지는 기준을 내 매매 기준에 맞춥니다."
      >
        <p className="page-note">
          종목명 옆 신호등이 어떤 기준으로 켜지는지 정합니다. 내 매매 기준을 여기에 적어두고,
          맞지 않으면 계속 고쳐가면서 쓰는 것이 이 기능의 목적입니다.
        </p>
        <SignalConfigPanel />
      </CollapsibleCard>
      )}

      {/*
        장세 점검 (2026-08-31) — 신호등 설정 **바로 아래**에 둔다. 기준을 정하는 자리와
        「그 기준이 아직 유효한가」를 묻는 자리가 떨어져 있으면 후자를 안 보게 된다.
      */}
      {tab === "analysis" && (
      <CollapsibleCard
        id="regime"
        scope="global"
        title="장세 점검 — 다시 손볼 때가 됐나"
        hint="시장의 폭·신고가 밀도·변동성을 재서 재정비 시점을 알려줍니다 (조회 0회)."
      >
        <RegimePanel />
      </CollapsibleCard>
      )}

      {tab === "analysis" && (
      <CollapsibleCard
        id="leader"
        scope="global"
        title="주도주·교차 신호 기준"
        hint="거래대금 문턱 · 모집단 · 급등/거래량 급증 기준"
      >
        <p className="page-note">
          「오늘 시장이 어디에 반응하나」를 고르는 숫자입니다. <b>주도주 탐색</b>만이 아니라
          신호등 찾기의 <b>교차 신호</b>와 마켓 브리핑의 주도 섹터가 전부 이 기준을 씁니다 —
          결과를 보는 자리와 기준을 정하는 자리가 멀어서 여기에도 두었습니다.
        </p>
        <LeaderConfigPanel />
      </CollapsibleCard>
      )}

      {tab === "display" && (
      <CollapsibleCard
        id="appearance"
        scope="device"
        title="화면 설정"
        hint="테마 · 글꼴 · 글자 크기 · 메뉴바 위치"
        defaultOpen
      >

        <div className="appearance-row">
          <span className="appearance-label">테마</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {([
              { key: "dark" as const, label: "다크" },
              { key: "light" as const, label: "라이트" },
              { key: "excel" as const, label: "엑셀" },
              { key: "note" as const, label: "메모" },
              { key: "reading" as const, label: "읽기" },
            ]).map((t) => (
              <button
                key={t.key}
                className={`filter-btn ${appearance.theme === t.key ? "active" : ""}`}
                onClick={() => appearance.set({ theme: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {appearance.theme === "reading" && (
          <div className="st-cfg-note">
            읽기 모드는 <b>오래 읽는 화면</b>을 위한 것입니다 — 종이빛 바탕에 먹빛 글자(순백·순흑을 피합니다),
            등락 빨강·파랑은 채도를 낮춰 표에서 숫자를 읽는 기능은 그대로 둡니다. <b>뉴스·공시 · 텔레그램 동향 ·
            데일리 리포트 · 복기 노트 · 가이드</b> 다섯 화면에서는 행간과 한 줄 길이(68자)까지 읽기용으로 바뀌고,
            시세분석·조건검색 같은 <b>표 화면은 지금 그대로</b>입니다.
          </div>
        )}
        {appearance.theme === "note" && (
          <div className="st-cfg-note">
            메모 모드는 <b>폰의 메모 앱</b>처럼 보이게 합니다 — 종이색 바탕, 그 기기의 시스템 글꼴,
            빨강·파랑은 색펜 톤. 위의 <b>‹ 폴더</b>가 메뉴를 열고 <b>완료</b>가 이 모드를 끕니다.
            메뉴 맨 아래 <b>📝</b> 버튼으로도 껐다 켤 수 있습니다. 엑셀 위장은 흔해졌고 폰에서
            엑셀을 보고 있는 것도 어색해서 만든 모드입니다.
          </div>
        )}
        {appearance.theme === "excel" && (
          <div className="st-cfg-note">
            엑셀 모드는 <b>리본·행번호·시트탭</b>까지 붙여 스프레드시트처럼 보이게 합니다.
            글꼴은 맑은 고딕으로 고정되고(고르신 글꼴은 그대로 저장돼 있습니다), 아래 시트 탭은
            <b> 자주 쓰는 메뉴</b>로 채워집니다. 메뉴 맨 아래 <b>📊</b> 버튼으로 바로 껐다 켤 수
            있습니다.
          </div>
        )}

        <div className="appearance-row">
          <span className="appearance-label">글꼴</span>
          <select
            className="group-select"
            style={{ maxWidth: 180 }}
            value={appearance.font}
            onChange={(e) => appearance.set({ font: e.target.value as typeof appearance.font })}
          >
            {FONTS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        </div>

        <div className="appearance-row">
          <span className="appearance-label">글자 크기</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {FONT_SCALES.map((sc) => (
              <button
                key={sc}
                className={`filter-btn ${appearance.fontScale === sc ? "active" : ""}`}
                onClick={() => appearance.set({ fontScale: sc })}
              >
                {sc}%
              </button>
            ))}
          </div>
        </div>

        <div className="appearance-row">
          <span className="appearance-label">메뉴바 위치</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {([
              { key: "left" as const, label: "왼쪽" },
              { key: "right" as const, label: "오른쪽" },
            ]).map((t) => (
              <button
                key={t.key}
                className={`filter-btn ${appearance.navSide === t.key ? "active" : ""}`}
                onClick={() => appearance.set({ navSide: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {/* 왜 있는 기능인지 적어 둔다 — 취향이 아니라 한 손 조작 때문이다 */}
        <div className="table-note">
          한 손으로 폰을 쥐면 엄지가 닿는 쪽이 정해져 있습니다. 오른쪽으로 옮기면
          드로어가 열리는 방향과 ☰ 버튼 자리도 같이 넘어갑니다.
        </div>

        {/*
          동그란 메뉴 버튼 켜고 끄기 (2026-10-15 — 벤티지: "어차피 드래그로도 되는데
          폰 같은 데서는 이게 좀 방해가 될 수도 있더라고").

          **바로 위 「메뉴바 위치」 밑에 둔다** — 같은 버튼 이야기라 떨어뜨리면 두 번
          찾게 된다.
        */}
        <div className="appearance-row">
          <span className="appearance-label">동그란 메뉴 버튼</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {([
              { key: true, label: "표시" },
              { key: false, label: "숨김" },
            ] as const).map((t) => (
              <button
                key={String(t.key)}
                className={`filter-btn ${appearance.navFab === t.key ? "active" : ""}`}
                onClick={() => appearance.set({ navFab: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="table-note">
          화면 구석에 뜨는 <b>☰</b> 버튼입니다. 숨겨도 메뉴는 그대로 열립니다 — 폰·태블릿은
          <b>화면 가장자리에서 안쪽으로 밀면</b> 민 쪽에서 나오고, PC 는 사이드바(자동숨김이
          아니면 늘 붙어 있습니다)와 위 단축키로 엽니다. 폰에서 본문 구석을 가릴 때 끄세요.
        </div>

        {/* 사이드바 자동숨김 (2026-08-25, PDF #2) — PC 에서도 드로어로 */}
        <div className="appearance-row">
          <span className="appearance-label">사이드바 자동숨김</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {([
              { key: false, label: "고정" },
              { key: true, label: "자동숨김" },
            ] as const).map((t) => (
              <button
                key={String(t.key)}
                className={`filter-btn ${appearance.sidebarAuto === t.key ? "active" : ""}`}
                onClick={() => appearance.set({ sidebarAuto: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="table-note">
          자동숨김을 켜면 PC 에서도 사이드바가 상시로 안 붙고 <b>◐ 버튼으로 여는
          드로어</b>가 됩니다 — 본문이 그만큼 넓어집니다. 시세분석처럼 열 많은 표를
          주로 볼 때 씁니다.
        </div>

        {/*
          사이드바 단축키 (2026-09-04) — 벤티지: "[ 이거 세 번은 사이드바 보이기,
          ] 이거 세 번은 사이드바 숨기기. 설정에도 넣어주고."
          토글 하나가 아니라 둘로 가른다: 지금 상태를 기억하지 않아도 손가락이 맞출 수 있다.
        */}
        <div className="appearance-row">
          <span className="appearance-label">사이드바 보이기 단축키</span>
          <select
            className="select"
            value={appearance.sidebarShowKey}
            onChange={(e) => appearance.set({ sidebarShowKey: e.target.value as Hotkey })}
          >
            {SIDEBAR_HOTKEYS.map((h) => (
              <option key={h.key} value={h.key}>
                {h.label}
              </option>
            ))}
          </select>
        </div>
        <div className="appearance-row">
          <span className="appearance-label">사이드바 숨기기 단축키</span>
          <select
            className="select"
            value={appearance.sidebarHideKey}
            onChange={(e) => appearance.set({ sidebarHideKey: e.target.value as Hotkey })}
          >
            {SIDEBAR_HOTKEYS.map((h) => (
              <option key={h.key} value={h.key}>
                {h.label}
              </option>
            ))}
          </select>
        </div>
        <div className="table-note">
          {SIDEBAR_HOTKEYS.find((h) => h.key === appearance.sidebarShowKey)?.hint}
          {" · "}
          입력창에 커서가 있을 땐 안 듣습니다. 시스에게 <b>"사이드바 숨겨줘"</b> ·{" "}
          <b>"사이드바 숨김취소"</b> 라고 해도 같은 일을 합니다.
        </div>

        {/* 인앱 탭바 고정 (2026-08-26) — 스크롤을 내려도 탭바가 따라온다 */}
        <div className="appearance-row">
          <span className="appearance-label">탭바 고정</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {([
              { key: true, label: "고정" },
              { key: false, label: "일반" },
            ] as const).map((t) => (
              <button
                key={String(t.key)}
                className={`filter-btn ${appearance.tabsSticky === t.key ? "active" : ""}`}
                onClick={() => appearance.set({ tabsSticky: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="table-note">
          메뉴를 여러 개 열면 생기는 <b>인앱 탭바</b>를 스크롤해도 위에 붙어 따라오게
          합니다 — 긴 화면을 보다가 바로 다른 탭으로 갈아탈 수 있습니다. 「일반」이면
          맨 위에만 있고 같이 밀려 올라갑니다.
        </div>

        {/*
          **종목상세 모양** (2026-11-05 — 벤티지: "종목상세 옷구성으로 새구성으로
          하는거 이걸 설정안에 집어 넣으라는 얘기야").

          사이드바 「도구」 칸에 있던 것을 여기로 옮겼다. 거기 둔 까닭은 읽기·엑셀과
          같았는데(보다가 답답해서 바꾸는 것), 3주 써 보니 **날마다 쓰는 자리에 날마다
          안 쓰는 스위치**였고, 무심코 눈린 값이 그 기기에만 남아 「회사에서만 옷 화면」이 됐다.
        */}
        <div className="appearance-row">
          <span className="appearance-label">종목상세 모양</span>
          <div className="filter-row" style={{ margin: 0 }}>
            <button
              className={`filter-btn ${wide ? "active" : ""}`}
              onClick={() => setWideStock(true)}
              title="메뉴가 위아래 두 줄로 나뉘고 한 장으로 펼쳐집니다"
            >
              새 모양
            </button>
            <button
              className={`filter-btn ${wide ? "" : "active"}`}
              onClick={() => setWideStock(false)}
              title="예전 모양 — 바닥에서 올라오는 시트 한 장입니다"
            >
              옷 모양
            </button>
          </div>
        </div>
        <div className="table-note">
          <b>새 모양</b>이 기본입니다 — 위는 종합·호가·체결강도…, 아래는 차트·일별상세… 두 줄로
          나뉩니다. ⚠️ 이 값은 <b>기기마다 따로</b> 저장됩니다 — 집과 회사가 다를 수 있습니다.
          <b>미니창과 ETF 패널 안의 상세</b>는 이 설정과 무관하게 늘 시트로 뚝니다.
        </div>

        <div className="appearance-row">
          <span className="appearance-label">화면 폭</span>
          <div className="filter-row" style={{ margin: 0 }}>
            {WIDTHS.map((w) => (
              <button
                key={w.key}
                className={`filter-btn ${appearance.width === w.key ? "active" : ""}`}
                onClick={() => appearance.set({ width: w.key })}
                title={w.hint}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
        <div className="table-note">
          본문이 <b>1400px 로 못 박혀</b> 있었습니다 — 울트라와이드에서는 표가 옆으로
          잘리는데 오른쪽은 통째로 노는 꼴이었습니다. 시세분석처럼 <b>열이 많은 화면</b>은
          「넓게」나 「화면 전체」가 낫고, 가이드·리포트처럼 <b>글이 많은 화면</b>은
          한 줄이 너무 길면 눈이 줄을 놓치니 「보통」이 낫습니다.
          <b> 보드는 이 설정과 무관하게</b> 늘 화면을 다 씁니다.
        </div>

        <div className="font-preview">
          미리보기 — 삼성전자 <span className="num positive">+6.68%</span> / SK하이닉스{" "}
          <span className="num negative">-1.23%</span> · 거래대금 <span className="num">6,282</span>억
        </div>

        {/*
          전체 설정 (2026-08-25, PDF #1) — 화면설정은 기기별이 기본인데(27인치 글자
          크기가 폰까지 따라오면 안 된다), 한 번에 전 기기에 적용하고 싶을 때가 있다.
          그래서 서버에 「전체 기본」 한 판을 두고, 밀고(저장) 당기는(불러오기) 버튼을 준다.
          처음 여는 기기는 전체 기본으로 시작한다.
        */}
        <div className="appearance-row">
          <span className="appearance-label">전체 설정</span>
          <div className="filter-row" style={{ margin: 0 }}>
            <button
              className="filter-btn"
              onClick={() => {
                /*
                 * 전역 배포 (2026-08-26) — 기본으로 저장할 뿐 아니라 **이미 쓰던 기기에도**
                 * 다음에 열 때 이 설정이 깔린다(applyPushedPrefs). 배포 뒤 그 기기에서
                 * 다시 바꾼 값은 그대로 살아남는다 — 도장이 같은 배포를 두 번 안 덮는다.
                 */
                setPref(GLOBAL_KEY, JSON.stringify({
                  theme: appearance.theme,
                  font: appearance.font,
                  fontScale: appearance.fontScale,
                  navSide: appearance.navSide,
                  width: appearance.width,
                  sidebarAuto: appearance.sidebarAuto,
                  sidebarShowKey: appearance.sidebarShowKey,
                  sidebarHideKey: appearance.sidebarHideKey,
                  tabsSticky: appearance.tabsSticky,
                  /* 2026-10-15 추가 — 이 목록에서 빠지면 「모든 기기에 적용」이 그 칸만 조용히 안 옮긴다 */
                  navFab: appearance.navFab,
                }));
                pushGlobalSnapshot("appearance", ["vntg.appearance"]);
                setGlobalMsg(
                  "지금 화면설정을 모든 기기에 배포했습니다 — 다른 기기는 다음에 열 때 자동 적용됩니다 (그 뒤 그 기기에서 바꾸면 그 값이 우선).",
                );
              }}
              title="지금 이 화면설정을 서버에 올립니다 — 모든 기기가 다음에 열 때 자동으로 받습니다"
            >
              모든 기기에 적용
            </button>
            <button
              className="filter-btn"
              onClick={() => {
                try {
                  const raw = localStorage.getItem(GLOBAL_KEY);
                  if (!raw) {
                    setGlobalMsg("저장된 전체 기본이 아직 없습니다 — 먼저 어느 기기에서든 저장해 주세요.");
                    return;
                  }
                  appearance.set(JSON.parse(raw) as Parameters<typeof appearance.set>[0]);
                  setGlobalMsg("전체 기본을 이 기기에 적용했습니다.");
                } catch {
                  setGlobalMsg("전체 기본을 읽지 못했습니다.");
                }
              }}
              title="서버에 저장된 전체 기본을 이 기기에 적용합니다"
            >
              전체 기본 불러오기
            </button>
          </div>
        </div>
        {globalMsg && <div className="alert-note">{globalMsg}</div>}
        <div className="table-note">
          화면설정은 <b>기기별</b>이 기본입니다 — 27인치에 맞춘 글자 크기가 폰까지
          따라오면 안 되니까요. <b>전체 기본</b>은 서버에 두는 공용 한 판입니다:
          여기서 저장하면 다른 기기에서 불러오거나, <b>처음 여는 기기</b>는 자동으로
          그 설정으로 시작합니다.
        </div>
      </CollapsibleCard>
      )}

      {tab === "cost" && <RefreshBar onRefresh={load} loading={loading} />}

      {error && <div className="error-banner">{error}</div>}

      {tab === "cost" && totals && (
        <CollapsibleCard
          id="aiCost"
          title={`AI 비용 (최근 ${totals.days}일)`}
          hint="어느 메뉴가 얼마를 쓰는지 · 모델별 내역"
        >
          <div className="cost-head">
            <span className="cost-total num">${totals.estimatedUsd.toFixed(2)}</span>
            <span className="cost-range">
              {totals.from} ~ {totals.to}
            </span>
          </div>

          <p className="page-note">
            공개 단가로 계산한 <b>추정치</b>입니다. 캐시 토큰(쓰기 1.25배 · 읽기 0.1배)과
            웹 검색 건당 요금까지 반영하지만, 실제 청구액은 Anthropic Console에서 확인하세요.
            잔여 크레딧은 어떤 API로도 조회되지 않습니다.
            {totals.hasLegacy && (
              <>
                {" "}
                <b>
                  ⚠ 기능별 집계가 생기기 전에 쌓인 기록이 섞여 있어 그만큼은 「기타」로 잡힙니다.
                </b>{" "}
                지금부터 쌓이는 호출은 메뉴별로 갈립니다.
              </>
            )}
          </p>

          <div className="cost-cols">
            <div>
              <div className="cost-sub">메뉴별</div>
              {totals.byFeature.length === 0 && <div className="empty">기록 없음</div>}
              {totals.byFeature.map((f) => (
                <div className="cost-row" key={f.feature}>
                  <span className="cost-name">{f.label}</span>
                  <span className="cost-bar-wrap">
                    <span
                      className="cost-bar"
                      style={{
                        width: `${totals.estimatedUsd > 0 ? (f.usd / totals.estimatedUsd) * 100 : 0}%`,
                      }}
                    />
                  </span>
                  <span className="num cost-usd">${f.usd.toFixed(2)}</span>
                  <span className="num cost-calls">{f.calls > 0 ? `${f.calls}회` : "-"}</span>
                </div>
              ))}
            </div>

            <div>
              <div className="cost-sub">모델별</div>
              {totals.byModel.map((m) => (
                <div className="cost-row" key={m.model}>
                  <span className="cost-name">{m.model}</span>
                  <span className="cost-bar-wrap">
                    <span
                      className="cost-bar alt"
                      style={{
                        width: `${totals.estimatedUsd > 0 ? (m.usd / totals.estimatedUsd) * 100 : 0}%`,
                      }}
                    />
                  </span>
                  <span className="num cost-usd">${m.usd.toFixed(2)}</span>
                  <span className="num cost-calls">
                    {fmtNum(Math.round((m.input + m.output) / 1000))}K
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="cost-sub" style={{ marginTop: 12 }}>
            일별
          </div>
          <div className="cost-days">
            {totals.byDay.map((d) => (
              <div className="cost-day" key={d.day} title={`${d.day} · $${d.usd.toFixed(4)}`}>
                <span
                  className="cost-day-bar"
                  style={{
                    height: `${Math.max(2, (d.usd / Math.max(...totals.byDay.map((x) => x.usd), 0.0001)) * 40)}px`,
                  }}
                />
                <span className="cost-day-label">{d.day.slice(5)}</span>
              </div>
            ))}
          </div>
        </CollapsibleCard>
      )}

      {tab === "cost" && (
      <CollapsibleCard
        id="usage"
        title={`API 사용량${day ? ` (${day})` : ""}`}
        hint="키움 · DART · 네이버 · Claude 호출량과 추정 비용"
      >
        <div className="usage-grid">
          {usage.map((p) => (
            <div className="usage-card" key={p.provider}>
              <div className="usage-head">
                <span className="usage-label">{p.label}</span>
                <span className="usage-count num">
                  {fmtNum(p.total)}
                  {p.limit ? ` / ${fmtNum(p.limit)}` : ""}
                </span>
              </div>

              {p.limit !== null ? (
                <>
                  <div className="progress-bar">
                    <div
                      className="progress-bar-fill"
                      style={{
                        width: `${Math.min(p.usageRate ?? 0, 100)}%`,
                        background: rateColor(p.usageRate),
                      }}
                    />
                  </div>
                  <div className="usage-rate" style={{ color: rateColor(p.usageRate) }}>
                    {(p.usageRate ?? 0).toFixed(2)}% 사용
                  </div>
                </>
              ) : (
                <div className="usage-rate">일일 총량 제한 없음</div>
              )}

              {/* Claude는 호출 수가 아니라 토큰이 비용이므로 따로 강조해서 보여준다 */}
              {p.tokens && (
                <div className="token-box">
                  <div className="token-row">
                    <span>입력 토큰</span>
                    <span className="num">{fmtNum(p.tokens.input)}</span>
                  </div>
                  <div className="token-row">
                    <span>출력 토큰</span>
                    <span className="num">{fmtNum(p.tokens.output)}</span>
                  </div>
                  <div className="token-row cost">
                    <span>추정 비용</span>
                    <span className="num">${p.tokens.estimatedUsd.toFixed(4)}</span>
                  </div>
                </div>
              )}

              <div className="usage-stats">
                <span>성공 {fmtNum(p.ok)}</span>
                <span className={p.failed > 0 ? "negative" : ""}>
                  실패 {fmtNum(p.failed)}
                  {/* 비율이 붙어야 심각한지 아닌지가 보인다. 3,700건이 27%인지 3%인지는 다른 얘기다 */}
                  {p.total > 0 && p.failed > 0 && ` (${((p.failed / p.total) * 100).toFixed(0)}%)`}
                </span>
                <span className={p.rateLimited > 0 ? "negative" : ""}>
                  한도초과 {fmtNum(p.rateLimited)}
                </span>
              </div>

              {/*
                실패 사유. 개수만 세면 **무엇을 고쳐야 할지 알 수가 없다** —
                한투가 하루 3,700건씩 실패했는데 그게 종목이 없어서인지 토큰이
                만료돼서인지 유량인지 구분이 안 됐다.
              */}
              {(p.failReasons ?? []).length > 0 && (
                <details className="usage-detail">
                  <summary>실패 사유 ({p.failReasons.length})</summary>
                  <table className="data-table" style={{ width: "100%" }}>
                    <tbody>
                      {p.failReasons.map((f) => (
                        <tr key={f.reason}>
                          <td>{f.reason}</td>
                          <td className="num">{fmtNum(f.count)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}

              <div className="usage-note">{p.note}</div>

              {/*
                AI provider 는 모델명만 나열하면 소용이 없다 — "claude-sonnet-5 20회"만
                봐서는 리포트가 쓴 건지 채널 요약이 쓴 건지 알 수 없다. 어느 메뉴가
                불렀는지를 앞세우고 모델은 옆에 붙인다.
              */}
              {p.tokens && p.tokens.detail.length > 0 ? (
                <details className="usage-detail">
                  <summary>호출 내역 — 메뉴별 ({p.tokens.detail.length})</summary>
                  <table className="data-table" style={{ width: "100%" }}>
                    <tbody>
                      {p.tokens.detail.map((d) => (
                        <tr key={`${d.feature}|${d.model}`}>
                          <td className="sticky-col" style={{ position: "static" }}>
                            <b>{d.label}</b>
                            <span className="usage-model"> {d.model}</span>
                          </td>
                          <td className="num">{fmtNum(d.calls)}회</td>
                          <td className="num">${d.usd.toFixed(4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              ) : (
                p.topEndpoints.length > 0 && (
                  <details className="usage-detail">
                    <summary>호출 내역 (상위 {p.topEndpoints.length})</summary>
                    <table className="data-table" style={{ width: "100%" }}>
                      <tbody>
                        {p.topEndpoints.map((e) => (
                          <tr key={e.endpoint}>
                            <td className="sticky-col" style={{ position: "static" }}>
                              {e.endpoint}
                            </td>
                            <td>{fmtNum(e.count)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )
              )}
            </div>
          ))}
        </div>
      </CollapsibleCard>
      )}

      {tab === "cost" && history.length > 0 && (
        <CollapsibleCard id="history" title="최근 호출 추이" hint="최근 14일 일별 호출 수">
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="sticky-col">일자</th>
                  <th>키움</th>
                  <th>DART</th>
                  <th>네이버</th>
                  <th>합계</th>
                </tr>
              </thead>
              <tbody>
                {[...history].reverse().map((h) => {
                  const total = (h.counts.kiwoom ?? 0) + (h.counts.dart ?? 0) + (h.counts.naver ?? 0);
                  return (
                    <tr key={h.day}>
                      <td className="sticky-col">{h.day.slice(5)}</td>
                      <td>{fmtNum(h.counts.kiwoom ?? 0)}</td>
                      <td>{fmtNum(h.counts.dart ?? 0)}</td>
                      <td>{fmtNum(h.counts.naver ?? 0)}</td>
                      <td className="strong-col">{fmtNum(total)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CollapsibleCard>
      )}

      {tab === "cost" && (
      <CollapsibleCard id="keys" title="API 키 설정 상태" hint="키 설정 여부와 거래 모드">
        <div className="key-list">
          {keys.map((k) => (
            <div className="key-row" key={k.name}>
              <span className="key-name">{k.name}</span>
              <span className={k.configured ? "key-ok" : "key-missing"}>
                {k.configured ? "설정됨" : "미설정"}
              </span>
            </div>
          ))}
          <div className="key-row">
            <span className="key-name">거래 모드</span>
            <span className={isMock ? "key-ok" : "key-missing"}>{isMock ? "모의투자" : "실전투자"}</span>
          </div>
        </div>
        <div className="table-note">
          키 값은 서버 밖으로 나가지 않습니다. 설정 여부만 표시합니다 · 값 변경은 server/.env 파일에서 직접
        </div>
      </CollapsibleCard>
      )}
    </div>
  );
}
