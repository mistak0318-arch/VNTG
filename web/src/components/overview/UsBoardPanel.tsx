import { GroupTiles } from "../GroupTiles";
import { Freshness } from "../Freshness";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTabActive } from "../../tabActive";
import { removePref, setPref } from "../../prefs";
import { isAsiaSym, jpOpen, sessionAt } from "../../usSession";
import { liveMean, liveUpDown, useUsAllFast } from "../../useUsAllFast";
import {
  api,
  fmtNum,
  type RateRow,
  type UsBoardSignal,
  type UsMajorResult,
  type UsQuoteRow,
  type UsEtfNews,
  type UsWatchGroup,
  type UsSearchResult,
} from "../../api";
import { useSection } from "../../useSection";
import { useListKeys } from "../../useListKeys";
import { YahooChartSheet, type ChartTarget } from "./YahooChartSheet";
import { UsSpark } from "./UsSpark";
import { UsWatchTable, sideNameOf } from "../UsWatchTable";
import { tileHeat, useAppearance } from "../../useAppearance";
import { ETF_META } from "../../usEtfMeta";
import { useWatchGroupTiles } from "../../useWatchGroupTiles";
import { ConstituentSheet, type ConstituentTarget } from "./ConstituentSheet";
import { SessionBadge } from "../SessionBadge";

/**
 * 미국 전광판.
 *
 * 미국장이 열려 있는 동안 보는 자리다. 국내 시황 카드들 사이에 흩어져 있던 미국 값을
 * **한 화면에 세로로 쌓아** 위에서 아래로 훑게 한다 —
 *
 *   지수 넉 장 → 국채금리 → 코스피 야간선물 → 내 관심종목
 *
 * ## 새로 받는 게 없다
 *
 * 지수·금리·야간선물은 시황이 이미 받는 `usMajor`·`rates` 섹션 그대로다.
 * 관심종목은 「관심종목(해외)」가 쓰는 그 저장소를 그대로 쓴다 — 여기서 넣고 빼면
 * 그 화면에서도 같이 바뀐다. **같은 목록을 두 곳에서 따로 관리하게 만들지 않는다.**
 */

/** 위에 큰 상자로 세울 지수 — 국내 지수 카드와 같은 모양 */
/*
 * VIX 를 지수와 같은 줄에 둔다.
 *
 * 지수 넷만 보면 「올랐다/내렸다」는 알아도 **그게 편안한 상승인지 불안한 상승인지**를
 * 모른다. VIX 는 그 한 칸을 채운다. 값이 오르는 게 나쁜 쪽이라 색은 거꾸로 읽어야 하는데,
 * 그건 서버가 붙여 주는 판정 줄(why)이 말해 준다.
 */
const BOX_KEYS = ["gspc", "ndx", "rut", "sox", "vix"] as const;
/** 원자재 — 국채금리 아래 따로. 지수와 단위가 달라 같은 줄에 섞으면 못 읽는다 */
const COMMODITY_KEYS = ["wti", "brent", "gold"] as const;

/**
 * **국채금리 카드는 야후 실시간으로 그린다** (2026-09-02).
 *
 * 벤티지: "국채금리 부분 화면에 갱신이 늦는거 같네. 클릭하면 나오는 값이랑 다르다."
 * 카드는 30년 5.270% **+0.020%p**, 눌러서 뜬 차트는 5.256 **-0.25%** — 값도 방향도 달랐다.
 *
 * 원인은 갱신 주기가 아니었다. 카드가 쓰던 한투 금리 종합판은 **미국 금리를 전일 종가로**
 * 준다(응답의 `stck_bsop_date` 가 어제 날짜다). 60초 캐시를 아무리 조여도 안 바뀐다.
 *
 * 그런데 **야후 실시간 값이 이미 서버에 있었다** — `usMajor` 섹션이 30초마다 `^IRX·^FVX·
 * ^TNX·^TYX` 를 받아 두고 화면 어디서도 안 쓰고 있었다(지수 상자는 넷만 고른다).
 * 그래서 여기로 옮긴다. **조회는 한 번도 안 는다.**
 *
 * 순서는 만기가 짧은 쪽부터 — 장단기 역전을 왼쪽에서 오른쪽으로 읽는다.
 */
const YIELD_KEYS = ["irx", "fvx", "tnx", "tyx"] as const;

/**
 * 야후에 **심볼이 없는 것**만 한투에서 온다(404 실측). 이 둘은 값의 성격상 어제 것이어도
 * 쓸 만하다 — 정책금리는 몇 달에 한 번 바뀌고, 일본 10년은 우리 시간 낮에 정해진다.
 * 다만 **언제 값인지는 반드시 밝힌다.**
 */
const HANTOO_ONLY = ["Y0204", "Y0207"];

/** 2026-09-01 → 09/01 */
function mmdd(iso: string | null): string | null {
  return iso && iso.length >= 10 ? iso.slice(5).replace("-", "/") : null;
}

function pct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function cls(v: number | null): string {
  if (v === null || !Number.isFinite(v) || v === 0) return "";
  return v > 0 ? "positive" : "negative";
}

/**
 * 지수·원자재 상자 — **국내 코스피/코스닥 카드와 같은 모양.**
 *
 * ## 왜 바꿨나
 *
 * 예전에는 한 줄에 이름·값·등락률을 몰아넣었다. 자리는 아꼈지만 **옆으로 길쭉한
 * 띠**가 되어 한눈에 안 들어왔고, 무엇보다 바로 위 국내 지수 카드와 모양이 달라서
 * 같은 화면 안에서 눈이 두 번 적응해야 했다.
 *
 * 국내 카드는 이미 답을 갖고 있다 — **두 칸씩, 값은 크게, 그 아래 하루치 선.**
 * 그래서 CSS 를 새로 만들지 않고 그 클래스(`ov-idx-*`)를 그대로 쓴다.
 * 나중에 국내 카드 모양을 고치면 여기도 같이 따라간다.
 *
 * 신호 테두리와 판정 한 줄은 이 화면에만 있는 것이라 `usb-` 클래스로 덧붙인다.
 */
