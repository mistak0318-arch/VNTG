import { recordApiCall } from "./apiUsage.js";

const PROD_URL = "https://api.kiwoom.com";
const MOCK_URL = "https://mockapi.kiwoom.com";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseExpiresDt(s: string): number {
  const y = Number(s.slice(0, 4));
  const mo = Number(s.slice(4, 6)) - 1;
  const d = Number(s.slice(6, 8));
  const h = Number(s.slice(8, 10));
  const mi = Number(s.slice(10, 12));
  const se = Number(s.slice(12, 14));
  return new Date(y, mo, d, h, mi, se).getTime();
}

export class KiwoomApiError extends Error {
  constructor(
    public readonly returnCode: number,
    message: string,
    public readonly raw: unknown,
  ) {
    super(message);
    this.name = "KiwoomApiError";
  }
}

interface TokenState {
  token: string;
  expiresAt: number; // epoch ms
}

/**
 * 통합(_AL)을 자동 부착할 TR — **실측했거나 같은 계열로 확인된 것만.**
 * (하이닉스로 실측: ka10059/60 수급 = 키움 앱 일치 · ka10014 공매도 비중 2.79% 일치 ·
 *  ka10015 통합 거래량 6,738,900 일치)
 *
 * ## 어디는 통합이고 어디는 아닌가 (2026-08-26 재검토 — 「구분할 곳은 구분,
 * 통합할 곳은 통합」)
 *
 *   통합(여기)   **표시·현황** — 수급·공매도·거래원·체결·시세표성·프로그램 등.
 *                키움 앱(통합 화면)과 같은 숫자가 나와야 하는 자리
 *   noAl 예외    **거래소를 구분해 보여주는 곳** — /exchanges(KRX·NXT·통합 셋),
 *                호가창의 KRX 기준정보. bare = KRX 라는 의도를 래퍼가 덮으면 안 된다
 *   목록에 없음  **차트(ka10080~83)** — 화면에 KRX/NXT/통합 셀렉터가 있어 접미를
 *                화면이 정하고(기본 통합), 신고가·백테스트·종가배팅·추적 같은
 *                **분석·채점**은 bare(KRX) 그대로 둔다. 종가·시초라는 개념이
 *                KRX 마감(15:30) 기준이고, 쌓아 온 채점 이력과도 이어져야 한다
 *   ka10004 없음 통합 호가란 게 없다 — orderBook 이 KRX→NXT 폴백으로 처리
 */
const AL_TRS = new Set([
  "ka10001", // 기본정보(현재가·등락률·거래량)
  "ka10002", // 거래원
  "ka10003", // 체결(체결강도)
  "ka10007", // 시세표성
  "ka10015", // 일별 거래상세
  "ka10040", // 당일 주요 거래원
  "ka10046", // 체결강도 시간별
  "ka10047", // 체결강도 일별
  "ka10059", // 일별 투자자
  "ka10060", // 투자자 차트
  "ka10095", // 관심종목 시세 (여러 코드 "|" — 각 코드는 호출부가 _AL 처리)
  "ka90013", // 프로그램
  "ka00196", // 체결금액대별
  "ka10014", // 공매도
]);

export class KiwoomClient {
  private readonly baseUrl: string;
  private readonly appKey: string;
  private readonly appSecret: string;
  private tokenState: TokenState | null = null;
  private tokenPromise: Promise<string> | null = null;

  constructor(opts: { appKey: string; appSecret: string; isMock: boolean }) {
    this.appKey = opts.appKey;
    this.appSecret = opts.appSecret;
    this.baseUrl = opts.isMock ? MOCK_URL : PROD_URL;
  }

