import { useCallback, useEffect, useRef, useState } from "react";
import { tileHeat, useAppearance } from "../useAppearance";
import { useWatchGroupTiles, type GroupSource } from "../useWatchGroupTiles";
import { api, type EvaluatedTheme, type SectorRow, type ThemeRow, type ThemeStrength } from "../api";
import { ConstituentSheet, type ConstituentTarget } from "../components/overview/ConstituentSheet";
import { useMyTagsChanged } from "../myTagsBus";
import { RefreshBar } from "../components/RefreshBar";
import { useSection } from "../useSection";
import { useCardOrder } from "../useCardOrder";
import { SizeByPicker, TreemapGrid, type MapTile, type SizeMode } from "../components/TreemapGrid";
import { UsThemeMap } from "../components/UsThemeMap";
import { ThemeChartView } from "../components/ThemeChartView";

/**
 * 테마/업종 MAP.
 *
 * 기본을 **내 테마**로 바꿨다. 키움 분류는 시장이 실제로 묶어 부르는 판과 잘 안 맞는다 —
 * 반도체 장비와 HBM 이 한 덩어리로 들어가 있고, 지금 돈이 도는 축은 그보다 잘게 갈린다.
 * 내가 손으로 짠 테마가 그 판을 그대로 담고 있으므로, **원래 편성된 조들 중에서 오늘
 * 누가 주목받고 있는가**를 보려면 이쪽이 맞다.
 *
 * 키움 테마·업종도 그대로 남겨 둔다 — 내가 안 만든 판이 뜨는 날을 놓치면 안 되니까.
 */
/*
 * MAP 이 하는 일은 **"어느 묶음이 오늘 도는가"** 를 한 눈에 보는 것이다.
 * 그 묶음이 꼭 테마일 이유가 없다 — 내가 짜 둔 관심종목 그룹이야말로 내가 실제로
 * 보고 있는 묶음인데, 그건 표로만 볼 수 있었다. 그래서 세 개를 모드로 올린다.
 *
 * 「내가 만든 것만 / 옮겨온 것 포함」 토글은 그대로 둔다 — 인포스탁 테마를 「내 테마」
 * 안에 그대로 두기로 했으니, 그걸 걸러 볼 수단이 없으면 지도가 인포스탁으로 뒤덮인다.
 */
type Mode = "mine" | "naver" | "watchAi" | "watchKiwoom" | "watchUs" | "theme" | "sector";

const WATCH_MODES: { key: Mode; label: string; source: GroupSource }[] = [
  { key: "watchAi", label: "관심종목 (VNTG)", source: "watchAi" },
  { key: "watchKiwoom", label: "관심종목 (키움연동)", source: "watchKiwoom" },
  { key: "watchUs", label: "관심종목 (해외)", source: "watchUs" },
];

/**
 * 모드 전체 — **버튼 순서를 사용자가 정한다** (2026-08-28 요청).
 * 끌어서 옮기거나 설정 > 서브탭 순서에서. 저장은 서브탭들과 같은 훅(서버 저장)이다.
 * SubTabOrderPanel 이 이 목록을 그대로 읽으므로 여기가 유일한 정의다.
 */
