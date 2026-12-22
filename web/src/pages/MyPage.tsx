import { Fragment, useEffect, useState } from "react";
import { useTabActive } from "../tabActive";
import { JudgeChips, JudgeLegend } from "../components/JudgeChips";
import { ScreenerPage } from "./ScreenerPage";
import {
  api,
  fmtNum,
  normalizeStockCode,
  signClass,
  type StockSearchResult,
  type TrackedStock,
  type WatchStatus,
} from "../api";
import { RefreshBar } from "../components/RefreshBar";
import { StockSearchBox } from "../components/StockSearchBox";
import { ScenarioCard } from "../components/ScenarioCard";
import { useAutoRefresh } from "../useAutoRefresh";
import { SortableTh, useSortableTable } from "../useSortableTable";
import { useDragOrder } from "../useDragOrder";
import { fid, krxOverlayLive, useRealtime } from "../useRealtime";
import { useWatchedCodes } from "../useWatchedCodes";
import { EtfExpandView, etfOpenGroups, setEtfOpenGroup } from "../components/EtfExpandView";

function fmtPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 편입 기간 (2026-08-27) — 수익률 아래 붙는 잔글씨.
 *
 * 「+8%」는 혼자서는 반쪽이다. 사흘 만의 8% 와 여덟 달 걸린 8% 는 전혀 다른 매매인데
 * 편입일(10/02)만 적혀 있으면 매번 오늘 날짜와 빼야 한다. 그 계산은 기계가 한다.
 * 한 달이 넘으면 개월로 — 「173일」보다 「5.7개월」이 빨리 읽힌다.
 */
function heldDays(iso: string): number {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400_000);
  return Number.isFinite(days) && days >= 0 ? days : -1;
}

function heldLabel(iso: string): string {
  const days = heldDays(iso);
  if (days < 0) return "";
  if (days === 0) return "오늘";
  if (days < 31) return `${days}일`;
  return `${(days / 30.4).toFixed(1)}개월`;
}

const ALL = "__all__";
const DEFAULT_GROUP = "기본";
/** 슈퍼신호등 자동 편입이 담기는 그룹 — 서버가 삭제·개명을 거부하고, 화면도 그 버튼을 안 낸다 */
const SUPER_GROUP = "슈퍼신호등";
/** 교차 신호(주도주 ∩ 슈퍼신호등) 자동 편입 그룹 — 같은 보호·같은 특별 표시 (2026-08-26) */
const CROSS_GROUP = "슈퍼신호등+교차";
/**
 * 현미경 (2026-09-07) — **매수 직전** 종목. 사람이 여러 잣대를 다 보고 좁힌 자리라
 * 자동 편입이 없고, 서버가 넣거나 빼지도 않는다. 이름·삭제만 잠긴다(「매수직전」 화면이
 * 이 이름을 찾는다). 맨 앞에 선다 — 기본 그룹보다도 앞.
 */
const SCOPE_GROUP = "현미경";


/** 통과=O, 미달=빈칸, 모름=- . 빈칸이 낫다 — X 가 많으면 눈이 그리로 쏠린다 */
function mark(v: boolean | null) {
  return v === null ? "-" : v ? <b className="positive">O</b> : "";
}

/**
 * 추세 표시. 공매도·대차는 **줄어야 좋다** — 늘면 빨강, 줄면 파랑.
 * 등락률 색과 반대라 헷갈리기 쉬워서 화살표를 같이 둔다.
 */
function trendMark(v: number | null, lowerIsBetter: boolean) {
  if (v === null) return "-";
  if (v === 0) return <span className="pt-n">–</span>;
  const good = lowerIsBetter ? v < 0 : v > 0;
  return <b className={good ? "positive" : "negative"}>{v > 0 ? "▲" : "▼"}</b>;
}

/** 충족 비율로 색을 준다 — 70% 넘으면 초록, 40% 아래면 빨강 */
function passClass(r: TrackedStock): string {
  if (r.passTotal === 0) return "";
  const p = r.passCount / r.passTotal;
  return p >= 0.7 ? "good" : p >= 0.4 ? "mid" : "bad";
}