function IndexBoxes({
  boxes,
  onPick,
}: {
  boxes: { key: string; label: string; symbol: string; digits: number; price: number | null; changeRate: number | null; signal?: { level: string; why: string } | null }[];
  onPick: (t: ChartTarget) => void;
}) {
  return (
    <div className="ov-idx-grid usb-idx-grid">
      {boxes.map((b) => (
        <button
          type="button"
          className={`ov-idx clickable usb-idx${b.signal ? ` sig-${b.signal.level}` : ""}`}
          key={b.key}
          /* 카드가 든 등락률을 그대로 넘긴다 — 시트가 다시 세면 기준이 갈린다 */
          onClick={() =>
            onPick({ symbol: b.symbol, label: b.label, digits: b.digits, hintRate: b.changeRate })
          }
          title="눌러서 차트 보기"
        >
          <div className="ov-idx-name">{b.label}</div>
          <div className={`ov-idx-val num ${cls(b.changeRate)}`}>
            {b.price === null ? "-" : fmtNum(Number(b.price.toFixed(b.digits)))}
          </div>
          <div className={`ov-idx-chg num ${cls(b.changeRate)}`}>{pct(b.changeRate)}</div>
          <UsSpark symbol={b.symbol} />
          {/* 왜 눈에 띄는지 한 줄. 색만 있으면 이유를 모른다 */}
          {b.signal && <div className="usb-box-why">{b.signal.why}</div>}
        </button>
      ))}
    </div>
  );
}