export const MAP_MODES: { key: Mode; label: string }[] = [
  /*
   * **「내 테마」 → 「내 태그」** (2026-09-01).
   *
   * 이름만 바뀐 게 아니다. 이제 **종목 상세 메모 위에서 바로 붙인다** — 종목을
   * 보다가 「이건 로봇이네」 싶을 때 그 자리에서 태그를 치면 그게 곧 이 판이 된다.
   * 「테마를 만들고 종목을 넣는」 것보다 훨씬 자주 손이 간다.
   *
   * ⚠️ **키움 테마·업종을 뺐다** (벤티지 요청). 남의 분류라 내가 보는 판과 안 맞고,
   * 네이버 테마가 같은 자리를 더 잘 메운다. 정의를 여기 하나만 두므로 서브탭
   * 순서 설정(SubTabOrderPanel)에서도 함께 사라진다.
   */
  /*
   * 기본 순서는 벤티지가 정한 것이다 (2026-09-01):
   *   내 태그 → 관심종목(VNTG) → 네이버 테마 → 관심종목(해외) → 관심종목(키움연동)
   *
   * 내가 붙인 것이 맨 앞이고, 그다음이 내가 담아 둔 종목, 그다음이 남의 분류다.
   *
   * ⚠️ 여기는 **기본값**일 뿐이다. 「설정 > 화면 > 서브탭 순서」에서 끌어 옮기면
   * 그쪽이 이긴다(`useCardOrder("map.modes")`) — 이 배열을 고쳐도 이미 저장해 둔
   * 순서가 있으면 안 바뀐다.
   */
  { key: "mine", label: "내 태그" },
  { key: "watchAi", label: "관심종목 (VNTG)" },
  { key: "naver", label: "네이버 테마" },
  { key: "watchUs", label: "관심종목 (해외)" },
  { key: "watchKiwoom", label: "관심종목 (키움연동)" },
  /*
   * 「🇺🇸 한미 짝」(pairs, 2026-09-15 PairTiles)은 걷어냈다 (2026-09-17 — 벤티지: "짝이 안 맞고 효용이 없다").
   * 이름으로 잇던 다리라 얇았다. 대신 시황 「돈의 방향」 카드가 미국 섹터 ETF ↔ 국내 대표 ETF 로 본다.
   * PairTiles.tsx·서버 themeBridge 는 남겨 둔다(되살릴 수 있게). 저장된 모드 순서에 pairs 가 남아도 무시된다.
   */
];



/**
 * 테마 하나의 시가총액 — 구성종목 합.
 *
 * 스냅샷에 없는 종목은 빠지므로 **어림값**이다. 전부 0 이면(값을 못 받았으면)
 * null 을 돌려준다 — 0 을 주면 그 타일이 지도에서 통째로 사라진다.
 */
function sumCap(stocks: { marketCap?: number | null }[]): number | null {
  const n = stocks.reduce((a, s) => a + (s.marketCap ?? 0), 0);
  return n > 0 ? n : null;
}

/** 테마 하나의 오늘 거래대금 — 구성종목 합. 같은 이유로 0 이면 null */
function sumValue(stocks: { tradeValue?: number | null }[]): number | null {
  const n = stocks.reduce((a, s) => a + (s.tradeValue ?? 0), 0);
  return n > 0 ? n : null;
}

/**
 * **국내 · 해외 두 판** (2026-12-07 — 벤티지: "방금 만든거 시황대시보드 map에 국내 해외 탭으로 넣자").
 * 해외는 시세분석(해외) 「테마 MAP」과 **같은 부품**(`UsThemeMap`)이다 — 두 벌로 만들면 한쪽만 고치는 날이 온다.
 * 고른 판은 이 기기에 남는다. 국내 판은 아래 `MapPageKr` 그대로다(훅이 갈리지 않게 따로 둔 컴포넌트).
 */
