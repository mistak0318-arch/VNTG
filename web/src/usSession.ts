/**
 * 미국 장이 지금 어느 세션인가.
 *
 * 이걸 따로 둔 이유는 **주간거래 괄호를 언제 지울지** 한 곳에서 정하기 위해서다.
 *
 * 예전엔 주간거래 값이 있으면 늘 괄호로 붙여 놨다. 그런데 정규장이 열린 뒤에도
 * 그게 그대로 남아서, 화면에 **가격이 두 개** 보였다 — 하나는 지금 움직이는 값이고
 * 하나는 몇 시간 전에 끝난 세션의 마지막 값인데 생김새가 같으니 헷갈렸다.
 * 정규장이 열리면 최신 값은 정규장이다. 그때는 괄호를 지운다.
 */

/** 미 동부 시각으로 환산한 요일·분 */
function etNow(now = new Date()): { day: number; mins: number } {
  // 서머타임을 직접 세지 않는다 — 브라우저의 시간대 데이터가 대신 계산해 준다
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const day = days.indexOf(String(parts.weekday));
  // 자정이 "24" 로 오는 환경이 있다
  const hour = Number(parts.hour) % 24;
  return { day, mins: hour * 60 + Number(parts.minute) };
}

/**
 * 미국 정규장이 열려 있나 (평일 09:30~16:00 ET).
 *
 * 휴장일은 가리지 않는다. 휴장일이면 주간거래도 값이 안 들어와 괄호가 애초에 안 뜬다.
 */
