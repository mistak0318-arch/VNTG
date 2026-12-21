import { useEffect, useRef, useState } from "react";
import { api, fmtAbsNum, fmtNum, type ExchangeQuote, type MarkWhy, type RawRecord } from "../api";
import { useTabActive } from "../tabActive";
import { useMarketOpen } from "../useLive";
import { PeriodReturns, type LastSession } from "./PeriodReturns";
import { MiniCandle } from "./MiniCandle";
import { ValuationStrip } from "./ValuationStrip";
import { afterMarketEra, krPhase, type KrPhase } from "../marketSession";

/**
 * 종목 상세 맨 위에 항상 붙는 시세 요약.
 * 어떤 탭(차트·수급·재무)을 보고 있어도 "오늘 몇 % 움직였는지"가 눈에 들어와야 한다.
 * ka10001(주식기본정보)이 주는 값은 **KRX 기준**이다. 그런데 그렇게 적어 두질 않아서
 * 화면에 뜬 시가·고가·저가·종가가 어느 거래소 것인지 알 수가 없었다 — NXT 에서
 * 고가가 따로 나는 날에는 두 값이 다르다.
 * 그래서 라벨에 KRX 를 박고, NXT 값을 아래에 나란히 붙인다.
 */

function sigClass(sig: string): string {
  if (sig === "1" || sig === "2") return "positive";
  if (sig === "4" || sig === "5") return "negative";
  return "";
}

/**
 * 억원을 조·억으로 — 시가총액은 자릿수가 커서 숫자를 그대로 적으면 못 읽는다.
 * `15024936` 은 1502조다.
 */
function eok(v: unknown): string {
  const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
  if (!Number.isFinite(n) || n === 0) return "-";
  if (Math.abs(n) >= 10000) return `${(n / 10000).toLocaleString("ko-KR", { maximumFractionDigits: 0 })}조`;
  return `${Math.round(n).toLocaleString("ko-KR")}억`;
}

/**
 * PER·PBR — **없으면 없다고 적는다.**
 * 적자면 PER 이 음수거나 빈 값으로 온다. 거기에 0 을 적으면 「값이 싸다」로 읽힌다.
 */
function ratio(v: unknown): string {
  const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return "-";
  return n.toFixed(2);
}

/** 시가/고가/저가를 전일종가 대비 등락률로. 가격만 보면 몇 % 움직였는지 감이 안 온다 */
function vsBase(value: unknown, base: number): { cls: string; rate: string } {
  const n = Math.abs(Number(value));
  if (!Number.isFinite(n) || !Number.isFinite(base) || base === 0 || n === 0) {
    return { cls: "", rate: "" };
  }
  const rate = ((n - base) / base) * 100;
  return {
    cls: rate > 0 ? "positive" : rate < 0 ? "negative" : "",
    rate: `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`,
  };
}

/**
 * **표식 칩 줄** (2026-09-08) — 벤티지: "모바일에서는 마우스를 못 올리니 종목 상세 머리에 마크랑 간단한 설명."
 * 🌟⚡🌈 · 신호등 색·점수 · 🔥⏳ 경보 · ★ 관심 · ⤴ 이탈. 칩을 누르면 한 줄 근거가 펼쳐진다. 넓은 화면은 툴팁으로도.
 * 표식이 하나도 없으면 줄을 안 그린다 — 빈 줄은 정보가 아니다.
 */
function MarkChips({ code }: { code: string }) {
  const [marks, setMarks] = useState<MarkWhy[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setMarks(null);
    setOpen(null);
    api
      .markWhy(code)
      .then((r) => alive && setMarks(r.marks))
      .catch(() => alive && setMarks([]));
    return () => {
      alive = false;
    };
  }, [code]);
  if (!marks || marks.length === 0) return null;
  const cur = marks.find((m) => m.key === open);
  /*
   * 벤티지 (2026-09-08): "마크가 가격 앞에 있으면 안 되지. 기존 UI는 그대로 두고 얘네가 붙어야지."
   * → 「종가 · 장 마감」 줄 **오른쪽에 같은 줄**로. 근거는 아래로 펼쳐 가격을 밀지 않고 **겹쳐 뜨는 말풍선**.
   */
  return (
    <span className="ph-marks">
      <span className="ph-marks-row">
        {marks.map((m) => (
          <button
            key={m.key}
            className={`ph-mark k-${m.key}${m.level ? ` lv-${m.level}` : ""}${open === m.key ? " on" : ""}`}
            title={m.why}
            onClick={() => setOpen(open === m.key ? null : m.key)}
          >
            <i>{m.icon}</i> {m.label}
          </button>
        ))}
      </span>
      {cur && (
        <span className="ph-mark-why" role="tooltip" onClick={() => setOpen(null)}>
          <b>{cur.icon} {cur.label}</b> {cur.why}
        </span>
      )}
    </span>
  );
}