export function MapPage({ onSelectStock }: { onSelectStock: (code: string, name: string) => void }) {
  const [side, setSideRaw] = useState<"kr" | "us">(() => {
    try {
      return localStorage.getItem("vntg.map.side") === "us" ? "us" : "kr";
    } catch {
      return "kr";
    }
  });
  const setSide = (v: "kr" | "us") => {
    setSideRaw(v);
    try {
      localStorage.setItem("vntg.map.side", v);
    } catch {
      /* 못 적어도 이번엔 바뀐다 */
    }
  };
  /*
   * **지도 | 추이** (2026-12-15 — 벤티지: 테마별 등락률을 기간 선 그래프로, 거래대금 문턱·직접 고르기·겹쳐 보기·통계).
   * 국내 판에만 있다 — 해외 테마는 일봉 원장이 없어 기간 지수를 못 만든다.
   */
  const [krView, setKrViewRaw] = useState<"map" | "chart">(() => {
    try {
      return localStorage.getItem("vntg.map.krView") === "chart" ? "chart" : "map";
    } catch {
      return "map";
    }
  });
  const setKrView = (v: "map" | "chart") => {
    setKrViewRaw(v);
    try {
      localStorage.setItem("vntg.map.krView", v);
    } catch {
      /* 못 적어도 이번엔 바뀐다 */
    }
  };
  return (
    <div>
      <div className="filter-row map-side">
        <button type="button" className={`filter-btn${side === "kr" ? " active" : ""}`} onClick={() => setSide("kr")}>
          🇰🇷 국내
        </button>
        <button type="button" className={`filter-btn${side === "us" ? " active" : ""}`} onClick={() => setSide("us")}>
          🇺🇸 해외
        </button>
        {side === "kr" && (
          <>
            <span className="tc-sep" />
            <button type="button" className={`filter-btn${krView === "map" ? " active" : ""}`} onClick={() => setKrView("map")}>
              🗺 지도
            </button>
            <button type="button" className={`filter-btn${krView === "chart" ? " active" : ""}`} onClick={() => setKrView("chart")}>
              📈 추이·통계
            </button>
          </>
        )}
      </div>
      {side === "us" ? <UsThemeMap /> : krView === "chart" ? <ThemeChartView onSelectStock={onSelectStock} /> : <MapPageKr onSelectStock={onSelectStock} />}
    </div>
  );
}