export function MyPage({ onSelectStock }: { onSelectStock: (code: string, name: string) => void }) {
  const [items, setItems] = useState<TrackedStock[]>([]);
  const [groups, setGroups] = useState<string[]>([DEFAULT_GROUP]);
  /**
   * **자동 그룹 — 서버가 알려 준다** (2026-09-01).
   *
   * 예전엔 화면이 `SUPER_GROUP`·`CROSS_GROUP` 둘을 박아 두고 있었다. 서버가
   * 점수대 그룹 넷(90/80/70/60점대)을 늘리자 **화면만 모르는 상태**가 됐다 —
   * 자물쇠가 안 그려지고, 사용자는 고칠 수 있는 줄 알고 고치다 서버 오류를 본다.
   */
  const [autoGroups, setAutoGroups] = useState<string[]>([]);
  const isAuto = (g: string) => autoGroups.includes(g);
  /** 점수대 그룹인가 — 「90점대」꼴. 아이콘과 색을 따로 준다 */
  const bandOf = (g: string) => /^(\d{2})점대$/.exec(g)?.[1] ?? null;
  /** 그룹 편집을 펼친 행 — 한 번에 하나만 */
  const [editGroups, setEditGroups] = useState<string | null>(null);
  /*
   * 펼친 종목 (2026-08-25 UI 개편) — 스물세 칸을 옆으로 늘어놓던 표를
   * **핵심 아홉 칸 + 행 펼침**으로 바꿨다. 수급 여섯 값·판정 여섯 개·편입 정보·
   * 그룹·상태 편집은 ▼ 를 눌러야 나온다. PC 는 안 넓어도 되고 폰은 옆으로 안 민다.
   */
  const [expanded, setExpanded] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string>(ALL);
  /*
   * **보기 — 시세표 | 판정표** (2026-12-21 — 벤티지: "관심종목 메뉴는 보는 방법 개선좀 해줘 시세분석 처럼").
   * 시세표는 시세분석의 관심종목 탭을 그대로 끼워 넣는다(표·목록·간단히·한 단/두 단·수급 기간·흐름·분석모드).
   * 판정표는 여태 쓰던 아홉 칸 — 상태·그룹 고치기와 ▼ 펼침이 거기 있다. 이 기기에 남는다.
   */
  const [viewMode, setViewModeRaw] = useState<"quote" | "judge">(() =>
    localStorage.getItem("vntg.watch.view") === "judge" ? "judge" : "quote",
  );
  const setViewMode = (v: "quote" | "judge") => {
    setViewModeRaw(v);
    try {
      localStorage.setItem("vntg.watch.view", v);
    } catch {
      /* 못 적어도 이번 화면에서는 그 보기로 */
    }
  };
  /*
   * **ETF 펼치기** (2026-12-02 — 벤티지: "etf 추가하면 etf 편입 종목들 아래에 쭉 나열해
   * 줄 수 있나? 내가 키움에서 이런식으로 종목을 보고있거든").
   *
   * 새 그룹을 안 만들었다 — **`ETF` 그룹이 이미 있고 거기 담아 두고 있었다.** 같은 것을
   * 두 군데서 관리하게 만들 이유가 없다. 그 그룹을 볼 때만 단추가 나오고, 켜면 표 대신
   * 키움식 「노란 띠 + 편입종목」으로 그린다. 켠 상태는 이 기기에 남는다.
   */
  /* 어느 그룹에서든 (2026-12-07). 켠 상태는 그룹마다 — `etfOpenGroups` 머리말 */
  const [etfOpenSet, setEtfOpenSet] = useState<Set<string>>(() => etfOpenGroups());
  const etfExpand = etfOpenSet.has(activeGroup);
  const setEtfExpand = (v: boolean) => setEtfOpenSet(new Set(setEtfOpenGroup(activeGroup, v)));
  const canExpand = activeGroup !== ALL;
  const expanding = canExpand && etfExpand;
  /**
   * **펼치기 단추 — 한 벌을 두 자리가 쓴다.**
   *
   * 그룹을 고르는 자리가 **둘**이다: 넓은 화면은 칩 줄, 폰은 고르개(`my-group-pick`).
   * 단추를 한쪽에만 붙이면 다른 쪽에서 **통째로 사라진다** — 아침에 상태 줄에 붙여
   * 한 번, 칩 줄에 붙여 또 한 번 그랬다. 조각 하나를 두 자리에 꽂는다.
   */
  /*
   * **여러 개를 한 번에 담기** (2026-12-02 — 벤티지가 ETF 37개를 캡처로 보냈다).
   * 검색창에서 하나씩 담으면 서른일곱 번이다. 코드를 붙여 넣으면 한 번에 간다.
   */
  const [bulkPaste, setBulkPaste] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteMsg, setPasteMsg] = useState("");
  async function runBulkPaste() {
    const g = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
    setPasteMsg("담는 중…");
    try {
      const r = await api.watchBulkAdd(g, bulkPaste);
      setPasteMsg(
        `「${g}」에 ${r.담음}개 담았습니다.` +
          (r.모름.length > 0 ? ` 이름을 못 찾은 코드 ${r.모름.length}개: ${r.모름.join(" ")}` : ""),
      );
      setBulkPaste("");
      await load();
    } catch (e) {
      setPasteMsg(e instanceof Error ? e.message : "담지 못했습니다");
    }
  }
  const pasteBtn = (
    <button
      className={`filter-btn ${pasteOpen ? "active" : ""}`}
      title="종목코드를 줄바꿈·쉼표·공백으로 붙여 넣으면 지금 고른 그룹에 한 번에 담습니다"
      onClick={() => setPasteOpen((v) => !v)}
    >
      ⊕ 여러 개
    </button>
  );

  const expandBtn = canExpand ? (
    <button
      className={`filter-btn my-expand ${etfExpand ? "active" : ""}`}
      title={
        etfExpand
          ? "목록으로 돌아갑니다"
          : "담긴 ETF 마다 편입 종목(상위 10)을 아래에 펼칩니다 — 키움 관심종목과 같은 모양"
      }
      onClick={() => {
        setEtfExpand(!etfExpand);
      }}
    >
      {etfExpand ? "⌃ 목록으로" : "⌄ 펼치기"}
    </button>
  ) : null;
  /** 그룹 정리 모드 — 평소엔 고르는 자리이고, 켤 때만 옮기고 이름을 바꾼다 */
  const [editGroupBar, setEditGroupBar] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  // 종목 추가 — 이름으로 찾아 고르게 한다 (코드를 손으로 적으면 틀린다)
  const [adding, setAdding] = useState(false);
  const watchedCodes = useWatchedCodes();
  /*
   * 상태 목록은 **서버에서 받는다.** 화면에 박아 두면 서버가 하나 늘렸을 때
   * 여기만 모르는 채로 남는다 — 그러면 저장은 되는데 화면에 안 뜬다.
   */
  const [statuses, setStatuses] = useState<{ key: WatchStatus; label: string; hint: string }[]>([]);
  /** 상태로 좁혀 보기. `null` 이면 전부 */
  const [statusFilter, setStatusFilter] = useState<WatchStatus | null>(null);
  /** ETF 만 볼 것인가 — 꺼져 있으면 목록에서 ETF 를 뺀다 */
  const [etfOnly, setEtfOnly] = useState(false);
  /** 「보유」 전환 관문 — 열려 있으면 시나리오 카드가 뜬다 */
  const [scenario, setScenario] = useState<{ code: string; name: string; price: number | null } | null>(null);
  /** 섹터 집중도 — 관심·보유가 어느 업종에 쏠렸나 */
  const [conc, setConc] = useState<Awaited<ReturnType<typeof api.watchConcentration>> | null>(null);
  /*
   * 자동 갱신 — 다른 목록 화면은 다 붙어 있는데 **정작 제일 오래 띄워 두는 이 화면만**
   * 없었다. 손으로 새로고침을 눌러야 값이 바뀌니, 안 누르면 아침 값을 오후까지 본다.
   *
   * 40초다. 시세만 있는 목록(20초)보다 느린 이유는 여기가 **수급·재무까지 붙은 무거운
   * 조회**라서다 — 20초로 잡으면 갱신이 끝나기 전에 다음 갱신이 걸린다.
   *
   * ⚠️ **`force` 를 안 준다** (2026-09-07). 여기가 40초마다 `load(true)` 였다 — 서버가
   * 74종목 × 키움 조회를 처음부터 다시 하는 요청이고, 한 바퀴가 25초쯤이라 거의 늘
   * 「만드는 중」이었다. 그때 관심종목에 들어오면 그 바퀴를 기다렸다. 벤티지: "관심종목
   * 들어갈 때 너무 오래 걸린다." 지표는 서버가 종목별로 캐시하고 만료되면 뒤에서
   * 갱신한다. 화면은 그냥 달라고만 하면 된다 — 시세는 어차피 실시간 겹으로 온다.
   */
  const auto = useAutoRefresh(() => void load(), {
    storeKey: "vntg.auto.watch",
    intervalMs: 40_000,
  });
  useEffect(() => {
    api
      .watchStatuses()
      .then((r) => setStatuses(r.statuses))
      .catch(() => undefined);
    api
      .watchConcentration()
      .then(setConc)
      .catch(() => undefined);
  }, []);

  // 그룹 필터를 먼저 적용한 뒤 정렬한다
  const byGroup =
    activeGroup === ALL
      ? items
      // 한 종목이 여러 그룹에 담기므로 "포함하는가"로 거른다
      : items.filter((i) => (i.groups ?? [DEFAULT_GROUP]).includes(activeGroup));
  /*
   * 상태 필터는 **그룹 필터와 겹쳐서** 건다. 둘은 다른 축이라 「반도체 중에서 대기인 것」이
   * 자연스러운 질문이다 — 하나만 고르게 하면 그 질문을 못 한다.
   *
   * 상태를 안 정한 종목은 「관찰」로 친다. 기본값이라 굳이 눌러 두지 않아도 되게.
   */
  /*
   * **ETF 는 기본으로 뺀다** (2026-09-08 — 벤티지 "관심종목 전체볼때 etf는 포함되지
   * 않게해줘 etf는 따로 보게").
   *
   * 회사와 ETF 를 한 표에 세우면 눈이 자꾸 걸린다 — ETF 에는 수급도 정배열도 재무도
   * 없어서 그 칸들이 비어 있고, 「수익 50/76」 같은 집계도 성격이 다른 것을 섞어 센다.
   * 그래서 종류는 **상태와 다른 축**으로 두고, 칩을 눌렀을 때만 ETF 쪽을 본다.
   * 구분선은 어느 쪽에서도 남긴다 — 목록을 나눠 놓은 사람의 표시다.
   *
   * **빼는 것은 「전체」에서만이다** (2026-09-08 아침 정정 — 벤티지 "etf그룹에 들어가도
   * 안나오네 여기에서는 나오게 해야지"). 그룹을 골랐으면 그 그룹에 담은 그대로 본다 —
   * ETF 그룹을 만들어 거기 넣어 둔 사람이 그 그룹을 열었는데 비어 있으면 안 된다.
   */
  const byKind =
    activeGroup !== ALL
      ? byGroup
      : etfOnly
        ? byGroup.filter((i) => i.isEtf || i.divider)
        : byGroup.filter((i) => !i.isEtf || i.divider);
  const visible =
    statusFilter === null
      ? byKind
      : byKind.filter((i) => (i.status ?? "watching") === statusFilter);
  /*
   * **내가 정한 자리대로** 세운다.
   *
   * 관심종목은 순위가 아니라 **내가 배치한 목록**이다 — 자주 보는 것을 위에 두고 관련된
   * 것끼리 붙여 놓는다. 그래서 기본은 이름순도 등락률순도 아닌 내 순서다. 열 이름을
   * 누르면 그때만 다시 세운다.
   *
   * 자리를 정한 적 없는 종목(새로 담은 것)은 맨 아래로 간다.
   */
  const ordered = [...visible].sort((a, b) => {
    const g = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
    const av = a.order?.[g] ?? Number.MAX_SAFE_INTEGER;
    const bv = b.order?.[g] ?? Number.MAX_SAFE_INTEGER;
    if (av !== bv) return av - bv;
    return a.addedAt.localeCompare(b.addedAt);
  });
  const sort = useSortableTable(ordered);
  /* 순서를 손대는 중인가 — 켤 때만 ▲▼ 가 붙는다 */
  const [arranging, setArranging] = useState(false);
  /**
   * **고르기 모드** (2026-09-01 — "관심종목이 많으니깐 편집이 힘들다. 종목명 앞에
   * 체크박스 두고 일괄 편집하는 기능").
   *
   * 켤 때만 체크박스가 붙는다 — 늘 떠 있으면 종목을 누르려다 체크를 누르게 된다.
   * 「자리 바꾸기」가 이미 같은 규칙을 쓴다.
   */
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  /**
   * 일괄로 넣거나 뺄 그룹 — **고른 그룹**이지 「지금 보고 있는 그룹」이 아니다
   * (2026-09-01 정정). 보고 있는 그룹으로 고정했더니 옮기려는 그룹으로 먼저
   * 이동해야 해서 순서가 거꾸로였다.
   */
  const [bulkGroupName, setBulkGroupName] = useState("");

  /*
   * 끌어서 옮기기 (2026-08-25) — 화살표와 같은 저장으로 떨어진다.
   * 종목 줄은 「자리 바꾸기」 모드에서만 끌린다 — 평소엔 줄 클릭이 상세 열기라
   * 드래그가 섞이면 오조작이 된다. 그룹 칩은 「그룹 편집」에서만.
   */
  const rowDrag = useDragOrder(
    ordered.map((r) => r.code),
    (next) => void commitStockOrder(next),
  );

  /*
   * 실시간 오버레이 (2026-08-25) — 현재가·당일·수익률을 1.5초로.
   * 관심종목은 스케줄러가 전부 KEEP 구독 중이라 **읽기 전용**으로 읽기만 한다 —
   * 40초짜리 트래킹 조회(수급·재무 포함)는 그대로 두고 가격만 산다.
   */
  const rtWatch = useRealtime(
    ordered.filter((r) => !r.divider).map((r) => `0B:${r.code}`),
    1500,
    { readOnly: true },
  );
  /*
   * 통합(_AL) 폴백 (2026-08-26 — 「관심종목에 NXT 값이 안 들어온다」).
   * 0B 실시간은 KRX 체결이라 NXT 프리·애프터엔 조용하다. 그 시간엔 서버의
   * ka10095(_AL) 통합 시세를 5초로 받아 그걸 쓴다. 정규장엔 실시간이 이긴다.
   */
  const [alq, setAlq] = useState<Record<string, { price: number; changeRate: number }>>({});
  /*
   * **이 탭이 보일 때만** (2026-09-23 전수검토 (라)). `visibilityState` 는 브라우저 탭 기준이라 앱 안에서 다른
   * 메뉴로 옮겨도(`display:none`) 계속 돌았다 — 서버는 캐시 없이 매번 키움 ka10095 라 관심종목을 한 번
   * 열어 둔 기기마다 **숨어서 시간당 720콜**이었다. 게이트 안 된 폴링 중 키움을 직접 부르는 가장 짧은 주기.
   */
  const tabActive = useTabActive();
  useEffect(() => {
    if (!tabActive) return;
    let alive = true;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      api
        .watchQuotes()
        .then((r) => alive && setAlq(r.quotes))
        .catch(() => undefined);
    };
    tick();
    const t = setInterval(tick, 5_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [tabActive]);
  /*
   * `rt` 는 어디서 온 값인가 — 실시간 소켓(0B)이면 true, 5초 REST 폴백(ka10095)이면 false.
   * ● 표시가 폴백 값에도 켜져 「실시간」이라고 거짓말하던 것 (2026-09-18 전수검증 D7).
   */
  const liveOf = (code: string): { price: number; rate: number | null; rt: boolean } | null => {
    // KRX 정규장 밖엔 0B 오버레이를 안 믿는다 — 프리장 KRX 0% 가 통합 값을 덮었다
    if (krxOverlayLive() && rtWatch.healthy) {
      const v = rtWatch.values[`0B:${code}`];
      /* (2026-09-11 저녁) 30 → 90 으로 되돌렸다. 조용한 종목이 30초마다 실시간↔조회로 깜빡였다.
       * 스트림이 죽는 것은 `rt.healthy` 가 서버 `beat`(10초)로 35초 안에 잡는다 — 그게 진짜 안전장치다 */
      if (v && Date.now() - v.at <= 90_000) {
        const p = fid(v, "10");
        if (p !== null && p !== 0) return { price: Math.abs(p), rate: fid(v, "12"), rt: true };
      }
    }
    const a = alq[code];
    if (a) return { price: a.price, rate: a.changeRate, rt: false };
    return null;
  };
  const groupDrag = useDragOrder(
    groups.filter((g) => g !== DEFAULT_GROUP),
    (next) => {
      // 화면 먼저 — 기본 그룹은 늘 맨 앞이라 순서 배열에 안 들어간다
      setGroups([DEFAULT_GROUP, ...next]);
      api
        .watchGroupReorder(next)
        /* 순서만 바뀐다 — 자동 그룹 목록은 그대로다 */
        .then((r) => setGroups(r.groups))
        .catch(() => void loadGroups());
    },
  );

  /**
   * 보이는 순서를 **통째로** 저장한다 — 화살표도 드래그도 결국 이리로 온다.
   *
   * **화면을 먼저 바꾼다.** 서버에 저장한 뒤 다시 받아 오면 그건 **캐시된 목록**이라
   * 방금 바꾼 자리가 안 보인다(전 종목 시세를 다시 받는 조회라 캐시가 길다).
   * 자리는 우리가 이미 아는 값이므로 손에 든 목록에 바로 반영하고, 서버에는 조용히
   * 적어 둔다. 실패하면 다음에 새로 받을 때 원래 자리로 돌아온다.
   */
  async function commitStockOrder(codes: string[]) {
    const g = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
    const at = new Map(codes.map((c, k) => [c, k]));
    setItems((prev) =>
      prev.map((it) =>
        at.has(it.code) ? { ...it, order: { ...(it.order ?? {}), [g]: at.get(it.code)! } } : it,
      ),
    );
    try {
      await api.watchReorder(g, codes);
    } catch {
      /* 실패하면 다음에 새로 받을 때 원래 자리로 돌아온다 */
    }
  }

  /** 한 칸 옮기기 (▲▼) */
  async function moveStock(code: string, dir: -1 | 1) {
    const codes = ordered.map((r) => r.code);
    const i = codes.indexOf(code);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= codes.length) return;
    [codes[i], codes[j]] = [codes[j], codes[i]];
    await commitStockOrder(codes);
  }

  /**
   * 고른 종목을 **한 번에** 뺀다.
   *
   * ⚠️ 하나씩 42번 부르지 않는다 — 그때마다 파일을 읽고 쓰고, 중간에 실패하면
   * **어디까지 됐는지도 모른다.** 서버가 한 번에 받아 한 번에 쓰고, 어느 것이
   * 안 됐는지 돌려준다.
   */
  /*
   * **고르기도 폰에 올린다** (2026-12-02 — 벤티지: "모바일에서는 없어").
   * 「⟲ 지금부터 다시」는 고르기를 켜야 나오는데, 그 단추가 아래 도구 줄에만 있어서
   * 폰에서는 닿지 못했다. 오늘만 네 번째다 — 자리가 둘이면 조각 하나를 두 곳에 꽂는다.
   */
  const pickBtn = (
    <button
      className={`filter-btn ${picking ? "active" : ""}`}
      onClick={() => {
        setPicking((v) => !v);
        setArranging(false);
        setPicked(new Set());
      }}
      title="여러 종목을 골라 한 번에 지우거나·그룹을 바꾸거나·지금부터 다시 잽니다"
    >
      {picking ? "고르기 끝" : "☑ 고르기"}
    </button>
  );

  /*
   * **자리 바꾸기도 폰에 올린다** (2026-12-02 — 벤티지: "이거 순서 변경하려면 어케해야되
   * 안되는데 모바일에서는"). 아래 도구 줄에만 있어서 폰에서 닿지 않았다 — **다섯 번째**다.
   */
  const arrangeBtn = (
    <button
      className={`filter-btn ${arranging ? "active" : ""}`}
      onClick={() => {
        setArranging((v) => !v);
        setPicking(false);
        setPicked(new Set());
      }}
      title="종목을 원하는 자리로 옮깁니다 — 줄마다 ▲▼ 가 생깁니다"
    >
      {arranging ? "자리 끝" : "⇅ 자리"}
    </button>
  );


  /**
   * **지금부터 다시 잰다** (2026-12-02 — 벤티지: "편입일이랑 수익률 리셋 … 지금부터
   * 재보고 싶을때가 있어서").
   *
   * 되돌릴 수 없으므로 **한 번 묻는다.** 삭제만큼 큰일은 아니지만, 담은 지 오래된
   * 종목의 수익률은 그 자체가 기록이라 말없이 지우면 안 된다.
   */
  async function bulkRebase() {
    if (picked.size === 0 || bulkBusy) return;
    const codes = [...picked];
    const names = sort.sorted.filter((r) => picked.has(r.code)).slice(0, 5).map((r) => r.name);
    const more = picked.size > 5 ? ` 외 ${picked.size - 5}종목` : "";
    if (!window.confirm(`${names.join(", ")}${more}

편입일과 편입가를 **지금 값**으로 다시 잡습니다.
지금까지의 수익률 기록은 사라지고 되돌릴 수 없습니다. 하시겠습니까?`)) return;
    setBulkBusy(true);
    try {
      const r = await api.watchRebase(codes);
      setError(
        `${r.다시잰것}종목을 지금부터 다시 잽니다.` +
          (r.건너뜀.length > 0 ? ` 값을 못 받아 건너뛴 것 ${r.건너뜀.length}개: ${r.건너뜀.join(" ")}` : ""),
      );
      setPicked(new Set());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "다시 재지 못했습니다");
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkRemove() {
    if (picked.size === 0 || bulkBusy) return;
    /*
     * **되돌릴 수 없는 일이라 한 번 묻는다.** 편입가·메모가 같이 사라지고,
     * 다시 담아도 그 기록은 안 돌아온다. 자리 바꾸기와 달리 이건 지우는 것이다.
     */
    const names = sort.sorted
      .filter((r) => picked.has(r.code))
      .slice(0, 5)
      .map((r) => r.name)
      .join(", ");
    const more = picked.size > 5 ? ` 외 ${picked.size - 5}종목` : "";
    if (!window.confirm(`${names}${more} 을(를) 관심종목에서 삭제합니다.
편입가·메모도 같이 사라지고 되돌릴 수 없습니다. 계속할까요?`)) {
      return;
    }
    setBulkBusy(true);
    try {
      const r = await api.watchlistBulk([...picked], "remove");
      setPicked(new Set());
      if (r.failed.length > 0) {
        setError(`${r.done.length}종목을 삭제했습니다. ${r.failed.length}종목은 실패했습니다.`);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "일괄 삭제 실패");
    } finally {
      setBulkBusy(false);
    }
  }

  /** 고른 종목을 **고른 그룹**에 넣거나 뺀다 (토글) */
  async function bulkGroup() {
    if (picked.size === 0 || bulkBusy || !bulkGroupName) return;
    const group = bulkGroupName;
    setBulkBusy(true);
    try {
      const r = await api.watchlistBulk([...picked], "group", group);
      setPicked(new Set());
      if (r.failed.length > 0) setError(`${r.failed.length}종목은 실패했습니다.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "일괄 그룹 변경 실패");
    } finally {
      setBulkBusy(false);
    }
  }

  async function addDivider() {
    const g = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
    const label = window.prompt("구분선 이름 (비워도 됩니다)", "") ?? "";
    try {
      await api.watchAddDivider(g, label);
      /* 새 줄은 우리가 만든 게 아니라 서버가 코드를 지어 주므로 다시 받아야 한다 */
      await load();
    } catch {
      /* 실패는 다음 조회에서 드러난다 */
    }
  }

  async function loadGroups() {
    try {
      const g = await api.watchGroups();
      setGroups(g.groups);
      setAutoGroups(g.autoGroups ?? []);
    } catch {
      // 그룹 조회 실패가 목록 표시를 막지 않게 한다
    }
  }

  async function createGroup() {
    const name = window.prompt("새 그룹 이름")?.trim();
    if (!name) return;
    try {
      setGroups((await api.watchGroupAdd(name)).groups);
      setActiveGroup(name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "그룹 추가 실패");
    }
  }

  /**
   * 그룹 순서 바꾸기.
   *
   * 끌어 옮기기(drag)를 쓰지 않았다. **폰에서 안 되기 때문이다** —
   * 이 앱은 폰으로 보는 시간이 더 길고, 터치 드래그는 스크롤과 싸운다.
   * ◀ ▶ 두 칸이면 어디서든 되고 한 칸씩 정확히 움직인다.
   */
  async function moveGroup(name: string, dir: -1 | 1) {
    const movable = groups.filter((g) => g !== DEFAULT_GROUP);
    const i = movable.indexOf(name);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= movable.length) return;
    const next = [...movable];
    [next[i], next[j]] = [next[j], next[i]];
    // 화면을 먼저 바꾼다 — 서버를 기다리면 누른 느낌이 늦다
    setGroups([DEFAULT_GROUP, ...next]);
    try {
      setGroups((await api.watchGroupReorder(next)).groups);
    } catch (err) {
      setError(err instanceof Error ? err.message : "순서 변경 실패");
      await loadGroups();
    }
  }

  async function renameGroupNow(name: string) {
    const to = window.prompt("새 그룹 이름", name)?.trim();
    if (!to || to === name) return;
    try {
      setGroups((await api.watchGroupRename(name, to)).groups);
      if (activeGroup === name) setActiveGroup(to);
      await load(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "이름 변경 실패");
    }
  }

  /**
   * 그룹 삭제.
   *
   * ⚠️ **지울 그룹을 인자로 받는다** (2026-08-27). 예전엔 「지금 고른 그룹」을
   * 지웠는데, 편집 모드에서는 그룹 칩을 누르는 것이 **이름 바꾸기**라 정작 지울
   * 그룹을 고를 수가 없었다 — 그래서 「그룹 삭제가 안 된다」가 나왔다.
   * 이제 칩마다 ✕ 가 붙고, 그 칩의 이름이 그대로 여기로 온다.
   */
  async function removeGroupNow(name: string) {
    if (name === ALL || name === DEFAULT_GROUP) return;
    if (name === SUPER_GROUP || name === CROSS_GROUP) return; // 자동 편입 그룹 — 서버도 거부한다
    if (!window.confirm(`'${name}' 그룹을 삭제할까요?
소속 종목은 기본 그룹으로 이동합니다.`)) return;
    try {
      setGroups((await api.watchGroupRemove(name)).groups);
      if (activeGroup === name) setActiveGroup(ALL);
      await load(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "그룹 삭제 실패");
    }
  }

  /**
   * 그룹 하나를 넣거나 뺀다.
   *
   * **화면을 먼저 바꾼다** (2026-08-26 — 「반응이 되게 느리다」).
   * 예전엔 토글 후 `load(true)` 로 전체 트래킹(수급·재무까지)을 다시 받았다 —
   * 체크 하나 누르는데 수십 초짜리 조회가 돌았다. 그룹 편입은 화면이 정확히 아는
   * 변화라 items 의 groups 만 그 자리에서 고치고, 서버엔 조용히 적는다.
   * 실패하면 되돌리고 그때 말한다 — 상태 바꾸기(applyStatus)와 같은 원칙.
   */
  async function toggleGroup(code: string, group: string) {
    const before = items;
    setItems((cur) =>
      cur.map((i) => {
        if (i.code !== code) return i;
        const gs = i.groups ?? [DEFAULT_GROUP];
        const next = gs.includes(group) ? gs.filter((g) => g !== group) : [...gs, group];
        // 마지막 그룹에서 빼면 기본 그룹으로 — 서버 규칙과 같게(무소속은 없다)
        return { ...i, groups: next.length > 0 ? next : [DEFAULT_GROUP] };
      }),
    );
    try {
      await api.watchGroupToggle(code, group);
    } catch (err) {
      setItems(before);
      setError(err instanceof Error ? err.message : "그룹 변경 실패");
    }
  }

  /**
   * 상태를 바꾼다.
   *
   * **화면을 먼저 바꾼다.** 상태는 한 번 눌러 바꾸는 값이라, 서버를 기다렸다 그리면
   * 누른 게 안 먹은 것처럼 보인다. 실패하면 되돌리고 그때 말한다.
   * (관심종목 순서에서 같은 문제를 이미 겪었다 — `load(false)` 가 캐시를 줬다)
   */
  async function setStatus(code: string, status: WatchStatus) {
    /*
     * 「보유」로 바꿀 때는 시나리오 카드가 먼저다 (2026-08-25) — 손절선·목표·근거를
     * 사기 **전**에 적는 관문. 저장하면 복기 노트의 오늘 매수가 되고, 그 뒤에 상태가
     * 바뀐다. 카드에서 「기록 없이 표시만」을 고르면 예전처럼 바로 바뀐다.
     */
    if (status === "holding" && (items.find((i) => i.code === code)?.status ?? "watching") !== "holding") {
      const r = items.find((i) => i.code === code);
      setScenario({ code, name: r?.name ?? code, price: r?.price ?? null });
      return;
    }
    await applyStatus(code, status);
  }

  async function applyStatus(code: string, status: WatchStatus) {
    const before = items;
    setItems((cur) => cur.map((i) => (i.code === code ? { ...i, status } : i)));
    try {
      await api.watchlistSetStatus(code, status);
      // 보유 구성이 바뀌었으니 집중도도 다시 센다
      api.watchConcentration().then(setConc).catch(() => undefined);
    } catch (err) {
      setItems(before);
      setError(err instanceof Error ? err.message : "상태 변경 실패");
    }
  }

  async function load(force = false) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.watchlistTracking(force);
      setItems(res.items);
      setUpdatedAt(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "알 수 없는 오류");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    loadGroups();
  }, []);

  /*
   * 다른 화면(종목 상세의 담기 시트 등)에서 관심종목이 바뀌면 **여기도 다시 받는다.**
   * 서버가 목록과 지표를 매번 합치므로 이 조회는 가볍다 — 새로 담긴 종목만 채운다.
   */
  useEffect(() => {
    if (watchedCodes.version === 0) return;
    void load();
    void loadGroups();
  }, [watchedCodes.version]);

  /**
   * 관심종목에 담는다.
   *
   * 편입가는 **지금 현재가**로 잡는다. 사용자가 직접 적게 하면 매번 입력하기 번거롭고,
   * 여기서 재는 것은 매수 단가가 아니라 "지켜보기 시작한 시점 대비 얼마나 움직였나"이므로
   * 담은 순간의 가격이 기준으로 맞다. (실제 매수 단가는 계좌 화면이 따로 본다)
   */
  async function addStock(r: StockSearchResult) {
    setAdding(true);
    setError(null);
    try {
      const code = normalizeStockCode(r.code);
      const info = (await api.stockInfo(code)) as Record<string, unknown>;
      const price = Math.abs(Number(String(info.cur_prc ?? "").replace(/[+,]/g, ""))) || 0;
      /*
       * **기존 그룹에 더한다 — 갈아치우지 않는다** (2026-10-07).
       *
       * ⚠️ 서버(`addWatchItem`)는 이미 담긴 종목이면 보낸 그룹으로 **통째로 바꾼다.**
       * 그게 별표 창에서는 맞다 — 거기선 원하는 그룹 전체를 보내니까. 그런데 여기서는
       * 지금 그룹 하나만 보내므로, 그대로 두면 **다른 그룹에서 조용히 빠진다.**
       * 다른 그룹에 있는 종목을 담을 수 있게 푼 이상 여기서 합쳐 보내야 한다.
       */
      const target = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
      const had = items.find((i) => i.code === code);
      const groups = had
        ? Array.from(new Set([...(had.groups ?? [DEFAULT_GROUP]), target]))
        : [target];
      await api.watchlistAdd({ code, name: r.name, addedPrice: price, groups });
      /* 새로 담긴 한 종목만 서버가 그 자리에서 채운다 — 전체를 다시 받지 않는다 */
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "관심종목 추가 실패");
    } finally {
      setAdding(false);
    }
  }

  async function remove(code: string) {
    try {
      await api.watchlistRemove(code);
      setItems((prev) => prev.filter((i) => i.code !== code));
      watchedCodes.markRemoved(code);
    } catch (err) {
      setError(err instanceof Error ? err.message : "삭제 실패");
    }
  }

  return (
    <div>
      <RefreshBar onRefresh={() => load()} loading={loading} updatedAt={updatedAt} auto={auto} />

      {error && <div className="error-banner">{error}</div>}

      {/*
        관심종목 담기 — 공용 검색칸으로 (2026-09-04). 눌러 놓으면 최근 본 종목이 먼저 내려온다.
        「이미 담김」 판단은 이 화면이 한다(`note`) — 공용 상자는 관심종목이 뭔지 모른다.
      */}
      <div className="search-box">
        <StockSearchBox
          placeholder={`종목명·코드로 검색해서 ${activeGroup === ALL ? DEFAULT_GROUP : activeGroup} 그룹에 추가`}
          disabled={adding}
          /*
           * ⚠️ 예전엔 「관심종목에 있기만 하면」 회색으로 막았다 (2026-10-07 에 고침).
           * 그런데 종목 상세의 별표(`WatchAddSheet`)로는 **여러 그룹에 담긴다.** 같은 앱이
           * 두 말을 한 셈이고, 그룹을 나눠 쓰는 사람은 이 화면으로는 더 담을 수가 없었다.
           *
           * 이제 **지금 그룹에 이미 있을 때만** 막는다. 다른 그룹에 있는 것은 알려 주되
           * 누를 수 있다 — 한 종목은 성격이 하나가 아니다.
           */
          note={(code) => {
            const had = items.find((i) => i.code === code);
            if (!had) return null;
            const target = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
            const gs = had.groups ?? [DEFAULT_GROUP];
            return gs.includes(target) ? "이미 이 그룹" : `${gs.join("·")} 그룹에 있음 — 여기에도 담기`;
          }}
          blocked={(code) => {
            const had = items.find((i) => i.code === code);
            if (!had) return false;
            const target = activeGroup === ALL ? DEFAULT_GROUP : activeGroup;
            return (had.groups ?? [DEFAULT_GROUP]).includes(target);
          }}
          onPick={(code, name) => void addStock({ code, name, marketName: "" })}
        />
      </div>

      {/*
        그룹 바.
        예전엔 이름과 개수만 있는 버튼 줄이었다. 그룹이 늘면 **만든 순서대로** 늘어서
        자주 보는 게 뒤로 밀렸고, 옮길 방법이 없었다.

        평소에는 고르는 자리로 두고, 「정리」를 켰을 때만 옮기고 이름을 바꾼다 —
        늘 화살표가 붙어 있으면 고르려다 잘못 눌러 순서가 바뀐다.
      */}
      {/*
        상태 필터는 **그룹 줄과 따로** 둔다. 같은 줄에 섞으면 둘이 같은 축으로 보이는데,
        실제로는 겹쳐서 걸린다 — 「반도체 중에서 대기인 것」이 되는 게 맞다.
      */}
      {/*
        섹터 집중도 (2026-08-25) — 「다 초록인데 전부 반도체」를 잡는 안전벨트 한 줄.
        신호등은 종목 하나하나를 보지만 묶음이 한 방향으로 쏠렸는지는 여기만 본다.
      */}
      {conc && conc.all.total >= 3 && (
        <div className="wl-conc">
          <span className="wl-conc-part">
            <i>관심 {conc.all.total}종목</i>
            {conc.all.top.map((t) => (
              <b key={t.sector} className={t.pct >= 50 ? "hot" : ""}>
                {t.sector} {Math.round(t.pct)}%
              </b>
            ))}
          </span>
          {conc.holding.total > 0 && (
            <span className="wl-conc-part">
              <i>보유 {conc.holding.total}종목</i>
              {conc.holding.top.map((t) => (
                <b key={t.sector} className={t.pct >= 50 ? "hot" : ""}>
                  {t.sector} {Math.round(t.pct)}%
                </b>
              ))}
            </span>
          )}
          {(conc.holding.top[0]?.pct ?? 0) >= 60 && conc.holding.total >= 2 && (
            <span className="wl-conc-warn">한 업종에 쏠려 있습니다</span>
          )}
        </div>
      )}

      {statuses.length > 0 && (
        <div className="filter-row my-chip-row">
          <span className="filter-label" title="그룹은 성격, 상태는 나와의 관계입니다">
            상태
          </span>
          <button
            className={`filter-btn ${statusFilter === null ? "active" : ""}`}
            onClick={() => setStatusFilter(null)}
          >
            전체
          </button>
          {statuses.map((s) => {
            const n = byKind.filter((i) => (i.status ?? "watching") === s.key).length;
            return (
              <button
                key={s.key}
                className={`filter-btn ${statusFilter === s.key ? "active" : ""}`}
                title={s.hint}
                onClick={() => setStatusFilter(statusFilter === s.key ? null : s.key)}
              >
                {s.label} <span className="gt-n">{n}</span>
              </button>
            );
          })}
          {/* 종류는 상태와 다른 축이라 오른쪽 끝에 따로 세운다. 「전체」에서만 — 그룹을 골랐으면 그룹이 곧 답이다 */}
          {activeGroup === ALL && byGroup.some((i) => i.isEtf) && (
            <button
              className={`filter-btn my-etf-chip ${etfOnly ? "active" : ""}`}
              title={etfOnly ? "회사 종목으로 돌아갑니다" : "ETF 만 봅니다 — 평소에는 목록에서 빠져 있습니다"}
              onClick={() => setEtfOnly(!etfOnly)}
            >
              ETF <span className="gt-n">{byGroup.filter((i) => i.isEtf).length}</span>
            </button>
          )}
        </div>
      )}

      {/*
        폰 — 그룹이 많으면 칩 줄이 **가로로 끝없이** 이어진다 (2026-08-28 「포도알처럼
        보인다」). 가로 스크롤로 눕혀 놨지만 열댓 개가 되면 끝에 뭐가 있는지도 모른 채
        밀어야 한다. 좁은 화면에서는 **고르개 하나**로 바꾼다 — 지금 어느 그룹인지도
        한눈에 보이고 자리도 한 줄이다.
        ⚠️ 편집 중일 때는 칩을 그대로 둔다 — 이름 바꾸기·순서 옮기기는 칩에만 있다.
      */}
      {!editGroupBar && (
        <div className="my-group-pick">
          {/*
            ⚠️ **폰에서는 이 고르개가 그룹 줄을 대신한다** (2026-12-02 — 벤티지:
            "모바일 버전에서는 펼치기가 안보여 etf"). 펼치기 단추를 칩 줄에만 붙였더니
            **폰에서 통째로 사라졌다** — 좁은 화면에서는 칩 줄 자체가 안 그려진다.
            두 자리가 **같은 조각**(`expandBtn`)을 쓰게 해서 한쪽만 빠지는 일을 막는다.
            같은 실수를 아침에 한 번 했다(상태 줄에 붙여서 안 보였다).
          */}
          <select
            className="group-select"
            value={activeGroup}
            onChange={(e) => setActiveGroup(e.target.value)}
            aria-label="그룹 고르기"
          >
            <option value={ALL}>전체 ({items.length})</option>
            {groups.map((g) => (
              <option value={g} key={g}>
                {g === SCOPE_GROUP ? "🧨 " : g === SUPER_GROUP ? "🌟 " : g === CROSS_GROUP ? "⚡ " : bandOf(g) ? "🔒 " : ""}
                {g} ({items.filter((i) => (i.groups ?? [DEFAULT_GROUP]).includes(g)).length})
              </option>
            ))}
          </select>
          {expandBtn}
          {pasteBtn}
          {pickBtn}
          {arrangeBtn}
          {/* 구분선 넣기도 폰에 (2026-12-04 — 벤티지: "관심종목에 구분선 넣은 기능이 안보이는 걸?").
              아래 도구 줄에만 있어서 폰에선 「⇅ 자리」를 켜도 안 나왔다 — 여섯 번째. */}
          {arranging && (
            <button className="filter-btn" onClick={() => void addDivider()} title="종목 사이를 가르는 띠">
              ― 구분선
            </button>
          )}
        </div>
      )}

      <div className="filter-row group-tabs my-chip-row">
        <button
          className={`filter-btn ${activeGroup === ALL ? "active" : ""}`}
          onClick={() => setActiveGroup(ALL)}
        >
          전체 <span className="gt-n">{items.length}</span>
        </button>
        {groups.map((g, gi) => {
          const n = items.filter((i) => (i.groups ?? [DEFAULT_GROUP]).includes(g)).length;
          /*
           * 옮길 수 있는 것은 **내가 만든 그룹뿐**이다 (2026-09-01).
           *
           * 자동 그룹은 서버가 늘 앞으로 몰아서 돌려주므로, 화살표로 옮겨 봐야
           * 다음에 열면 제자리로 온다. **안 움직이는 버튼을 보여 주면 안 된다** —
           * 고장 난 것처럼 보인다.
           */
          const movable = groups.filter((x) => x !== DEFAULT_GROUP && !isAuto(x));
          const mi = movable.indexOf(g);
          /*
           * 자동 편입의 자리 — 이름을 못 바꾸고 못 지운다. 배지도 다르다.
           * **목록은 서버가 준다** — 화면이 박아 두면 그룹이 늘 때 화면만 모른다.
           */
          const locked = g === DEFAULT_GROUP || isAuto(g);
          const band = bandOf(g);
          /*
           * **자동과 내 것 사이에 금을 긋는다** (2026-09-01).
           *
           * 벤티지: "같이 쭈루룩 있으니깐 헷갈리네. 내가 한 건 확실하게 내가 한 것들,
           * 자동으로 쌓이는 그룹은 따로 있는 거지."
           *
           * 서버가 순서를 갈라 주지만(기본 → 자동 → 내 것) 눈으로는 여전히 한 줄이다.
           * 자동 구간이 끝나는 자리에 선을 하나 넣어 **두 덩어리로 보이게** 한다.
           */
          const prev = groups[gi - 1];
          const startsMine = !isAuto(g) && g !== DEFAULT_GROUP && prev !== undefined && isAuto(prev);
          return (
            <span
              className={`gt-item${activeGroup === g ? " active" : ""}${startsMine ? " gt-mine-start" : ""}`}
              key={g}
            >
              {editGroupBar && !locked && (
                <button
                  className="gt-move"
                  onClick={() => void moveGroup(g, -1)}
                  disabled={mi <= 0}
                  title="앞으로"
                >
                  ◀
                </button>
              )}
              <button
                className={`filter-btn ${activeGroup === g ? "active" : ""}${g === SCOPE_GROUP ? " gt-scope" : ""}${g === SUPER_GROUP ? " gt-super" : ""}${g === CROSS_GROUP ? " gt-cross" : ""}${band ? ` gt-band gt-band-${band}` : ""}${editGroupBar && !locked ? groupDrag.cls(g) : ""}`}
                {...(editGroupBar && !locked ? groupDrag.props(g) : {})}
                onClick={() => (editGroupBar && !locked ? renameGroupNow(g) : setActiveGroup(g))}
                title={
                  g === SCOPE_GROUP
                    ? "현미경 — 매수 직전으로 본 종목. 모든 그룹과 지표를 보고 내가 좁힌 자리입니다.\n마이페이지 › 매수직전에서 수급·공매도·차트·뉴스를 한 자리에서 봅니다.\n이름 변경·삭제가 안 됩니다. 종목은 자유롭게 넣고 뺍니다"
                    : g === SUPER_GROUP
                    ? "슈퍼신호등 자동 편입이 담기는 그룹 — 이름 변경·삭제가 안 됩니다"
                    : g === CROSS_GROUP
                      ? "교차 신호(주도주∩슈퍼신호등) 자동 편입 그룹 — 이름 변경·삭제가 안 됩니다"
                      : band
                        ? `신호등 점수 ${band}~${Number(band) + 9}점인 종목이 자동으로 담깁니다.

` +
                          `신호등 찾기의 가장 최근 회차와 슈퍼신호등 원장에서 모읍니다. 둘 다에 있으면 높은 점수를 씁니다.

` +
                          `⚠️ 손으로 넣거나 빼도 다음 동기화가 덮습니다 — 이 그룹은 「내가 고른 것」이 아니라 「오늘 점수가 그렇다는 사실」입니다.
` +
                          `이름 변경·삭제가 안 됩니다.`
                        : editGroupBar && !locked
                          ? "눌러서 이름 바꾸기"
                          : undefined
                }
              >
                {g === SCOPE_GROUP && "🧨 "}
                {g === SUPER_GROUP && "🌟 "}
                {g === CROSS_GROUP && "⚡ "}
                {/* 자물쇠 — 「손대도 소용없다」를 한눈에 (2026-09-01) */}
                {band && "🔒 "}
                {g} <span className="gt-n">{n}</span>
                {editGroupBar && !locked && <span className="gt-pen"> ✎</span>}
              </button>
              {editGroupBar && !locked && (
                <button
                  className="gt-move"
                  onClick={() => void moveGroup(g, 1)}
                  disabled={mi < 0 || mi >= movable.length - 1}
                  title="뒤로"
                >
                  ▶
                </button>
              )}
              {/*
                삭제는 **칩마다** 붙는다 (2026-08-27).
                예전엔 그룹 바 끝에 「«고른 그룹» 삭제」 버튼 하나였는데, 편집 모드에서
                칩을 누르면 이름 바꾸기가 열려서 **지울 그룹을 고를 수가 없었다.**
                자동 편입 그룹(🌟·⚡)과 기본 그룹에는 안 붙는다 — 서버도 거부한다.
              */}
              {editGroupBar && !locked && (
                <button
                  className="gt-move gt-del"
                  onClick={() => void removeGroupNow(g)}
                  title={`「${g}」 그룹 삭제 — 담긴 종목은 기본 그룹으로 갑니다`}
                >
                  ✕
                </button>
              )}
              {/* gi 는 키 경고를 피하려고 받는다 — 실제 순서는 서버가 들고 있다 */}
              <span hidden>{gi}</span>
            </span>
          );
        })}
        {/*
          **ETF 그룹을 볼 때만** 나오는 단추 (2026-12-02 — 벤티지: "etf 편입 종목들 아래에
          쭉 나열해 줄 수 있나? 내가 키움에서 이런식으로 종목을 보고있거든").
          키움 관심종목처럼 편입 종목까지 펼친다.

          ⚠️ 처음엔 **상태 줄**에 붙였다가 여기로 옮겼다 — 그 줄은 `statuses.length > 0`
          일 때만 그려져서, 상태를 하나도 안 쓰는 사람에게는 단추가 **아예 안 보인다.**
          무엇보다 이건 **그룹에 대한 단추**라 그룹 줄이 제자리다.
        */}
        {expandBtn}
        {pasteBtn}
        <button className="filter-btn" onClick={createGroup} title="새 그룹 만들기">
          + 그룹
        </button>
        <button
          className={`filter-btn ${editGroupBar ? "active" : ""}`}
          onClick={() => setEditGroupBar((v) => !v)}
          title="그룹 이름 바꾸기 · 순서 옮기기 · 삭제"
        >
          {/*
            **이름이 기능을 말해야 한다.**
            「정리」로는 무엇을 하는 버튼인지 알 수가 없어서, 그룹 이름을 바꾸는 기능이
            있는데도 없는 줄 알고 계셨다. 하는 일을 그대로 적는다.
          */}
          {editGroupBar ? "편집 끝" : "그룹 편집"}
        </button>
        {picking && (
        <div className={`mg-bulk${picked.size > 0 ? " on" : ""}`}>
          <b>{picked.size}종목</b> 골랐습니다
          <button
            className="filter-btn"
            onClick={() => {
              const all = sort.sorted.filter((r) => !r.divider).map((r) => r.code);
              setPicked((p) => (p.size === all.length && all.length > 0 ? new Set() : new Set(all)));
            }}
          >
            {picked.size === sort.sorted.filter((r) => !r.divider).length && picked.size > 0
              ? "전체 해제"
              : "전체선택"}
          </button>
          <span className="mg-bulk-sep" />
          <label className="mg-bulk-grp">
            그룹
            <select
              className="ma-input"
              value={bulkGroupName}
              onChange={(e) => setBulkGroupName(e.target.value)}
            >
              <option value="">고르세요</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </label>
          <button
            className="filter-btn"
            disabled={picked.size === 0 || bulkBusy || !bulkGroupName}
            onClick={() => void bulkGroup()}
            title="고른 종목을 그 그룹에 넣습니다 — 이미 든 종목은 빠집니다(토글)"
          >
            {bulkBusy ? "바꾸는 중…" : "그룹 넣기/빼기"}
          </button>
          <button
            className="filter-btn"
            disabled={picked.size === 0 || bulkBusy}
            onClick={() => void bulkRebase()}
            title="편입일과 편입가를 지금 값으로 다시 잡습니다 — 「지금부터 재보고 싶을 때」"
          >
            {bulkBusy ? "다시 재는 중…" : "⟲ 지금부터 다시"}
          </button>
          <button
            className="filter-btn mg-bulk-del"
            disabled={picked.size === 0 || bulkBusy}
            onClick={() => void bulkRemove()}
          >
            {bulkBusy ? "삭제 중…" : `🗑 ${picked.size}종목 삭제`}
          </button>
          <span className="pt-n">
            ⚠️ <b>삭제</b>하면 편입가·메모도 같이 사라지고 되돌릴 수 없습니다. 그룹에서만
            빼려면 <b>그룹 넣기/빼기</b>를 쓰세요
          </span>
        </div>
      )}
      {editGroupBar && (
          <span className="pt-n gt-help">
            칩을 누르면 이름 바꾸기 · <b>✕</b> 로 삭제 · <b>◀ ▶</b> 나 끌어서 순서
          </span>
        )}
        {/*
          자리 바꾸기. **켤 때만 ▲▼ 가 붙는다** — 늘 떠 있으면 종목을 누르려다 화살표를
          누르게 된다. 끌어 옮기기(drag)는 안 쓴다: 이 앱은 폰으로 보는 시간이 더 길고
          터치 드래그는 스크롤과 싸운다. 두 칸이면 어디서든 되고 한 칸씩 정확히 움직인다.
        */}
        <button
          className={`filter-btn ${arranging ? "active" : ""}`}
          onClick={() => setArranging((v) => !v)}
          title="종목을 원하는 자리로 옮깁니다"
        >
          {arranging ? "자리 끝" : "⇅ 자리 바꾸기"}
        </button>
        {arranging && (
          <button className="filter-btn" onClick={() => void addDivider()} title="종목 사이를 가르는 빈 줄">
            ― 구분선 넣기
          </button>
        )}
        {/* 고르기 — 자리 바꾸기와 동시에 켜면 헷갈린다. 하나만 켜지게 한다 */}
        <button
          className={`filter-btn ${picking ? "active" : ""}`}
          onClick={() => {
            setPicking((v) => !v);
            setArranging(false);
            setPicked(new Set());
          }}
          title="여러 종목을 골라 한 번에 지우거나 그룹을 바꿉니다"
        >
          {picking ? "고르기 끝" : "☑ 고르기"}
        </button>
      </div>
      {arranging && (
        <div className="table-note">
          줄을 <b>길게 눌러 끌거나</b> <b>▲▼</b> 로 옮깁니다 — 지금 보고 있는 <b>«{activeGroup === ALL ? DEFAULT_GROUP : activeGroup}»</b>
          안에서의 자리이고, 같은 종목이 다른 그룹에서는 그 그룹의 자리를 따로 갖습니다.
          <b> 구분선</b>은 그룹을 새로 만들 만큼은 아닌데 눈으로는 갈라 보고 싶을 때 씁니다.
          {sort.sortKey && (
            <b className="scr-idle"> 지금은 열 이름으로 정렬 중이라 옮겨도 그대로 안 보입니다 — 정렬을 풀어 주세요.</b>
          )}
        </div>
      )}
      {editGroupBar && (
        <div className="table-note">
          그룹을 <b>끌어서</b> 옮기거나(PC) ◀ ▶ 로 옮기고(폰), 그룹 이름을 누르면 이름을 바꿉니다. 순서는 저장되어 다음에도
          그대로입니다. <b>기본 그룹은 늘 맨 앞</b>이라 옮길 수 없습니다.
        </div>
      )}

      {/* 관심종목 요약 카드는 뺌 (2026-12-04 — 벤티지: "관심종목에 요약 저 부분 없애도 될듯") */}

      {loading && items.length === 0 && <div className="empty">불러오는 중...</div>}

      {!loading && items.length > 0 && visible.length === 0 && (
        !expanding && <div className="page-note">이 그룹에 담긴 종목이 없습니다.</div>
      )}

      {!loading && items.length === 0 && (
        <div className="page-note">
          관심종목이 없습니다. 시황·거래상위·알고리즘 탭에서 종목을 열고 ☆ 버튼을 눌러 추가하세요.
        </div>
      )}

      {pasteOpen && (
        <div className="my-paste">
          <textarea
            className="my-paste-in"
            value={bulkPaste}
            onChange={(e) => setBulkPaste(e.target.value)}
            placeholder={`종목코드를 붙여 넣으세요 — 줄바꿈·쉼표·공백 아무거나
예) 487240 0167A0 395270`}
            rows={3}
          />
          <div className="filter-row">
            <span className="pt-n">
              「{activeGroup === ALL ? DEFAULT_GROUP : activeGroup}」 그룹에 담습니다 · 여섯 자리 영숫자만 읽습니다
            </span>
            <button className="filter-btn" onClick={() => void runBulkPaste()} disabled={!bulkPaste.trim()}>
              담기
            </button>
          </div>
          {pasteMsg && <div className="page-note">{pasteMsg}</div>}
        </div>
      )}

      {!expanding && visible.length > 0 && (
        <div className="filter-row my-view-row">
          <span className="filter-label">보기</span>
          <button
            className={`filter-btn ${viewMode === "quote" ? "active" : ""}`}
            onClick={() => setViewMode("quote")}
            title="시세표 — 시세분석과 같은 표. 수급 기간·흐름·목록/간단히·두 단·분석모드"
          >
            시세표
          </button>
          <button
            className={`filter-btn ${viewMode === "judge" ? "active" : ""}`}
            onClick={() => setViewMode("judge")}
            title="판정표 — 충족·판정 칸, 상태·그룹 고치기(▼ 펼침)"
          >
            판정표
          </button>
        </div>
      )}

      {expanding && <EtfExpandView group={activeGroup} onSelectStock={onSelectStock} />}

      {!expanding && viewMode === "quote" && visible.some((i) => !i.divider) && (
        <ScreenerPage
          onSelectStock={onSelectStock}
          watchEmbed={{
            group: activeGroup === ALL ? null : activeGroup,
            codes: visible.filter((i) => !i.divider).map((i) => i.code),
          }}
        />
      )}

      {!expanding && viewMode === "judge" && visible.length > 0 && (
        <div className="data-table-wrap">
          <table className="data-table">
            {/*
              스물세 칸 → **아홉 칸** (2026-08-25 개편 — 「옆으로 너무 길어 PC 도
              폰도 못 본다」). 수급 여섯 값은 부호 점 여섯 개로, 판정 여섯 개도
              점으로 줄이고, 숫자·편집은 ▼ 펼침에 들어갔다. 어느 화면 폭에서든
              옆으로 밀지 않고 다 보인다.
            */}
            <thead>
              <tr>
                <SortableTh columnKey="name" label="종목명" accessor={(r: TrackedStock) => r.name} sort={sort} className="sticky-col" />
                <SortableTh columnKey="price" label="현재가" accessor={(r: TrackedStock) => r.price} sort={sort} />
                <SortableTh columnKey="changeRate" label="당일" accessor={(r: TrackedStock) => r.changeRate} sort={sort} />
                <SortableTh columnKey="returnRate" label="수익률" accessor={(r: TrackedStock) => r.returnRate ?? 0} sort={sort} />
                {/*
                  경과 (2026-08-28 요청) — 수익률 밑에 회색 작은 글씨로 붙어 있어 눈에
                  안 띄었다. 제 칸으로 올리고 **정렬 가능**하게 — 「오래 들고 있는데 안
                  가는 것」을 골라내는 게 이 값을 보는 이유다.
                */}
                <SortableTh
                  columnKey="held"
                  label="경과"
                  accessor={(r: TrackedStock) => heldDays(r.addedAt)}
                  sort={sort}
                  thProps={{ title: "편입일로부터 며칠 지났나 — 같은 +8% 라도 사흘과 여덟 달은 다르다" }}
                />
                <SortableTh columnKey="pass" label="충족" accessor={(r: TrackedStock) => r.passCount} sort={sort} />
                <th title="외인 5·10·20일 / 기관 5·20·60일 순매수 방향 — 빨강이 순매수. 값은 ▼ 를 펴면 나옵니다">수급</th>
                <th title="정배열·캔들·공매도·대차·목표가·의견 — 초록 = 충족, 파랑 = 미달, 회색 = 판단 불가. 자세한 건 ▼">판정</th>
                <SortableTh
                  columnKey="upside"
                  label="목표가"
                  accessor={(r: TrackedStock) => r.upside ?? -999}
                  sort={sort}
                />
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sort.sorted.map((r, i, arr) =>
                /*
                  ⚠️ **구분선은 종목이 아니다.**
                  값 칸을 비우고 한 줄을 통째로 쓴다 — 시세를 안 받으므로 채울 것도 없다.
                  키움 HTS 관심종목의 그 빈 줄과 같은 물건이다.
                */
                r.divider ? (
                  <tr
                    key={r.code}
                    className={`mg-divider${arranging ? rowDrag.cls(r.code) : ""}`}
                    {...(arranging ? rowDrag.props(r.code) : {})}
                  >
                    <td colSpan={99}>
                      {/* 왼쪽에 붙인다 (2026-12-04 — 벤티지: "이렇게 들어가는데??"). 표가 가로로 넓어서
                          99칸을 합친 칸의 오른쪽 끝에 이름·▲▼가 놓였고, 폰에선 화면 밖이라 빈 줄로만 보였다 */}
                      <div className="mg-divider-in">
                        {arranging && (
                          <span className="mg-move">
                            <button className="gt-move" onClick={() => void moveStock(r.code, -1)} disabled={i === 0}>
                              ▲
                            </button>
                            <button
                              className="gt-move"
                              onClick={() => void moveStock(r.code, 1)}
                              disabled={i === arr.length - 1}
                            >
                              ▼
                            </button>
                          </span>
                        )}
                        <span className="mg-divider-label">{r.name || " "}</span>
                        {arranging && (
                          <button className="row-del-btn" onClick={() => void remove(r.code)} title="구분선 지우기">
                            ✕
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                <Fragment key={r.code}>
                <tr
                  className={`clickable-row${arranging ? rowDrag.cls(r.code) : ""}`}
                  onClick={() => onSelectStock(r.code, r.name)}
                  {...(arranging ? rowDrag.props(r.code) : {})}
                >
                  <td className="sticky-col">
                    {/*
                      체크박스는 **고르기를 켤 때만** 붙는다 — 늘 있으면 종목을
                      누르려다 체크를 누른다. `stopPropagation` 이 없으면 체크하면서
                      종목 화면으로 떠난다.
                    */}
                    {picking && (
                      <input
                        type="checkbox"
                        className="mg-pick"
                        checked={picked.has(r.code)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          setPicked((p) => {
                            const next = new Set(p);
                            if (next.has(r.code)) next.delete(r.code);
                            else next.add(r.code);
                            return next;
                          });
                        }}
                      />
                    )}
                    {arranging && (
                      <span className="mg-move" onClick={(e) => e.stopPropagation()}>
                        <button className="gt-move" onClick={() => void moveStock(r.code, -1)} disabled={i === 0}>
                          ▲
                        </button>
                        <button
                          className="gt-move"
                          onClick={() => void moveStock(r.code, 1)}
                          disabled={i === arr.length - 1}
                        >
                          ▼
                        </button>
                      </span>
                    )}
                    {r.name}
                    {/* 그룹·상태는 이름 아래 한 줄 — 칼럼 두 개가 통째로 줄었다 */}
                    <span className="wl-sub">
                      {(r.groups ?? [DEFAULT_GROUP]).map((g, i) => (
                        <Fragment key={g}>
                          {i > 0 && " · "}
                          {g === SUPER_GROUP ? <em className="wl-super">🌟 {g}</em> : g}
                        </Fragment>
                      ))}
                      <i className={`wl-st st-${r.status ?? "watching"}`}>
                        {statuses.find((s) => s.key === (r.status ?? "watching"))?.label}
                      </i>
                    </span>
                  </td>
                  {/* 실시간이 있으면 그 값이 먼저다(●) — 40초 트래킹 조회 사이를 1.5초로 메운다 */}
                  {(() => {
                    const lv = liveOf(r.code);
                    const price = lv?.price ?? r.price;
                    const rate = lv?.rate ?? r.changeRate;
                    const ret =
                      lv && r.addedPrice > 0
                        ? ((lv.price - r.addedPrice) / r.addedPrice) * 100
                        : r.returnRate;
                    return (
                      <>
                        <td>
                          {/* 소켓 값일 때만 ● — REST 폴백은 「실시간」이 아니다 (2026-09-18 전수검증 D7) */}
                          {lv?.rt && <span className="uw-live-dot" title="키움 실시간 (1.5초)" />}
                          {fmtNum(price)}
                        </td>
                        <td className={signClass(rate)}>{fmtPct(rate)}</td>
                        {/*
                          수익률 아래 **편입 기간** (2026-08-27) — 「며칠 들고 얼마」가
                          한 칸에 있어야 뜻이 산다. +8% 가 사흘이면 잘 잡은 것이고
                          여덟 달이면 예금만도 못한 것인데, 날짜만으로는 그게 안 읽힌다.
                        */}
                        <td className={signClass(ret)}>{fmtPct(ret)}</td>
                        {/* 경과 — 편입일 기준. 한 달 넘으면 개월로 (「173일」보다 「5.7개월」이 빨리 읽힌다) */}
                        {/* 한 달·석 달을 넘으면 색이 진해진다 — 훑을 때 묵은 것이 먼저 눈에 든다 */}
                        <td
                          className={`num wl-held-cell${heldDays(r.addedAt) >= 91 ? " old" : heldDays(r.addedAt) >= 31 ? " aged" : ""}`}
                          title={`편입 ${fmtDate(r.addedAt)} — ${heldDays(r.addedAt)}일 경과`}
                        >
                          {heldLabel(r.addedAt)}
                        </td>
                      </>
                    );
                  })()}
                  <td>
                    <span className={`wl-pass ${passClass(r)}`}>
                      {r.passCount}/{r.passTotal}
                    </span>
                  </td>
                  {/* 수급 — 값 여섯을 부호 점 여섯으로. 값은 펼침에 있고, 점에 마우스를 올리면 보인다 */}
                  <td className="wl-flow-cell" onClick={(e) => { e.stopPropagation(); setExpanded(expanded === r.code ? null : r.code); }}>
                    <span className="wl-flow">
                      <i>외</i>
                      {([["5일", r.foreign5], ["10일", r.foreign10], ["20일", r.foreign20]] as const).map(([l, v]) => (
                        <b key={l} className={v > 0 ? "up" : v < 0 ? "down" : "flat"} title={`외국인 ${l} ${fmtNum(v)}백만`} />
                      ))}
                      <i>기</i>
                      {([["5일", r.inst5], ["20일", r.inst20], ["60일", r.inst60]] as const).map(([l, v]) => (
                        <b key={l} className={v > 0 ? "up" : v < 0 ? "down" : "flat"} title={`기관 ${l} ${fmtNum(v)}백만`} />
                      ))}
                    </span>
                  </td>
                  {/* 판정 — 여섯 항목을 점으로. 초록 = 좋은 쪽 */}
                  <td className="wl-flow-cell" onClick={(e) => { e.stopPropagation(); setExpanded(expanded === r.code ? null : r.code); }}>
                    <JudgeChips r={r} />
                  </td>
                  {/* 목표가는 금액이 아니라 남은 폭으로 — 금액은 종목마다 자릿수가 달라 못 견준다 */}
                  <td className={r.upside == null ? "" : r.upside > 0 ? "positive" : "negative"}>
                    {r.upside == null ? "-" : `${r.upside > 0 ? "+" : ""}${r.upside.toFixed(0)}%`}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button
                      className={`wl-more${expanded === r.code ? " on" : ""}`}
                      onClick={() => setExpanded(expanded === r.code ? null : r.code)}
                      title="수급 숫자·편입 정보·그룹·상태 편집"
                    >
                      {expanded === r.code ? "▲" : "▼"}
                    </button>
                  </td>
                </tr>
                {/*
                  펼침 행 — 표에서 뺀 것들이 전부 여기 있다. 폭이 아니라 **아래**로
                  펼치므로 폰에서도 안 밀린다. 그룹·상태 편집도 여기서 한다.
                */}
                {expanded === r.code && (
                  <tr className="wl-expand">
                    {/* 머리 칸 수와 같아야 한다 — 「경과」가 늘어 10 (2026-08-28) */}
                    <td colSpan={10} onClick={(e) => e.stopPropagation()}>
                      <div className="wl-ex">
                        <div className="wl-ex-grid">
                          <span><em>편입일</em><b>{fmtDate(r.addedAt)}</b></span>
                          <span><em>편입가</em><b>{fmtNum(r.addedPrice)}</b></span>
                          <span><em>외인 5/10/20일</em><b className="num">{fmtNum(r.foreign5)} / {fmtNum(r.foreign10)} / {fmtNum(r.foreign20)}</b></span>
                          <span><em>기관 5/20/60일</em><b className="num">{fmtNum(r.inst5)} / {fmtNum(r.inst20)} / {fmtNum(r.inst60)}</b></span>
                          <span>
                            <em>캔들</em>
                            <b>
                              {r.above5 === null && r.above20 === null
                                ? "-"
                                : [r.above5 ? "5일선 위" : null, r.above20 ? "20일선 위" : null].filter(Boolean).join(" · ") || "둘 다 아래"}
                            </b>
                          </span>
                          <span><em>공매도 / 대차</em><b>{trendMark(r.shortTrend, true)} / {trendMark(r.lendingTrend, true)}</b></span>
                          <span>
                            <em>증권사 의견</em>
                            <b>
                              {r.opinionMove == null
                                ? "-"
                                : `${r.opinionMove > 0 ? "▲상향" : r.opinionMove < 0 ? "▼하향" : "유지"} (${r.brokerCount ?? 0}곳)`}
                            </b>
                          </span>
                        </div>
                        <div className="wl-ex-edit">
                          <div className="mg-cell wl-status">
                            <em className="wl-ex-k">상태</em>
                            {statuses.map((s) => (
                              <button
                                key={s.key}
                                className={`mg-chip st-${s.key}${(r.status ?? "watching") === s.key ? " on" : ""}`}
                                title={s.hint}
                                onClick={() => void setStatus(r.code, s.key)}
                              >
                                {s.label}
                              </button>
                            ))}
                          </div>
                          <div className="mg-cell">
                            <em className="wl-ex-k">그룹</em>
                            {groups.map((g) => {
                              const on = (r.groups ?? [DEFAULT_GROUP]).includes(g);
                              return (
                                <button
                                  key={g}
                                  className={`mg-chip${on ? " on" : ""}`}
                                  onClick={() => void toggleGroup(r.code, g)}
                                >
                                  {on ? "☑" : "☐"} {g}
                                </button>
                              );
                            })}
                          </div>
                          <button
                            className="row-del-btn"
                            onClick={() => {
                              setExpanded(null);
                              remove(r.code);
                            }}
                            title="관심종목에서 제거"
                          >
                            ✕ 관심종목에서 빼기
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
                ),
              )}
            </tbody>
          </table>
          <div className="table-note">
            수익률은 편입가 대비 · 순매매 단위는 백만원 · 충족은 판단 가능한 항목만 셉니다(데이터가 없으면 분모에서도 뺍니다)
            <br />
            <JudgeLegend />
          </div>
        </div>
      )}

      {scenario && (
        <ScenarioCard
          code={scenario.code}
          name={scenario.name}
          price={scenario.price}
          onDone={() => {
            void applyStatus(scenario.code, "holding");
            setScenario(null);
          }}
          onSkip={() => {
            void applyStatus(scenario.code, "holding");
            setScenario(null);
          }}
          onCancel={() => setScenario(null)}
        />
      )}
    </div>
  );
}
