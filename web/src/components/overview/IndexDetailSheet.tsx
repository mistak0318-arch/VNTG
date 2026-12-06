import { bigChartH } from "../../chartSize";
import { useEffect, useState } from "react";
import { useSheetBack } from "../../useSheetBack";
import { api, fmtNum, type IndexDetailData, type IndexRange, type MarketFlow } from "../../api";
import { CandleChart } from "../CandleChart";
import { useChartFullscreen } from "../../useChartFullscreen";
import { IntradayFlowChart } from "./IntradayFlowChart";
import { OhlcStrip } from "./OhlcStrip";
import { useSection } from "../../useSection";
import { IndexAnalysis } from "./IndexAnalysis";
import { TopScrollTable } from "../TopScrollTable";

/** 오늘 봉 — 일봉의 마지막 봉이 오늘이면 그것. 기간을 주·월로 바꿔도 남아 있게 따로 든다 */
interface DayOhlc {
  dt: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number | null;
}
function todayKst(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * 코스피·코스닥 상세.
 *
 * 대시보드 카드는 오늘 하루만 말해 준다. 그런데 "지금 이 자리가 어디인가"는 **추이를 봐야**
 * 답이 나온다 — 20일선을 뚫고 올라온 것과 고점에서 흘러내리는 중인 것이 같은 +1.2% 로 보인다.
 *
 * 개별 종목에는 일봉·주봉·월봉이 이미 있는데 정작 지수에는 없었다. 거꾸로였다.
 */

const RANGES: { key: IndexRange; label: string }[] = [
  { key: "day", label: "일" },
  { key: "week", label: "주" },
  { key: "month", label: "월" },
];

/** 화면에 몇 개까지 그릴지 — 600개를 다 그리면 최근 움직임이 안 보인다 */
const SHOW = { day: 120, week: 104, month: 60 } as const;
/* period chips (2026-12-06) - same idea as ChartPanel SPAN_SETS: counts are bars, 0 = all */
const SPANS: Record<IndexRange, { label: string; n: number }[]> = {
  day: [
    { label: "1개월", n: 20 },
    { label: "3개월", n: 60 },
    { label: "6개월", n: 120 },
    { label: "1년", n: 240 },
    { label: "전체", n: 0 },
  ],
  week: [
    { label: "6개월", n: 26 },
    { label: "1년", n: 52 },
    { label: "2년", n: 104 },
    { label: "전체", n: 0 },
  ],
  month: [
    { label: "1년", n: 12 },
    { label: "3년", n: 36 },
    { label: "5년", n: 60 },
    { label: "전체", n: 0 },
  ],
};

function sign(v: number): string {
  return v > 0 ? "positive" : v < 0 ? "negative" : "";
}

/**
 * 아래 두 표(합산·일별)가 쓰는 **열두 주체** (2026-08-31 — "지수 수급 전체
 * 표시하라고 했더니 위에 한줄로만 했구나 아래 표도 채워야지").
 *
 * 위쪽 한 줄은 그날 조회의 열두 주체를 다 썼는데 아래 두 표는 다섯·일곱뿐이었다 —
 * **같은 시트 안에서 위아래가 다른 주체를 보고** 있었다. 저장 스키마가 일곱뿐이라
 * 그랬고, 2026-08-31 에 다섯을 뒤에 붙였다.
 *
 * 순서는 위 한 줄과 **같다**: 큰손(개인·외국인·기관) → 기관 속살(금융투자·투신·
 * 연기금·사모·보험·은행·기타금융) → 나머지(국가·기타법인). 화면마다 순서가 다르면
 * 같은 자리를 볼 때마다 눈이 다시 맞춰야 한다.
 *
 * ⚠️ 뒤에 붙은 칸은 그 전 날짜에 **없다(null)** — "-" 로 적는다. 0 으로 채우면
 * 「안 샀다」로 읽혀 거짓이 된다.
 */
/** 표가 읽는 칸 — 숫자(또는 「모름」)인 것만 */
type FlowKey =
  | "individual"
  | "foreign"
  | "institution"
  | "securities"
  | "trust"
  | "pension"
  | "privateFund"
  | "insurance"
  | "bank"
  | "otherFinance"
  | "nation"
  | "otherCorp";

const FLOW_COLS: { key: FlowKey; label: string; hint?: string }[] = [
  { key: "individual", label: "개인" },
  { key: "foreign", label: "외국인" },
  { key: "institution", label: "기관" },
  { key: "securities", label: "금융투자", hint: "수집을 2026-08-27 시작해 그 전 날짜는 -" },
  { key: "trust", label: "투신" },
  { key: "pension", label: "연기금" },
  { key: "privateFund", label: "사모펀드" },
  { key: "insurance", label: "보험", hint: "수집을 2026-08-31 시작해 그 전 날짜는 -" },
  { key: "bank", label: "은행", hint: "수집을 2026-08-31 시작해 그 전 날짜는 -" },
  { key: "otherFinance", label: "기타금융", hint: "수집을 2026-08-31 시작해 그 전 날짜는 -" },
  { key: "nation", label: "국가", hint: "수집을 2026-08-31 시작해 그 전 날짜는 -" },
  { key: "otherCorp", label: "기타법인", hint: "수집을 2026-08-31 시작해 그 전 날짜는 -" },
];

export function IndexDetailSheet({ code, onClose }: { code: string; onClose: () => void }) {
  /* 차트 크게 보기 — 종목 상세(`ChartPanel`)와 **같은 훅**이다 (2026-11-12) */
  const fs = useChartFullscreen();
  /* 뒤로가기로 닫힌다 — 폰에서 시트를 열고 뒤로 누르면 페이지가 넘어갔다 (2026-08-28) */
  useSheetBack(true, onClose);
  const [range, setRange] = useState<IndexRange>("day");
  const [data, setData] = useState<IndexDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /*
   * 오늘 투자자별 수급 (2026-08-26) — 시황의 「수급」 탭을 숨기면서 그 막대가
   * 여기로 왔다. 대시보드와 같은 섹션(서버 캐시 공유)이라 추가 호출이 없다.
   */
  const flow = useSection<MarketFlow>("flow", 30_000);
  const [day, setDay] = useState<DayOhlc | null>(null);
  /*
   * 서브탭 (2026-09-07) — 개요(봉·오늘·일별)와 **분석**(자리·흐름·주체·상관).
   * 벤티지: "서브탭 하나 구성해서 각 지수별 수급 주체 변화, 지수의 흐름 변화 정밀하게."
   * 분석은 늘 **일봉**으로 잰다 — 위의 일/주/월 토글과 무관하게 따로 받아 둔다.
   */
  const [sub, setSub] = useState<"overview" | "analysis">("overview");
  /*
   * 일별 수급 표 줄 수 (벤티지 2026-09-08: "10일치, 20일치 등등 옵션 해주고 좀 짧게").
   * 0 은 전체. 한 번 고르면 다음 지수에서도 그대로 — 매번 고르게 하면 안 쓴다.
   */
  const [flowDays, setFlowDays] = useState<number>(() => {
    try {
      const raw = localStorage.getItem("vntg.idx.flowDays");
      if (raw === null) return 10; // Number(null) 은 0 = 「전체」라 첫 화면이 길어진다
      const n = Number(raw);
      return [10, 20, 60, 0].includes(n) ? n : 10;
    } catch {
      return 10;
    }
  });
  const pickDays = (n: number) => {
    setFlowDays(n);
    try {
      localStorage.setItem("vntg.idx.flowDays", String(n));
    } catch {
      /* 비공개 창 */
    }
  };
  const [dayData, setDayData] = useState<IndexDetailData | null>(null);
  useEffect(() => {
    if (sub !== "analysis") return;
    if (range === "day" && data) {
      setDayData(data);
      return;
    }
    let alive = true;
    api.indexDetail(code, "day").then((d) => alive && setDayData(d)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [sub, code, range, data]);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    api
      .indexDetail(code, range)
      .then((d) => {
        if (!alive) return;
        setData(d);
        /* 일봉일 때만 오늘 봉을 집어 둔다 — 주·월봉의 마지막 봉은 오늘이 아니다 */
        if (range === "day" && d.candles.length >= 1) {
          const c = d.candles[d.candles.length - 1];
          const p = d.candles[d.candles.length - 2];
          setDay({ dt: c.dt, open: c.open, high: c.high, low: c.low, close: c.close, prevClose: p?.close ?? null });
        }
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [code, range]);
  useEffect(() => setDay(null), [code]);

  const [spanN, setSpanN] = useState<Record<IndexRange, number>>({ ...SHOW });
  const showN = spanN[range];
  const candles = showN > 0 ? (data?.candles ?? []).slice(-showN) : (data?.candles ?? []);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const diff = last && prev ? last.close - prev.close : 0;
  const rate = last && prev && prev.close > 0 ? (diff / prev.close) * 100 : 0;

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet idx-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2>
            {data?.name ?? (code === "101" ? "코스닥" : "코스피")}
            {last && (
              <span className={`sheet-sub ${sign(diff)}`}>
                {last.close.toFixed(2)} ({diff > 0 ? "+" : ""}
                {rate.toFixed(2)}%)
              </span>
            )}
          </h2>
          <button className="close-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {/* 당일 시·고·저·현재가 (2026-09-03) — 오늘 봉이 아니면(휴장·개장 전) 마지막 거래일로 밝힌다 */}
        {day && (
          <OhlcStrip
            label={day.dt === todayKst() ? "오늘" : `${day.dt.slice(4, 6)}/${day.dt.slice(6, 8)} (마지막 거래일)`}
            open={day.open}
            high={day.high}
            low={day.low}
            close={day.close}
            prevClose={day.prevClose}
            closeLabel={day.dt === todayKst() ? "현재가" : "종가"}
          />
        )}

        <nav className="detail-tabs idx-sub">
          <button className={`detail-tab${sub === "overview" ? " active" : ""}`} onClick={() => setSub("overview")}>
            개요
          </button>
          <button
            className={`detail-tab${sub === "analysis" ? " active" : ""}`}
            onClick={() => setSub("analysis")}
            title="지수의 자리(이동평균·고점·연속)와 흐름, 주체별 누적·연속·상관"
          >
            🔎 분석
          </button>
        </nav>

        {sub === "analysis" && (
          !dayData ? (
            <div className="page-note">분석할 일봉을 받는 중…</div>
          ) : (
            <IndexAnalysis
              name={dayData.name}
              daily={dayData.candles.map((c) => ({ d: c.dt, close: c.close, tradeValue: c.tradeValue }))}
              flows={dayData.flows}
            />
          )
        )}

        {sub === "overview" && (
        <>
        {/*
          **크게 보기** (2026-11-12 — 벤티지: "우리 지수 볼때 차트 크게 보는 기능이
          빠져있더라고"). 종목 상세에만 있었다 — 지수 시트는 `CandleChart` 를 직접
          쓰느라 `ChartPanel` 의 그 장치를 못 받았다. 같은 캔들차트인데 코스피를 크게 볼
          길만 없었던 셈이다. 움직이는 부분은 `useChartFullscreen` 하나가 쥔다.

          기간 단추(일/주/월)는 **크게 본 상태에서도 그대로 둔다** — 크게 보는 까닭이
          대개 「길게 보려고」라 거기서 기간을 못 바꾸면 도로 닫아야 한다.
        */}
        <div className="chart-placeholder" hidden={!fs.full}>
          크게 보는 중…
        </div>
        <div className={fs.full ? `chart-full${fs.compact ? " compact" : ""}` : undefined} ref={fs.hostRef}>
        {fs.full && !fs.compact && (
          <div className="chart-full-head">
            <span className="chart-full-name">{data?.name ?? (code === "101" ? "코스닥" : "코스피")}</span>
            <span className="pt-n chart-full-hint">가로로 돌리면 더 넓게 봅니다 · ESC 로 닫기</span>
          </div>
        )}
        <div className="filter-row">
          {RANGES.map((r) => (
            <button
              key={r.key}
              className={`filter-btn ${range === r.key ? "active" : ""}`}
              onClick={() => setRange(r.key)}
            >
              {r.label}
            </button>
          ))}
          <span className="news-scope-sep" />
          {SPANS[range].map((sp) => (
            <button
              key={sp.label}
              className={`filter-btn ${showN === sp.n ? "active" : ""}`}
              onClick={() => setSpanN((m) => ({ ...m, [range]: sp.n }))}
            >
              {sp.label}
            </button>
          ))}
          {data && <span className="pt-n">{candles.length}개</span>}
          {candles.length > 1 &&
            (fs.full ? (
              <button className="filter-btn" onClick={fs.exitFull} title="닫기 (ESC)">
                ✕ 닫기
              </button>
            ) : (
              <button className="filter-btn" onClick={fs.enterFull} title="크게 보기">
                ⤢ 크게
              </button>
            ))}
        </div>

        {!data && !error && <div className="page-note">불러오는 중…</div>}

        {/*
          **봉차트**다. 종가만 이으면 흐름은 보여도 **꼬리가 안 보인다** —
          아래로 길게 찔렀다 올라온 날과 그냥 오른 날은 완전히 다른 뜻인데
          선차트에서는 똑같이 생긴다. 개별 종목과 같은 컴포넌트를 쓴다.

          지수엔 거래량이 없어 0 을 넣는다 — 거래량 막대는 그려지지 않는다.
        */}
        {candles.length > 1 && (
          /*
            크게 볼 때만 `.chart-wrap` 을 입힌다. 평소에 입히면 차트에 없던 회색 칸과
            여백이 생겨 **원래 보던 화면이 달라진다** — 크게 보기를 붙이자고 평소 모습을
            바꿀 일이 아니다. 자(높이)를 재는 칸이라 `ref` 는 늘 달아 둔다.
          */
          <div className={fs.full ? "chart-wrap" : undefined} ref={fs.wrapRef}>
          <CandleChart
            name={data?.name}
            showExtremes
            height={fs.full ? fs.chartHeight(320) : bigChartH()}
            candles={candles.map((c) => ({
              time: {
                year: Number(c.dt.slice(0, 4)),
                month: Number(c.dt.slice(4, 6)),
                day: Number(c.dt.slice(6, 8)),
              },
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              /* 거래대금(억원)을 막대로 — 지수가 오르는 날과 돈이 들어오는 날은 다르다 */
              volume: c.tradeValue,
            }))}
          />
          </div>
        )}
        </div>

        {/*
          일별 수급. 지수 그림 밑에 붙여야 뜻이 생긴다 —
          "이날 왜 빠졌나" 를 바로 아래에서 확인하게 된다.
        */}
        {/*
          **합산을 먼저 둔다.**

          일별만 늘어놓으면 "요즘 외국인이 사고 있나"를 사람이 눈으로 더해야 한다.
          개별종목 화면이 5·10·20·60일 합산을 주는데 지수에는 없어서, 같은 걸 보려면
          종목 화면으로 건너가야 했다. 여기서도 같은 잣대로 본다.

          쌓인 날이 모자라면 그 칸은 비운다 — 3일치로 낸 「20일 합산」은 거짓말이다.
        */}
        {/*
          장중 수급 변화 (2026-08-26 요청) — 일별 표 **위에**. 오늘 안에서 누가
          돌아섰는지는 일별 합계로는 안 보인다. 네이버 Time 누적 곡선.
        */}
        <IntradayFlowChart market={code === "101" ? "02" : "01"} unit="억원" />

        {/*
          오늘 투자자별 수급 — 장중 변화 곡선 **바로 밑**(2026-08-26 요청).
          곡선이 「어떻게 왔나」, 이건 「지금 누가 얼마나」다.
          가로 막대 열 줄은 시트에서 자리를 너무 먹었다(사용자 지적) — 큰 세 주체는
          세 칸 한 줄(값 + 미니 바), 기관 세부·기타는 칩 한 줄로 접는다.
        */}
        {(() => {
          const f = code === "101" ? flow.data?.kosdaq : flow.data?.kospi;
          if (!f) return null;
          /*
           * **종목 상세와 같은 묶음·같은 순서** (2026-08-31 — "수급주체가 얼마
           * 안보이니깐 답답하네 다 나열해서 보는걸로 하자. 국가, 기타법인, 이런거
           * 빠졌잖아 보험 이런거").
           *
           * 예전엔 일곱만 있었고 **기타금융·국가가 아예 빠져 있었다** — 서버는
           * 열한 주체를 다 주는데 화면이 안 쓰고 있었다. 같은 값을 두 화면이
           * 다르게 보여 주면 「어디 값이 맞나」가 된다.
           *
           * 묶음은 InvestorTrendTable 과 같다: 큰손(개인·외국인·기관계) →
           * 기관 속살(금융투자·투신·연기금·사모·보험·은행·기타금융) →
           * 나머지(국가·기타법인). 순서를 맞춰야 두 화면을 오갈 때 눈이 안 헤맨다.
           */
          const main = [
            { label: "개인", v: f.individual },
            { label: "외국인", v: f.foreign },
            { label: "기관", v: f.institution },
          ];
          /*
           * 기관 속살 — 종목 상세의 「기관 속살」 묶음과 같은 순서.
           * ⚠️ **0 이라고 빼지 않는다** (2026-08-31). 예전엔 걸러 냈는데, 그러면
           * 「국가가 0이다」와 「국가 칸이 없다」가 화면에서 안 갈린다 —
           * 0 도 답이다. 대신 흐리게 그린다.
           */
          const orgn = [
            { label: "금융투자", v: f.financialInvestment },
            { label: "투신", v: f.investmentTrust },
            { label: "연기금", v: f.pensionFund },
            { label: "사모펀드", v: f.privateFund },
            { label: "보험", v: f.insurance },
            { label: "은행", v: f.bank },
            { label: "기타금융", v: f.otherFinance },
          ];
          /* 나머지 — 국가·기타법인. 빠져 있던 국가를 여기서 되살린다 */
          const etc = [
            { label: "국가", v: f.nation },
            { label: "기타법인", v: f.otherCorp },
          ];
          const maxAbs = Math.max(...main.map((m) => Math.abs(m.v)), 1);
          return (
            <>
              <h3 className="idx-h3">오늘 투자자별 수급 (억원)</h3>
              <div className="ifc num">
                <div className="ifc-main">
                  {main.map((m) => (
                    <div className="ifc-cell" key={m.label}>
                      <span className="ifc-lbl">{m.label}</span>
                      <b className={sign(m.v)}>
                        {m.v > 0 ? "+" : ""}
                        {fmtNum(m.v)}
                      </b>
                      {/* 중앙 기준 미니 바 — 방향과 크기만, 높이는 4px 면 된다 */}
                      <span className="ifc-bar">
                        <i
                          className={m.v >= 0 ? "up" : "down"}
                          style={{
                            width: `${(Math.abs(m.v) / maxAbs) * 50}%`,
                            ...(m.v >= 0 ? { left: "50%" } : { right: "50%" }),
                          }}
                        />
                      </span>
                    </div>
                  ))}
                </div>
                {/* 기관 속살 — 종목 상세와 같은 일곱 */}
                <div className="ifc-sub">
                  <i className="ifc-sub-lbl">기관 속살</i>
                  {orgn.map((s) => (
                    <span key={s.label} className={s.v === 0 ? "ifc-zero" : undefined}>
                      {s.label}{" "}
                      <b className={sign(s.v)}>
                        {s.v > 0 ? "+" : ""}
                        {fmtNum(s.v)}
                      </b>
                    </span>
                  ))}
                </div>
                {/* 나머지 — 국가·기타법인 */}
                <div className="ifc-sub">
                  <i className="ifc-sub-lbl">나머지</i>
                  {etc.map((s) => (
                    <span key={s.label} className={s.v === 0 ? "ifc-zero" : undefined}>
                      {s.label}{" "}
                      <b className={sign(s.v)}>
                        {s.v > 0 ? "+" : ""}
                        {fmtNum(s.v)}
                      </b>
                    </span>
                  ))}
                </div>
              </div>
            </>
          );
        })()}

        <h3 className="idx-h3">수급 합산 (억원)</h3>
        {data && data.flows.length > 0 && (
          <TopScrollTable>
            <table className="data-table num idx-sum">
              <thead>
                <tr>
                  {/*
                    ⚠️ 순서는 **개인·외국인·기관** 이다.
                    개별종목 수급표와 시황 막대가 그 순서인데 여기만 외국인이 먼저였다.
                    화면마다 열 순서가 다르면 같은 자리를 볼 때마다 머리로 다시 맞춰야 한다 —
                    수급은 세 주체를 **견주면서** 읽는 값이라 그 비용이 특히 크다.
                  */}
                  <th className="sticky-col">기간</th>
                  {FLOW_COLS.map((c) => (
                    <th key={c.key} title={c.hint}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[5, 10, 20, 60].map((n) => {
                  // flows 는 최신순이다. 앞에서 n 개가 최근 n 거래일
                  const win = data.flows.slice(0, n);
                  const enough = data.flows.length >= n;
                  return (
                    <tr key={n} className={enough ? "" : "idx-sum-short"}>
                      <td className="sticky-col">
                        {n}일
                        {!enough && <span className="pt-n"> ({data.flows.length}일치뿐)</span>}
                      </td>
                      {FLOW_COLS.map((c) => {
                        /*
                         * ## **아는 날만 더하되, 며칠을 더했는지 밝힌다** (2026-09-03)
                         *
                         * 벤티지: "코스피 코스닥 눌렀을때 수급합산에 기타법인이나 보험 은행
                         * 얘네들은 집계 안된다."
                         *
                         * 예전 규칙은 「한 날이라도 모르면 합계를 안 낸다」였다. 뜻은 옳았다 —
                         * 이틀 합을 「5일 합」이라 적으면 숫자가 조용히 거짓말한다. 그런데
                         * 보험·은행·기타금융·국가·기타법인은 **2026-08-31 에 수집을 시작**해서
                         * 그 전 날짜가 전부 null 이다(실측: 70일 중 67일). 그래서 그 다섯은
                         * 5·10·20·60일 **전부 「-」** 였고, 60일 칸은 앞으로 석 달을 더 기다려야
                         * 채워진다. 「집계 안 된다」로 보이는 게 당연했다.
                         *
                         * 그래서 **아는 날만 더하고 그 날 수를 같이 적는다.** 「5일」 자리에
                         * 3일치를 더했으면 값 옆에 작게 `3일` 이 붙는다 — 거짓말도 아니고
                         * 빈칸도 아니다. 하나도 모르면 그때만 「-」다.
                         */
                        const vals = win.map((f) => f[c.key] as number | null);
                        const known = vals.filter((x): x is number => x !== null && x !== undefined);
                        const v = known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
                        const partial = known.length > 0 && known.length < win.length;
                        return (
                          <td className={v === null ? "" : sign(v)} key={c.key}>
                            {!enough || v === null ? (
                              "-"
                            ) : (
                              <>
                                {fmtNum(v)}
                                {partial && (
                                  <span
                                    className="pt-n idx-sum-part"
                                    title={`${n}일 중 값이 있는 ${known.length}일만 더한 값입니다 (나머지 날은 아직 안 모았습니다)`}
                                  >
                                    {known.length}일
                                  </span>
                                )}
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TopScrollTable>
        )}

        <h3 className="idx-h3 idx-h3-row">
          일별 수급 (억원)
          <span className="idx-days">
            {[10, 20, 60, 0].map((n) => (
              <button
                key={n}
                type="button"
                className={`filter-btn ${flowDays === n ? "active" : ""}`}
                onClick={() => pickDays(n)}
              >
                {n === 0 ? "전체" : `${n}일`}
              </button>
            ))}
          </span>
        </h3>
        {data && data.flows.length === 0 && (
          <div className="empty">아직 쌓인 일별 수급이 없습니다.</div>
        )}
        {data && data.flows.length > 0 && (
          <TopScrollTable>
            <table className="data-table">
              <thead>
                <tr>
                  <th className="sticky-col">일자</th>
                  {/* 벤티지(2026-09-07): "일별 수급 표 일자 바로 뒤에 그날의 등락률도" — 수급을 지수 방향과 같이 읽어야 뜻이 선다 */}
                  <th title="그날 지수 등락률">등락</th>
                  {FLOW_COLS.map((c) => (
                    <th key={c.key} title={c.hint}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(flowDays > 0 ? data.flows.slice(0, flowDays) : data.flows).map((f) => (
                  <tr key={f.date}>
                    <td className="sticky-col">{f.date.slice(5)}</td>
                    <td className={sign(f.changeRate)}>
                      {f.changeRate > 0 ? "+" : ""}
                      {f.changeRate.toFixed(2)}%
                    </td>
                    {FLOW_COLS.map((c) => {
                      const v = f[c.key] as number | null;
                      return (
                        <td className={v === null ? "" : sign(v)} key={c.key}>
                          {v === null ? "-" : fmtNum(v)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </TopScrollTable>
        )}

        <div className="table-note">
          지수는 키움 업종일봉입니다. 주·월은 일봉을 묶어 만듭니다 — 키움이 업종 주봉·월봉을
          따로 주지 않습니다. 일별 수급은 이미 쌓아 둔 것에서 꺼내므로 <b>추가 호출이
          없습니다</b>.
        </div>
        </>
        )}
      </div>
    </div>
  );
}