export function usRegularOpen(now = new Date()): boolean {
  const { day, mins } = etNow(now);
  if (day === 0 || day === 6) return false;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

/**
 * 키움 실시간(FE)이 흐를 수 있는 시간인가 — 프리 04:00 ~ 애프터 20:00 ET.
 *
 * 해외 관심종목 표가 이 시간에만 실시간을 묻는다. 낮(미국 마감)에 물으면
 * 답도 없는 구독이 화면 몫(10자리)을 채워 국내 화면 실시간을 밀어낸다.
 */
export function usFeActive(now = new Date()): boolean {
  const { day, mins } = etNow(now);
  if (day === 0 || day === 6) return false;
  return mins >= 4 * 60 && mins < 20 * 60;
}

/**
 * **프리장(04:00~09:30 ET)이나 애프터장(16:00~20:00 ET)인가** (2026-09-08).
 *
 * 이 시간대에는 3초 빠른 겹(야후 spark)이 **아무 값도 안 준다** — spark 은 프리·애프터 봉을
 * 빼고 주기 때문이다(실측: `range=1d&interval=1m` 의 첫 점이 09:30 ET). 그래서 화면이 본
 * 시세를 더 자주 물어야 하는 유일한 시간대다. 서버도 같은 시간대만 캐시를 15초로 줄인다.
 */
/**
 * **도쿄가 열려 있나** (2026-12-02 — 벤티지: "일본은 지금 장중인데 왜케 업데이트가 느려").
 *
 * 빠른 시세의 주기(15초 ↔ 60초)를 **미국 시간표 하나로** 정하고 있었다. 그래서 도쿄
 * 장중에는 일본 종목이 60초마다 한 번씩만 움직였다 — 서버 캐시도 같은 병이었고
 * 거기도 고쳤다(`usWatchlist.jpSession`).
 *
 * TSE 는 09:00~11:30 · 12:30~15:30 (2024-11-05 부터 30분 연장 — 15:00 으로 두면 마지막 30분이 느려진다). JST 는 KST 와 같은 +9 라 한국 시각 그대로 쓴다.
 * 점심시간은 체결이 없으므로 뺀다.
 */
export function jpOpen(now = new Date()): boolean {
  const k = new Date(now.getTime() + 9 * 3600_000);
  const day = k.getUTCDay();
  if (day === 0 || day === 6) return false;
  const m = k.getUTCHours() * 60 + k.getUTCMinutes();
  return (m >= 9 * 60 && m < 11 * 60 + 30) || (m >= 12 * 60 + 30 && m < 15 * 60 + 30);
}

/** 야후로 받는 아시아 종목인가 — 일본(.T)·홍콩(.HK)·상해(.SS)·심천(.SZ) */
export function isAsiaSym(sym: string): boolean {
  return /\.(T|HK|SS|SZ)$/i.test(sym);
}

export function usSideSession(now = new Date()): boolean {
  const { day, mins } = etNow(now);
  if (day === 0 || day === 6) return false;
  const pre = mins >= 4 * 60 && mins < 9 * 60 + 30;
  const post = mins >= 16 * 60 && mins < 20 * 60;
  return pre || post;
}

/**
 * 괄호에 무엇을 넣을 것인가.
 *
 * 괄호는 **「지금 도는 다른 세션」**이다. 미국 종목은 하루에 세 판이 돌기 때문에
 * 「현재가」 하나로는 어느 판의 값인지 알 수가 없다.
 *
 *   정규장 중        괄호 없음 — 지금 값이 곧 정규장 값이다
 *   정규장 마감 후   **애프터장** (미 동부 16:00~20:00)
 *   한국 낮          **주간거래** (오버나이트 세션)
 *
 * 애프터장이 먼저다. 마감 직후에는 애프터장이 돌고 주간거래는 아직 안 열렸는데,
 * 그때 주간거래 자리에 남아 있는 건 **어제 값**이라 보여주면 거짓말이 된다.
 */
export interface SessionQuote {
  /** 있으면 아시아 종목을 가른다 — 아시아엔 애프터·주간거래가 없다 */
  symbol?: string;
  afterPrice: number | null;
  afterChangeRate: number | null;
  dayPrice: number | null;
  dayChangeRate: number | null;
  dayVolume: number | null;
}

export interface SideQuote {
  label: string;
  price: number;
  changeRate: number | null;
}

/**
 * 지금 도는 세션.
 *
 * ## ⚠️ 「값을 보고 이름을 붙이던」 것을 뒤집었다 (2026-08-25)
 *
 * 예전 코드는 **두 갈래**였다 — `mins < 09:30 ? "프리장" : "애프터장"`.
 * 그러면 **00:00~04:00 ET 가 「프리장」으로 떨어진다.** 그 시각은 한국 오후 1시~5시,
 * **주간거래** 시간이다. 프리장은 04:00 ET 부터다.
 *
 * 게다가 `sideQuote` 가 `afterPrice` 를 늘 먼저 봤다. 그래서 한국 낮에 **어제
 * 애프터장의 잔값**이 「프리장」이라는 이름표를 달고 떴다 — 값도 이름도 둘 다 틀린
 * 것이다. 세션은 **시계가 정하는 것**이지 어느 칸에 값이 들어 있느냐가 정할 일이 아니다.
 *
 * 그래서 **시각으로 세션을 먼저 정하고, 그 세션의 값을 고른다.**
 *
 *   04:00~09:30 ET  프리장      (한국 17:00~22:30)
 *   09:30~16:00 ET  정규장      (한국 22:30~05:00) — 괄호를 안 쓴다
 *   16:00~20:00 ET  애프터장    (한국 05:00~09:00)
 *   20:00~04:00 ET  주간거래    (한국 09:00~17:00) — 오버나이트 세션
 *   ⚠️ 2026-12-07 부터 23/5 — 20:00~21:00 점검, 주간거래는 21:00~04:00 (아래 `sessionAt` 머리말)
 *
 * ⚠️ 한투 REST 는 **어느 세션인지 말해 주지 않는다.** 「애프터·프리마켓·세션」으로
 * 100개 필드를 훑어 0건이었다(장구분은 키움 실시간 `FE` 의 `290` 에만 있다).
 * 그래서 시계로 셀 수밖에 없고, **그 계산이 맞아야 한다.**
 */
export type UsSession = "pre" | "regular" | "after" | "day" | "halt";

/*
 * ## 23/5 (2026-12-07 월 11:00 KST 부터 — 벤티지가 보낸 「미국 주식 23/5 거래 시간표」)
 *
 * 주간거래가 사설 ATS(Blue Ocean 데이마켓)에서 **나스닥·NYSE Arca 공식 야간장**으로 바뀌었다.
 * 시작이 한 시간 밀리고 **점검 한 시간**이 생겼다. 동부시각(ET)으로는 서머타임과 상관없이 같다:
 *
 *   16:00~20:00 ET  애프터장           (한국 06:00~10:00, 서머타임이면 05:00~09:00)
 *   20:00~21:00 ET  **점검·거래중단**  (한국 10:00~11:00) — 새로 생김. 아무 판도 안 돈다
 *   21:00~04:00 ET  주간거래(야간장)   (한국 11:00~18:00) — 예전엔 20:00 시작
 *   04:00~09:30 ET  프리장             (한국 18:00~23:30)
 *
 * 주간거래는 **일요일 21:00 ET**(한국 월요일 11:00)에 처음 열리고 금요일 04:00 ET 에 마지막으로 닫힌다.
 * 금요일 애프터(20:00 ET) 뒤 ~ 일요일 21:00 ET 는 쉰다 → `halt`(직전 애프터 값을 그렇다고 적는다).
 */
/** 지금 어느 판인가 — 관심종목 표가 소켓 틱을 앞자리에 넣을지 괄호에 넣을지 이걸로 가른다 (2026-09-09) */
export function sessionAt(now = new Date()): UsSession {
  const { day, mins } = etNow(now);
  const weekday = day >= 1 && day <= 5;
  if (weekday && mins >= 4 * 60 && mins < 9 * 60 + 30) return "pre";
  if (weekday && mins >= 9 * 60 + 30 && mins < 16 * 60) return "regular";
  if (weekday && mins >= 16 * 60 && mins < 20 * 60) return "after";
  /* 주간거래: 일~목 21:00~24:00 · 월~금 00:00~04:00 */
  if (day >= 0 && day <= 4 && mins >= 21 * 60) return "day";
  if (weekday && mins < 4 * 60) return "day";
  /* 평일 20:00~21:00 점검 · 금 20:00 ~ 일 21:00 주말 */
  return "halt";
}

export function sideQuote(row: SessionQuote, now = new Date()): SideQuote | null {
  /* 일본·홍콩·중국은 미국 세션표와 상관없다 — 괄호를 안 쓴다 (2026-12-21, 도쿄 장중에 「직전 애프터장」이 떴다) */
  if (row.symbol && isAsiaSym(row.symbol)) return null;
  const session = sessionAt(now);

  // 정규장이 열려 있으면 괄호를 띄우지 않는다 — 가격이 두 개면 어느 쪽이 지금 값인지 헷갈린다
  if (session === "regular") return null;

  /*
   * 점검(20:00~21:00 ET)·주말 — 아무 판도 안 돈다. 주간거래 칸에 있는 건 **지난 판**의 잔값이라
   * 지금 값처럼 보여주면 거짓말이다(23/5 전엔 이 한 시간도 주간거래였다). 마지막 애프터를 그렇다고 적는다.
   */
  if (session === "halt") {
    return row.afterPrice !== null
      ? { label: "직전 애프터장", price: row.afterPrice, changeRate: row.afterChangeRate }
      : null;
  }

  /*
   * 주간거래는 **거래가 실제로 있을 때만.**
   * 거래량 0 은 아직 아무도 안 샀다는 뜻이라 가격이 있어도 정규장 종가 그대로다.
   */
  const dayOk = row.dayPrice !== null && Boolean(row.dayVolume);

  if (session === "day") {
    if (dayOk) {
      return { label: "주간거래", price: row.dayPrice as number, changeRate: row.dayChangeRate };
    }
    /*
     * 주간거래가 아직 안 돌았다. 이때 `afterPrice` 에 남아 있는 건 **직전 애프터장의
     * 마지막 값**이다 — 지금 움직이는 값이 아니다. 숨기지 말고 **그렇다고 적는다.**
     */
    if (row.afterPrice !== null) {
      return {
        label: "직전 애프터장",
        price: row.afterPrice,
        changeRate: row.afterChangeRate,
      };
    }
    return null;
  }

  // 프리장·애프터장 — 시간외 값은 둘 다 같은 칸(`afterPrice`)으로 온다
  if (row.afterPrice !== null) {
    return {
      label: session === "pre" ? "프리장" : "애프터장",
      price: row.afterPrice,
      changeRate: row.afterChangeRate,
    };
  }
  // 그 칸이 비었는데 주간거래 값이 살아 있으면 그거라도 (이름은 정확히)
  if (dayOk) {
    return { label: "주간거래", price: row.dayPrice as number, changeRate: row.dayChangeRate };
  }
  return null;
}

/**
 * **지금 값** — 어느 세션이 살아 있든 그것으로 친다.
 *
 * `sideQuote` 는 「괄호에 뭘 넣을까」였고, 이건 「대표로 뭘 보여줄까」다.
 * 관심종목 목록은 정규장 종가 옆에 괄호를 붙여 둘이 다 보이지만,
 * **MAP 타일이나 구성종목 표는 숫자를 하나만 보여준다.** 거기서 정규장 종가만
 * 그리면 애프터장에 3% 오른 종목이 「−0.3%」로 남는다 — 실제로 그랬다.
 *
 * 우선순위는 `sideQuote` 와 같다: 정규장 중이면 정규장, 아니면 애프터장,
 * 그것도 없으면 거래가 있는 주간거래. 셋 다 아니면 마지막 정규장 값이다.
 */
export function liveQuote(
  row: SessionQuote & { price: number | null; changeRate: number | null },
  now = new Date(),
): { price: number | null; changeRate: number | null; label: string } {
  const side = sideQuote(row, now);
  if (!side) return { price: row.price, changeRate: row.changeRate, label: "정규장" };

  /*
   * ⚠️ **시간외 변동률을 그대로 쓰면 안 된다.**
   *
   * 시간외 등락률은 **정규장 종가 대비**다. 정규장 등락률은 **전일 종가 대비**다.
   * 기준이 다른 두 값을 같은 칸에 번갈아 넣고 있었다 — 엔비디아가 표에서는 −0.98%,
   * MAP 타일에서는 −0.05% 로 떴다. 둘 다 맞는 계산인데 한 화면에 같이 있으니
   * 어느 쪽이 진짜인지 알 수가 없다.
   *
   * 타일은 숫자를 하나만 보여주므로 **전일 종가 대비 지금 값**이라야 말이 된다.
   * 전일 종가를 정규장 값에서 되짚어 시간외 가격과 견준다.
   *
   *   전일 종가 = 정규장 가격 ÷ (1 + 정규장 등락률/100)
   *
   * 되짚을 재료가 없으면(등락률이 없거나 −100%) 시간외 변동률을 그대로 둔다 —
   * 없는 값을 지어내느니 기준이 다른 값이라도 있는 게 낫다.
   */
  const base =
    row.price !== null && row.changeRate !== null && 1 + row.changeRate / 100 !== 0
      ? row.price / (1 + row.changeRate / 100)
      : null;
  const rate = base !== null && base > 0 ? (side.price / base - 1) * 100 : side.changeRate;
  return { price: side.price, changeRate: rate, label: side.label };
}
