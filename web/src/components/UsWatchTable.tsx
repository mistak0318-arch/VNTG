import { useState } from "react";
import type { UsQuoteRow } from "../api";
import { MiniCandle } from "./MiniCandle";
import { isAsiaSym, sessionAt, sideQuote, usFeActive, usSideSession } from "../usSession";
import { flagOfSymbol } from "../yahooFlag";
import { useDragOrder } from "../useDragOrder";
import { fid, useRealtime } from "../useRealtime";
import { SortableTh, useSortableTable } from "../useSortableTable";
import { useCardOrder } from "../useCardOrder";
import { ColumnGrip, useColumnWidths } from "./ColumnWidths";

/**
 * 해외 관심종목 표 — **관심종목(해외) 메뉴와 시황 전광판이 같은 것을 쓴다.**
 *
 * ## 왜 하나로 합쳤나
 *
 * 두 화면이 각자 그리고 있었다. 그러다 한쪽만 고쳐서 **같은 종목에 다른 값**이 떴다 —
 * 엔비디아가 관심종목에서 −0.07%, 시황에서 −0.98% 였다. 둘 다 맞는 계산이지만 기준이
 * 달랐다(하나는 시간외 변동, 하나는 전일 대비). 어느 쪽이 진짜인지 화면만 봐서는
 * 알 수가 없다. **같은 값을 두 번 그리면 언젠가 반드시 갈라진다.**
 *
 * 시황 쪽은 옆으로 늘어놓은 카드였는데, 그것도 여기로 합치면서 표가 됐다 —
 * 열이 줄을 맞춰 서야 종목끼리 견줄 수 있다.
 *
 * ## 값의 기준
 *
 *   현재가 · 등락률   **정규장** (등락률은 전일 종가 대비)
 *   괄호             지금 도는 시간외 — 프리장 / 애프터장 / 주간거래
 *
 * 둘의 기준을 맞추는 게 핵심이다. 가격은 정규장인데 등락률만 시간외로 적으면
 * 214.72 옆에 −0.07% 가 붙는다. 그 −0.07% 는 214.58 의 것이라 아무 데도 안 맞는다.
 */

function pct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function cls(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "";
  return v > 0 ? "positive" : v < 0 ? "negative" : "";
}

/** 엔·원처럼 소수점을 안 쓰는 통화는 반올림해서 */
function price(v: number | null | undefined, currency?: string | null): string {
  if (v == null) return "-";
  return currency === "JPY" || currency === "VND" || currency === "KRW"
    ? Math.round(v).toLocaleString("ko-KR")
    : v.toFixed(2);
}

/** 시계가 말하는 세션 이름 — 값이 하나도 없을 때의 폴백 */
const CLOCK_LABEL: Record<ReturnType<typeof sessionAt>, string> = {
  pre: "프리장",
  regular: "정규장",
  after: "애프터장",
  day: "주간거래",
  /* 23/5 (2026-12-07~) — 평일 20:00~21:00 ET 점검, 금 밤~일 밤 주말 */
  halt: "점검·휴장",
};

/**
 * 괄호에 든 세션 이름 — **값이 실제로 붙은 종목에서** 가져온다.
 * 시각으로만 재면 값이 하나도 없는 날에도 이름이 뜬다.
 *
 * ⚠️ 폴백이 **「시간외」**였다 (2026-11-30 고침). 벤티지가 주간거래 개장 직후에 본 머리가
 * 그것이다 — 「(시간외)」는 미국에 하루 세 판이 도는 마당에 **아무것도 말하지 않는 이름**이라,
 * 「아직 안 열렸나 / 우리가 못 받았나 / 고장인가」가 구별이 안 됐다. 값이 없으면 시계가
 * 말하는 판 이름을 쓴다. 값이 아직 없다는 사실은 부르는 쪽이 「· 체결 전」으로 덧붙인다.
 */
export function sideNameOf(stocks: UsQuoteRow[]): string {
  return stocks.map((s) => sideQuote(s)).find((q) => q)?.label ?? CLOCK_LABEL[sessionAt()];
}

/**
 * 옮길 수 있는 열들 — 종목 칸은 sticky 첫 칸이라 못 옮기고, 편집 칸은 늘 끝이다.
 * 정렬 접근자는 **행에 실린 본 시세**만 본다. 3초 빠른 시세까지 기준으로 삼으면
 * 훅이 처음 등록한 접근자에 옛 값이 갇히고, 본 시세도 30초~1분마다 갱신되니 충분하다.
 */