  /*
   * ⚠️ 선제 레이트리밋(호출마다 220ms 슬롯)을 넣었다가 **바로 뺐다** (2026-08-27).
   *
   * 이 앱의 호출은 버스트다 — 종목 상세 하나가 열리며 패널들이 15~20건을 동시에
   * 쏜다. 고정 간격 슬롯은 그 버스트를 전부 한 줄로 세워서 상세 로딩이 몇 초씩
   * 걸리게 만들었다(실사용 체감 즉시 악화). 키움의 초당 제한은 아래 429/return_code 5
   * 반응형 백오프가 이미 감당하고 있고, 그쪽이 실측으로 검증된 균형이다.
   * 선제 제한을 다시 시도하려면 **버스트를 통과시키는 토큰버킷**이어야 한다.
   *
   * → **토큰버킷으로 넣었다** (2026-09-16 전체 점검). 통 8개, 초당 4.5개 채움. 상세 화면의 15~20건
   *   버스트는 통에 든 8개 + 2초 안에 다 나가고, 15:40~16:10 처럼 일봉(220ms)·종배 스캔·주도주·수급
   *   관측이 **각자 자기만 세며** 합산이 초당 5를 넘던 구간이 여기서 한 줄로 선다. 그 구간의 429 는
   *   여태 종목당 `catch {}` 로 「빠진 종목」이 되어 조용히 사라졌다.
   *   주문 TR 은 기다리지 않는다 — 손절 주문이 통 때문에 늦으면 안 된다(초당 한도에 걸리면 429 로
   *   「이번엔 못 냈다」가 된다, 그건 예전과 같다).
   */
  private bucket = { tokens: 8, at: Date.now() };
  private static readonly BUCKET_CAP = 8;
  private static readonly BUCKET_PER_SEC = 4.5;
  private static waited = { calls: 0, waitedMs: 0, maxWaitMs: 0 };
  /** health.json 용 — 통에서 얼마나 기다렸나 (개수·ms 뿐) */
  static rateLimitStats(): { calls: number; waitedMs: number; maxWaitMs: number } {
    return { ...KiwoomClient.waited };
  }
  /**
   * **줄이 너무 길면 서지 않는다** (2026-10-07 — 「한 번 느려지면 그 뒤로 계속 느리다」의 정체).
   *
   * 실측: 요청 하나가 **234초**(`GET /089970 234535ms`). 통이 비면 저마다 `waitMs` 만큼 자는데, 자는 놈이
   * 백 개면 깨어나서 또 경합한다 — 그래서 **뒤로 갈수록 끝없이 밀린다.** 화면은 「불러오는 중」인 채 몇 분,
   * 그 사이 요청은 계속 쌓이므로 **한 번 막히면 스스로 풀리지 않는다.** 벤티지가 겪은 그대로다.
   *
   * 기다리는 수를 세어 **내 차례가 언제인지 먼저 가늠하고**, 그게 `MAX_QUEUE_WAIT_MS` 를 넘으면 **즉시 포기**한다.
   * 포기는 실패가 아니라 **빨리 알리는 것**이다 — 카드 하나가 「지금 붐빔」이라 말하고 다음에 다시 받는 쪽이,
   * 모든 카드가 4분씩 매달려 서버 전체를 묶어 두는 것보다 낫다. 대기열이 짧아지니 앞쪽 요청도 제때 끝난다.
   */
  private static readonly MAX_QUEUE_WAIT_MS = 20_000;
  private static waiting = 0;
  /** 지금 통 앞에 선 수 — health 가 적는다 */
  static queueDepth(): number {
    return KiwoomClient.waiting;
  }
  /*
   * **시세·차트 칸 통 — 초당 3회** (2026-12-09 키움 공지 「국내주식 시세/차트 카테고리 API 유량 일시 감축」,
   * i.kiwoom.com/restapi_261209). 사용자 급증으로 `/api/dostk/mrkcond`(시세)·`/api/dostk/chart`(차트)
   * 만 초당 5 → 3 으로 내렸다(복구 시점 미정). 둘을 **한 통**으로 묶는다 — 공지가 「시세/차트 카테고리」로
   * 한데 적었고, 따로 3씩이라 해도 합쳐 3 이면 안 걸린다. 여유를 두고 2.7, 통 4.
   * 이 통을 먼저 지난 다음 전체 통(4.5)을 지난다. 다른 칸(종목정보·순위·계좌…)은 전처럼 4.5.
   * 복구 공지가 오면 QUOTE_PER_SEC 만 올리면 된다(5 로 돌리면 사실상 전체 통만 남는다).
   */
  private quoteBucket = { tokens: 4, at: Date.now() };
  private static readonly QUOTE_CAP = 4;
  private static readonly QUOTE_PER_SEC = 2.7;
  private static quoteWaiting = 0;
  private static isQuoteUrl(url: string): boolean {
    return url === "/api/dostk/mrkcond" || url === "/api/dostk/chart";
  }
  private async takeQuoteToken(): Promise<void> {
    const b = this.quoteBucket;
    const cap = KiwoomClient.QUOTE_CAP;
    const rate = KiwoomClient.QUOTE_PER_SEC;
    const now = Date.now();
    b.tokens = Math.min(cap, b.tokens + ((now - b.at) / 1000) * rate);
    b.at = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return;
    }
    const etaMs = ((KiwoomClient.quoteWaiting + 1) / rate) * 1000;
    if (etaMs > KiwoomClient.MAX_QUEUE_WAIT_MS) {
      throw new KiwoomApiError(
        429,
        `시세·차트 조회가 몰려 있습니다 — 앞에 ${KiwoomClient.quoteWaiting}건 (약 ${Math.round(etaMs / 1000)}초). 잠시 뒤 다시 받습니다`,
        { queued: KiwoomClient.quoteWaiting },
      );
    }
    const waitMs = Math.ceil(((1 - b.tokens) / rate) * 1000);
    KiwoomClient.waited.calls += 1;
    KiwoomClient.waited.waitedMs += waitMs;
    if (waitMs > KiwoomClient.waited.maxWaitMs) KiwoomClient.waited.maxWaitMs = waitMs;
    KiwoomClient.quoteWaiting += 1;
    KiwoomClient.waiting += 1;
    try {
      await sleep(waitMs);
    } finally {
      KiwoomClient.quoteWaiting -= 1;
      KiwoomClient.waiting -= 1;
    }
    b.tokens = Math.max(0, b.tokens + (waitMs / 1000) * rate - 1);
    b.at = Date.now();
  }
  private async takeToken(): Promise<void> {
    const now = Date.now();
    this.bucket.tokens = Math.min(KiwoomClient.BUCKET_CAP, this.bucket.tokens + ((now - this.bucket.at) / 1000) * KiwoomClient.BUCKET_PER_SEC);
    this.bucket.at = now;
    if (this.bucket.tokens >= 1) {
      this.bucket.tokens -= 1;
      return;
    }
    /* 내 앞에 선 수로 차례를 가늠한다 — 통은 초당 4.5개를 흘린다 */
    const etaMs = ((KiwoomClient.waiting + 1) / KiwoomClient.BUCKET_PER_SEC) * 1000;
    if (etaMs > KiwoomClient.MAX_QUEUE_WAIT_MS) {
      throw new KiwoomApiError(
        429,
        `조회가 몰려 있습니다 — 앞에 ${KiwoomClient.waiting}건 (약 ${Math.round(etaMs / 1000)}초). 잠시 뒤 다시 받습니다`,
        { queued: KiwoomClient.waiting },
      );
    }
    const waitMs = Math.ceil(((1 - this.bucket.tokens) / KiwoomClient.BUCKET_PER_SEC) * 1000);
    KiwoomClient.waited.calls += 1;
    KiwoomClient.waited.waitedMs += waitMs;
    if (waitMs > KiwoomClient.waited.maxWaitMs) KiwoomClient.waited.maxWaitMs = waitMs;
    KiwoomClient.waiting += 1;
    try {
      await sleep(waitMs);
    } finally {
      KiwoomClient.waiting -= 1;
    }
    this.bucket.tokens = Math.max(0, this.bucket.tokens + (waitMs / 1000) * KiwoomClient.BUCKET_PER_SEC - 1);
    this.bucket.at = Date.now();
  }

  /**
   * 웹소켓이 쓸 토큰.
   *
   * ⚠️ **반드시 이걸 통해서 가져가야 한다.** 키움은 앱키 하나에 토큰 하나만 살려 두므로,
   * 웹소켓이 따로 발급받으면 **여기 REST 가 통째로 죽는다**(8005). 같은 캐시를 쓴다.
   */
  async accessToken(): Promise<string> {
    return this.getToken();
  }

  /** 접근토큰발급 (au10001) — 캐시된 토큰이 유효하면 재사용 */
  private async getToken(): Promise<string> {
    if (this.tokenState && this.tokenState.expiresAt > Date.now() + 30_000) {
      return this.tokenState.token;
    }
    if (!this.tokenPromise) {
      this.tokenPromise = this.issueToken().finally(() => {
        this.tokenPromise = null;
      });
    }
    return this.tokenPromise;
  }

  private async issueToken(): Promise<string> {
    const res = await fetch(`${this.baseUrl}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json;charset=UTF-8" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        appkey: this.appKey,
        secretkey: this.appSecret,
      }),
    });
    if (!res.ok) {
      throw new Error(`토큰 발급 실패: HTTP ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const token = data.token as string | undefined;
    if (!token) {
      throw new Error(`토큰 발급 응답에 토큰이 없습니다: ${JSON.stringify(data)}`);
    }
    // 응답의 expires_dt는 "YYYYMMDDHHMMSS" 형식의 만료 일시 (로컬 시간 기준)
    const expiresDt = data.expires_dt as string | undefined;
    const expiresAt = expiresDt ? parseExpiresDt(expiresDt) : Date.now() + 23 * 3600 * 1000;
    this.tokenState = { token, expiresAt };
    return token;
  }

  /**
   * 키움 REST API POST 호출 공통 래퍼.
   * resourceUrl 예: /api/dostk/acnt, api-id 예: kt00018
   *
   * ## 통합(_AL) 자동 부착 (2026-08-26 — 「모든 로직은 모든 시장을 반영해야 한다」)
   *
   * 접미 없는 종목코드는 **KRX 단독**이다. 시장은 KRX 만으로 돌지 않는데(NXT 프리·
   * 애프터·병행) 호출처 수십 곳이 전부 bare 코드를 보내고 있었다 — 수급·공매도·
   * 거래원·차트·신호등·백테스트가 죄다 반쪽 시장을 봤다.
   *
   * 그래서 여기 **한 곳에서**: AL_TRS 목록의 TR 에 6자리 bare 코드가 오면 `_AL` 을
   * 붙인다. 명시적 `_NX`/`_AL` 은 건드리지 않는다. 차트 4개 라우트는 화면에
   * KRX/NXT/통합 셀렉터가 있어 `noAl` 로 빠진다 — 사용자가 고른 시장을 서버가
   * 덮어쓰면 안 된다.
   */
  /**
   * **같은 조회가 겹치면 한 번만** (2026-09-23 — 벤티지: "각 종목 눌렀을때 뜨는게 많아서 그런가 약간 로딩이 있는데").
   *
   * 종목 상세 하나가 열리며 패널들이 TR 을 22개쯤 동시에 쏘는데, 세어 보니 **같은 TR·같은 종목이 두 번씩**인
   * 쌍이 여섯이었다 — 요약줄·종합·당일흐름·체결강도가 각자 `ka10007`·`ka10003`·`ka10080`·`ka10081`·`ka10059`
   * 를 부른다. 통(8개)을 넘긴 나머지가 4.5/s 로 줄을 서니 겹친 여섯이 곧 1.3초다.
   * 조회(`ka*`)만, 첫 장(연속조회 아님)만: 같은 몸통이 **진행 중이면** 그것을 같이 기다리고, 끝난 뒤 0.5초 안에
   * 오면 그 결과를 준다(1초 폴링이 묵은 값을 받지 않게 짧다 — 버스트는 어차피 진행 중에 겹친다).
   * 계좌·주문(`kt*`)은 절대 안 나눈다. 결과는 복사해서 준다 — 받은 쪽이 고쳐 써도 옆 패널이 안 흔들리게.
   */
  private shared = new Map<string, { done: number | null; p: Promise<{ data: unknown; contYn: string; nextKey: string }> }>();
  private static readonly SHARE_MS = 500;

  async request<T = Record<string, unknown>>(
    resourceUrl: string,
    apiId: string,
    body: Record<string, unknown> = {},
    opts: { contYn?: string; nextKey?: string; noAl?: boolean } = {},
  ): Promise<{ data: T; contYn: string; nextKey: string }> {
    if (!opts.noAl && AL_TRS.has(apiId) && typeof body.stk_cd === "string" && /^\d{6}$/.test(body.stk_cd)) {
      body = { ...body, stk_cd: `${body.stk_cd}_AL` };
    }
    const shareable = /^ka\d+$/.test(apiId) && (opts.contYn ?? "N") === "N" && !opts.nextKey;
    if (!shareable) return this.requestRaw<T>(resourceUrl, apiId, body, opts);
    const key = `${apiId}|${resourceUrl}|${JSON.stringify(body)}`;
    const hit = this.shared.get(key);
    if (hit && (hit.done === null || Date.now() - hit.done < KiwoomClient.SHARE_MS)) {
      const r = await hit.p;
      return { ...r, data: structuredClone(r.data) as T };
    }
    const p = this.requestRaw<T>(resourceUrl, apiId, body, opts) as Promise<{ data: unknown; contYn: string; nextKey: string }>;
    const entry = { done: null as number | null, p };
    this.shared.set(key, entry);
    p.then(
      () => {
        entry.done = Date.now();
        const t = setTimeout(() => {
          if (this.shared.get(key) === entry) this.shared.delete(key);
        }, KiwoomClient.SHARE_MS);
        t.unref?.();
      },
      /* 실패는 나누지 않는다 — 다음 호출이 새로 부른다 */
      () => {
        if (this.shared.get(key) === entry) this.shared.delete(key);
      },
    );
    const r = await p;
    return { ...r, data: structuredClone(r.data) as T };
  }

  private async requestRaw<T = Record<string, unknown>>(
    resourceUrl: string,
    apiId: string,
    body: Record<string, unknown>,
    opts: { contYn?: string; nextKey?: string; noAl?: boolean },
  ): Promise<{ data: T; contYn: string; nextKey: string }> {
    let token = await this.getToken();
    const maxRetries = 6;
    /* 주문(kt100xx)은 통을 안 거친다 — 아래 주석 */
    if (!/^kt100\d\d$/.test(apiId)) {
      if (KiwoomClient.isQuoteUrl(resourceUrl)) await this.takeQuoteToken();
      await this.takeToken();
    }
    /*
     * 토큰을 다시 받아 본 횟수.
     *
     * **키움은 앱키 하나에 토큰 하나만 유효하다.** 어딘가에서 같은 앱키로 토큰을 새로 받으면
     * 이쪽이 들고 있던 토큰이 소리 없이 죽는다 — 그때 `8005 Token이 유효하지 않습니다` 가 온다.
     * 예전엔 이걸 다른 오류와 똑같이 곧바로 던졌다. 그러면 **토큰이 자연 만료될 때까지
     * 모든 호출이 실패한다**(최대 하루). 서버를 다시 켜야만 풀렸다.
     *
     * 한 번만 다시 받아 본다. 두 번 이상 하면 다른 쪽과 서로 토큰을 뺏는 핑퐁이 된다 —
     * 그건 코드로 풀 문제가 아니라 앱키를 나눠 쓰는 것 자체가 문제다.
     */
    let reissued = 0;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      /*
       * 20초 시한 (2026-09-07 밤). 여태 시한이 없어서 키움이 응답을 안 주면 **영원히** 기다렸다 —
       * 주문 › 미체결 탭이 「불러오는 중…」인 채 안 뜨던 것의 한 원인. 화면은 실패를 받아야 옛 값이라도
       * 보여 주고 다시 시도한다.
       */
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${resourceUrl}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json;charset=UTF-8",
            "api-id": apiId,
            "cont-yn": opts.contYn ?? "N",
            "next-key": opts.nextKey ?? "",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        /*
         * undici 의 「fetch failed」는 껍데기다 — 진짜 이유(ECONNRESET·UND_ERR_SOCKET·ENOTFOUND …)는
         * e.cause 에 있다. 여태 버려서 로그로 원인을 못 가렸다 (2026-12-08).
         */
        const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
        const why = cause?.code ?? cause?.message ?? "";
        /*
         * **연결 단계 실패는 조회 TR 에 한해 짧게 두 번 다시** (2026-12-08 — 벤티지: "자꾸 에러뜨네").
         * 아침 장전에 ka10095·ka20006·ka10032 가 한꺼번에 「fetch failed」로 떨어졌다. 키움이 묵은
         * keep-alive 연결을 끊어 놓으면 그 첫 요청이 이렇게 죽는다 — 새 연결로 다시 보내면 대개 산다.
         * 조회는 몇 번 보내도 같다. 주문(kt…)은 실제로 접수됐을 수 있어 절대 다시 안 보낸다.
         * 시한 초과(20초)도 다시 안 한다 — 화면이 40초를 더 기다리게 된다.
         */
        if (!timedOut && attempt < 2 && !/^kt/.test(apiId)) {
          void recordApiCall("kiwoom", apiId, "failed", undefined, `연결 실패 → 재시도 ${attempt + 1} ${why}`);
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        void recordApiCall("kiwoom", apiId, "failed", undefined, timedOut ? "20초 응답 없음" : `${String(e)} ${why}`);
        throw new Error(
          timedOut
            ? `키움이 20초 안에 응답하지 않았다 (${apiId})`
            : `키움 연결 실패 (${apiId}): ${e instanceof Error ? e.message : String(e)}${why ? ` (${why})` : ""}`,
        );
      }

      /*
       * ⚠️ **주문 TR(kt1000x) 은 같은 몸통을 다시 보내지 않는다** (2026-09-08 정밀검진 🔴5).
       * 멱등키가 없어서 429 뒤 재전송이 실제 접수됐던 주문과 겹치면 두 번 나간다. 레이트리밋이면
       * 「이번엔 못 냈다」로 끝내고 사람이 다시 누른다 — 자동감시는 다음 틱에 다시 본다.
       */
      const orderTr = /^kt100\d\d$/.test(apiId);
      // HTTP 429: "허용된 요청 개수를 초과하였습니다" - 잠시 대기 후 재시도
      if (res.status === 429) {
        void recordApiCall("kiwoom", apiId, "rateLimited");
        if (orderTr) throw new Error(`키움이 요청을 받지 않았다 (429, ${apiId}) — 주문은 접수되지 않았다. 잠시 뒤 다시`);
        if (attempt < maxRetries) {
          await sleep(400 * (attempt + 1));
          continue;
        }
      }

      if (!res.ok) {
        const text = await res.text();
        void recordApiCall("kiwoom", apiId, "failed", undefined, `HTTP ${res.status}`);
        throw new Error(`키움 API 호출 실패 (${apiId}): HTTP ${res.status} ${text}`);
      }

      const data = (await res.json()) as Record<string, unknown>;
      const returnCode = typeof data.return_code === "number" ? data.return_code : 0;

      // return_code 5: 레이트리밋 초과 (문서상 HTTP 200으로도 내려올 수 있음)
      if (returnCode === 5) {
        void recordApiCall("kiwoom", apiId, "rateLimited");
        if (orderTr) throw new Error(`키움이 요청을 받지 않았다 (return 5, ${apiId}) — 주문은 접수되지 않았다. 잠시 뒤 다시`);
        if (attempt < maxRetries) {
          await sleep(400 * (attempt + 1));
          continue;
        }
      }
      /*
       * 토큰이 죽었다 — 버리고 새로 받아 한 번 더 해 본다.
       *
       * ⚠️ **`return_code` 는 8005 가 아니다.** 실제 응답은 이렇게 온다 —
       *   `{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}`
       * 8005 는 **메시지 안의 문자열**이다. 예전엔 `returnCode === 8005` 를 봤는데
       * 그 조건은 **영원히 거짓**이라 재발급이 한 번도 안 돌았다 — 토큰이 죽으면
       * 서버를 다시 켤 때까지 모든 호출이 실패했다. 그게 「가끔 그럴 때 있다」의 정체다.
       */
      const tokenDead = returnCode === 8005 || /8005/.test(String(data.return_msg ?? ""));
      if (tokenDead && reissued === 0) {
        reissued += 1;
        void recordApiCall("kiwoom", apiId, "failed", undefined, "8005 토큰 무효 — 재발급");
        console.error(
          "[kiwoom] 토큰이 무효가 됐습니다(8005). 다시 받습니다. " +
            "같은 앱키로 다른 곳에서 토큰을 받으면 이쪽이 죽습니다 — 개발PC와 미니PC가 같은 키를 쓰고 있지 않은지 확인하세요.",
        );
        this.tokenState = null;
        token = await this.getToken();
        continue;
      }

      if (returnCode !== 0) {
        void recordApiCall("kiwoom", apiId, "failed", undefined, `${returnCode} ${data.return_msg ?? ""}`);
        throw new KiwoomApiError(returnCode, String(data.return_msg ?? "알 수 없는 오류"), data);
      }

      void recordApiCall("kiwoom", apiId, "ok");
      return {
        data: data as T,
        contYn: (res.headers.get("cont-yn") ?? (data.cont_yn as string) ?? "N") as string,
        nextKey: (res.headers.get("next-key") ?? (data.next_key as string) ?? "") as string,
      };
    }

    throw new Error(`키움 API 호출 실패 (${apiId}): 재시도 횟수를 초과했습니다 (레이트리밋)`);
  }
}