function MapPageKr({ onSelectStock }: { onSelectStock: (code: string, name: string) => void }) {
  const { theme } = useAppearance();
  const [mode, setMode] = useState<Mode>("mine");
  /* 모드 버튼 순서 — 서브탭들과 같은 저장(서버) */
  const modeOrder = useCardOrder(
    "map.modes",
    MAP_MODES.map((m) => m.key),
  );
  const [sectorMarket, setSectorMarket] = useState<"kospi" | "kosdaq">("kospi");
  const [constituent, setConstituent] = useState<ConstituentTarget | null>(null);
  /** 옮겨온(인포스탁) 테마를 섞을지. 기본은 내가 만든 것만 */
  const [includeImported, setIncludeImported] = useState(false);
  /** 타일 크기를 무엇으로 — 시총이 기본. 균등은 예전 배치 */
  const [sizeBy, setSizeBy] = useState<SizeMode>("cap");
  /** 크기 차이를 눌러 그릴지 — 안 누르면 큰 테마 하나가 화면을 먹는다 */
  const [compress, setCompress] = useState(true);

  const [mine, setMine] = useState<EvaluatedTheme[]>([]);
  const [mineLoading, setMineLoading] = useState(true);
  const [mineError, setMineError] = useState<string | null>(null);
  /** 내 태그의 스냅샷 시각(ms) — 서버 `snapshotAt` (2026-09-18 전수검증 D1) */
  const [mineAt, setMineAt] = useState<number | null>(null);
  const mineSeq = useRef(0);

  /*
   * 네이버 테마 모드 (2026-08-28, 테마 DB 개편) — **266개 분류를 지도에 올린다.**
   * 표(테마 DB)는 정렬해 파고드는 자리고, 지도는 「오늘 어느 판이 도는가」를 한 눈에
   * 보는 자리다. 거래대금 문턱이 없으면 죽은 테마 타일로 덮이므로 300억으로 자른다.
   */
  const [naver, setNaver] = useState<ThemeStrength[] | null>(null);
  const [naverError, setNaverError] = useState<string | null>(null);
  /** 네이버 테마 스냅샷 시각(ms) — 서버 `at` 는 epoch 문자열, 비면 모른다 */
  const [naverAt, setNaverAt] = useState<number | null>(null);
  /*
   * 응답 순서 지킴 (2026-09-18 전수검증 D20) — 새로고침 직후 느린 옛 응답이 새 것을 덮지 않게.
   * 나중에 보낸 요청만 반영한다.
   */
  const naverSeq = useRef(0);
  const loadNaver = useCallback(() => {
    const seq = ++naverSeq.current;
    api
      .themeStrength("kr")
      .then((r) => {
        if (seq !== naverSeq.current) return;
        setNaver(r.themes);
        const at = Number(r.at);
        setNaverAt(Number.isFinite(at) && at > 0 ? at : null);
        setNaverError(null);
      })
      .catch((e: Error) => {
        if (seq !== naverSeq.current) return;
        setNaverError(e.message);
      });
  }, []);
  /*
   * **모드와 상관없이 받는다** (2026-11-24). 맨 위의 「지금 몰린 테마 5」가 이 값을 쓰는데,
   * 그 줄은 내 태그를 보고 있든 관심종목을 보고 있든 늘 떠 있어야 한다 — 「시장에 돈이
   * 어디로 몰렸나」는 내가 어느 판을 보고 있느냐와 상관없는 물음이다.
   * 서버가 캐시해 두는 값이라 모드를 오가도 조회가 안 는다.
   */
  useEffect(() => {
    if (naver !== null) return;
    loadNaver();
  }, [naver, loadNaver]);
  /*
   * **한 번 받으면 끝이던 것을 주기 갱신으로** (2026-09-18 전수검증 D1).
   * 다른 모드(테마·업종 180초, 관심종목 20~120초)는 스스로 다시 받는데 네이버 테마만
   * 페이지를 연 시각에 멈춰 있었다. 테마·업종과 같은 180초로, 조용히(스켈레톤 없이) 갈아끼운다.
   */
  useEffect(() => {
    const timer = setInterval(loadNaver, 180_000);
    return () => clearInterval(timer);
  }, [loadNaver]);
  /*
   * **테마를 숨기면 다시 받는다** (2026-08-31 — "어제 만든 숨기기 기능 작동안한다").
   *
   * 위 effect 는 `naver !== null` 이면 안 받는다 — 한 번 받으면 끝이라는 뜻이다.
   * 그래서 테마 DB 에서 숨겨도 지도는 옛 목록을 계속 그렸다. 서버는 제대로 걸러
   * 주고 있었는데 **화면만 낡아 있어서** 「숨기기가 안 된다」로 보였다.
   */
  useEffect(() => {
    const onHidden = () => setNaver(null);
    window.addEventListener("vntg:theme-hidden", onHidden);
    return () => window.removeEventListener("vntg:theme-hidden", onHidden);
  }, []);
  /*
   * **문턱을 300억 → 3,000억으로** (2026-11-24 — 벤티지: "네이버 테마말야.. 너무 많은데
   * 이거 좀 걸러낼 수는 없으려나? 시총이 너무작거나 거래대금 너무 적은 테마는 걸러도
   * 괜찮지 않아?").
   *
   * ## 시총으로는 못 자른다 — 재 보고 알았다
   *
   * 테마는 **종목 묶음**이라 합계 시총이 크다. 300억 문턱을 통과한 191개의 시총 분포가
   * 최소 **9,826억(≈1조)** · 중앙 54.8조였다. 「시총이 작은 테마」라는 게 사실상 없으므로
   * 시총 문턱은 아무것도 안 거른다. 종목 3개 이하인 테마도 191개 중 **5개**뿐이었다.
   * 어지러운 까닭은 작은 테마가 섞여서가 아니라 **그냥 개수가 많아서**다.
   *
   * ## 그래서 거래대금 하나로 자른다 (2026-11-24 실측, 코스피 +6.3% 폭등장 기준)
   *
   *     300억 191개 · 1,000억 146개 · 3,000억 92개 · 5,000억 73개 · 1조 47개
   *
   * 벤티지가 **3,000억(92개)** 을 골랐다 — 지금의 절반이라 타일이 두 배 커지고 이름과
   * 등락률이 다 읽힌다.
   *
   * ⚠️ **고정 문턱은 한산한 날 화면을 비운다.** 위 개수는 폭등장의 것이라 평소엔 더 적다.
   * 그래서 **최소 40개는 그리도록 받침**을 둔다 — 문턱을 통과한 게 40개가 안 되면 거래대금
   * 상위 40개로 대신한다. 「오늘은 돈이 안 돈다」는 정보는 범례의 개수가 말해 준다.
   */
  const NAVER_MIN_VALUE = 3000;
  const NAVER_FLOOR = 40;
  const naverTiles = (() => {
    const live = (naver ?? []).filter((t) => !t.gone);
    const passed = live.filter((t) => t.tradeValue >= NAVER_MIN_VALUE);
    const rows =
      passed.length >= NAVER_FLOOR
        ? passed
        : live.slice().sort((a, b) => b.tradeValue - a.tradeValue).slice(0, NAVER_FLOOR);
    /* 그리는 차례는 등락률 순 그대로 — 고르는 자(거래대금)와 보는 자(등락률)는 다르다 */
    return rows.slice().sort((a, b) => b.changeRate - a.changeRate);
  })();

  /*
   * **지금 가장 몰린 테마 다섯** (2026-11-24 — 벤티지: "최상단에 지금 가장 집중되고 있는
   * 테마를 보여줬으면 좋겠는데? … 가장 거래대금도 많고 상승률도 좋은 5개 테마").
   *
   * ## 점수를 안 만들었다 — **거르고 나서 고른다**
   *
   * 「거래대금 × 등락률」 같은 합성 점수를 만들면 또 검증 안 된 자가 생기고, 무엇보다
   * **왜 이게 1등인지 화면이 설명을 못 한다.** 그래서 CIS 순서를 그대로 따른다 —
   *
   *     ① 체: 거래대금 상위 20개만 남긴다 (돈이 실제로 몰린 판)
   *     ② 추세: 그 안에서 등락률 순으로 다섯
   *
   * 화면에도 그 말을 그대로 적는다(「거래대금 상위 20 중 많이 오른 순」). 합산도 가중치도
   * 없으니 숫자를 보고 바로 맞대 볼 수 있다.
   *
   * ⚠️ 모드와 **상관없이** 네이버 테마로 뽑는다. 내 태그를 보고 있든 관심종목을 보고 있든
   * 「시장에 돈이 어디로 몰렸나」는 같은 물음이다.
   */
  const HOT_POOL = 20;
  const hotThemes = (naver ?? [])
    .filter((t) => !t.gone)
    .slice()
    .sort((a, b) => b.tradeValue - a.tradeValue)
    .slice(0, HOT_POOL)
    .sort((a, b) => b.changeRate - a.changeRate)
    .slice(0, 5);

  async function loadMine(force = false) {
    /* 응답 순서 지킴 (2026-09-18 전수검증 D20) — 태그 변경·새로고침이 겹칠 때 옛 응답이 새 것을 덮지 않게 */
    const seq = ++mineSeq.current;
    setMineLoading(true);
    setMineError(null);
    try {
      const r = await api.customThemes(force);
      if (seq !== mineSeq.current) return;
      setMine(r.themes);
      setMineAt(r.snapshotAt > 0 ? r.snapshotAt : null);
    } catch (e) {
      if (seq !== mineSeq.current) return;
      setMineError(e instanceof Error ? e.message : "내 테마를 못 불러왔습니다");
    } finally {
      if (seq === mineSeq.current) setMineLoading(false);
    }
  }

  useEffect(() => {
    void loadMine();
  }, []);
  /* 다른 자리에서 태그를 바꾸면 다시 읽는다 — 탭이 떠 있는 채로 남아 처음 한 번만 받던 것 (2026-09-15) */
  useMyTagsChanged(() => void loadMine());

  const themes = useSection<{ top: ThemeRow[]; bottom: ThemeRow[] }>("themes", 180_000);
  const sectors = useSection<{ kospi: SectorRow[]; kosdaq: SectorRow[] }>("sectors", 180_000);

  // 등락률을 못 낸 테마(구성종목이 스냅샷에 없는 경우)는 타일로 만들 수 없다
  const mineTiles = mine
    .filter((t) => t.changeRate !== null && t.stocks.length > 0)
    .filter((t) => includeImported || (t.source ?? "manual") === "manual")
    .sort((a, b) => (b.changeRate ?? 0) - (a.changeRate ?? 0));

  // 테마는 상위/하위를 합쳐 등락률 순으로 한 화면에 배치 (코드 중복 제거)
  const themeTiles = (() => {
    const merged = new Map<string, ThemeRow>();
    for (const t of [...(themes.data?.top ?? []), ...(themes.data?.bottom ?? [])]) {
      merged.set(t.code, t);
    }
    return [...merged.values()].sort((a, b) => b.changeRate - a.changeRate);
  })();

  /** 관심종목 그룹 타일 — 세 출처가 같은 방식으로 계산돼야 견줄 수 있다 */
  const watchSource = WATCH_MODES.find((m) => m.key === mode)?.source ?? null;
  const watch = useWatchGroupTiles(watchSource);

  const sectorTiles = sectors.data?.[sectorMarket] ?? [];

  /*
   * 모드마다 타일 모양이 다르니 **여기서 하나로 모은다** (2026-08-30).
   *
   * 규모(시총·거래대금)를 같이 실어 보내면 TreemapGrid 가 크기를 정한다. 값이
   * 없는 모드(키움 테마·업종)는 그냥 비워 두면 저쪽이 균등 배치로 돌아간다 —
   * 없는 값을 0 으로 채워 넣으면 그 타일이 지도에서 통째로 사라진다.
   */
  const mapTiles: MapTile[] = watchSource
    ? watch.tiles.map((t) => ({
        key: t.id,
        name: t.name,
        changeRate: t.changeRate,
        sub: `▲${t.risingCount}/▼${t.fallingCount}`,
        marketCap: sumCap(t.stocks),
        onClick: () =>
          setConstituent({ kind: "custom", code: t.id, name: t.name, stocks: t.stocks }),
      }))
    : mode === "mine"
      ? mineTiles.map((t) => ({
          key: t.id,
          name: t.name,
          changeRate: t.changeRate ?? 0,
          sub: `▲${t.risingCount}/▼${t.fallingCount}${
            (t.source ?? "manual") !== "manual" ? " · 옮김" : ""
          }`,
          marketCap: sumCap(t.stocks),
          tradeValue: sumValue(t.stocks),
          title: t.memo || t.name,
          onClick: () =>
            setConstituent({
              kind: "custom",
              code: t.id,
              name: t.name,
              stocks: t.stocks
                .filter((x) => x.found)
                .map((x) => ({
                  code: x.code,
                  name: x.name,
                  price: x.price,
                  change: x.change,
                  changeRate: x.changeRate,
                  marketCap: x.marketCap,
                })),
            }),
        }))
      : mode === "naver"
        ? naverTiles.map((t) => ({
            key: t.key,
            name: t.name,
            changeRate: t.changeRate,
            sub: `▲${t.up}/▼${t.down}${t.streak >= 2 ? ` · ${t.streak}일↑` : ""}`,
            marketCap: t.marketCap,
            tradeValue: t.tradeValue,
            title: t.name,
            onClick: () => setConstituent({ kind: "theme", code: t.key, name: t.name }),
          }))
        : mode === "theme"
          ? themeTiles.map((t) => ({
              key: t.code,
              name: t.name,
              changeRate: t.changeRate,
              sub: `${t.stockCount}종목`,
              onClick: () => setConstituent({ kind: "theme", code: t.code, name: t.name }),
            }))
          : sectorTiles.map((s) => ({
              key: s.code,
              name: s.name,
              changeRate: s.changeRate,
              onClick: () =>
                setConstituent({
                  kind: "sector",
                  code: s.code,
                  name: s.name,
                  market: sectorMarket,
                }),
            }));
  const loading = watchSource
    ? watch.loading
    : mode === "mine"
      ? mineLoading
      : mode === "naver"
        ? naver === null && naverError === null
        : mode === "theme"
          ? themes.loading
          : sectors.loading;
  const error = watchSource
    ? watch.error
    : mode === "mine"
      ? mineError
      : mode === "naver"
        ? naverError
        : mode === "theme"
          ? themes.error
          : sectors.error;

  return (
    <div>
      <RefreshBar
        onRefresh={() => {
          void loadMine(true);
          setNaver(null); // 네이버 테마도 다시 (effect 가 null 을 보고 받아온다)
          themes.refresh();
          sectors.refresh();
        }}
        loading={loading}
        /*
         * **지금 그려진 데이터의 시각**을 보여 준다 (2026-09-18 전수검증 D1). 내 태그·네이버·관심종목
         * 모드에서도 업종 섹션 시각이 찍혀 있었다 — 보고 있는 값과 무관한 시각이다. 관심종목
         * 모드는 훅이 시각을 안 주므로 비운다(엉뚱한 시각보다 없는 편이 낫다).
         */
        updatedAt={
          mode === "mine"
            ? mineAt
            : mode === "naver"
              ? naverAt
              : mode === "theme"
                ? themes.updatedAt
                : mode === "sector"
                  ? sectors.updatedAt
                  : null
        }
      />
      {/*
        **지금 몰린 테마 다섯** — 모드 버튼보다 위다 (2026-11-24). 지도는 「전부」를 보여 주고
        이 줄은 「그중 지금」을 말한다. 지도를 훑기 전에 눈이 먼저 닿아야 하므로 맨 위다.
      */}
      {hotThemes.length > 0 && (
        <div className="hot-themes">
          <div className="hot-head">
            <b>지금 몰린 테마</b>
            <em className="pt-n">거래대금 상위 {HOT_POOL} 중 많이 오른 순</em>
          </div>
          <div className="hot-row">
            {hotThemes.map((t, i) => (
              <button
                key={t.key}
                className="hot-tile"
                onClick={() => setConstituent({ kind: "theme", code: t.key, name: t.name })}
                title={`${t.name} — 거래대금 ${Math.round(t.tradeValue).toLocaleString("ko-KR")}억 · 오른 종목 ${t.up}/${t.up + t.down} · 누르면 구성종목`}
              >
                <em className="hot-rank">{i + 1}</em>
                <span className="hot-name">{t.name}</span>
                <b className={`hot-rate ${t.changeRate > 0 ? "positive" : t.changeRate < 0 ? "negative" : ""}`}>
                  {t.changeRate > 0 ? "+" : ""}
                  {t.changeRate.toFixed(2)}%
                </b>
                <span className="hot-sub pt-n">
                  {Math.round(t.tradeValue).toLocaleString("ko-KR")}억 · ▲{t.up}/{t.up + t.down}
                  {t.streak > 1 ? ` · ${t.streak}일↑` : ""}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/*
        모드 버튼 — **끌어서 순서를 바꾼다** (2026-08-28 요청). CSS order 로만 움직이므로
        버튼이 다시 만들어지지 않는다. 설정 > 서브탭 순서에도 같은 목록이 있다.
      */}
      <div className="filter-row">
        {MAP_MODES.map((m) => (
          <button
            key={m.key}
            className={`filter-btn ${mode === m.key ? "active" : ""}${modeOrder.drag.cls(m.key)}`}
            style={{ order: modeOrder.orderOf(m.key) }}
            onClick={() => setMode(m.key)}
            {...modeOrder.drag.props(m.key)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {mode === "mine" && (
        <div className="filter-row">
          <button
            className={`filter-btn ${!includeImported ? "active" : ""}`}
            onClick={() => setIncludeImported(false)}
            title="내가 직접 만든 테마만 봅니다"
          >
            내가 만든 것만
          </button>
          <button
            className={`filter-btn ${includeImported ? "active" : ""}`}
            onClick={() => setIncludeImported(true)}
            title="인포스탁에서 옮겨온 테마까지 함께 봅니다"
          >
            옮겨온 것 포함
          </button>
        </div>
      )}

      {mode === "sector" && (
        <div className="filter-row">
          <button
            className={`filter-btn ${sectorMarket === "kospi" ? "active" : ""}`}
            onClick={() => setSectorMarket("kospi")}
          >
            코스피
          </button>
          <button
            className={`filter-btn ${sectorMarket === "kosdaq" ? "active" : ""}`}
            onClick={() => setSectorMarket("kosdaq")}
          >
            코스닥
          </button>
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}
      {loading && <div className="empty">불러오는 중...</div>}

      {!loading && !error && (
        <>
          {/*
            크기가 뜻을 갖는 지도 (2026-08-30) — 크기=규모, 색=오늘 등락.
            모드마다 타일 모양이 달라서 여기서 **하나의 모양으로 모아** 넘긴다.
            규모 값이 절반도 없는 모드는 TreemapGrid 가 알아서 균등 배치로 돌아간다.
          */}
          <SizeByPicker
            value={sizeBy}
            onChange={setSizeBy}
            hasCap={mapTiles.some((t) => (t.marketCap ?? 0) > 0)}
            hasValue={mapTiles.some((t) => (t.tradeValue ?? 0) > 0)}
            compress={compress}
            onCompress={setCompress}
          />
          <TreemapGrid tiles={mapTiles} sizeBy={sizeBy} theme={theme} compress={compress} />

          <div className="table-note">
            색이 진할수록 등락폭이 큽니다 (5% 기준) · 타일을 누르면 구성종목이 열립니다
            {watchSource && ` · ${watch.tiles.length}개 그룹 · ▲/▼ 는 그 그룹에서 오른/내린 종목 수`}
            {/* 내 태그도 같은 문턱이다 — 적어 두지 않으면 「내가 넣은 종목이 왜 없지」가 된다 */}
            {mode === "mine" && ` · ${mineTiles.length}개 · ▲/▼ 는 그 테마에서 오른/내린 종목 수 · 시총 1,000억 이하 종목은 뺐습니다(태그 자체는 그대로)`}
            {/* 문턱과 개수를 **그대로 적는다** — 받침(40개)으로 내려온 날은 문턱이 아니라 상위 몇 개라고 말해야 한다 */}
            {mode === "naver" &&
              ` · ${
                naverTiles.length > 0 && Math.min(...naverTiles.map((t) => t.tradeValue)) >= NAVER_MIN_VALUE
                  ? `거래대금 ${NAVER_MIN_VALUE.toLocaleString("ko-KR")}억↑ ${naverTiles.length}개`
                  : `거래대금 상위 ${naverTiles.length}개 (${NAVER_MIN_VALUE.toLocaleString("ko-KR")}억 넘는 테마가 ${NAVER_FLOOR}개 미만인 날)`
              } · N일↑ 는 연속 상승 · 시총 1,000억 이하 종목은 뺐습니다`}
            {mode === "theme" && ` · ${themeTiles.length}개 테마`}
          </div>
          {mode === "mine" && mineTiles.length === 0 && (
            <div className="empty">
              아직 붙인 태그가 없습니다. <b>종목 상세 &gt; 메모 위 #태그</b> 칸에 적으면 바로
              이 판에 뜹니다 — 같은 태그끼리 하나의 무리가 됩니다.
            </div>
          )}
        </>
      )}

      {constituent && (
        <ConstituentSheet
          target={constituent}
          onClose={() => setConstituent(null)}
          onSelectStock={(code, name) => {
            setConstituent(null);
            onSelectStock(code, name);
          }}
        />
      )}
    </div>
  );
}