type UsColKey = "price" | "rate" | "won" | "w52" | "vol" | "power" | "added" | "ret";
const US_COLS: { key: UsColKey; title?: string; accessor: (r: UsQuoteRow) => number }[] = [
  /* rate before price, like the domestic screener (2026-12-06) */
  { key: "rate", accessor: (r) => r.changeRate ?? -999 },
  { key: "price", accessor: (r) => r.price ?? -999 },
  {
    key: "won",
    title: "원화 환산가 — 한국투자증권이 계산해 준다",
    accessor: (r) => r.wonPrice ?? -999,
  },
  {
    key: "w52",
    title: "52주 구간에서 지금 위치 (0=저가, 100=고가)",
    accessor: (r) => r.pos52 ?? -999,
  },
  { key: "vol", title: "오늘 거래량 ÷ 전일 거래량", accessor: (r) => r.volumeVsPrev ?? -999 },
  {
    key: "power",
    title: "체결강도 — 100보다 크면 사는 쪽이 세다",
    accessor: (r) => r.power ?? -999,
  },
  { key: "added", accessor: (r) => r.addedPrice ?? -999 },
  { key: "ret", accessor: (r) => r.returnRate ?? -999 },
];

export interface UsWatchTableProps {
  stocks: UsQuoteRow[];
  /** 빠른 시세(야후 spark, 3초) — 있으면 현재가·등락률을 덧씌운다 */
  fast?: Record<string, { price: number; changeRate: number | null; at: number }>;
  /** 종목을 누르면 — 상세 열기 */
  onOpen: (symbol: string, name: string) => void;
  /** 편집 중이면 순서·삭제 칸이 붙는다 */
  editing?: boolean;
  /** 순서 바꾸기. 없으면 버튼을 안 그린다 (정렬을 걸었을 때는 뜻이 없다) */
  onMove?: (symbol: string, dir: -1 | 1) => void;
  /** 끌어서 옮긴 새 순서 전체 — onMove 와 같은 조건(내 순서 + 편집)에서만 준다 */
  onReorder?: (nextSymbols: string[]) => void;
  onRemove?: (symbol: string) => void;
  /** 값이 바뀐 종목에 붙일 반짝임 클래스 */
  tick?: (symbol: string) => string;
}