export function PriceHeader({
  info,
  code,
  onLastSession,
}: {
  info: RawRecord | null;
  code?: string;
  /** 마지막 거래일 값을 위(종목 상세 머리)로도 올린다 — 새벽에 머리가 어제 값을 쓰려고 (2026-09-15) */
  onLastSession?: (l: LastSession | null) => void;
}) {
  /*
   * 거래가 있었던 마지막 날의 값. 아래 「기간 상승률」이 받는 일봉에서 올려 준다.
   * ka10001 이 개장 전에 0 을 주는 자리를 이걸로 메운다 — 새벽에 "거래량 0" 이 뜨던 문제.
   */
  const [last, setLast] = useState<LastSession | null>(null);
  /** ka10001 값이 0 이면 일봉 값으로 대신한다 */
  const fill = (v: unknown, alt: number | null | undefined) => {
    const n = Math.abs(Number(v));
    return Number.isFinite(n) && n > 0 ? n : (alt ?? 0);
  };

  const [nxt, setNxt] = useState<ExchangeQuote | null>(null);
  /*
   * KRX 단독 시세 (2026-08-26) — /info 가 통합(_AL)이 된 뒤로 info 의 시/고/저는
   * **통합 범위**다. 「KRX」 라벨 줄에 그걸 쓰면 NXT 와 늘 같아 보인다(통합 고가 =
   * 둘 중 큰 값). KRX 줄은 거래소별 조회의 진짜 KRX 값으로 그린다.
   */
  const [krx, setKrx] = useState<ExchangeQuote | null>(null);
  /*
   * 체결강도. **가벼운 조회 하나**(`ka10003`)만 쓴다 — 호가 조회는 TR 을 셋 부르는데
   * 요약줄은 늘 떠 있으므로 그걸 쓰면 초당 제한에 금방 닿는다.
   */
  const [strength, setStrength] = useState<number | null>(null);

  /*
   * **종목이 바뀌면 앞 종목 값을 비운다** (2026-09-18 전수검증 D2).
   *
   * 종목발굴에서 화살표로 넘기면 이 컴포넌트는 그대로 두고 `code` 만 갈린다. 그때 NXT/KRX 시·고·저,
   * 거래대금, 상장주식수(회전율 분모), 체결강도, 그리고 새벽 `rolled` 경로가 쓰는 어제 일봉(`last`)이
   * 새 응답이 올 때까지 **앞 종목 것**으로 남아 있었다 — 새 종목 현재가 옆에 앞 종목 회전율이 찍힌다.
   * 모르는 동안은 「-」가 정직하다. 부모(StockDetail·개별종목분석)의 lastSession 도 같이 비운다.
   */
  const onLastSessionRef = useRef(onLastSession);
  onLastSessionRef.current = onLastSession;
  useEffect(() => {
    setLast(null);
    onLastSessionRef.current?.(null);
    setNxt(null);
    setKrx(null);
    setStrength(null);
  }, [code]);

  /*
   * **숨은 탭에서는 안 묻는다** (2026-09-22 — 벤티지: "탭 많이 열려있음 이렇게 될수있는거면
   * 활성화된 탭에서만 하면 되잖아"). 이 요약줄은 **종목 상세를 연 탭마다 하나씩** 있고 10초짜리
   * 폴러를 둘 돌린다 — 종목 탭을 다섯 개 열어 두면 열 벌이 계속 나갔다. 탭은 언마운트가 아니라
   * `display:none` 이라(App.tsx:577) 숨어도 그대로 살아 있다.
   *
   * 돌아오면 effect 가 다시 걸려 곧바로 한 번 읽는다 — 묵은 값을 보여 주지 않는다.
   */
  const tabActive = useTabActive();
  /*
   * **장 밖에선 60초, 브라우저 탭이 안 보이면 건너뛴다** (2026-09-23 — 벤티지: "종목 상세 들어갈때도 로딩이
   * 심하고"). health.json 실측: 오늘 08:20 전에 `ka10007` 이 11,051콜 — 아래 거래소별 조회가 **한 번에
   * 3콜**이고 10초마다라, 밤새 종목 상세를 열어 둔 기기 하나가 시간당 1,080콜을 썼다. 값이 안 바뀌는
   * 시간에 키움 대기열만 채운 셈이다. `live`(NXT 프리·애프터 포함)면 10초, 아니면 60초.
   */
  const marketOpen = useMarketOpen();
  const pollMs = marketOpen ? 10_000 : 60_000;
  useEffect(() => {
    if (!code || !tabActive) return;
    let cancelled = false;
    const load = () =>
      fetch(`/api/market/ticks/${encodeURIComponent(code)}`)
        .then((r) => r.json() as Promise<{ strength?: number | null }>)
        .then((j) => {
          if (!cancelled) setStrength(j.strength ?? null);
        })
        .catch(() => undefined);
    void load();
    // 장중에는 계속 바뀐다. 요약줄이라 자주 볼 값이다
    const t = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load();
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [code, tabActive, pollMs]);

  /** KRX 몫 거래대금 — 조회에서 직접 받는다(일봉은 개장 전에 어제 값을 준다) */
  const [krxValue, setKrxValue] = useState<number | null>(null);
  /** 통합(KRX+NXT) 거래대금 — 메인 표기는 이것 (2026-08-26) */
  const [allValue, setAllValue] = useState<number | null>(null);
  /** 상장주식수(주) — 회전율의 분모. `ka10007` 이 천주로 준다 */
  const [shares, setShares] = useState<number | null>(null);
  /* 위 D2 와 같은 이유 — 거래대금·상장주식수도 앞 종목 값을 비운다 (2026-09-18 전수검증 D2) */
  useEffect(() => {
    setKrxValue(null);
    setAllValue(null);
    setShares(null);
  }, [code]);

  useEffect(() => {
    /* 숨은 탭에서는 안 묻는다 — 위 체결강도 폴러와 같은 이유 (2026-09-22) */
    if (!code || !tabActive) return;
    let cancelled = false;
    /*
     * ⚠️ **한 번만 받고 끝냈었다.** 그래서 08~09시 NXT 프리마켓에 값이 움직이는데도
     * 화면의 NXT 등락률은 처음 받은 값에 멈춰 있었다 — 「거래 중」이라 적어 놓고
     * 안 바뀌니 고장으로 보인다. 체결강도가 이미 10초마다 도는 것과 같은 주기로 맞춘다.
     *
     * 조회 셋(KRX·NXT·통합)이 나가지만 요약줄은 종목 하나에만 떠 있고,
     * 이 줄의 값이 안 맞으면 그 아래 화면 전체를 못 믿는다.
     */
    const load = () =>
      api
        .exchangeQuotes(code)
        .then((r) => {
          if (cancelled) return;
          setNxt(r.exchanges.find((x) => x.key === "nxt") ?? null);
          const k = r.exchanges.find((x) => x.key === "krx") ?? null;
          setKrx(k);
          setKrxValue(k?.tradeValue ?? null);
          setAllValue(r.exchanges.find((x) => x.key === "all")?.tradeValue ?? null);
          // 천주로 온다 — 주 단위로 바꿔 둔다
          setShares(k?.shares ? k.shares * 1000 : null);
        })
        .catch(() => undefined);
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load();
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [code, tabActive, pollMs]);

  if (!info) return null;

  /*
   * 지금이 어느 국면인가.
   *
   * KRX 는 15:30 에 끝나지만 NXT 는 20:00 까지 돈다. 그 사이에 KRX 값을 "종가"라고
   * 부르는 건 맞지만, **큰 숫자까지 종가라고 하면 안 된다** — 그 시간대에 실제로
   * 움직이는 값은 NXT 쪽이기 때문이다.
   * 그래서 큰 숫자는 언제나 "지금 값"으로 두고, 어디가 만든 값인지를 옆에 적는다.
   * (정규장 09:00~15:30 · NXT 프리 08:00~ · 애프터 ~20:00 — 당일 흐름 차트와 같은 기준)
   *
   * ⚠️ 시간표를 여기서 세지 않는다 (2026-09-12) — [marketSession](../marketSession.ts) 의
   * `krPhase()` 가 **날짜로 갈라서** 준다. 이 컴포넌트는 서버 상태(`/api/overview/status`)를
   * 안 받으므로 웹 쪽 한 벌을 쓴다. 9/14 부터 **15:30~16:00 이 `gap`** 으로 새로 생긴다 —
   * 정규장은 끝났고 애프터마켓은 아직인 30분이라, 그때 「거래 중」이라고 적으면 거짓말이다.
   * 9/13 까지는 `gap` 이 아예 안 나오므로 화면이 예전 그대로다.
   */
  const phase = krPhase();
  const closed = phase === "closed";
  /** 어제 값으로 메워도 되는가 — 마감 국면에만. 새 거래일엔 빈 칸이 정직하다 */
  const fillOk = closed;
  /** 9/14~ 애프터엔 KRX 도 있다. 그 전엔 NXT 혼자라 글자가 달라야 한다 */
  const krxInAfter = afterMarketEra();
  const PHASE_LABEL: Record<KrPhase, string> = {
    pre: "NXT 프리마켓",
    regular: "정규장",
    /* KRX 만 쉰다 — NXT 는 15:30 단일가·15:40 연속 (2026-09-16 키움 시간표) */
    gap: "KRX 휴장 · NXT 애프터 (KRX 16:00)",
    after: krxInAfter ? "애프터마켓 (KRX·NXT)" : "NXT 애프터마켓",
    closed: "장 마감",
  };
  /*
   * **KRX 가 지금 도는가** (2026-09-14 고침).
   *
   * 옛 시간표에선 15:30 뒤 KRX 는 끝이었다(시간외단일가 10분 묶음뿐). 그래서 16:00~20:00 도 「KRX 종가」라고
   * 적었는데, 9/14 부터 그 시간 KRX 는 **애프터마켓으로 연속 거래 중**이다 — 애프터 체결가 옆에 「15:30 마감」이
   * 붙어 정규장 종가처럼 읽혔다(벤티지: "계속 애프터장 시세가 최신 시세로만 보이니까 정규장에서 어땠는지를 모르네").
   * 애프터에 안 들어가는 종목(ETF·ETN 등 — 서버가 `_afterTradable` 로 준다)만 진짜 15:30 에 멈춘다.
   */
  const afterTradable = info?._afterTradable !== false;
  const krxLive = phase === "regular" || (phase === "after" && krxInAfter && afterTradable);
  const krxDone = !krxLive && (phase === "after" || phase === "gap" || phase === "closed");
  const krxWhen =
    phase === "gap"
      ? "15:30 마감"
      : phase === "after"
        ? krxLive
          ? "애프터 거래 중"
          : krxInAfter
            ? "15:30 마감 · 애프터 제외"
            : "15:30 마감"
        : phase === "closed"
          ? krxInAfter && afterTradable
            ? "20:00 애프터 마감"
            : "15:30 마감"
          : "거래 중";
  /*
   * 정규장 종가 — 서버가 15:40 에 KRX 로 찍은 값(`_regular`). 장외 시간에 KRX 값이 애프터 체결가로 바뀌면
   * 정규장 결과가 사라지므로 **따로 한 줄** 둔다. 정규장 중이거나 아직 못 찍었으면 서버가 안 준다.
   */
  const regular = (info?._regular ?? null) as { date: string; close: number; prevClose: number | null } | null;
  const regularRate = (() => {
    if (!regular || !(regular.close > 0)) return null;
    const todayKst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const base = Math.abs(Number(info?.base_pric)) || 0;
    /* 그날 일봉의 전일종가(= 종가 − 전일대비) — 키움이 그날 기준가로 적어 준 값이다 */
    const lastSameDay = last && last.date === regular.date.replace(/-/g, "") ? last.base : null;
    /*
     * **나누는 값은 거래소 기준가부터** (2026-11-20 — 벤티지: "얘네는 또 왜 안 맞어").
     *
     * 삼성전자 그날 화면: 전일종가 **196,900**, 큰 숫자 -7.31%, 저·시·고도 전부 196,900 으로 나뉘어 있는데
     * **정규장 종가만 -6.10%** 였다. -6.10% 가 나오려면 나눈 값이 195,000 이어야 한다 — 야후·키움 기준가
     * 둘 다 11/19 정규장 종가를 196,900 으로 준다(= -7.01%). **한 화면이 자를 두 개 쓰고 있었다.**
     *
     * 앞 장 파일(`prevClose`)을 맨 앞에 뒀던 게 원인이다. 그 파일은 우리가 15:40 에 찍는 것이라
     *   · 하루라도 안 찍히면 `latestRegularCloses` 가 **「그 날짜 이하 가장 최근」**으로 조용히 떨어진다
     *     (실측: 로컬 서버는 11/19 파일이 없어 11/17 로 떨어져 같은 자리가 -3.78% 로 나왔다)
     *   · 찍혀 있어도 그 시각 조회값이 종가와 다르면 그대로 굳는다
     * 둘 다 **아무 표시 없이** 틀린다.
     *
     * 그래서 순서를 뒤집는다 — 오늘 정규장이면 **거래소 기준가**(`base_pric`), 아니면 **그날 일봉의
     * 전일종가**, 우리 파일은 맨 뒤. 앞의 둘은 거래소가 정한 값이고, 화면의 다른 숫자가 전부 그걸로
     * 나뉘고 있다. 권리락·배당락 날에도 거래소 등락률과 저절로 같아진다.
     */
    const prev =
      regular.date === todayKst && base > 0
        ? base
        : lastSameDay && lastSameDay > 0
          ? lastSameDay
          : regular.prevClose && regular.prevClose > 0
            ? regular.prevClose
            : null;
    return prev ? ((regular.close - prev) / prev) * 100 : null;
  })();
  /**
   * NXT 줄 옆에 적는 한마디.
   *
   * 공백 구간에는 NXT 도 쉰다(9/14~ 15:30~16:00) — 마지막 값이 그대로 떠 있는데
   * 「거래 중」이라고 적혀 있으면 멈춘 화면을 고장으로 본다.
   */
  const nxtWhen = phase === "closed" ? "20:00 마감" : phase === "gap" ? "애프터 단일가·거래 중" : "거래 중";

  const sig = String(info.pre_sig ?? "");
  const sign = sigClass(sig);
  /*
   * 등락률의 기준값.
   *
   * 개장 전에는 시가·고가·저가를 **마지막 거래일** 것으로 메우는데, 그때 기준값까지
   * 오늘 전일종가로 두면 엉뚱한 퍼센트가 나온다 — NAVER 08/18 시가 225,500 이
   * -1.10% 대신 +3.92% 로 찍혔다. 메운 값에는 **그날의** 전일종가를 쓴다.
   */
  const filled = fillOk && Math.abs(Number(info.open_pric)) === 0 && last?.base != null;
  const base = filled ? last!.base! : Math.abs(Number(info.base_pric));
  /*
   * **새벽에 키움이 날짜를 넘긴 상태** (2026-09-15 06:17 실측 — 벤티지: "전날 종가 흐름 다음날 7시 50분까지
   * 들고 있는 거 아니었어? … 종목상세 들어가니 값이 모두 비어 있네").
   *
   * 그 시각 ka10001 은 이미 새 날이다 — 현재가 = 전일종가(=어제 **정규장** 종가), 등락률 0, 시·고·저·거래량 0.
   * 거래소별 조회도 0 을 준다. 예전 메우기(`fill`)는 시·고·저만 메웠고, 그마저 거래소별 KRX 값이 0 으로 와서
   * `krx?.open ?? …` 가 0 을 그대로 썼다(0 은 null 이 아니라 `??` 를 안 넘는다) — 그래서 칸이 전부 「-」였다.
   * 07:50 전(마감 국면)이고 오늘 거래가 아직 0 이면 **어제 일봉 한 줄**로 화면 전체를 그린다 — 큰 숫자(어제
   * 마지막 값)·등락률(그날 전일종가 대비)·시·고·저·거래대금·전일종가까지.
   */
  const rolled =
    fillOk && Math.abs(Number(info.open_pric)) === 0 && !(Math.abs(Number(info.trde_qty)) > 0) && (last?.close ?? 0) > 0;
  const fluRt =
    rolled && last?.base
      ? ((last.close! - last.base) / last.base) * 100
      : Number(String(info.flu_rt ?? "").replace(/\+/g, ""));

  /*
   * 큰 숫자는 **언제나 정규장(KRX) 값**이다.
   *
   * 예전엔 정규장 안팎을 가리지 않고 KRX 와 NXT 를 나란히 늘어놓아서 어느 쪽을 보고
   * 있는지 헷갈렸다. 이제 국면으로 가른다 —
   *
   *   · 정규장 중        큰 숫자 = 지금 KRX 값. NXT 는 **값이 다를 때만** 작게
   *   · 개장 전(NXT 프리) 큰 숫자 = **전날 정규장 종가**. KRX 는 아직 거래가 없다
   *   · 마감 후(NXT 애프터) 큰 숫자 = **오늘 정규장 종가**
   *
   * 정규장 밖에서는 그 밑에 NXT 를 **작게** 붙인다. 그 시간에 실제로 움직이는 건 NXT 이지만
   * 기준이 되는 값은 정규장 종가이므로, 크기로 둘의 무게를 갈라 놓는다.
   */
  /*
   * 2026-08-26 — /info 가 통합(_AL)이 됐다. cur_prc 는 이제 NXT 체결까지 포함한
   * 값이라, NXT 만 도는 시간(프리 08:00~08:50 · 애프터 15:30~20:00)에도 살아 있다.
   * 「krx 만 나온다」는 지적의 답: 그 시간엔 큰 숫자를 그 값으로 두고
   * **「NXT 시세」라고 적는다** — 어느 시장 값인지 이름으로 밝히면 헷갈릴 게 없다.
   */
  const preOpen = phase === "pre";
  const hasCur = Math.abs(Number(info.cur_prc)) > 0;
  const mainPrice = rolled ? last!.close : preOpen && !hasCur ? info.base_pric : info.cur_prc;
  const mainLabel =
    phase === "pre"
      ? hasCur
        ? "NXT 시세"
        : "전날 종가"
      : phase === "after"
        ? /* 9/14~ 이 시간엔 KRX 도 체결이 난다 — 통합(_AL) 값을 「NXT 시세」라고만 하면 틀린다 */
          krxInAfter
          ? "애프터 시세"
          : "NXT 시세"
        : krxDone
          ? "종가"
          : "현재가";
  /**
   * NXT 를 언제 보여줄까.
   *
   * ⚠️ 예전엔 **정규장 중엔 숨겼다**(「헷갈리기만 한다」). 그런데 NXT 는 정규장에도
   * **병행 거래**된다 — 2026-08-24 실측으로 삼성전자 하루 거래대금 137,023억 중
   * **52,462억(38%)이 NXT** 였고 종가도 KRX 257,000 · NXT 256,000 으로 달랐다.
   * 그만한 거래를 화면에서 지워 두면 「NXT 가격이 왜 안 보이냐」가 나온다.
   *
   * ## ⚠️ 「값이 같으면 숨긴다」를 그만뒀다 (2026-08-25)
   *
   * 정규장 중엔 값이 같을 때 줄을 지웠다. 그런데 이 값은 **10초마다 다시 받는다** —
   * KRX 와 NXT 가 붙었다 떨어졌다 하면서 **줄이 생겼다 없어졌다** 하고, 그때마다
   * 그 아래 화면 전체가 위아래로 밀렸다. 호가를 보고 있는데 창이 움직인다.
   *
   * **자리는 늘 잡아 둔다.** 값이 같으면 가격 대신 「= KRX」라고 적는다 — 같은 숫자를
   * 두 번 쓰는 것도 피하면서 높이는 안 변한다. 화면이 안 흔들리는 게 우선이다.
   */
  const nxtDiffers =
    nxt?.price != null && Math.abs(nxt.price - Math.abs(Number(info.cur_prc))) > 1e-9;
  const showNxtLine = nxt?.price != null && nxt.price > 0 && Number.isFinite(nxt.changeRate);
  /** 값이 KRX 와 같은가 — 같으면 숫자 대신 그렇게 적는다(줄은 그대로 둔다) */
  const nxtSame = showNxtLine && phase === "regular" && !nxtDiffers;

  /*
   * 회전율 — 통합 거래량으로 낸다.
   * ⚠️ NXT 를 **더하지 않는다** (2026-08-26): /info 가 통합(_AL)이 되면서
   * trde_qty 에 NXT 가 이미 들어 있다. 예전처럼 nxt.volume 을 더하면 NXT 가
   * 두 번 세어져 거래량·회전율이 부풀었다 — 「거래량이 안 맞는다」의 원인.
   */
  const totalVol = fillOk ? fill(info.trde_qty, last?.volume) : Math.abs(Number(info.trde_qty)) || 0;
  const turnover = shares && shares > 0 && totalVol > 0 ? (totalVol / shares) * 100 : null;
  const nxtCls = !nxt ? "" : nxt.changeRate > 0 ? "positive" : nxt.changeRate < 0 ? "negative" : "";

  return (
    <div className="price-header">
      <div className="ph-main">
        <div className="ph-main-label">
          {mainLabel} · {PHASE_LABEL[phase]}
          {/* VI 발동 중 — 값이 멈춰 있으면 헷갈린다(2026-08-26). 해제되면 배지도 사라진다 */}
          {(() => {
            const vi = info._vi as
              | { active: boolean; firedAt: string; clearedAt: string | null; dirText?: string }
              | null
              | undefined;
            if (!vi?.active) return null;
            const t = String(vi.firedAt ?? "");
            const hm = t.length >= 4 ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : "";
            /* ▲상방/▼하방 + 몇 % (2026-08-28) — 방향 없는 VI 배지는 판단이 안 된다 */
            const dir = vi.dirText ?? "";
            return (
              <em className="ph-vi" title={`변동성완화장치(VI) 발동${hm ? ` — ${hm}` : ""} · 단일가 매매 중이라 체결이 멈춰 보입니다`}>
                ⚡ VI 발동 중{hm ? ` ${hm}` : ""}{dir ? ` ${dir}` : ""}
              </em>
            );
          })()}
          {code && <MarkChips code={code} />}
        </div>
        <div className={`ph-price ${rolled ? (fluRt > 0 ? "positive" : fluRt < 0 ? "negative" : "") : preOpen && !hasCur ? "" : sign}`}>
          {fmtAbsNum(mainPrice)}
          {/*
           * **큰 숫자 옆에 당일 봉** (2026-09-22 — 벤티지: "종목 상세 앞에 그 종목 가격 있지, 거기에도
           * 당일 봉 그려줄래? 한눈에 볼수 있게").
           *
           * 조회가 안 는다 — 이 시트가 이미 시·고·저·전일종가를 다 들고 있다(아래 `ph-grid` 가 그 값을
           * 표로 그린다). 같은 값을 그림 하나로 겹쳐 주는 것뿐이다. 「+1.77% 인데 고가에서 밀린 건가,
           * 저가에서 올라온 건가」가 숫자 세 줄을 읽지 않아도 보인다.
           */}
          {(() => {
            const n = (v: unknown): number => Math.abs(Number(String(v ?? "").replace(/[+,\s]/g, ""))) || 0;
            /*
             * ⚠️ **하루 전체(통합) 로 그린다** (2026-09-22 고침 — 벤티지: "nxt부터 가니깐 이 봉은
             * 맞긴하지. 근데 등락률이 다르잖아").
             *
             * 처음엔 `krx?.open` 을 먼저 써서 **KRX 시고저만**으로 그렸다. 그런데 하루는 08:00 NXT
             * 프리부터 시작한다 — SK스퀘어는 NXT 시가 1,146,000 으로 출발해 KRX 가 1,189,000 으로
             * 갭 상승 개장했다. KRX 만 보면 「시가에서 밀린 음봉」인데, **하루로 보면 오른 양봉**이다.
             * 옆에 붙은 등락률(+2.93%)은 통합 기준이므로, 봉이 KRX 기준이면 **둘이 다른 것을 말한다.**
             *
             * 그래서 **`info`(=`_AL`) 의 시·고·저만** 쓴다. 위 126행 주석대로 그 값은 이미 통합 범위다
             * (통합 시가 = NXT 08:00 첫 틱, 통합 고가 = 둘 중 큰 값 — `cisVerify.ts` 에 실측이 있다).
             * KRX 단독 조회(`krx`)는 아래 「거래소별」 줄 전용이니 여기서 쓰면 안 된다.
             *
             * 시세분석 표의 봉도 같은 자리에서 온다(`rankSpec.ts` 의 `ka10095` `_AL`) — 그래서 이제
             * **표와 상세의 봉 모양이 같다.** 둘이 달라 보였던 것이 이 KRX/통합 차이였다.
             */
            const o = rolled ? n(last?.open) : n(fillOk ? fill(info.open_pric, last?.open) : info.open_pric);
            const h = rolled ? n(last?.high) : n(fillOk ? fill(info.high_pric, last?.high) : info.high_pric);
            const l = rolled ? n(last?.low) : n(fillOk ? fill(info.low_pric, last?.low) : info.low_pric);
            /* 현재가도 통합(`mainPrice`) — 옆의 등락률이 나누는 값과 같아야 봉과 숫자가 한 얘기를 한다 */
            const c = n(mainPrice);
            /* 전일 종가 — 기준가가 있으면 그것(권리락 날은 어제 종가와 다르다) */
            const pc = n(info.base_pric) || (rolled ? n(last?.base) : 0);
            if (!(o > 0 && h > 0 && l > 0 && c > 0)) return null;
            return <MiniCandle d={{ o, h, l, c, pc }} size="lg" />;
          })()}
        </div>
        {/* 통합 값이 있으면 프리장에도 등락을 적는다(NXT 체결 기준). 없을 때만 생략 */}
        {!(preOpen && !hasCur) && (
          <div className={`ph-change ${rolled ? (fluRt > 0 ? "positive" : fluRt < 0 ? "negative" : "") : sign}`}>
            {/* 넘어간 새벽엔 키움 전일대비가 0 이다 — 어제 마지막 값 − 그날의 전일종가로 (위 `rolled`) */}
            {(() => {
              const diff = rolled && last?.base ? last.close! - last.base : Number(info.pred_pre);
              return (
                <>
                  {diff > 0 ? "▲" : diff < 0 ? "▼" : ""}
                  {fmtAbsNum(diff)}
                </>
              );
            })()}
            <span className="ph-rate">
              {Number.isFinite(fluRt) && fluRt > 0 ? "+" : ""}
              {Number.isFinite(fluRt) ? fluRt.toFixed(2) : "-"}%
            </span>
            {/*
             * **장외엔 무엇 대비인지 적는다** (2026-11-20 — 벤티지가 같은 화면의 -0.33% 와 -7.31% 를
             * 동그라미 치고 "얘네는 또 왜 안 맞어").
             *
             * 둘 다 같은 182,500 인데 **나누는 값이 다르다** — 여기는 전일종가(196,900), 아래 「애프터」
             * 칸은 정규장 종가(183,100). 아래 칸은 `정규장 대비` 라고 적혀 있는데 **큰 숫자만 아무 말이
             * 없어서**, 한쪽이 틀린 것처럼 보였다. 정규장 중엔 견줄 상대가 없으니 안 적는다.
             */}
            {regular && regular.close > 0 && <small className="ph-basis">전일 대비</small>}
          </div>
        )}
        {/*
         * **정규장이 끝난 그날은 NXT 값 대신 「정규장 대비」** (2026-12-17 — 벤티지: "여기 위에 NXT 값은 안 보여줘도
         * 되는거 아냐? 정규장 대비 변화율 보여주면 더 좋을거 같은데"). 큰 숫자가 이미 통합(=장외는 NXT) 값이라 NXT 칩은
         * 같은 숫자를 한 번 더 적고 있었다. 장외에 궁금한 건 「정규장 끝나고 얼마나 더 움직였나」다.
         * 아래 「애프터」 칸의 정규장 대비와 같은 셈(현재가 ÷ 오늘 정규장 종가).
         */}
        {/*
          ⚠️ 「그날만」이 너무 좁았다 (2026-12-21 — 벤티지: "NXT 전일대비 나오는거 내가 정규장 대비로 바꾸라고 한거 왜 안나오냐").
          자정이 넘거나 주말이면 정규장 날짜가 오늘이 아니라 NXT 칩으로 되돌아갔다. 장이 닫힌 국면(gap·after·closed)이면
          마지막 정규장이 곧 지금 값의 기준이다. 프리·정규장 중엔 정규장 대비 = 전일 대비라 예전처럼 NXT 칩.
        */}
        {!rolled && regular && regular.close > 0 && (regular.date === new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10) || (phase !== "pre" && phase !== "regular")) && Math.abs(Number(mainPrice)) > 0 ? (() => {
          const r = ((Math.abs(Number(mainPrice)) - regular.close) / regular.close) * 100;
          return (
            <div className={`ph-nxt ${r > 0 ? "positive" : r < 0 ? "negative" : ""}`} title={`정규장 종가 ${fmtNum(regular.close)} 대비 — 장 마감 뒤(애프터) 움직임`}>
              <span className="ph-nxt-rate">
                {r > 0 ? "+" : ""}
                {r.toFixed(2)}%
              </span>
              <span className="ph-when">정규장 대비 · {nxtWhen}</span>
            </div>
          );
        })() : !rolled && showNxtLine && nxt && (
          /* 「= KRX」 접기 폐지(2026-08-26) — 견주라고 있는 줄이니 늘 숫자로. 넘어간 새벽엔 새 날의 0 이라 감춘다 */
          <div className={`ph-nxt ${nxtCls}`}>
            <em className="ph-ex nxt">NXT</em>
            <b>{fmtNum(nxt.price)}</b>
            <span className="ph-nxt-rate">
              {nxt.changeRate > 0 ? "+" : ""}
              {nxt.changeRate.toFixed(2)}%
            </span>
            <span className="ph-when">{nxtWhen}</span>
          </div>
        )}
      </div>
      <div className="ph-grid">
        {/*
          **시·고·저를 한 칸 미니표로** (2026-10-14 — 벤티지: "이 부분 좀 더 컴팩트하면서
          한눈에 확 들어오게 바꿀 수 있나? 한눈에 확 들어오는 구조").

          여태 셋이 **따로 테두리 진 칸**이었고 각각 KRX·NXT 두 줄이라 여섯 줄이었다.
          라벨도 셋, 테두리도 셋, 거래소 배지는 여섯 번 찍혔다 — 정작 보고 싶은 것은
          숫자 여섯 개뿐인데 그걸 감싼 것이 더 컸다.

          한 칸 안에 **3열 × 2행** 미니표로 묶는다. 라벨(시·고·저)은 머리에 한 번,
          거래소는 행 머리에 한 번. 숫자는 **하나도 안 없앴다** — 8월에 정한 「값이 같아도
          양쪽 다 숫자로 적는다(견주는 게 목적이면 숨기면 안 된다)」는 그대로다.
          줄어든 것은 테두리·라벨·배지, 즉 **숫자가 아닌 것들**이다.

          ⚠️ NXT 행은 값이 없어도 **자리를 비워 둔다.** 「없으면 행을 뺀다」로 했다가
          10초마다 값이 붙었다 떨어졌다 할 때 표 높이가 덜컹거린 적이 있다(위 옛 주석).
        */}
        {(() => {
          const items = [
            /*
             * KRX 줄은 **거래소별 조회의 진짜 KRX 값** (2026-08-26) — info 는 통합(_AL)
             * 이라 여기 쓰면 NXT 와 늘 같아 보였다. krx 조회가 아직이면 info(통합)로
             * 임시. 마감 국면에만 마지막 거래일 값으로 메운다 — 07:50 부터는 오늘 값만.
             * 넘어간 새벽엔 거래소별 조회가 0 을 준다 — 그 0 대신 어제 일봉으로(`rolled`).
             */
            /*
             * **저 → 시 → 고** 로 세운다 (2026-10-21 — 벤티지: "가격 순서를 저 시 고
             * 이렇게 하자. 이래야 한눈에 들어올듯 흘러가면서").
             *
             * 「시·고·저」는 OHLC 라는 **관례**의 순서지 눈이 읽는 순서가 아니다. 그
             * 차례로 적으면 숫자가 1,260,000 → 1,329,000 → 1,258,000 으로 **올라갔다
             * 내려온다** — 한 줄을 훑으면서 매번 크기를 다시 견줘야 한다.
             *
             * 저→시→고 면 왼쪽에서 오른쪽으로 **값이 커지기만** 한다. 그래서 세 숫자가
             * 곧 그날의 **띠**로 읽히고, 시가가 그 띠의 어디쯤에 있는지가 한눈에 보인다.
             */
            { label: "저", value: rolled ? last!.low : krx?.low || (fillOk ? fill(info.low_pric, last?.low) : info.low_pric), nxtValue: rolled ? null : nxt?.low ?? null },
            { label: "시", value: rolled ? last!.open : krx?.open || (fillOk ? fill(info.open_pric, last?.open) : info.open_pric), nxtValue: rolled ? null : nxt?.open ?? null },
            { label: "고", value: rolled ? last!.high : krx?.high || (fillOk ? fill(info.high_pric, last?.high) : info.high_pric), nxtValue: rolled ? null : nxt?.high ?? null },
          ];
          const anyNxt = items.some((it) => it.nxtValue !== null && it.nxtValue > 0);
          /* 일곱 자리(100만 원~)면 저·시·고가 옆 칸을 넘는다 — 그때만 숫자를 한 단 줄인다 (2026-12-21 벤티지, 삼성전기 1,004,000) */
          const wide7 = items.some((it) => Math.abs(Number(it.value)) >= 1_000_000 || (it.nxtValue ?? 0) >= 1_000_000);
          return (
            <div className="ph-cell ph-ohl" style={{ gridColumn: "span 2" }}>
              <div className={`ph-ohl-grid${wide7 ? " ph-wide7" : ""}`}>
                <span />
                {items.map((it) => (
                  <span className="ph-ohl-h" key={`h-${it.label}`}>
                    {it.label}
                  </span>
                ))}

                <em className="ph-ex">KRX</em>
                {items.map((it) => {
                  const v = vsBase(it.value, base);
                  return (
                    <span className="ph-ohl-c" key={`k-${it.label}`}>
                      {Math.abs(Number(it.value)) === 0 ? (
                        <b className="ph-value pt-n" title="오늘 아직 체결이 없습니다">
                          -
                        </b>
                      ) : (
                        <>
                          <b className={`ph-value ${v.cls}`}>{fmtAbsNum(it.value)}</b>
                          {v.rate && <em className={`ph-pct ${v.cls}`}>{v.rate}</em>}
                        </>
                      )}
                    </span>
                  );
                })}

                <em className={`ph-ex nxt${anyNxt ? "" : " pt-n"}`}>NXT</em>
                {items.map((it) => {
                  const nv = vsBase(it.nxtValue, base);
                  const has = it.nxtValue !== null && it.nxtValue > 0;
                  return (
                    <span className="ph-ohl-c" key={`n-${it.label}`}>
                      {has ? (
                        <>
                          <b className={`ph-value ${nv.cls}`}>{fmtNum(it.nxtValue)}</b>
                          {nv.rate && <em className={`ph-pct ${nv.cls}`}>{nv.rate}</em>}
                        </>
                      ) : (
                        <b className="ph-value pt-n">-</b>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })()}
        {/*
          거래소별 지금 값. KRX 는 15:30 이후면 그게 종가이고, NXT 는 20:00 까지 움직인다.
          같은 칸에 나란히 둬야 "어느 쪽 숫자를 보고 있는지"가 헷갈리지 않는다.
        */}
        {/*
          **장외 시간엔 두 칸으로 나눈다** (2026-09-14 — 벤티지: "차라리 종가랑 애프터장 분리해서 칸을 나누는 게 어때?
          너무 복잡하다"). 처음엔 한 칸에 정규장·KRX·NXT 세 줄을 쌓았는데, 폰 폭에서 줄마다 값과 % 가 꺾여
          읽을 수가 없었다. 한 칸에 **숫자 하나**만 크게 둔다.
            ① 정규장 종가 — 전일 대비        ② 지금(애프터·프리) — 정규장 종가 대비
          ②의 % 는 머리 칸과 같은 기준이다. 둘을 더하면 하루 전체다. 16시 뒤 KRX·NXT 는 0.25% 안쪽이라
          큰 숫자는 본 시장 하나만 두고, 다른 거래소는 작게 한 줄.
        */}
        {regular && regular.close > 0 ? (() => {
          const tone = (v: number | null) => (v === null ? "" : v > 0 ? "positive" : v < 0 ? "negative" : "");
          const pctTxt = (v: number | null) => (v === null ? "" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
          const todayKst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
          const md = `${Number(regular.date.slice(5, 7))}/${Number(regular.date.slice(8, 10))}`;
          /* 큰 숫자 — 애프터에 KRX 가 돌면 KRX, 아니면 NXT(없으면 통합 현재가) */
          const main: { venue: string; price: number } = rolled
            ? { venue: "", price: last!.close! }
            : krxLive && krx?.price != null
              ? { venue: "KRX", price: krx.price }
              : nxt?.price != null
                ? { venue: "NXT", price: nxt.price }
                : { venue: "", price: Math.abs(Number(info.cur_prc)) || 0 };
          const other = rolled ? null : main.venue === "KRX" && showNxtLine && nxt ? { venue: "NXT", price: nxt.price } : main.venue === "NXT" && krx?.price != null ? { venue: "KRX", price: krx.price } : null;
          /*
           * **권리락·배당락 날**엔 거래소 기준가(base_pric)가 어제 정규장 종가와 다르다 (2026-09-17 퓨쳐켐 — 분할 권리락으로
           * 기준가 8,100 → 6,750. 거래소는 +23.56%, 우리는 어제 종가로 나눠 +2.96%). 새 날의 장외 값은 **기준가로** 나눈다 —
           * 어제 종가는 그날 기준이 아니다. 같은 날 애프터(regular.date === 오늘)는 정규장 종가 대비 그대로.
           */
          const rawBase = Math.abs(Number(info.base_pric)) || 0;
          const exBase = regular.date !== todayKst && rawBase > 0 && Math.abs(rawBase - regular.close) / regular.close > 0.001 ? rawBase : null;
          const liveDenom = exBase ?? regular.close;
          const liveRate = main.price > 0 ? ((main.price - liveDenom) / liveDenom) * 100 : null;
          const liveTitle =
            phase === "pre" ? "NXT 프리" : phase === "gap" ? "NXT 애프터" : phase === "closed" ? (krxInAfter && afterTradable ? "애프터 종가" : "NXT 마감") : krxLive ? "애프터" : "NXT 애프터";
          const otherWhen = other ? (other.venue === "KRX" ? krxWhen : nxtWhen) : "";
          return (
            <>
              <div className="ph-cell ph-split" title={`${regular.date} 정규장(09:00~15:30) 종가 — 15:40 에 KRX 로 찍은 값`}>
                <span className="ph-label">{regular.date === todayKst ? "정규장 종가" : `${md} 정규장 종가`}</span>
                <b className={`ph-big ${tone(regularRate)}`}>{fmtNum(regular.close)}</b>
                <span className={`ph-sub ${tone(regularRate)}`}>
                  {regularRate === null ? "15:30" : <>{pctTxt(regularRate)} <small>전일 대비</small></>}
                </span>
              </div>
              <div
                className="ph-cell ph-split"
                title={
                  exBase
                    ? `지금 ${liveTitle} 값 — 기준가 ${fmtNum(exBase)} 대비 (권리락·배당락 등으로 기준가가 어제 종가 ${fmtNum(regular.close)} 와 다릅니다. 거래소 등락률과 같은 기준)`
                    : `지금 ${liveTitle} 값 — 정규장 종가 ${fmtNum(regular.close)} 대비`
                }
              >
                <span className="ph-label">{liveTitle}</span>
                <b className={`ph-big ${tone(liveRate)}`}>{fmtNum(main.price)}</b>
                <span className={`ph-sub ${tone(liveRate)}`}>
                  {pctTxt(liveRate)} <small>{exBase ? "기준가 대비 (락)" : "정규장 대비"}</small>
                </span>
                {other && (
                  <span className="ph-other">
                    {other.venue} {fmtNum(other.price)} · {otherWhen}
                  </span>
                )}
              </div>
            </>
          );
        })() : (
          <div className="ph-cell">
            <span className="ph-label">{krxDone ? "종가" : "현재가"} · 거래소별</span>
            {/*
              ⚠️ KRX 줄에 info.cur_prc 를 쓰고 있었다 (2026-08-27 수리) — info 는 통합(_AL)이라
              마감 후에는 **NXT 최종가**가 「KRX 종가」 자리에 떴다. 진짜 KRX 값(거래소별 조회)과
              등락률을 쓴다 — 마감 후 통합(큰 숫자)과 견주라고 있는 줄이다.
            */}
            <span className="ph-row">
              <em className="ph-ex">KRX</em>
              <b
                className={`ph-value ${krx ? (krx.changeRate > 0 ? "positive" : krx.changeRate < 0 ? "negative" : "") : sign}`}
              >
                {krx?.price != null ? fmtNum(krx.price) : fmtAbsNum(info.cur_prc)}
              </b>
              {krx && (
                <em className={`ph-pct ${krx.changeRate > 0 ? "positive" : krx.changeRate < 0 ? "negative" : ""}`}>
                  {krx.changeRate > 0 ? "+" : ""}
                  {krx.changeRate.toFixed(2)}%
                </em>
              )}
              <em className="ph-when">{krxWhen}</em>
            </span>
            {/* 위 큰 숫자와 같은 규칙 — 정규장 중에는 NXT 를 띄우지 않는다 */}
            {showNxtLine && nxt && (
              <span className="ph-row">
                <em className="ph-ex nxt">NXT</em>
                <b
                  className={`ph-value ${nxt.changeRate > 0 ? "positive" : nxt.changeRate < 0 ? "negative" : ""}`}
                >
                  {fmtNum(nxt.price)}
                </b>
                <em className={`ph-pct ${nxt.changeRate > 0 ? "positive" : nxt.changeRate < 0 ? "negative" : ""}`}>
                  {nxt.changeRate > 0 ? "+" : ""}
                  {nxt.changeRate.toFixed(2)}%
                </em>
                <em className="ph-when">{nxtWhen}</em>
              </span>
            )}
          </div>
        )}
        {/*
          `ph-dim` — **덜 중요한 칸은 작게** (2026-12-01 — 벤티지: "전일종가 전일비거래량
          이런거는 작아도 될거 같고"). 전일종가는 저·시·고의 **기준**이지 오늘의 값이 아니고,
          이미 저·시·고 옆마다 「% 전일 대비」로 녹아 있다. 자리는 지키되 크기는 양보한다.
        */}
        <div className="ph-cell ph-dim">
          {/* 전일종가는 두 거래소가 같다 — 정규장 종가를 기준값으로 쓰기 때문 */}
          <span className="ph-label">전일종가</span>
          <span className="ph-row">
            <span className="ph-value">{fmtAbsNum(rolled && last?.base ? last.base : info.base_pric)}</span>
          </span>
        </div>
        {/*
          **회전율** — 그 종목 치고 얼마나 돌았나.

          거래대금만 보면 큰 종목이 늘 위에 있다. 삼성전자 2조와 소형주 500억은
          견줄 수가 없는데, 회전율로 보면 **주인이 하루에 몇 번 바뀌었나**가 나온다.
          시세분석 표에는 이미 있는데 정작 종목을 열면 없었다.

          `ka10007` 이 상장주식수를 주므로 조회가 안 는다.
        */}
        <div className="ph-cell">
          <span className="ph-label" title="오늘 거래량 ÷ 상장주식수. 5% 면 활발한 편입니다">
            회전율
          </span>
          <span className="ph-row">
            <span className={`ph-value ${turnover !== null && turnover >= 5 ? "positive" : ""}`}>
              {turnover === null ? "-" : `${turnover.toFixed(turnover >= 10 ? 0 : 2)}%`}
            </span>
          </span>
          <span className="ph-row">
            <em className="ph-sublabel">상장주식</em>
            <span className="ph-value sub">
              {shares === null ? "-" : `${fmtNum(Math.round(shares / 10000))}만주`}
            </span>
          </span>
        </div>
        {/*
          ⚠️ 순서를 바꿨다 (아이디어노트 4): **거래대금 → 체결강도 → 거래량.**

          거래량이 맨 위였는데, 실제로 먼저 보는 건 **돈**이다 — 주식 수만 보면
          80만주가 1,800억인 종목과 8억인 종목이 똑같이 생겼다. 그 아래 체결강도
          (그 돈이 어느 쪽이었나), 거래량은 맨 아래다. 값 묶음 사이에 구분선을 넣어
          다섯 줄이 한 덩어리로 안 뭉개지게 한다.

          체결강도는 **빨간 %** 로 적는다 — HTS 가 그렇게 쓰고, 사용자가 그 표기에
          눈이 익었다(요청 그대로다). 100 미만이어도 색을 바꾸지 않는다 — 값의 뜻은
          숫자가 말하고, 색은 「이게 체결강도 자리다」라는 표지다.
        */}
        <div className="ph-cell">
          {/*
            거래대금은 **통합이 메인** (2026-08-26 — 「통합 아래에 KRX/NXT 비중까지」).
            메인 숫자가 KRX 만이면 키움 앱(통합)과 어긋나 보인다. 아래 두 줄이
            거래소별 몫과 비중(%) — 어느 판에서 돈이 돌았는지 참고용이다.
          */}
          {(() => {
            const total = rolled
              ? last?.value ?? null
              : allValue ??
                (krxValue !== null || nxt?.tradeValue != null
                  ? (krxValue ?? 0) + (nxt?.tradeValue ?? 0)
                  : null);
            const eok = (v: number) => `${Math.round(v / 100).toLocaleString("ko-KR")}억`;
            const share = (v: number | null | undefined) =>
              v != null && total ? ` (${Math.round((v / total) * 100)}%)` : "";
            return (
              <>
                <span className="ph-label" title="KRX+NXT 통합 거래대금">거래대금</span>
                <span className="ph-row">
                  {/*
                    **거래대금만 한 단계 크게** (2026-10-26 — 벤티지: "거래대금도 좀 강조
                    표시를 좀 해주고").

                    격자에 칸이 열 개 넘게 깔리는데 숫자가 전부 같은 크기라, 정작 제일
                    먼저 보는 **돈**이 회전율·상장주식수와 구분되지 않았다. 2026-10-14 에
                    이 칸을 맨 앞으로 옮긴 것도 같은 이유였는데 — 자리만 옮기고 **무게는
                    안 줬다.**
                  */}
                  <span className="ph-value ph-lead">{total === null ? "-" : eok(total)}</span>
                </span>
                {krxValue !== null && krxValue > 0 && (
                  <span className="ph-row">
                    <em className="ph-sublabel">KRX</em>
                    <span className="ph-value sub ph-venue-share">
                      {eok(krxValue)}
                      <i>{share(krxValue)}</i>
                    </span>
                  </span>
                )}
                {nxt?.tradeValue != null && nxt.tradeValue > 0 && (
                  <span className="ph-row">
                    <em className="ph-sublabel nxt">NXT</em>
                    <span className="ph-value sub ph-venue-share">
                      {eok(nxt.tradeValue)}
                      <i>{share(nxt.tradeValue)}</i>
                    </span>
                  </span>
                )}
              </>
            );
          })()}
        </div>
        {/*
          **거래량·체결강도를 제 칸으로 뺐다** (2026-10-14 — 벤티지: "한눈에 확 들어오는
          구조").

          한 칸에 거래대금·KRX·NXT·체결강도·거래량·그중NXT 가 쌓여 **일곱 줄**이었다.
          격자는 줄 높이를 그 줄에서 제일 긴 칸에 맞추므로, 이 칸 하나가 「전일比 거래량」
          (한 줄짜리)까지 일곱 줄 높이로 끌어올렸다 — 그 옆이 통째로 빈칸이었다.

          셋은 서로 다른 물음이다 — 얼마가 돌았나 · 몇 주가 돌았나 · 사자가 세냐.
          칸을 가르면 제일 긴 칸이 세 줄로 줄고, 남던 자리는 칸이 들어가 메운다.
        */}
        <div className="ph-cell">
          {/*
            거래량은 이제 **통합(KRX+NXT)** 이다 (/info 가 _AL). 그 옆 NXT 는
            「그중 NXT 몫」 — 합산 대상이 아니라 부분집합이다. 헷갈리지 않게 툴팁에 적는다.
          */}
          <span className="ph-label" title="KRX+NXT 통합 누적 거래량">거래량</span>
          <span className="ph-row">
            <span className="ph-value">{fmtNum(totalVol)}</span>
          </span>
          {nxt?.volume != null && nxt.volume > 0 && (
            <span className="ph-row" title="통합 거래량 중 NXT 에서 체결된 몫">
              <em className="ph-sublabel nxt">그중 NXT</em>
              <span className="ph-value sub">{fmtNum(nxt.volume)}</span>
            </span>
          )}
        </div>
        <div className="ph-cell">
          <span className="ph-label" title="매수 체결 ÷ 매도 체결 × 100. 100 이 균형">
            체결강도
          </span>
          <span className="ph-row">
            <span className="ph-value ph-strength">
              {strength === null ? "-" : `${strength.toFixed(0)}%`}
            </span>
          </span>
        </div>
        <div className="ph-cell ph-dim">
          <span className="ph-label">전일比 거래량</span>
          <span className="ph-row">
            <span className="ph-value">{String(info.trde_pre ?? "-")}%</span>
          </span>
        </div>
        {/*
          **몸집과 값은 아래 띠로 내렸다** (2026-10-21 — `ValuationStrip`).

          여기 PER·PBR 이 작게 붙어 있었는데, 그 값은 키움 `ka10001` 의 것이고
          **분모가 작년 결산 이익**이었다. 대형주 13 개 중 7 개가 1.3 배 이상 어긋났고
          하이닉스는 3.8 배였다. 한 칸에 작게 적어서는 「무슨 기준이냐」를 적을 자리가
          없다 — 그래서 기준이 다른 셋을 나란히 놓을 수 있는 띠로 옮겼다.
        */}
      </div>
      {/*
        **밸류에이션 띠** — 「이게 얼마짜리 회사이고 비싼가」 (2026-10-21).
        위 격자는 **오늘 하루**를 재고, 이 띠는 **회사 자체**를 잰다. 층이 다르니 칸을
        나눠 쓰지 않는다. 자세한 사정은 `ValuationStrip` 머리말.
      */}
      {code && <ValuationStrip code={code} price={Math.abs(Number(mainPrice)) || 0} info={info} />}
      {/* 오늘 하루만 보면 흐름을 못 읽는다 — 아래에 기간별 상승률을 붙인다 */}
      {code && (
        <PeriodReturns
          code={code}
          onTradeValue={(l) => {
            setLast(l);
            onLastSession?.(l);
          }}
        />
      )}
    </div>
  );
}