let envClient: KiwoomClient | null = null;

/**
 * 조회용 클라이언트 — **프로세스에 하나**다 (2026-09-08).
 *
 * 키움은 같은 앱키로 토큰을 새로 내면 **앞 토큰을 폐기한다.** 그래서 같은 키로 클라이언트를 둘
 * 만들면 둘이 번갈아 서로의 토큰을 죽인다. 실전 전환 때 조회용과 주문용에 같은 키(소액 계좌
 * 하나)를 넣자 증거금·신용 조회가 전부 실패한 것이 이것이다. 한 번 만든 것을 돌려준다 —
 * 주문 쪽(`orderClient`)은 키가 같으면 이걸 같이 쓴다.
 */
export function createKiwoomClientFromEnv(): KiwoomClient {
  if (envClient) return envClient;
  const appKey = process.env.KIWOOM_APP_KEY;
  const appSecret = process.env.KIWOOM_APP_SECRET;
  if (!appKey || !appSecret) {
    throw new Error(
      "KIWOOM_APP_KEY / KIWOOM_APP_SECRET 환경변수가 설정되지 않았습니다. server/.env 파일을 확인하세요.",
    );
  }
  const isMock = process.env.KIWOOM_IS_MOCK === "true";
  envClient = new KiwoomClient({ appKey, appSecret, isMock });
  return envClient;
}