export function UsWatchTable({
  stocks,
  fast,
  onOpen,
  editing = false,
  onMove,
  onReorder,
  onRemove,
  tick,
}: UsWatchTableProps) {
  const sideName = sideNameOf(stocks);
  /*
   * **값이 아직 하나도 없다** — 머리에 그렇다고 적는다 (2026-11-30).
   *
   * 주간거래는 겨울 10:00·여름 09:00(한국)에 열리는데, **열리자마자 체결이 있는 건 아니다.**
   * 그때 한투가 주는 `last` 는 금요일 종가 그대로이고 `tvol` 이 0 이라, 우리는 일부러 안
   * 보여 준다(`sideQuote` 의 `dayOk`) — 안 움직인 값에 「주간거래」 딱지를 붙이면 거짓말이다.
   * 숨기는 건 맞는데 **숨겼다는 말을 안 한 것**이 틀렸다. 벤티지가 10:10 에 「왜 동기화가
   * 안 되냐」고 물은 자리다(10:11 에 떴다 — 우리가 늦은 게 아니라 체결이 없었다).
   */
  const sideReady = stocks.some((s) => sideQuote(s) !== null);
  const sideHead = sideReady ? sideName : `${sideName} · 체결 전`;
  /* 칸 너비 조절 — 시세분석과 같은 공통 모듈. 머리 칸 오른쪽 가장자리를 끈다 */
  const cw = useColumnWidths("usWatch");
  /*
   * 머리 클릭 정렬 (2026-08-26) — 국내 표들과 같은 3단계(내림→오름→원래).
   * 정렬 값은 **행에 실린 본 시세**다. 3초 빠른 시세까지 기준으로 삼으면 훅이
   * 처음 등록한 접근자에 옛 값이 갇히고, 본 시세도 30초~1분마다 갱신되니 충분하다.
   */
  const sort = useSortableTable(stocks);
  const rows = sort.sorted;
  const sorting = sort.sortKey !== null && sort.sortDir !== null;
  /*
   * 열 순서 — 시세분석과 같은 훅(서버 저장, 기기 공유). 머리를 끌면 언제든 옮고,
   * 편집 모드에서는 ◀▶ 화살표도 붙는다(폰은 끌기가 스크롤과 싸운다).
   */
  const colOrder = useCardOrder(
    "usWatch.cols",
    US_COLS.map((c) => c.key),
  );
  const orderedCols = [...US_COLS].sort(
    (a, b) => colOrder.orderOf(a.key) - colOrder.orderOf(b.key),
  );
  /* 끌어서 옮기기 — 편집 + 내 순서 + **정렬 안 걸었을 때만.**
     정렬로 줄 세운 화면에서 옮기면 보이는 자리와 저장되는 자리가 어긋난다 */
  const drag = useDragOrder(stocks.map((s) => s.symbol), (next) => onReorder?.(next));
  const canDrag = editing && Boolean(onReorder) && !sorting;

  /*
   * 키움 실시간(FE) — **밤(미국장)에만 묻는다.**
   *
   * 서버가 관심(해외)을 밤에 FE 로 걸어 두므로(realtimeHub 국면 배분) 화면은 최신값만
   * 집어 오면 된다. 미국 마감 시간에 물으면 답 없는 구독이 화면 몫(10자리)을 채워
   * 국내 화면 실시간을 밀어내니 그때는 아예 안 묻는다.
   *
   * 값은 국내 0B 와 같은 문법이다 — FID 10 현재가(부호=방향), 12 등락률.
   * ⚠️ 프레임 실측 전(등록만 통과)이라, 안 오면 표는 그냥 한투 폴링 값 그대로다 —
   * 실시간은 얹는 것이지 대체하는 게 아니다.
   */
  const feOn = usFeActive();
  /*
   * **읽기 전용으로 받는다** (2026-09-08 — 해외 실시간을 한투 웹소켓으로 받으면서).
   *
   * 두 가지가 같이 좋아진다:
   *   · 읽기 전용은 **SSE** 로 온다 — 값의 나이가 폴링 2.5초에서 0.2초로 준다.
   *     한투 소켓은 종목당 초당 네 틱쯤 보내는데, 2.5초로 물으면 그 대부분을 버리는 셈이다.
   *   · 키움 쪽에 **임시구독을 안 건다.** 여기 열쇠는 `FE:` 인데 키움 FE 는 프레임을 안
   *     준다(같은 날 실측) — 그동안 값도 없는 구독이 키움 정원(200)을 갉아먹고 있었다.
   *     해외 값은 이제 한투 소켓이 저장소에 넣어 주므로 키움에 걸 이유가 없다.
   */
  const rt = useRealtime(
    feOn ? stocks.map((s) => `FE:${s.symbol.toUpperCase()}`) : [],
    2500,
    { readOnly: true },
  );
  /*
   * ⚠️ **묵은 실시간 값이 신선한 3초 값을 막으면 안 된다** (2026-09-08 — 벤티지 "그래도
   * 갱신이 느리다" / "차라리 키움으로 해놨었을 때가 더 빠른 듯").
   *
   * 예전 창은 **90초**였다. 실시간이 최상위라 그 안이면 무조건 이겼는데, 소켓이 잠깐이라도
   * 끊기거나 그 종목 체결이 뜸하면 **60초 된 값이 3초짜리 spark 을 밀어냈다.** 실시간을
   * 붙이고 오히려 느려지는 길이 여기였다.
   *
   * 15초로 좁힌다 — 초당 몇 틱씩 오는 창구라 15초를 넘겼으면 그건 이미 실시간이 아니다.
   * 그 뒤로는 spark(3초)가 받는다.
   *
   * ## ⚠️ 다만 **프리·애프터장은 예외** (2026-09-09 — 벤티지 "해외주식 왜 일부만 실시간
   * 연결이 되지?", 애프터장 06:50 KST 화면에서 절반만 초록 점)
   *
   * 그 시간대에는 거래가 뜸해서 **15초 안에 체결이 없는 종목이 수두룩하다.** 애프터에
   * AMAT·TSM 이 조용한 것은 고장이 아니라 원래 그렇다. 그런데 창을 좁게 잡으면 그런 종목이
   * 「실시간 아님」으로 꺼져 버린다.
   *
   * 좁게 잡은 이유는 **묵은 값이 3초 spark 을 막는 것**이었는데, 프리·애프터에는 그 spark 이
   * 애초에 값을 안 준다(야후가 그 시간대 봉을 안 준다 — 실측). 막을 것이 없으니 좁힐 이유도
   * 없다. 그 시간대만 2분으로 연다.
   */
  const LIVE_FRESH_MS = usSideSession() ? 120_000 : 15_000;
  /** 지금이 실시간이 흐를 수 있는 시간대인가 — 점이 꺼진 이유를 가르는 데 쓴다 */
  const rtOn = feOn;
  const live = (symbol: string): { price: number; rate: number | null; at: number } | null => {
    const v = rt.values?.[`FE:${symbol.toUpperCase()}`];
    if (!v || Date.now() - v.at > LIVE_FRESH_MS) return null;
    const price = fid(v, "10");
    if (price === null || price === 0) return null;
    return { price: Math.abs(price), rate: fid(v, "12"), at: v.at };
  };

  /*
   * 값의 우선순위: FE 실시간(안 오는 게 실측이지만 오면 최상) → **spark 3초** → 본 시세.
   * spark 값이 5분 넘게 낡았으면 버린다 — 장이 닫힌 뒤엔 본 시세(정규장 종가)가 기준이다.
   */
  const fastOf = (symbol: string): { price: number; rate: number | null } | null => {
    const q = fast?.[symbol.toUpperCase()];
    if (!q || Date.now() - q.at > 5 * 60_000) return null;
    return { price: q.price, rate: q.changeRate };
  };

  /*
   * 한 줄의 값 — **표와 목록이 같은 함수를 쓴다** (2026-12-08, 목록 보기를 붙이며 꺼냄).
   * 같은 값을 두 번 계산하면 언젠가 갈라진다(이 파일 머리말의 교훈).
   *
   * ⚠️ **프리·애프터장의 소켓 틱은 괄호로 간다** (2026-09-09 — 벤티지: "프리장 부분이 괄호부분이잖아?
   * 그 부분의 등락률이 움직여야 되는데 앞부분이 움직이네"). 소켓은 세션을 안 가리고 틱을 주는데,
   * 프리장에 온 틱은 프리장 값이라 앞자리(정규장 종가)를 덮으면 안 된다. 소켓의 **가격만** 받아
   * `(틱 − 종가) / 종가` 로 새로 잰다. 정규장 중에는 앞자리를 소켓이 맡는다.
   *
   * 실시간 → spark 3초 → 본 시세 순. **둘 중 새 것**이 아니다 — spark 의 `at` 은 1분봉 시각이라
   * 시각으로 견주면 늘 소켓이 이긴다. 대신 소켓 값의 나이를 15초로 조였다.
   *
   * 봉의 전일 종가는 **한투가 준 기준가**(`base`)를 먼저 쓴다 (2026-11-07) — 등락률로 되짚으면
   * 소수 둘째 자리 탓에 기준선이 미세하게 뜬다.
   */
  const vals = (s: UsQuoteRow) => {
    const session = sessionAt();
    const sideNow = (session === "pre" || session === "after") && !isAsiaSym(s.symbol);
    const sock = live(s.symbol);
    const lv = sideNow ? null : (sock ?? fastOf(s.symbol));
    const shownPrice = lv ? lv.price : s.price;
    const shownRate = lv && lv.rate !== null ? lv.rate : s.changeRate;
    const side0 = sideQuote(s);
    const close = s.price; // 정규장 종가 — 없으면(신규 상장 등) 괄호를 새로 잴 기준이 없다
    const side =
      sideNow && sock && close !== null && close > 0
        ? {
            label: side0?.label ?? (session === "pre" ? "프리장" : "애프터장"),
            price: sock.price,
            changeRate: ((sock.price - close) / close) * 100,
          }
        : side0;
    const cNow = shownPrice ?? s.price;
    const pc =
      s.base != null && s.base > 0
        ? s.base
        : s.price != null && s.changeRate != null && s.changeRate > -100
          ? s.price / (1 + s.changeRate / 100)
          : 0;
    const cd =
      s.open != null && s.high != null && s.low != null && cNow != null
        ? { o: s.open, h: Math.max(s.high, cNow), l: Math.min(s.low, cNow), c: cNow, pc }
        : null;
    /*
     * **크게 쓸 값 = 지금 움직이는 값** (2026-12-10 — 벤티지: "증권플러스처럼 정규장 마감은 작게, 애프터·프리장
     * 때는 그게 움직이는 숫자니까 크게. 정규장 때는 당연히 정규장 크게"). 시간외 값(`side`)이 있으면 그게
     * 큰 자리로 오고 정규장 종가는 작은 「정규장」 줄로 내려간다. 등락·대비는 **정규장 종가 대비**(증권플러스와 같다).
     * 정규장 중엔 `side` 가 null 이라(sideQuote) 예전 그대로.
     */
    const main = side
      ? {
          price: side.price as number | null,
          rate: side.changeRate,
          diff: side.price != null && close != null && close > 0 ? side.price - close : null,
        }
      : { price: shownPrice, rate: shownRate, diff: cNow != null && pc > 0 ? cNow - pc : null };
    return { lv, shownPrice, shownRate, side, cNow, pc, cd, main };
  };

  /*
   * **표 / 목록** (2026-12-08 — 벤티지: "해외쪽도 표로보기 목록보기 옵션 좀 넣어주자").
   * 국내 시세분석의 목록과 같은 `scr-li` 두 줄 모양 — 이름·봉·등락률·현재가만 크게.
   * 편집(순서·빼기·열 옮기기)은 표에서만 한다 — 편집 중엔 표로 그린다.
   */
  const [view, setViewRaw] = useState<"table" | "list">(() =>
    localStorage.getItem("vntg.usWatch.view") === "list" ? "list" : "table",
  );
  const setView = (v: "table" | "list") => {
    setViewRaw(v);
    try {
      localStorage.setItem("vntg.usWatch.view", v);
    } catch {
      /* 이번 화면에선 바뀐다 */
    }
  };
  const viewBar = (
    <span className="scr-view uw-view" role="group" aria-label="보기">
      <button className={`filter-btn${view === "table" ? " active" : ""}`} onClick={() => setView("table")} title="표 — 원화·52주·거래량·강도까지">
        표
      </button>
      <button className={`filter-btn${view === "list" ? " active" : ""}`} onClick={() => setView("list")} title="목록 — 이름·가격·등락을 크게 두 줄로">
        목록
      </button>
    </span>
  );

  if (view === "list" && !editing) {
    return (
      <>
        {viewBar}
        <div className="scr-list has-chart has-candle uw-list">
          {rows.map((s) => {
            const { lv, shownPrice, shownRate, side, cd, main } = vals(s);
            const rc = cls(main.rate);
            const diff = main.diff;
            return (
              <div
                key={s.symbol}
                className="scr-li clickable-row"
                data-dir={main.rate == null || main.rate === 0 ? undefined : main.rate > 0 ? "up" : "down"}
                onClick={() => onOpen(s.symbol, s.name || s.symbol)}
              >
                <div className="scr-li-name">
                  <b className="scr-li-n1" title={`${s.symbol} ${s.name}`}>
                    {s.name || s.symbol.split(".")[0]}
                  </b>
                  <div className="scr-li-n2">
                    <span>{s.flag ?? flagOfSymbol(s.symbol)} {s.symbol.split(".")[0]}</span>
                    {/* 큰 값이 어느 판 값인지 — 시간외일 때만 */}
                    {side && <span className="uw-side-tag"> · {side.label}</span>}
                    {s.error && <span className="uw-err"> {s.error}</span>}
                  </div>
                </div>
                <div className="scr-li-chart">
                  <MiniCandle d={cd} />
                </div>
                <div className="scr-li-rt num">
                  <div
                    className={`scr-li-r1 ${rc} ${tick?.(s.symbol) ?? ""}`}
                    title={side ? `${side.label} — 정규장 종가 대비` : undefined}
                  >
                    {pct(main.rate)}
                  </div>
                  <div className="scr-li-r2">
                    {side ? (
                      <span className={cls(shownRate)} title="정규장 등락률 — 전일 종가 대비">
                        정규장 {pct(shownRate)}
                      </span>
                    ) : (
                      " "
                    )}
                  </div>
                </div>
                <div className="scr-li-px num">
                  <div className={`scr-li-p1 ${rc}`}>
                    <span className={`uw-live-dot${live(s.symbol) ? " rt" : lv ? "" : " off"}`} />
                    {price(main.price, s.currency)}
                  </div>
                  <div className={`scr-li-p2 ${side ? "" : rc}`} title={side ? "정규장 종가" : undefined}>
                    {side
                      ? price(shownPrice, s.currency)
                      : diff !== null && Math.abs(diff) > 1e-9
                        ? `${diff > 0 ? "▲" : "▼"}${Math.abs(diff).toFixed(2)}`
                        : " "}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  }

  /* 머리 라벨·설명 — 세션 이름(프리장/애프터장/주간거래)이 시각 따라 바뀌어 여기서 만든다 */
  /*
   * 정규장엔 괄호를 안 단다 (2026-09-23 22:45 실측: 09:45 ET 인데 머리가 「(시간외)」). `sideQuote` 가 정규장에선
   * null 이라 `sideNameOf` 의 **폴백 문자열 「시간외」** 가 그대로 머리에 찍혔다 — 정규장 값에 시간외라고 적은 셈.
   */
  const regularNow = sessionAt() === "regular";
  const headLabel: Record<UsColKey, React.ReactNode> = {
    price: regularNow ? (
      "현재가"
    ) : (
      <>
        현재가 <span className="uw-day-h">({sideHead})</span>
      </>
    ),
    rate: regularNow ? (
      "등락률"
    ) : (
      <>
        등락률 <span className="uw-day-h">({sideHead})</span>
      </>
    ),
    won: "원화",
    w52: "52주",
    vol: "거래량",
    power: "강도",
    added: "편입가",
    ret: "편입 대비",
  };
  const headTitle: Partial<Record<UsColKey, string>> = {
    price: regularNow ? "정규장 현재가 — 실시간(3초)이 붙은 줄은 초록 점" : `큰 값이 ${sideName} 가격, 밑의 작은 줄이 정규장 종가입니다`,
    rate: regularNow ? "전일 종가 대비 등락률입니다" : `큰 값이 ${sideName} 변동(정규장 종가 대비), 밑의 「정규장」 줄이 전일 종가 대비 정규장 등락률입니다`,
  };

  return (
    <>
    {viewBar}
    <div className="data-table-wrap scr-freeze">
      <table className={`data-table uw-table${cw.customized ? " col-fixed" : ""}`}>
        <colgroup>
          <col style={cw.styleOf("name")} />
          {orderedCols.map((c) => (
            <col key={c.key} style={cw.styleOf(c.key)} />
          ))}
          {editing && <col />}
        </colgroup>
        <thead>
          <tr>
            <SortableTh
              columnKey="name"
              label="종목"
              accessor={(r: UsQuoteRow) => r.symbol}
              sort={sort}
              className="sticky-col"
              extra={<ColumnGrip cw={cw} k="name" />}
            />
            {/*
              시간외를 **괄호로 바로 옆에** 붙인다. 뒤쪽에 열로 두니 폰에서 잘려 안 보였다 —
              이 값은 정규장과 **견줘야** 뜻이 생기므로 떨어뜨려 놓으면 쓸모가 없다.

              ⚠️ 머리에 「(주간)」이 박혀 있었다. 시간외는 시각에 따라 프리장·애프터장·
              주간거래 셋 중 하나인데 늘 주간이라 적으니, 저녁 아홉 시 프리장 값이
              한국 낮 세션인 줄로 읽혔다. 지금 도는 세션 이름을 그대로 쓴다.
            */}
            {orderedCols.map((c) => (
              <SortableTh
                key={c.key}
                columnKey={c.key}
                label={headLabel[c.key]}
                accessor={c.accessor}
                sort={sort}
                className={colOrder.drag.cls(c.key)}
                /* 끌어서 열 자리 옮기기 — 화살표(편집 모드)와 같은 저장으로 떨어진다 */
                thProps={{ ...colOrder.drag.props(c.key), title: headTitle[c.key] ?? c.title }}
                extra={
                  <>
                    {/* 열 순서 화살표 — 정렬 클릭과 섞이면 안 되므로 전파를 막는다 */}
                    {editing && (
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
            ))}
            {editing && <th></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((s, i, arr) => {
            /*
             * ⚠️ **프리·애프터장의 소켓 틱은 괄호로 간다** (2026-09-09 — 벤티지: "프리장 부분이
             * 괄호부분이잖아? 그 부분의 등락률이 움직여야 되는데 앞부분이 움직이네. 앞 부분은
             * 미국 정규장 종가로 고정시키고 뒤에 괄호가 움직여야지").
             *
             * 어제 한투 소켓을 붙이면서 생긴 회귀다. 소켓은 세션을 안 가리고 틱을 주는데,
             * 화면은 「실시간이 오면 앞자리」로만 알고 있었다. 프리장에 온 틱은 **프리장 값**이라
             * 앞자리(정규장 종가)를 덮으면 안 된다 — 그 자리는 종가로 고정이고 괄호가 움직인다.
             *
             * 소켓의 등락률(전일 대비)은 괄호에 못 쓴다 — 괄호는 **정규장 종가 대비**다. 그래서
             * 소켓의 **가격만** 받아 `(틱 − 종가) / 종가` 로 새로 잰다. 정규장 중에는 예전처럼
             * 앞자리를 소켓이 맡는다(그때는 괄호가 없다).
             */
            const { lv, shownPrice, shownRate, side, main } = vals(s);
            return (
              /*
                줄 아무 데나 눌러도 상세가 열린다 (2026-08-25) — 종목명만 버튼이라
                숫자 칸을 누르면 아무 일도 없었다. 국내 표들과 같은 규칙으로 맞춘다.
                편집 칸(▲▼✕)은 stopPropagation 으로 제 일만 한다.
              */
              <tr
                key={s.symbol}
                className={`clickable-row${canDrag ? drag.cls(s.symbol) : ""}`}
                onClick={() => onOpen(s.symbol, s.name || s.symbol)}
                {...(canDrag ? drag.props(s.symbol) : {})}
              >
                {/* 이름이 길면 잘린다(CSS) — 티커는 안 잘리고, 전체 이름은 마우스로 본다 */}
                <td className="sticky-col" title={`${s.symbol} ${s.name}`}>
                  {/* 나라가 섞이니 국기를 앞에 — 78.89 가 달러인지 엔인지 알아야 한다 */}
                  {/* 한투가 준 깃발이 먼저, 없으면 야후 꼬리로 (2026-09-08 — 키옥시아가 EU 였다) */}
                  <span className="uw-flag">{s.flag ?? flagOfSymbol(s.symbol)}</span>
                  <button
                    type="button"
                    className="usb-open"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(s.symbol, s.name || s.symbol);
                    }}
                    title="눌러서 상세 보기"
                  >
                    {/*
                      **티커 아래 이름** — 두 줄로 나눈다.

                      한 줄에 국기·티커·이름을 다 넣으니 이름이 긴 ETF 에서 통째로 잘려
                      「us…」만 남았다. 이름을 줄여 봐야 무슨 종목인지 모르는 건 마찬가지다.
                      세로로 나누면 **쓸 수 있는 가로가 두 배**가 되어 이름이 온전히 들어간다.
                      섹터 MAP 타일도 같은 모양이라 눈이 헤매지 않는다.
                    */}
                    {/* 국내 시세분석처럼 **이름이 위·굵게**, 티커는 아래 작게 (2026-12-06) */}
                    <b>{s.name || s.symbol.split(".")[0]}</b>
                    <span className="uw-sub">{s.symbol.split(".")[0]}</span>
                  </button>
                  {s.error && <span className="uw-err"> {s.error}</span>}
                </td>
                {/* 몸통도 머리와 같은 열 순서로 — 표는 CSS order 로는 못 세운다 */}
                {orderedCols.map((c) => {
                  switch (c.key) {
                    /*
                      현재가·등락률·원화·편입대비는 **같이 움직인다.** 하나만 반짝이면
                      나머지는 조용히 바뀌어서, 오히려 안 바뀐 것처럼 보인다.
                    */
                    case "price":
                      return (
                        <td
                          key={c.key}
                          className="num"
                          /* 어디서 온 값인지 그대로 적는다 — 문구가 실제와 다른 것이 제일 위험하다 */
                          title={
                            live(s.symbol)
                              ? `${s.currency ?? ""} · 실시간 체결(한투 소켓)`
                              : lv
                                ? `${s.currency ?? ""} · 빠른 시세(3초)`
                                : (s.currency ?? "")
                          }
                        >
                          {/*
                            점이 **왜** 켜졌는지·꺼졌는지를 말한다 (2026-09-09). 「일부만 초록」이
                            고장으로 보였는데, 애프터장에 그 종목 체결이 없었을 뿐인 경우가 많다.
                          */}
                          {lv && (
                            <span
                              className={`uw-live-dot${live(s.symbol) ? " rt" : ""}`}
                              title={live(s.symbol) ? "실시간 체결 — 한투 소켓으로 방금 들어왔습니다" : "빠른 시세 — 3초마다 갱신"}
                            />
                          )}
                          {!lv && (
                            <span
                              className="uw-live-dot off"
                              title={
                                rtOn
                                  ? "실시간은 붙어 있는데 이 종목은 최근 체결이 없습니다 — 값은 조회로 채웁니다"
                                  : "실시간 시간대가 아닙니다 (프리 04:00 ~ 애프터 20:00 ET) — 값은 조회로 채웁니다"
                              }
                            />
                          )}
                          {/* 국내처럼 굵게·등락 색 (2026-12-06) */}
                          {/* 시간외면 그 값이 크게, 정규장 종가는 밑에 작게 (2026-12-10 — 증권플러스처럼) */}
                          <b
                            className={`scr-px${(main.rate ?? 0) > 0 ? " up" : (main.rate ?? 0) < 0 ? " down" : ""}`}
                            title={side ? side.label : undefined}
                          >
                            {price(main.price, s.currency)}
                          </b>
                          {side && (
                            <span className="uw-side-line" title="정규장 종가">
                              정규장 {price(shownPrice, s.currency)}
                            </span>
                          )}
                        </td>
                      );
                    /*
                      ⚠️ **가격 열과 같은 기준으로 적는다.**
                      여기에 「지금 살아 있는 세션」을 쓰면 왼쪽 가격은 정규장인데 등락률만
                      시간외가 되어 짝이 어긋난다. 괄호로 둘 다 보여주므로 나눌 필요가 없다.
                    */
                    case "rate": {
                      /*
                       * **당일 봉** (2026-09-24 — 벤티지: "해외주식도 등락률 옆에 봉좀 표시해줘"). 국내 시세분석과 같은
                       * `MiniCandle`. 시·고·저는 한투 본 시세(정규장), 종가는 지금 값(빠른 시세가 붙었으면 그것)이고 고·저도
                       * 거기까지 늘린다. 전일 종가는 정규장 현재가와 등락률에서 되짚는다. 시·고·저가 없으면(임시 줄) 「-」.
                       */
                      const { cd } = vals(s);
                      const d = main.diff;
                      return (
                        <td
                          key={c.key}
                          /*
                           * `uw-rate` — **줄을 안 바꾼다** (2026-10-07). 벤티지: "봉은 왜 이래 겹쳐보이네".
                           * 봉(`MiniCandle` sm)이 **26px** 이라 글자 줄 높이보다 크다. 칸이 좁아 봉이
                           * 둘째 줄로 밀리면 그 26px 이 윗줄 글자를 타고 올라가 겹쳐 보인다.
                           * 한 줄로 두면 줄 상자가 봉 높이만큼 커져서 겹칠 일이 없다.
                           */
                          className={`num tickable uw-rate ${cls(main.rate)} ${tick?.(s.symbol) ?? ""}`}
                        >
                          {/*
                            국내 시세분석 등락률 칸과 같은 꼴 (2026-12-06): 굵은 등락률 / 작은 줄 / ▲▼ 대비, 봉은 오른쪽.
                            시간외면 굵은 쪽이 시간외(정규장 종가 대비), 작은 줄이 「정규장 ±%」 (2026-12-10 — 증권플러스처럼).
                          */}
                          <span className="uw-rate-stack">
                            <span className="scr-rate" title={side ? `${side.label} — 정규장 종가 대비` : undefined}>
                              {pct(main.rate)}
                            </span>
                            {side && (
                              <span
                                className={`scr-after ${(shownRate ?? 0) > 0 ? "up" : (shownRate ?? 0) < 0 ? "down" : ""}`}
                                title="정규장 등락률 — 전일 종가 대비"
                              >
                                정규장 {pct(shownRate)}
                              </span>
                            )}
                            {d != null && Math.abs(d) > 1e-9 && (
                              <i className={`scr-diff ${cls(main.rate)}`}>
                                {d > 0 ? "▲" : "▼"}
                                {Math.abs(d).toFixed(2)}
                              </i>
                            )}
                          </span>
                          <span className="uw-cd" title="당일 봉 — 세로는 오늘 고가~저가, 색은 시가 대비, 점선은 전일 종가">
                            <MiniCandle d={cd} />
                          </span>
                        </td>
                      );
                    }
                    case "won":
                      return (
                        <td key={c.key} className="num pt-n">
                          {s.wonPrice == null ? "-" : s.wonPrice.toLocaleString("ko-KR")}
                        </td>
                      );
                    /* 52주 구간 위치를 막대로 — 신고가 근처인지 바닥인지가 숫자보다 빨리 읽힌다 */
                    case "w52":
                      return (
                        <td key={c.key} className="num">
                          {s.pos52 == null ? (
                            "-"
                          ) : (
                            <span className="uw-52" title={`${s.low52} ~ ${s.high52}`}>
                              <i style={{ width: `${Math.min(100, Math.max(0, s.pos52))}%` }} />
                              <em>{s.pos52.toFixed(0)}</em>
                            </span>
                          )}
                        </td>
                      );
                    case "vol":
                      return (
                        <td
                          key={c.key}
                          className={`num ${s.volumeVsPrev != null && s.volumeVsPrev >= 150 ? "positive" : ""}`}
                        >
                          {s.volumeVsPrev == null ? "-" : `${s.volumeVsPrev.toFixed(0)}%`}
                        </td>
                      );
                    case "power":
                      return (
                        <td
                          key={c.key}
                          className={`num ${s.power != null && s.power >= 100 ? "positive" : ""}`}
                        >
                          {s.power == null ? "-" : s.power.toFixed(0)}
                        </td>
                      );
                    case "added":
                      return (
                        <td key={c.key} className="num">
                          {price(s.addedPrice, s.currency)}
                        </td>
                      );
                    case "ret":
                      return (
                        <td key={c.key} className={`num ${cls(s.returnRate)}`}>
                          {pct(s.returnRate)}
                        </td>
                      );
                  }
                })}
                {editing && (
                  <td className="uw-ord" onClick={(e) => e.stopPropagation()}>
                    {/* 순서 바꾸기는 내 순서로 볼 때만 뜻이 있다 — 페이지 정렬이면 onMove 가
                        안 오고, 머리 클릭 정렬이면 여기서 숨긴다 */}
                    {onMove && !sorting && (
                      <>
                        <button
                          className="row-del-btn"
                          disabled={i === 0}
                          onClick={() => onMove(s.symbol, -1)}
                          title="위로"
                        >
                          ▲
                        </button>
                        <button
                          className="row-del-btn"
                          disabled={i === arr.length - 1}
                          onClick={() => onMove(s.symbol, 1)}
                          title="아래로"
                        >
                          ▼
                        </button>
                      </>
                    )}
                    {onRemove && (
                      <button
                        className="row-del-btn"
                        onClick={() => onRemove(s.symbol)}
                        title="빼기"
                      >
                        ✕
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {editing && (
        <div className="table-note">
          머리 칸을 끌거나 <b>◀ ▶</b> 로 열 자리를 옮깁니다 — 서버에 저장되어 다른
          기기에서도 같은 순서입니다. 종목 칸은 고정 첫 칸이라 못 옮깁니다.
          {colOrder.customized && (
            <button className="filter-btn dt-reset" onClick={colOrder.reset}>
              열 순서 원래대로
            </button>
          )}
        </div>
      )}
    </div>
    </>
  );
}