export function UsBoardPanel() {
  const usMajor = useSection<UsMajorResult>("usMajor", 15_000);
  const rates = useSection<RateRow[]>("rates", 30_000);

  const rows = usMajor.data?.rows ?? [];
  const boxes = BOX_KEYS.map((k) => rows.find((r) => r.key === k)).filter(
    (r): r is NonNullable<typeof r> => Boolean(r),
  );
  const night = usMajor.data?.nightFutures ?? null;
  const commodities = COMMODITY_KEYS.map((k) => rows.find((r) => r.key === k)).filter(
    (r): r is NonNullable<typeof r> => Boolean(r),
  );
  /* 눌러서 차트 — 숫자 한 줄만으로는 「어디쯤인가」를 모른다 */
  const [chart, setChart] = useState<ChartTarget | null>(null);
  /* 미국 금리는 야후 실시간(usMajor), 야후에 없는 둘만 한투 — 위 YIELD_KEYS 주석 참고 */
  const yieldRows = YIELD_KEYS.map((k) => rows.find((r) => r.key === k)).filter(
    (r): r is NonNullable<typeof r> => Boolean(r),
  );
  const otherRates = (rates.data ?? []).filter((r) => HANTOO_ONLY.includes(r.code));
  /* 이 값들이 **언제 값인가** — 받은 시각이 아니라 야후가 찍어 준 시세 시각 */
  const yieldQuotedAt = yieldRows.reduce<number | null>(
    (a, r) => (typeof r.quotedAt === "number" && r.quotedAt > 0 && (a === null || r.quotedAt > a) ? r.quotedAt : a),
    null,
  );

  return (
    <div className="usb">
      {/*
        신호등이 맨 위다. 열 줄을 훑어서 「오늘 미국이 괜찮은가」를 세는 건 사람이 할 일이 아니다.
        판정은 서버가 한다 — 화면에서 굴리면 리포트가 같은 판정을 다시 짜야 한다.
      */}
      {usMajor.data?.boardSignal && <BoardLight sig={usMajor.data.boardSignal} />}

      {/*
        지수와 원자재를 **한 카드**로 (2026-08-26 — 「미국 지수 및 원자재로 윗줄에 붙이자」).
        칸이 컴팩트해지면서 여덟 개가 한두 줄에 다 들어온다 — 카드를 나눌 이유가 없어졌다.
      */}
      <section className="ov-card">
        <div className="ov-card-h">
          <span className="ov-card-t">미국 지수 · 원자재</span>
          {/* 지수는 미국 정규장, 원자재는 CME — 둘이 시간표가 달라 나란히 적는다 (2026-09-08) */}
          <SessionBadge kind="us" />
          <SessionBadge kind="commodity" className="sess-sub" />
          {/*
            **받은 시각과 야후 체결 시각을 나란히** (2026-12-03 — 벤티지: "해외 값의 경우에는 프리장
            값을 보려고 했을 때 굉장히 느린 부분이 있어"). 「우리가 늦게 받았나」(앞)와 「야후가 원래
            늦게 주나」(뒤)는 고치는 법이 다르다 — 섞어 적으면 어느 쪽인지 모른다.
            체결 시각은 이 카드 줄 중 **가장 최근** 것 — 하나라도 살아 있으면 멈춘 건 아니다.
          */}
          <span className="ov-card-sub">
            <Freshness
              at={usMajor.data?.fetchedAt ?? usMajor.updatedAt}
              everyMs={usMajor.everyMs}
              failedAt={usMajor.failedAt}
              loading={usMajor.loading}
              source={{
                label: "야후 체결",
                at: [...boxes, ...commodities].reduce<number | null>(
                  (a, r) => (typeof r.quotedAt === "number" && r.quotedAt > 0 && (a === null || r.quotedAt > a) ? r.quotedAt : a),
                  null,
                ),
              }}
            />
          </span>
        </div>
        <div className="ov-card-b">
          {boxes.length === 0 && commodities.length === 0 ? (
            <div className="empty">불러오는 중…</div>
          ) : (
            <IndexBoxes boxes={[...boxes, ...commodities]} onPick={setChart} />
          )}
          {usMajor.data?.curveNote && (
            <div className="usb-curve">{usMajor.data.curveNote}</div>
          )}
          {/* 금리 설명과 같은 이유로 접는다 — 폰에서 이 두 줄이 타일 한 칸만큼을 먹었다 */}
          <details className="fold-note usb-rate-note">
            <summary>원자재를 같이 보는 까닭</summary>
            <div className="table-note">
              유가는 <b>정유·화학·항공</b>에 바로 닿고, 금은 금리·달러의 반대편이라 같이 보면
              시장이 <b>위험을 사는지 피하는지</b>가 읽힙니다. WTI·브렌트는 선물(근월물)입니다.
            </div>
          </details>
        </div>
      </section>

      {/* ---------------- 국채금리 ---------------- */}
      <section className="ov-card">
        <div className="ov-card-h">
          <span className="ov-card-t">미국 국채금리</span>
          <SessionBadge kind="us" />
          {/*
            **받은 시각이 아니라 시세 시각을 적는다** (2026-09-02).

            예전엔 서버가 받아 온 시각을 적었다. 그런데 그건 「우리가 언제 물어봤나」지
            「이 값이 언제 값인가」가 아니다 — 벤티지가 「갱신이 늦는 것 같다」고 한 자리가
            정확히 그 틈이었다. 야후는 국채금리 심볼을 **약 15분 지연**으로 준다(실측:
            받은 시각 22:54 인데 시세 시각은 22:39). 그 사실을 시각으로 말한다.
          */}
          <span className="ov-card-sub" title="야후가 준 이 시세의 기준 시각입니다. 국채금리 심볼은 약 15분 지연으로 들어옵니다.">
            {yieldQuotedAt
              ? `시세 ${new Date(yieldQuotedAt).toLocaleTimeString("ko-KR", { hour12: false })}`
              : ""}
          </span>
        </div>
        <div className="ov-card-b">
          {yieldRows.length === 0 ? (
            <div className="empty">불러오는 중…</div>
          ) : (
            <div className="usb-rates">
              {yieldRows.map((r) => (
                <button
                  type="button"
                  className="usb-rate clickable"
                  key={r.key}
                  /* 카드가 든 값을 그대로 넘긴다 — 시트가 다시 세면 기준이 갈린다 */
                  onClick={() =>
                    setChart({
                      /*
                       * ⚠️ **금리는 야후 경로다** (2026-09-04 고침).
                       *
                       * 여기가 `kind: "usStock"`(한투 해외종목)이었다. 그래서 요약 탭에서 같은 금리를
                       * 누를 때는 차트가 자세히 나오는데 미국 탭에서는 거의 비어 있었다 —
                       * 벤티지: "미국 탭에서 10년물 금리 등 선택하면 차트에 정보가 많이 없네."
                       *
                       * 한투는 ^TNX·^TYX 를 아예 거절한다(`server/src/usMajor.ts` 실측 주석:
                       * "안 되는 것 NDX·RUT·TNX·TYX·환율 — 0 을 주거나 거절한다"). 이 값들은
                       * 애초에 야후에서 받아 카드에 그리고 있었으므로, 차트도 같은 곳에서 받아야 한다.
                       * `kind` 를 안 주면 야후다 — 요약 탭이 쓰던 길과 같아진다.
                       */
                      symbol: r.symbol,
                      label: r.label,
                      digits: r.digits,
                      isRate: true, // 금리 줄 — 시트도 %p 로 적는다 (2026-09-21)
                      hintPrice: r.price ?? undefined,
                      hintRate: r.changeRate,
                    })
                  }
                  title="눌러서 추이 차트"
                >
                  <span className="usb-rate-nm">{r.label.replace("미국 ", "")}</span>
                  <b className="usb-rate-v">{r.price === null ? "-" : `${r.price.toFixed(3)}%`}</b>
                  {/*
                    금리는 등락률이 아니라 %p 로 읽는다. 야후는 등락률(changeRate)과
                    변화폭(change)을 둘 다 주는데, 여기서 쓰는 건 **변화폭**이다.
                  */}
                  <span className={`usb-rate-d ${cls(r.change)}`}>
                    {r.change === null ? "" : `${r.change > 0 ? "+" : ""}${r.change.toFixed(3)}%p`}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/*
            야후에 심볼이 없는 둘 — 한투에서 오고 **어제(또는 그제) 종가**다.
            같은 줄에 섞으면 위의 실시간 값과 구별이 안 되므로 아래에 따로 두고
            기준일을 적는다. 안 적으면 「+0.020%p」가 지금 움직임으로 읽힌다.
          */}
          {otherRates.length > 0 && (
            <div className="usb-rate-past">
              {otherRates.map((r) => (
                <span className="usb-past" key={r.code}>
                  <em>{r.name}</em>
                  <b>{r.rate === null ? "-" : `${r.rate.toFixed(3)}%`}</b>
                  {r.change !== null && r.change !== 0 && (
                    <i className={cls(r.change)}>
                      {r.change > 0 ? "+" : ""}
                      {r.change.toFixed(3)}%p
                    </i>
                  )}
                  {mmdd(r.asOf) && <u>{mmdd(r.asOf)} 종가</u>}
                </span>
              ))}
            </div>
          )}

          {/*
            **기본 접힘** (2026-11-12 — 벤티지: "국채금리 밑쪽에 설명도 기본 접힘으로
            해놔가지고 화면 좀 덜 먹게 하자고"). 처음 한 번 읽으면 그다음부터는 자리만
            먹는다 — 폰에서 이 다섯 줄이 금리 칸 넷보다 길었다.

            지우지 않는 까닭: **%p 와 지연·전일종가**는 숫자를 잘못 읽게 만드는 셋이라
            어딘가에는 있어야 한다. 접어 두면 궁금할 때만 편다.
          */}
          <details className="fold-note usb-rate-note">
            <summary>금리를 읽는 법 · 어디서 오는 값인가</summary>
            <div className="table-note">
              금리는 <b>%p(변화폭)</b> 로 읽습니다 — 4.71%가 4.72%로 가는 건 등락률로는 0.2%지만
              시장이 반응하는 건 0.01%p 라는 폭 자체입니다. 위 네 줄은 야후에서 오고 미국장이
              열려 있는 동안 움직이지만 <b>약 15분 지연</b>이라, 머리에 적힌 건 받은 시각이 아니라
              <b> 시세 시각</b>입니다. 아래 두 줄은 야후에 심볼이 없어 한투에서 오는데
              <b> 전일 종가</b>입니다 — 날짜를 같이 적어 둡니다.
            </div>
          </details>
        </div>
      </section>

      {/* 원자재 카드는 위 「미국 지수 · 원자재」로 합쳤다 (2026-08-26) */}

      {/* ---------------- 야간선물 ---------------- */}
      <section className="ov-card">
        <div className="ov-card-h">
          <span className="ov-card-t">코스피 야간선물</span>
          <SessionBadge kind="krNight" />
          <span className="ov-card-sub">
            {/* 야간선물도 「n초 전」·늦음·실패 (2026-12-03) */}
            <Freshness at={usMajor.data?.fetchedAt ?? usMajor.updatedAt} everyMs={usMajor.everyMs} failedAt={usMajor.failedAt} loading={usMajor.loading} />
          </span>
        </div>
        <div className="ov-card-b">
          {!night ? (
            <div className="empty">야간선물 값이 아직 없습니다.</div>
          ) : (
            <button
              type="button"
              className="usb-night clickable"
              onClick={() =>
                setChart({
                  kind: "futures",
                  symbol: night.symbol,
                  label: "코스피 야간선물",
                  digits: night.digits,
                  /* 카드가 든 값을 그대로 넘긴다 — 시트가 다시 세면 기준이 갈린다 */
                  hintRate: night.changeRate,
                })
              }
              title="눌러서 차트 보기"
            >
              <div className={`usb-night-px ${cls(night.changeRate)}`}>
                {night.price === null ? "-" : fmtNum(Number(night.price.toFixed(night.digits)))}
              </div>
              <div className={`usb-night-chg ${cls(night.changeRate)}`}>
                {night.change === null
                  ? ""
                  : `${night.change > 0 ? "▲" : "▼"}${Math.abs(night.change).toFixed(night.digits)}`}{" "}
                {pct(night.changeRate)}
              </div>
            </button>
          )}
          <div className="table-note">
            미국장이 열려 있는 동안 움직이는 값이라 <b>내일 개장가의 예고편</b>입니다.
            눌러서 흐름을 볼 수 있습니다 — 월물은 3개월마다 바뀌므로 그 이전 구간은 없습니다.
          </div>
        </div>
      </section>

      {/* ---------------- 관심종목 MAP ---------------- */}
      <UsWatchMap onOpen={(symbol, label) => setChart({ kind: "usStock", symbol, label })} />

      {/* ---------------- 섹터 MAP ---------------- */}
      {/* 섹터로 열렸다고 말해 준다 — 시트가 「이 섹터」 탭을 그 표식으로 만든다 */}
      <UsSectorMap onOpen={(symbol, label) => setChart({ kind: "usStock", symbol, label, etf: true })} />

      {/* ---------------- 관심종목 ---------------- */}
      <UsBoardWatch onOpen={(symbol, label) => setChart({ kind: "usStock", symbol, label })} />

      {chart && (
        <YahooChartSheet
          target={chart}
          onClose={() => setChart(null)}
          /* ETF 구성종목을 누르면 **그 자리에서** 그 종목 차트로 갈아탄다 */
          onSelectSymbol={(symbol, label) => setChart({ kind: "usStock", symbol, label })}
        />
      )}
    </div>
  );
}

/**
 * 관심종목 MAP — **한눈에 어디가 도는지.**
 *
 * ## 왜 목록 위에 따로 두나
 *
 * 아래 목록은 종목마다 한 줄이라 스무 개가 넘으면 훑는 데 시간이 걸린다.
 * 밤에 미국장을 볼 때 알고 싶은 건 「어느 그룹이 도는가」와 「어디가 튀는가」인데,
 * 그건 숫자를 읽는 게 아니라 **색 덩어리를 보는 일**이다.
 *
 * ## 국내 MAP 과 같은 타일·같은 색
 *
 * 색 규칙을 따로 만들면 국내 화면과 나란히 못 견준다. `map-tile` 을 그대로 쓰고
 * 색도 같은 식(5% 를 최대 강도로)으로 칠한다.
 *
 * ## 크기는 다 같다
 *
 * 국내 테마 MAP 은 시가총액으로 크기를 줄 수 있지만 **해외는 시가총액을 안 받아온다.**
 * 없는 걸 있는 척 크기로 만들면 거짓말이 되므로 칸을 똑같이 두고 색만 쓴다.
 */


function UsWatchMap({ onOpen }: { onOpen: (symbol: string, label: string) => void }) {
  /*
   * 그룹 계산은 **국내 MAP 과 같은 것을 쓴다.**
   *
   * 처음엔 여기서 직접 평균을 냈는데, 그러면 「테마/업종 MAP」의 관심종목(해외) 탭과
   * 숫자가 어긋날 수 있다 — 같은 그룹인데 화면마다 등락률이 다르면 어느 쪽을 믿어야
   * 할지 알 수 없다. 타일을 만드는 자리를 하나로 둔다.
   */
  const { tiles, loading } = useWatchGroupTiles("watchUs");
  const [target, setTarget] = useState<ConstituentTarget | null>(null);
  const { theme } = useAppearance();

  if (loading || tiles.length === 0) return null;

  return (
    <section className="ov-card">
      <div className="ov-card-h">
        <span className="ov-card-t">관심종목 MAP</span>
        <span className="ov-card-sub">{tiles.length}개 그룹</span>
      </div>
      <div className="ov-card-b">
        {/*
          타일을 누르면 **구성종목 시트**가 열린다.
          예전엔 아래 종목 타일로 스크롤만 시켰는데, 「테마/업종 MAP」은 같은 자리에서
          시트를 여는지라 같은 모양의 타일이 화면마다 다르게 움직이는 셈이었다.
        */}
        <div className="map-grid uwm-top">
          {[...tiles]
            .sort((a, b) => b.changeRate - a.changeRate)
            .map((t) => (
              <button
                key={t.id}
                className="map-tile"
                style={tileHeat(t.changeRate, theme)}
                onClick={() =>
                  setTarget({
                    kind: "custom",
                    code: t.id,
                    name: t.name,
                    label: "관심종목 그룹",
                    stocks: t.stocks,
                  })
                }
                title={t.name}
              >
                <span className="map-tile-name">{t.name}</span>
                <span className={`map-tile-pct num ${cls(t.changeRate)}`}>
                  {pct(t.changeRate)}
                </span>
                <span className="map-tile-sub">
                  ▲{t.risingCount}/▼{t.fallingCount}
                </span>
              </button>
            ))}
        </div>
        <div className="table-note">
          색이 진할수록 등락폭이 큽니다(5% 기준) · 타일을 누르면 <b>구성종목</b>이 열립니다 ·
          {tiles.length}개 그룹 · <b>▲/▼</b> 는 그 그룹에서 오른/내린 종목 수입니다 ·
          등락률은 <b>단순평균</b>입니다(해외는 시가총액을 안 받아옵니다).
          {/*
            타일과 아래 표가 다른 값을 낼 수 있다 — 층이 달라서다.
            안 적어 두면 「어느 쪽이 맞나」가 된다. 실제로 그 질문을 받았다.
          */}
          {" "}타일은 전일 종가 대비 <b>지금</b> 값이라 <b>시간외까지</b> 칩니다.
          아래 표의 등락률은 <b>정규장</b>만이고 시간외는 괄호에 따로 있습니다 —
          시간외에 크게 움직이면 둘이 다릅니다.
        </div>
      </div>

      {target && (
        <ConstituentSheet
          target={target}
          onClose={() => setTarget(null)}
          /* 해외 티커라 국내 상세로 보내면 못 찾는다 — 차트 시트를 연다 */
          onSelectStock={(code, name) => {
            setTarget(null);
            onOpen(code, name);
          }}
        />
      )}
    </section>
  );
}

/**
 * 섹터 MAP — **한 그룹의 종목을 타일로.**
 *
 * ## 왜 지수·ETF 인가
 *
 * 미국은 섹터가 ETF 로 거래된다 — `XLK`(기술) `XLF`(금융) `XLE`(에너지) 같은 것들이
 * 사실상 **섹터 그 자체**다. 국내 화면에서 업종 MAP 을 보는 것과 같은 일을 미국에서
 * 하려면 이 묶음을 타일로 펴 보는 게 가장 가깝다.
 *
 * 그룹 MAP 은 「어느 묶음이 도나」를 답하고, 여기는 **그 묶음 안에서 무엇이 끌었나**를
 * 답한다. 층이 다르므로 둘 다 있어야 한다.
 *
 * ## 그룹은 고를 수 있다
 *
 * 기본은 지수·ETF 지만 반도체나 바이오를 펴 보고 싶을 때가 있다. 고른 것은
 * 이 기기에 남는다 — 모니터마다 보는 자리가 다르다.
 */
/*
 * 섹터 MAP — **지수·ETF 와 액티브·테마 두 그룹만** (2026-08-25, 사용자 요청).
 *
 * 예전엔 그룹 선택 칩으로 아무 그룹이나 폈는데, 이 카드의 물음은 「오늘 어느
 * 업종이 셌나」 하나다 — 섹터 노릇을 하는 두 묶음만 붙박이로 편다.
 * 자리를 아끼려고 촘촘한 타일(dense)을 쓰고, ETF 는 ±2% 면 큰 날이라
 * 색 기준도 2% 로 낮춰 **강한 업종이 확실히 짙게** 보이게 한다.
 */
/*
 * 「금리 → 야후 심볼」 표(`RATE_YAHOO`)는 없앴다 (2026-09-02).
 *
 * 한투 줄을 그려 놓고 누를 때만 야후로 넘기던 표였는데, 이제 미국 금리는 **처음부터
 * 야후 값으로 그린다**(`YIELD_KEYS`). 심볼은 `usMajor` 의 줄이 이미 들고 있어
 * 따로 짝지을 표가 필요 없다 — 짝짓는 표가 있으면 언젠가 한쪽만 고쳐진다.
 *
 * 미국 기준금리(Y0204)·일본 10년(Y0207)은 여전히 야후에 심볼이 없다. 13주 국채(^IRX)가
 * 기준금리와 비슷하게 움직이지만 **다른 지표**라, 「미국 기준금리」라고 적어 놓고 그걸
 * 보여주면 거짓말이 된다. 없는 것은 안 눌리게 둔다.
 */

const SECTOR_GROUPS = ["지수·ETF", "액티브·테마"];

/**
 * 타일에 얹을 짧은 이름 (2026-08-27).
 *
 * ETF 정식명은 「SPDR Select Sector Fund - Materials」처럼 길고, 앞부분은 전부
 * 운용사·상품 형식이라 **뒤가 진짜 이름**이다. 흔한 접두를 걷어내고 남는 말만 쓴다.
 * 잘 알려진 것 몇은 한국어로 못 박아 둔다 — 「S&P 500」이 「SPDR S&P 500 ETF Trust」보다
 * 빨리 읽힌다. 사전에 없으면 정리한 영문을 그대로 쓴다(추측해서 지어내지 않는다).
 */
/*
 * 타일의 짧은 이름 사전은 **`web/src/usEtfMeta.ts` 로 옮겼다** (2026-11-30).
 * 여기 있던 것은 이름뿐이라 「XLB → 소재」까지였는데, 그 소재가 화학인지 철강인지
 * 포장인지는 여전히 몰랐다. 이제 같은 사전이 **한 줄 의미(`why`)** 까지 들고 있고,
 * 시트의 「이 섹터」 탭도 같은 것을 읽는다 — 두 곳에 적으면 언젠가 갈라진다.
 */

function shortEtfName(raw: string): string {
  const ko = raw.trim();
  const cleaned = ko
    // 운용사·상품 형식 접두를 걷어낸다 — 남는 게 진짜 이름이다
    .replace(/^(SPDR|iShares|Invesco|Vanguard|Global X|ARK|VanEck|First Trust|Direxion|ProShares)\s+/i, "")
    .replace(/\b(ETF|Trust|Fund|Index|Shares?|Select Sector|Series)\b/gi, " ")
    .replace(/\s*[-–]\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || ko;
}

/**
 * **오늘의 주도섹터 셋** (2026-11-30 — 벤티지: "현재 주도섹터 상위 3개에 대해서는
 * 위에다가 표시해주고 관련 뉴스고 같이 해주면 좋을거 같기는 한데").
 *
 * 타일 쉰 칸을 훑기 전에 **답부터 준다.** 그리고 「왜 그 섹터가 셌나」는 타일이 답할 수
 * 없는 물음이라 — 등락률은 사실이지 이유가 아니다 — 야후에서 그 심볼로 걸린 기사를
 * 두 줄씩 끌어와 붙인다.
 *
 * ⚠️ **기준은 오늘 등락률 하나다.** 5일·20일 추세를 섞고 싶었지만, 타일이 들고 있는 것은
 * 오늘치뿐이라 쉰 종목의 일봉을 더 받아야 한다. 안 가진 재료로 「주도」를 지어내느니
 * 무엇으로 줄 세웠는지 화면이 **그대로 밝히는** 편이 낫다.
 */
function UsSectorLeaders({
  rows,
  onOpen,
}: {
  rows: { code: string; name: string; changeRate: number | null }[];
  onOpen: (symbol: string, label: string) => void;
}) {
  const [news, setNews] = useState<Record<string, UsEtfNews[]>>({});
  const top = rows
    .filter((r) => r.changeRate !== null)
    .sort((a, b) => (b.changeRate ?? 0) - (a.changeRate ?? 0))
    .slice(0, 3);
  const key = top.map((t) => t.code).join(",");

  useEffect(() => {
    if (!key) return;
    let alive = true;
    api
      .usSectorNews(key.split(","))
      .then((r) => alive && setNews(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    /* 1·2·3등이 바뀔 때만 다시 받는다 — 등락률이 흔들릴 때마다 부르면 분당 수십 번이다 */
  }, [key]);

  if (top.length === 0) return null;

  return (
    <div className="sld">
      <div className="sld-h">
        오늘의 주도섹터
        <i>오늘 등락률 순 · 뉴스는 야후</i>
      </div>
      <div className="sld-row">
        {top.map((t, i) => {
          const meta = ETF_META[t.code];
          const ns = (news[t.code] ?? []).slice(0, 2);
          return (
            <button key={t.code} type="button" className="sld-card" onClick={() => onOpen(t.code, meta?.ko ?? t.name ?? t.code)}>
              <div className="sld-top">
                <span className="sld-rank">{i + 1}</span>
                <b className="sld-code">{t.code}</b>
                <span className="sld-ko">{meta?.ko ?? t.name}</span>
                <em className={`num ${cls(t.changeRate)}`}>{pct(t.changeRate)}</em>
              </div>
              {meta && <div className="sld-why">{meta.why}</div>}
              {ns.length > 0 && (
                <div className="sld-news">
                  {ns.map((n) => (
                    <div key={n.link} className="sld-n">
                      · {n.title}
                    </div>
                  ))}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function UsSectorMap({ onOpen }: { onOpen: (symbol: string, label: string) => void }) {
  const { tiles, loading } = useWatchGroupTiles("watchUs");
  const { theme } = useAppearance();

  if (loading || tiles.length === 0) return null;
  const groups = SECTOR_GROUPS.map((n) => tiles.find((t) => t.name === n)).filter(
    (g): g is NonNullable<typeof g> => Boolean(g) && g!.stocks.length > 0,
  );
  if (groups.length === 0) return null;

  return (
    <section className="ov-card">
      <div className="ov-card-h">
        <span className="ov-card-t">섹터 MAP</span>
        <span className="ov-card-sub">{groups.map((g) => g.name).join(" · ")}</span>
      </div>
      <div className="ov-card-b">
        {/* 훑기 전에 답부터 — 두 묶음을 합쳐 오늘 센 셋 */}
        <UsSectorLeaders rows={groups.flatMap((g) => g.stocks)} onOpen={onOpen} />
        {groups.map((group) => (
          <div key={group.id} className="usm-sec">
            <div className="usm-sec-h">
              {group.name}
              {/* 이 묶음의 1등 — 훑기 전에 답부터 */}
              {(() => {
                const best = [...group.stocks].sort(
                  (a, b) => (b.changeRate ?? 0) - (a.changeRate ?? 0),
                )[0];
                return best ? (
                  <i className="usm-best">
                    최강 <b>{best.code}</b>
                    <em className={cls(best.changeRate)}> {pct(best.changeRate)}</em>
                  </i>
                ) : null;
              })()}
            </div>
            <div className="map-grid dense">
              {[...group.stocks]
                .sort((a, b) => (b.changeRate ?? 0) - (a.changeRate ?? 0))
                .map((s) => (
                  <button
                    key={s.code}
                    className="map-tile"
                    /* ETF 는 ±2% 가 큰 날 — 5% 기준으로 칠하면 전부 흐리다 */
                    style={tileHeat(s.changeRate, theme, 2)}
                    onClick={() => onOpen(s.code, s.name || s.code)}
                    title={ETF_META[s.code] ? `${s.code} · ${ETF_META[s.code].ko} — ${ETF_META[s.code].why}` : `${s.code} · ${s.name}`}
                  >
                    {/* 티커가 먼저 — 미국은 티커로 기억한다 */}
                    <span className="map-tile-name">{s.code}</span>
                    <span className={`map-tile-pct num ${cls(s.changeRate)}`}>
                      {pct(s.changeRate)}
                    </span>
                    {/*
                      이름 한 줄 (2026-08-27 — "뭐가 뭔지 모르겠어").
                      XLB·IHI 처럼 티커만으로는 안 떠오르는 게 태반이다. 길면 말줄임하고
                      전체는 title 로 — 타일 폭은 그대로 두어 격자가 안 흐트러진다.
                    */}
                    {(ETF_META[s.code]?.ko || (s.name && s.name !== s.code)) && (
                      <span className="map-tile-sub">{ETF_META[s.code]?.ko ?? shortEtfName(s.name)}</span>
                    )}
                  </button>
                ))}
            </div>
          </div>
        ))}

        <div className="table-note">
          미국은 섹터가 ETF 로 거래되므로(XLK·XLF 같은) 이 두 묶음이 곧 업종 MAP 노릇을
          합니다. 등락률 순 · 색은 <b>±2% 기준</b>(ETF 는 2% 면 큰 날입니다) · 타일을
          누르면 상세가 열립니다. 이름은 마우스를 올리면 보입니다.
        </div>
      </div>
    </section>
  );
}

/**
 * 전광판 관심종목.
 *
 * 「관심종목(해외)」와 **같은 저장소**를 쓴다. 여기서 넣고 빼면 거기서도 바뀐다 —
 * 같은 목록을 두 곳에서 따로 관리하게 만들면 반드시 어긋난다.
 * 보여줄 그룹은 골라서 기억한다(기기별).
 */
const GROUP_KEY = "vntg.usboard.group";

function UsBoardWatch({ onOpen }: { onOpen: (symbol: string, label: string) => void }) {
  const [groups, setGroups] = useState<UsWatchGroup[]>([]);
  /* 원화·52주·강도·봉이 비는 까닭을 화면이 직접 말하게 한다 (2026-11-07) */
  const [source, setSource] = useState<{ hantoo: number; yahoo: number; total: number; error: string | null } | null>(null);
  const [openId, setOpenId] = useState<string>(() => localStorage.getItem(GROUP_KEY) ?? "");
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<UsSearchResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 마지막으로 값을 받은 시각 — 안 적어 두면 살아 있는지 의심하게 된다 */
  const [at, setAt] = useState<number | null>(null);
  /** 첫 응답 전 — 이때 「그룹이 없습니다」를 띄우면 거짓말이다 */
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (quiet = false) => {
    try {
      const r = await api.usWatch();
      setGroups(r.groups);
      setSource(r.source ?? null);
      /* 받은 때가 아니라 **서버가 값을 모은 때** — 묵은 캐시를 받았으면 「n분 전」으로 드러난다 */
      setAt(r.fetchedAt);
      setLoaded(true);
      setError(null);
      /* 서버가 몇 분 묵은 캐시를 줬다(한투 지연) — 20초 폴링까지 두지 않고 곧 다시 묻는다 (2026-12-16) */
      if (Date.now() - r.fetchedAt > 20_000) setTimeout(() => void loadRef.current(true), 3_000);
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : "불러오지 못했습니다");
      setLoaded(true);
    }
  }, []);
  /* 서버가 모은 지 1분 넘은 값 — 흐리게 그리고 그렇다고 적는다 (2026-12-16, 낮아진 시세로 오해 방지) */
  const staleMin = at !== null && Date.now() - at > 60_000 ? Math.round((Date.now() - at) / 60_000) : 0;
  const loadRef = useRef(load);
  loadRef.current = load;

  /* 시황 탭이 보일 때만 (2026-09-23 전수검토 (라)) — 20초 폴링이 숨은 탭에서도 돌았다 */
  const tabActive = useTabActive();
  useEffect(() => {
    if (!tabActive) return;
    void load();
    // 미국장이 도는 동안 값이 움직인다. 20초면 전광판으로 충분하다
    const t = setInterval(() => void load(true), 10_000);
    return () => clearInterval(t);
  }, [load, tabActive]);

  // 종목 검색
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFound([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .usWatchSearch(q)
        .then((r) => setFound(r.results))
        .catch(() => setFound([]));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const current = groups.find((g) => g.id === openId) ?? groups[0] ?? null;

  /*
   * 빠른 시세 오버레이 (2026-08-26 — 「시황 미국 탭이 실시간이 안 된다」).
   *
   * 관심종목(해외) 페이지에는 붙였는데 **여기(전광판)는 빠뜨렸다** — 같은 표를
   * 쓰면서 갱신은 20초(본 시세는 서버 1분 캐시)뿐이라 그 지적이 맞았다.
   * 같은 방식 그대로: 지금 보는 그룹만 야후 spark 배치로 3초(장중) 폴링해
   * 현재가·등락률을 덧씌운다. 탭이 뒤에 있으면 쉰다.
   */
  /*
   * 정규장(ET 09:30~16:00)은 시계로 연다 — 한투 `state` 는 정규장에도 「지연」이라 닫힌 것으로 남았다
   * (2026-09-23 22:45, UsWatchPage 의 같은 자리 주석). 그룹 칩도 **실시간 평균·▲▼** 로: 전엔 늘 서버(한투) 값이라
   * 칩은 반도체 +1.83% ▲17▼2, 표는 NVDA −0.08%·SKHY −1.88%… — 같은 카드가 두 값을 말했다.
   */
  const openMarket =
    sessionAt() === "regular" || groups.some((g) => g.stocks.some((s) => (s.state ?? "").includes("실시간")));
  /*
   * **도쿄가 열렸으면 그쪽도 빠르게** (2026-12-02 — 벤티지: "일본은 지금 장중인데 왜케
   * 업데이트가 느려"). `openMarket` 이 꺼져 있으면 **심볼을 아예 안 보내서** 일본 종목이
   * 빠른 겹에서 통째로 빠졌다. 미국이 닫혀 있고 도쿄만 열렸으면 **아시아 종목만** 보낸다 —
   * 닫힌 미국 종목까지 15초로 물을 까닭이 없다.
   */
  const jp = jpOpen();
  const liveNow = openMarket || jp;
  const fastSyms = !liveNow
    ? []
    : groups
        .flatMap((g) => g.stocks.map((s) => s.symbol))
        .filter((sym) => (openMarket ? true : isAsiaSym(sym)));
  const allFast = useUsAllFast(fastSyms, liveNow);
  const [fast, setFast] = useState<Record<string, { price: number; changeRate: number | null; at: number }>>({});
  const fastSymbols = current?.stocks.map((s) => s.symbol).join(",") ?? "";
  useEffect(() => {
    if (!fastSymbols) return;
    let alive = true;
    /* 도쿄 장중도 3초 (2026-12-21 — 벤티지 "해외시세 갱신 속도 좀 올려줘") */
    const period = openMarket || jp ? 3_000 : 30_000;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      api
        .usWatchFast(fastSymbols.split(","))
        .then((r) => alive && setFast(r.quotes))
        .catch(() => undefined);
    };
    tick();
    const t = setInterval(tick, period);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [fastSymbols, openMarket, jp]);

  function pickGroup(id: string) {
    setOpenId(id);
    setPref(GROUP_KEY, id);
  }

  async function run(fn: () => Promise<{ groups: UsWatchGroup[] }>) {
    setBusy(true);
    setError(null);
    try {
      setGroups((await fn()).groups);
    } catch (e) {
      setError(e instanceof Error ? e.message : "실패");
    } finally {
      setBusy(false);
    }
  }

  /** 한 칸 위·아래로. 화면을 먼저 바꾸고 서버에 보낸다 */
  async function move(symbol: string, delta: -1 | 1) {
    if (!current) return;
    const order = current.stocks.map((s) => s.symbol);
    const at = order.indexOf(symbol);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= order.length) return;
    [order[at], order[to]] = [order[to], order[at]];
    setGroups((prev) =>
      prev.map((g) =>
        g.id === current.id
          ? { ...g, stocks: order.map((sym) => g.stocks.find((s) => s.symbol === sym)!) }
          : g,
      ),
    );
    await run(() => api.usWatchStockOrder(current.id, order));
  }

  /*
   * 검색 패널은 `editing && current` 일 때만 뜨지만, 훅은 조건 없이 늘 불러야 한다 —
   * 닫혀 있으면 `found` 도 비어 있어 실질적으론 no-op. 담는 중(`busy`)엔 건너뛴다.
   */
  const searchKeys = useListKeys(
    found,
    (f) => {
      if (busy || !current) return;
      setQuery("");
      setFound([]);
      void run(() => api.usWatchStockAdd(current.id, f.symbol, f.name));
    },
    { itemClass: "search-result-row" },
  );

  return (
    <section className="ov-card">
      <div className="ov-card-h">
        <span className="ov-card-t">관심종목</span>
        <span className="ov-card-sub">
          {current ? `${current.stocks.length}종목` : ""}
          {at && ` · ${new Date(at).toLocaleTimeString("ko-KR", { hour12: false })}`}
        </span>
      </div>
      <div className="ov-card-b">
        {error && <div className="error-banner">{error}</div>}

        {/*
          그룹 타일 (2026-09-15 — 벤티지: "시황 대시보드 포도알처럼 되어 있는데 한눈에 보이는데 좀 이쁘게 할 순 없을까").
          길이가 제각각인 칩을 흘려 놓아 포도송이처럼 엉겼다. 해외 관심종목과 같은 타일 격자를 쓴다.
        */}
        <GroupTiles
          groups={groups.map((g) => {
            /* 장중엔 표와 같은 실시간 값으로 — 평균도 ▲▼ 도 (위 openMarket 주석) */
            const ud = openMarket ? liveUpDown(g.stocks, allFast) : null;
            return {
              id: g.id,
              name: g.name,
              rate: liveNow ? (liveMean(g.stocks, allFast) ?? g.changeRate) : g.changeRate,
              count: g.stocks.length,
              rising: ud?.rising ?? g.rising,
              falling: ud?.falling ?? g.falling,
              title: g.memo || undefined,
            };
          })}
          activeId={current?.id}
          onPick={pickGroup}
        />
        <div className="filter-row usb-edit-row">
          <button
            className={`filter-btn ${editing ? "active" : ""}`}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "편집 끝" : "✏ 종목 담기·빼기"}
          </button>
        </div>

        {editing && current && (
          <div className="search-box usb-add">
            <input
              className="search-input"
              placeholder={`「${current.name}」에 넣을 종목 — 티커나 이름으로`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              {...searchKeys.inputProps}
            />
            {query.trim() && found.length > 0 && (
              <div className="search-dropdown" role="listbox">
                {found.map((f, i) => (
                  <button
                    key={f.symbol}
                    {...searchKeys.itemProps(i)}
                    disabled={busy}
                    onClick={() => {
                      setQuery("");
                      setFound([]);
                      void run(() => api.usWatchStockAdd(current.id, f.symbol, f.name));
                    }}
                  >
                    <span className="name">{f.symbol}</span>
                    <span className="sub">
                      {f.name}
                      {f.exchange ? ` · ${f.exchange}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {staleMin > 0 && (
          <div className="page-note usb-stale">
            ⏳ <b>{staleMin}분 전 값</b>입니다 — 새 시세를 받는 중이에요. 곧 바뀝니다.
          </div>
        )}
        {!loaded ? (
          <div className="page-note">불러오는 중…</div>
        ) : !current ? (
          <div className="page-note">
            그룹이 없습니다. <b>관심종목(해외)</b> 메뉴에서 먼저 만들어 주세요.
          </div>
        ) : current.stocks.length === 0 ? (
          <div className="page-note">
            담긴 종목이 없습니다. <b>✏ 종목 담기·빼기</b>를 눌러 검색해서 넣으세요.
          </div>
        ) : (
          /*
            ⚠️ 예전엔 카드를 **옆으로 늘어놓았다.** 한 줄에 셋씩 들어가니 종목끼리
            줄이 안 맞아서, 어느 게 많이 빠졌는지 눈으로 훑을 수가 없었다.
            관심종목(해외) 메뉴와 **같은 표**를 쓴다 — 값이 갈라질 일도 없어진다.
          */
          <div style={staleMin > 0 ? { opacity: 0.45 } : undefined}>
          <UsWatchTable
            stocks={current.stocks}
            fast={fast}
            editing={editing}
            onOpen={onOpen}
            onMove={(symbol, d) => void move(symbol, d)}
            /*
             * 끌어서 옮기기 (2026-08-27) — 관심종목(해외) 페이지엔 있는데 **여기만
             * 빠져 있었다.** 같은 표를 쓰면서 한쪽만 못 끄는 셈이었다.
             * 화살표와 같은 저장 경로다(usWatchStockOrder).
             */
            onReorder={(order) => void run(() => api.usWatchStockOrder(current.id, order))}
            onRemove={(symbol) => void run(() => api.usWatchStockRemove(current.id, symbol))}
          />
          </div>
        )}

        {/*
          ⚠️ 여기에 「한국 저녁이면 **프리장**, 새벽 마감 뒤엔 애프터장, 한국 낮엔 주간거래」
          라고 세 경우를 나열해 놨었다. 조건을 설명한 문장인데 **첫 낱말이 굵어서**
          「지금 프리장」으로 읽혔다 — 실제로 애프터장 시간에 프리장이 뜬다는 말이 나왔다.
          지금 도는 세션 하나만 이름으로 적고, 나머지는 굵게 쓰지 않는다.
        */}
        <div className="table-note">
          {source && source.total > 0 && (
            <>
              {/*
                **왜 빈 칸이 생기는지 화면이 말한다** (2026-11-07 — 벤티지: "얜 왜 옆에 봉
                이런거 또 안나오냐" → "아무것도 안바꼈는데?").

                원화·52주·거래량·강도·봉은 **한투만 준다.** 야후로 메운 줄은 그 칸들이
                빌 수밖에 없는데, 화면에는 그냥 「-」만 떠서 고장인지 원래 없는 값인지
                구분이 안 됐다. 서버 쪽 실패도 `catch` 로 삼키고 있어 로그에도 안 남았다.

                ⚠️ **이 문구가 절반 거짓이었다** (2026-11-30 — 벤티지: "일본종목들 아직도
                이러네? 봉도 없고"). 52주와 봉은 한투 것이 아니다 — 야후 `chart` 응답의
                `meta` 에 **처음부터 들어 있었고 우리가 안 읽었을 뿐**이다. 이제 읽는다.
                진짜로 한투뿐인 것은 **원화**(환율이 필요하다)와 **체결강도·거래량비**다.
              */}
              {source.yahoo > 0 ? (
                <>
                  ⚠️ <b>{source.total}종목 중 {source.yahoo}종목이 야후</b>로 채워졌습니다 —
                  <b>원화·체결강도·거래량비</b>는 한국투자증권만 주는 값이라 그 칸은 빕니다
                  (시세·등락률·52주·봉은 야후로도 나옵니다).
                  {source.error && <> (한투 실패: {source.error})</>}
                  <br />
                </>
              ) : null}
            </>
          )}
          <b>관심종목(해외)</b> 와 같은 목록입니다 — 여기서 넣고 빼면 거기서도 바뀝니다.
          종목을 누르면 <b>상세</b>가 열립니다.
          정규장 밖에는 지금 도는 <b>{sideNameOf(current?.stocks ?? [])}</b> 값이 <b>크게</b>(정규장 종가 대비),
          정규장 종가·등락률은 밑에 작은 「정규장」 줄로 뜹니다. 정규장 중에는 정규장 값만 크게(전일 종가 대비).
        </div>
      </div>
    </section>
  );
}

/**
 * 전광판 맨 위 신호등.
 *
 * 색 하나로 끝내지 않고 **왜 그런지**를 같이 낸다. 「빨강」만 있으면 무엇을 봐야 할지 모른다.
 */
function BoardLight({ sig }: { sig: UsBoardSignal }) {
  const label = sig.level === "red" ? "주의" : sig.level === "yellow" ? "보통" : "무난";
  return (
    <section className={`ov-card usb-light ${sig.level}`}>
      <div className="ov-card-b usb-light-b">
        <span className={`sig-dot big ${sig.level}`} />
        <span className="usb-light-lv">{label}</span>
        <span className="usb-light-sum">{sig.summary}</span>
        {sig.reasons.length > 0 && (
          <details className="usb-light-why">
            <summary>이유 {sig.reasons.length}</summary>
            <ul>
              {sig.reasons.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
