import { noteFetchFailure } from "./authGuard";
import { markNeedLogin } from "./loginState";

export type RawRecord = Record<string, unknown>;

/**
 * 모든 요청이 지나는 자리.
 *
 * 요청이 **네트워크 단계에서** 실패하면(=`TypeError`) 인증이 끊겼는지 한 번 확인한다.
 * 밖에서 접속할 때 Cloudflare Access 세션이 끝나면 요청이 로그인 페이지로
 * 리다이렉트되는데, 브라우저가 그걸 CORS 로 막아 여기까지는 그냥 「실패」로 온다.
 * 각 화면이 그 실패를 조용히 삼키면 **아무 말 없는 빈 칸**만 남는다.
 *
 * 그리고 **우리 서버가 401 을 주면** 로그인 칸을 올린다(2026-08-29). 세션은 화면을
 * 보고 있는 도중에도 끝나므로, 그때 데이터를 부르던 화면이 401 을 받는다.
 * 여기 한 곳만 보면 되는 게 이 함수를 지나지 않는 요청이 없기 때문이다.
 */
/* ───────── 떠난 종목의 조회는 끊는다 (2026-10-08) ───────── */

/**
 * 벤티지: "방금 오래걸린 이후에 다른 종목들 누르면 또 오래걸린다" ·
 * "이전의 오래걸린 상태가 이후의 동작에 영향을 미치는 구조인지도 봐야겠다."
 *
 * 그렇다. 종목을 옮겨도 **앞 종목의 조회는 서버에서 계속 돈다** — 화면만 바뀌고 요청은
 * 취소되지 않기 때문이다. 아무도 안 보는 그 일이 서버의 자리를 쥐고 메모리를 계속 쓰니,
 * heap 이 안 내려가고 GC 가 멈춰 **다음에 누른 종목이 그 상태를 그대로 물려받는다.**
 * 실측에서 줄이 84까지 쌓였다.
 *
 * 그래서 **떠날 때 끊는다.** 서버의 과부하 관문은 연결이 끊기면 자리를 놓게 돼 있어
 * (`res.on("close")`), 브라우저가 끊어 주기만 하면 그 자리가 즉시 풀린다.
 *
 * ⚠️ **그 종목의 조회만** 끊는다. 전부 끊으면 시황·관심종목처럼 종목과 무관한 것까지
 * 죽어서 화면이 텅 빈다. 주소에 종목코드가 든 `GET` 만 그 코드 밑에 묶어 둔다.
 * ⚠️ `GET` 만이다. 주문·저장을 중간에 끊으면 **갔는지 안 갔는지 모르는 상태**가 된다.
 */
const perCode = new Map<string, Set<AbortController>>();

/**
 * 주소에서 종목코드를 찾는다 — 여섯 자리, 숫자로 시작하고 영문 대문자가 섞일 수 있다.
 *
 * ⚠️ `[0-9]{5}[0-9A-Z]` 이었다(2026-11-10 고침). **영문이 마지막 자리에만 올 거라 봤는데**
 * ETF 는 `0091P0` 처럼 **다섯째**에 온다 — 전수 검사에서 ETF 가 통째로 안 잡혔다.
 * 같은 가정으로 네 번 샜다. 앞 한 자리만 숫자로 묶고 나머지는 열어 둔다.
 */
function codeOf(path: string): string | null {
  const m = path.match(/\/([0-9][0-9A-Z]{5})(?:_AL|_NX)?(?:[/?]|$)/);
  if (m) return m[1];
  /*
   * **`?code=` 로 넘기는 길도 잡는다** (2026-11-10). 길에 박힌 것만 보고 있어서
   * `/api/order/watch/quote?code=005930` 같은 호출은 종목 밑에 **안 묶였다** — 화면을
   * 떠나도 안 끊기는 조회가 남는 셈이다. 지금은 주문 쪽 셋뿐이라 가볍지만, 새 호출이
   * 이 모양으로 늘어나면 조용히 새기 시작한다.
   */
  const q = path.match(/[?&]code=([0-9][0-9A-Z]{5})(?:_AL|_NX)?(?:&|$)/);
  return q ? q[1] : null;
}

/** 이 종목의 조회를 전부 끊는다. 끊은 수를 돌려준다 */
export function abortStock(code: string): number {
  const set = perCode.get(code);
  if (!set) return 0;
  const n = set.size;
  for (const c of set) {
    try {
      c.abort();
    } catch {
      /* 이미 끝난 것은 무시 */
    }
  }
  perCode.delete(code);
  return n;
}

async function req(path: string, init?: RequestInit): Promise<Response> {
  /* 종목 조회면 그 종목 밑에 묶어 둔다 — 떠날 때 한꺼번에 끊으려고 */
  let ctrl: AbortController | null = null;
  let code: string | null = null;
  if (!init?.method || init.method === "GET") {
    code = codeOf(path);
    if (code) {
      ctrl = new AbortController();
      const set = perCode.get(code) ?? new Set<AbortController>();
      set.add(ctrl);
      perCode.set(code, set);
      init = { ...(init ?? {}), signal: ctrl.signal };
    }
  }
  try {
    const res = await fetch(path, init);
    /*
     * 401 이 「앱 세션이 끝났다」는 신호인가 — **자체 인증 창구는 아니다.**
     *
     * 로그인 창구(`/api/auth/`)의 401 은 비밀번호가 틀린 것이고, 이미 로그인 칸 안이라
     * 신호가 아니다. **주문 창구(`/api/order/`)도 마찬가지다** (2026-09-04에 추가).
     *
     * 벤티지: "태블릿에서 알맞은 비밀번호를 입력해도 다시 로그인 화면으로 가버려.
     * 이 기기를 새로 등록을 눌러도 로그인 화면으로 가버리거든."
     *
     * `/api/order/session` 은 PIN 이 틀리면 401 을 주고, `/api/order/device/start` 는
     * 아이디·비밀번호가 틀리면 401 을 준다. 둘 다 **주문 문 앞의 실패**이지 앱 세션이
     * 끊긴 것이 아니다. 그런데 여기서 뭉뚱그려 `markNeedLogin()` 을 부르는 바람에
     * 주문 화면이 통째로 사라지고 **앱 로그인 칸이 떴다** — 사람은 자기가 로그아웃된 줄
     * 안다. 실패한 자리에서 실패를 말해야 다음에 무엇을 할지 알 수 있다.
     */
    const selfAuth = path.startsWith("/api/auth/") || path.startsWith("/api/order/");
    if (res.status === 401 && !selfAuth) markNeedLogin();
    /*
     * JSON 자리에 HTML 이 오는 경우(Access 로그인 페이지·서버 기본 404)는 **`installApiGuard` 가 입구에서**
     * 잡는다(`authGuard.ts`). 여기 같은 검사를 두면 절대 닿지 않는 죽은 코드라 뺐다 — 2026-09-21 회귀 점검.
     * 컴포넌트 여럿이 `fetch` 를 직접 부르므로 입구 한 곳이 맞는 자리다.
     */
    return res;
  } catch (e) {
    /*
     * **끊은 것은 고장이 아니다** — 종목을 옮기며 우리가 일부러 끊은 것이라, 「서버에 닿지
     * 못했습니다」 띠를 세우면 안 된다. 그 종목 화면은 이미 사라지고 없다.
     */
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    noteFetchFailure();
    /*
     * 「Failed to fetch」는 사람 말이 아니다 (2026-09-24 10:22 — 벤티지 폰 캡처: 주요뉴스 탭에 그 한 줄뿐).
     * 브라우저의 TypeError 는 **서버에 닿지 못했다**는 뜻 하나다 — 회선이 끊겼거나, Cloudflare 로그인이 풀려
     * 리다이렉트를 CORS 가 막았거나, IP 주소로 붙었는데 Tailscale 이 꺼졌거나. 어느 쪽인지는 위 `noteFetchFailure`
     * 가 한 번 더 두드려 가려 준다(풀렸으면 띠가 선다). 여기서는 그 셋을 한 줄로 말하고 새로고침을 권한다.
     */
    if (e instanceof TypeError) {
      throw new Error(
        "서버에 닿지 못했습니다 — 회선이 끊겼거나 로그인이 풀렸을 수 있습니다. 새로고침해 보세요 (IP 주소로 붙었다면 Tailscale 이 켜져 있는지)",
      );
    }
    throw e;
  } finally {
    /*
     * 끝났으면 묶음에서 뺀다. 안 빼면 종목을 옮길 때마다 지도가 자라 **그 자체가 샘**이 된다
     * (끊을 일도 없는 것을 들고 있게 된다).
     */
    if (ctrl && code) {
      const set = perCode.get(code);
      if (set) {
        set.delete(ctrl);
        if (set.size === 0) perCode.delete(code);
      }
    }
  }
}

/**
 * **서버가 바쁘면 스스로 다시 묻는다** (2026-10-07 밤).
 *
 * 벤티지: "느려지는 순간이 있으면 뭔가 조치라도 할수이ㅆ게 해줘야지."
 *
 * 서버에 과부하 관문이 생기면서, 몰릴 때 카드가 「서버가 많이 바쁩니다」로 끝나 버렸다.
 * 그런데 그건 **몇 초 뒤면 되는 일**이다 — 사람에게 다시 누르라고 시킬 까닭이 없다.
 * 503(과부하)일 때만 조용히 다시 묻는다. 서너 번 안에 대개 채워진다.
 *
 * ⚠️ **503 일 때만**이다. 400·404·500 은 다시 물어도 같은 답이고, 재시도하면 고장을
 * 숨기면서 서버만 더 때린다.
 * ⚠️ 간격을 벌리고 **흔들어 준다**(jitter) — 카드 열 장이 같은 박자로 다시 물으면
 * 그 자체가 또 한 번의 몰림이 된다.
 */
const BUSY_WAITS_MS = [900, 2200, 4500];

/**
 * **같은 GET 이 동시에 두 번 나가지 않게** (2026-10-14).
 *
 * 벤티지: "넓게 보기 하면서 처음 로딩할 때 시간이 꽤 걸리거든? 지연되는 원인이 있는지
 * 확인하고 개선 포인트 좀 잡아 봐."
 *
 * 재 보니 **넓게 보기는 원인이 아니었다** — 켜고 끄고 재면 요청 수가 46 대 48 로 오히려
 * 하나 적다. 진짜 원인은 종목상세가 열릴 때 **서로 다른 28개 요청을 한꺼번에 쏘는 것**이다.
 * 브라우저는 한 출처에 6개만 동시에 보내므로 다섯 줄로 줄을 서고, 각자 키움을 300~800ms
 * 기다리니 마지막 응답이 3초에 닿는다.
 *
 * 그중 **같은 주소를 두세 번 부르는 것**이 있었다(일봉 3곳·KRX 지표 2곳·거래소별 2곳·
 * 칸 순서 2곳). 서로 다른 컴포넌트가 저마다 필요해서 부르는 것이라 어느 한쪽을 지울 수는
 * 없다 — 대신 **이미 날아가 있는 요청이면 그 약속을 같이 쓴다.** 호출하는 쪽은 아무것도
 * 안 바뀌고, 줄에서 자리 몇 개가 빈다.
 *
 * ⚠️ 끝나면 즉시 지운다. 결과를 들고 있으면 그건 캐시가 되고, **HTS 에서 낡은 값은
 * 안 보여 주는 것보다 나쁘다**(서비스 워커에 적어 둔 것과 같은 이유). 「지금 날아가는
 * 중인 것만」 합친다.
 */
const inFlightGet = new Map<string, Promise<unknown>>();

function getJson<T = RawRecord>(path: string): Promise<T> {
  const hit = inFlightGet.get(path);
  if (hit) return hit as Promise<T>;
  const p = getJsonOnce<T>(path).finally(() => {
    inFlightGet.delete(path);
  });
  inFlightGet.set(path, p);
  return p;
}

async function getJsonOnce<T = RawRecord>(path: string): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    const res = await req(path);
    const body = (await res.json()) as T & { error?: string; 과부하?: boolean };
    if (res.ok) return body;
    const busy = res.status === 503 && Boolean((body as { 과부하?: boolean }).과부하);
    if (busy && tries < BUSY_WAITS_MS.length) {
      const base = BUSY_WAITS_MS[tries];
      await new Promise((r) => setTimeout(r, base + Math.random() * base * 0.6));
      continue;
    }
    const message = (body as { error?: string }).error ?? `요청 실패 (${res.status})`;
    throw new Error(busy ? `${message} (${tries + 1}번 시도함)` : message);
  }
}

async function postJson<T = RawRecord>(path: string, body?: unknown): Promise<T> {
  const res = await req(path, {
    method: "POST",
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const parsed = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error((parsed as { error?: string }).error ?? `요청 실패 (${res.status})`);
  }
  return parsed;
}

async function patchJson<T = RawRecord>(path: string, body?: unknown): Promise<T> {
  const res = await req(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const parsed = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error((parsed as { error?: string }).error ?? `요청 실패 (${res.status})`);
  return parsed;
}

async function putJson<T = RawRecord>(path: string, body?: unknown): Promise<T> {
  const res = await req(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const parsed = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error((parsed as { error?: string }).error ?? `요청 실패 (${res.status})`);
  return parsed;
}

/**
 * 주문 전용 POST — `X-VNTG-Order` 헤더가 붙는다 (2026-09-03).
 *
 * 서버는 이 헤더가 없으면 404 를 준다. 다른 사이트에 심어 둔 폼이 내 로그인 세션으로
 * 주문을 던지는 길(CSRF)을 막는 가장 값싼 문이다 — 폼은 이 헤더를 못 붙인다.
 */
async function orderPost<T = RawRecord>(path: string, body?: unknown): Promise<T> {
  const res = await req(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-VNTG-Order": "1" },
    body: JSON.stringify(body ?? {}),
  });
  const parsed = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    /*
     * 서버는 주문 세션이 없으면 일부러 404 「not found」를 준다 — 주문 기능이 있다는
     * 것 자체를 밖에 안 알리려고. 하지만 **그 말이 화면에 그대로 뜨면** 사용자는
     * 취소 버튼이 고장 난 줄 안다(2026-09-08). 여기서 사람 말로 바꾼다.
     */
    if (res.status === 404) throw new Error("주문 세션이 닫혔습니다 — 주문 메뉴를 다시 열어 주세요");
    throw new Error((parsed as { error?: string }).error ?? `요청 실패 (${res.status})`);
  }
  return parsed;
}

async function deleteJson<T = RawRecord>(path: string): Promise<T> {
  const res = await req(path, { method: "DELETE" });
  const parsed = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error((parsed as { error?: string }).error ?? `요청 실패 (${res.status})`);
  }
  return parsed;
}

export interface StockSearchResult {
  code: string;
  name: string;
  marketName: string;
}

export type FlowSubject = "foreign" | "inst" | "mainInst" | "combined" | "foreignMain";

export const FLOW_SUBJECTS: { key: FlowSubject; label: string; short: string }[] = [
  { key: "combined", label: "합산(외국인+기관)", short: "합산" },
  { key: "foreign", label: "외국인", short: "외국인" },
  { key: "inst", label: "기관계", short: "기관" },
  { key: "mainInst", label: "메인기관(투신+연기금+사모)", short: "메인기관" },
  { key: "foreignMain", label: "외국인+메인기관", short: "외인+메인" },
];

export interface AlgoConfig {
  candidateSort: "1" | "2" | "3";
  topN: number;
  periods: number[];
  maPeriods: number[];
  requirePriceAboveMa: boolean;
  minChangeRate: number | null;
  maxChangeRate: number | null;
  minPrice: number | null;
  maxPrice: number | null;
}

export interface AlgoResult {
  code: string;
  name: string;
  market: "코스피" | "코스닥";
  curPrc: number;
  fluRt: number;
  net: Record<FlowSubject, Record<string, number>>;
  pass: Record<FlowSubject, boolean>;
  trendPass: boolean | null;
  ma: Record<string, number> | null;
}

export interface AlgoJob {
  status: "running" | "done" | "error";
  total: number;
  done: number;
  results: AlgoResult[];
  error?: string;
  config: AlgoConfig;
  usedPreviousDay: boolean;
}

/* ── 로그인 (2026-08-29) ─────────────────────────────────────────────────── */

export type OtpMethod = "email" | "totp";

export interface AuthState {
  enabled: boolean;
  authed: boolean;
  knownDevice: boolean;
  mailReady: boolean;
  otpForNewDevice: boolean;
  otpMethod: OtpMethod;
  username: string;
}

/** 서버가 어디까지 열려 있나 — 설정 화면의 「문단속」 칸 */
export interface DoorState {
  corsRestricted: boolean;
  corsOrigins: string[];
  loopbackOnly: boolean;
  bindHost: string;
  /** 루프백 말고 더 연 주소 — Cloudflare 장애 때 쓸 tailnet 우회로 (2026-09-23) */
  extraHosts?: string[];
}

export interface AuthDevice {
  id: string;
  name: string;
  ua: string;
  addedAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface AuthConfigView {
  enabled: boolean;
  username: string;
  hasPassword: boolean;
  isFirstPassword: boolean;
  sessionHours: number;
  otpForNewDevice: boolean;
  otpMethod: OtpMethod;
  totpReady: boolean;
  mailReady: boolean;
  mailTo: string;
  devices: AuthDevice[];
  door: DoorState;
}

/** 비밀번호가 맞았지만 처음 보는 기기라 6자리를 더 받아야 하는 상태 */
export interface LoginNeedsOtp {
  ok: false;
  otpRequired: true;
  method: OtpMethod;
  ticket: string;
  /** 어디로 보냈는지 — 가려서 보여 준다 */
  sentTo: string;
}

/* ── 지금 시장의 화제 (2026-08-30) ──────────────────────────────────────── */

export type PulseWindow = "overnight" | "now" | "today";

/** 지금 — 뉴스와 채널을 시각 하나로 섞은 줄 (2026-11-26) */
export interface FeedItem {
  kind: "news" | "channel";
  at: string;
  title: string;
  from: string;
  /** 채널만 — 방 id. 고른 방은 이름이 아니라 이것으로 적는다(이름은 바뀐다) */
  fromId?: string;
  link: string;
  body: string;
  category?: string;
  major?: boolean;
}

export interface NewsFeed {
  items: FeedItem[];
  /** 「조용한 것」과 「못 받은 것」을 가르는 수 */
  newsCount: number;
  /** 그중 **주요뉴스**(네이버 편집자가 추린 목록)에 있던 건수 (2026-11-29) */
  majorCount: number;
  /** 갈래마다 몇 건 얻었고 막혔는지 — 숫자가 줄었을 때 까닭을 말할 수 있어야 한다 */
  sources: { cat: string; label: string; got: number; pages: number; error: string | null }[];
  channelCount: number;
  /** 상한에 걸려 못 받은 수 — 「조용한 것」과 「잘린 것」을 가른다 (2026-11-30) */
  dropped?: { news: number; channel: number };
  minutes: number;
  at: string;
}

export interface PulseItem {
  term: string;
  kind: string;
  /** 어디서 떴나 — 양쪽이 제일 값지다 */
  where: "both" | "channel" | "news";
  buzzCount: number;
  newsCount: number;
  /** 몇 개 방 / 몇 개 매체 */
  sources: number;
  score: number;
  buzzRatio: number;
  newsRatio: number;
  fresh: boolean;
  codes: string[];
  quote: string | null;
  quoteFrom: string | null;
  /** 사건으로 묶은 뒤 (2026-12-29) — 옛 서버면 없다 */
  terms?: string[];
  presses?: number;
  rooms?: number;
  posts?: { kind: "news" | "channel"; title: string; from: string; link: string; at: string }[];
}

export interface TopicPulse {
  /**
   * 코드 → 종목명 (2026-09-09). 여태 코드만 왔고 화면이 그걸 그대로 찍었다 —
   * 「227950」 으로는 무슨 종목인지 알 수가 없다. 서버가 전종목 캐시에서 붙여 준다.
   */
  names?: Record<string, string>;
  window: PulseWindow;
  hours: number;
  /** 「지금 무슨 일인가」 한 문장 */
  headline: string;
  /** 그 문장의 근거 */
  detail: string;
  hot: boolean;
  items: PulseItem[];
  health: {
    channelReady: boolean;
    newsReady: boolean;
    baselineDays: number;
    channelTotal: number;
    newsArticles: number;
  };
  at: string;
}

/* ── 버즈·키워드 알고리즘 설정 (2026-08-30) ─────────────────────────────── */

/** 실시간 연결 상태 (2026-08-31) — 「연결됨인데 값이 안 온다」를 눈으로 보려고 */
export interface RealtimeStatus {
  enabled: boolean;
  state: string;
  healthy: boolean;
  lastSeen: string | null;
  subscribed: number;
  keys: number;
  regErrors: { at: string; code: number; msg: string }[];
}
export interface RealtimeStoreInfo {
  day: string;
  keys: number;
  points: number;
  pending: number;
  types: Record<string, number>;
}

/** 데이터 보관 현황 (2026-08-31) */
export interface DataCatStat {
  key: string;
  label: string;
  what: string;
  kind: "daily" | "append" | "single";
  bytes: number;
  files: number;
  oldest: string | null;
  newest: string | null;
  keepDays: number | null;
  defaultKeep: number | null;
  byAge: { d7: number; d30: number; d90: number; d365: number; older: number };
  /** 지금 설정대로 자르면 빠질 용량 */
  prunable: number;
  perDay: number;
  perDayEstimated?: boolean;
  afterYear?: number;
  rebuildable?: boolean;
}
/**
 * 일별 원장 현황 (2026-09-01).
 *
 * 벤티지: "2년 되는날 나한테 알려줘 리셋할건지 백업할건지 말야."
 * 알림은 텔레그램으로 가지만 **눈으로 볼 데도** 있어야 한다.
 */
export interface LedgerStatus {
  codes: number;
  bytes: number;
  /** 가장 긴 원장이 며칠치인가 */
  maxDays: number;
  /** 종목별 일수의 중앙값 */
  medDays: number;
  from: string;
  to: string;
  /** 보관 한도(거래일) */
  keep: number;
  fullPct: number;
  /** 자동 삭제가 켜져 있나 */
  trim: boolean;
  /** 한도에 닿았나 — 사람이 정해야 한다 */
  atLimit: boolean;
}

/**
 * 수집 회차 하나 — 언제 성공했고 언제 실패했나.
 *
 * `status: "running"` 인 채로 남은 회차는 **그때 죽은 것**이다. 41분짜리라
 * 그 사이 서버가 재시작되면(배포·미니PC 재부팅) 작업이 통째로 죽는데,
 * 진행률은 메모리라 아무 흔적이 없었다.
 */
export interface CollectRun {
  day: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "done" | "error";
  done: number;
  total: number;
  fails: number;
  added: Record<string, number>;
  error?: string;
  manual?: boolean;
}

/** 마감 뒤 파이프라인의 한 단계 */
export interface StepResult {
  key: string;
  label: string;
  ok: boolean;
  ms: number;
  note?: string;
  error?: string;
  /** 이 단계가 끝난 시각 (2026-09-08) */
  at?: string;
}

/** 지금 도는 단계의 진행 — 창구가 있는 단계(①②⑤⑨)만 */
export interface StepProgress {
  key: string;
  label: string;
  done: number;
  total: number;
  note?: string;
}

export interface AfterCloseRun {
  day: string;
  startedAt: string;
  finishedAt?: string;
  running: boolean;
  /** 지금 어느 단계인가 */
  at?: string;
  /** 지금 어느 단계인가 — 열쇠 */
  atKey?: string;
  steps: StepResult[];
  reason?: string;
  stepNo?: number;
  stepTotal?: number;
  progress?: StepProgress | null;
}

export interface CollectProgress {
  running: boolean;
  done: number;
  total: number;
  added: Record<string, number>;
  fails: number;
  startedAt: string;
  finishedAt?: string;
  at?: string;
}

export interface DataReport {
  dir: string;
  cats: DataCatStat[];
  otherBytes: number;
  totalBytes: number;
  prunableBytes: number;
  /** 하루 증가 합 · 1년 뒤 예상 합 */
  perDayBytes: number;
  afterYearBytes: number;
  disk: { free: number; total: number } | null;
}

/** 네이버에서 스스로 긁어오는 일들 (2026-08-30) */
export interface NaverSyncJob {
  key: string;
  label: string;
  what: string;
  when: string;
  /** 「몇 분마다」가 뜻이 있는 일인가 — 아니면 주기 칸을 안 보여 준다 */
  periodic: boolean;
}
export interface NaverSyncConfig {
  jobs: NaverSyncJob[];
  off: string[];
  periodMin: Record<string, number | undefined>;
  state: Record<string, { at?: string; msg?: string; ok?: boolean } | undefined>;
}

export interface BuzzConfig {
  zMin: number;
  minCount: number;
  fullSources: number;
  singleSourcePenalty: number;
  buzzWindowHours: number;
  baselineDays: number;
  timeOfDay: boolean;
}

/* ── 버즈 대시보드 (2026-08-30) ─────────────────────────────────────────── */

export type BuzzKind = "theme" | "myTheme" | "stock" | "event" | "entity";

export interface BuzzBoardRow {
  term: string;
  kind: BuzzKind;
  recent: number;
  baseline: number;
  ratio: number;
  /** 몇 개의 방에서 나왔나 — 한 방이 떠드는 것과 여러 방이 말하는 것은 다르다 */
  channels: number;
  /** 뜻밖의 정도 — (지금−평소)/√(평소+1). 정렬과 판정의 기준 */
  z: number;
  /** 채널 서명으로 판정해 깎은 몫(0~1) — 0.8 이면 언급의 80%가 그 방들의 버릇이었다 */
  boilerplate: number;
  /** 알림 문턱을 넘었나 */
  alerted: boolean;
  codes: string[];
}

export interface BuzzBoard {
  windowHours: number;
  baselineDays: number;
  rows: BuzzBoardRow[];
  total: number;
  byHour: { hour: number; count: number }[];
  /** 지금 걸려 있는 진짜 문턱 — 건수와 뜻밖의 정도(z) */
  threshold: { minCount: number; zMin: number };
  reader: boolean;
  at: string;
}

export interface BuzzTermDetail {
  term: string;
  kind: BuzzKind | null;
  codes: string[];
  hourly: { at: string; count: number }[];
  daily: { day: string; count: number }[];
  channels: { name: string; count: number }[];
  /** full — 주요 채널 아카이브에서 전문을 찾아 바꿔 넣은 것 (2026-08-31) */
  samples: { at: string; channel: string; text: string; link: string; full?: boolean }[];
}

/* ── 뉴스 키워드 흐름 (2026-08-30) ──────────────────────────────────────── */

export type KeywordKind = "theme" | "myTheme" | "stock" | "event" | "entity" | "new";

export interface KeywordHit {
  term: string;
  kind: KeywordKind;
  /** 고른 창 안의 언급 수 */
  recent: number;
  /** 같은 길이의 평소 언급 수 */
  baseline: number;
  /** recent / baseline — **이 값이 이 화면의 요점**이다 */
  ratio: number;
  /** 기준선이 사실상 0이었나 — 처음 보는 말 */
  fresh: boolean;
  codes: string[];
  /** inTitle — 제목에서 걸렸나 (2026-08-31) */
  samples: { title: string; link: string; press: string; at: string; inTitle?: boolean }[];
  /** 종목 낱말이면 지금 등락률 — 이미 오른 뒤인지 */
  changeRate?: number;
  /** 몇 개 매체가 썼나 — 한 매체가 열 번 쓴 것과 열 매체가 한 번씩은 다르다 */
  presses: number;
  /** 뜻밖의 정도 — (지금−평소)/√(평소+1) */
  z: number;
  /** 텔레그램 채널에서도 급증했나. null = 채널 쪽이 아직 판단할 수 없음 */
  buzzRatio: number | null;
}

export interface KeywordFlow {
  windowMin: number;
  articles: number;
  hits: KeywordHit[];
  baselineDays: number;
  timeline: { minute: string; count: number }[];
  buzzReady: boolean;
  updatedAt: string;
}

/** 지금 날아가 있는 해외 관심종목 요청 — 겹쳐 부르는 화면들이 같이 쓴다 (2026-09-08) */
let usWatchInFlight: Promise<UsWatchResult> | null = null;

export const api = {
  /* 정보 탭이 「서버가 켜진 지」를 여기서 본다 (2026-09-04) */
  health: () =>
    getJson<{ ok: boolean; startedAt: string; uptimeSec: number }>("/api/health"),

  /* 버즈 대시보드 (2026-08-30) — 문턱과 무관하게 전부 본다 */
  /** 네 브리핑 화면이 같은 문장을 쓰게 하는 자리 */
  /** 지금 — 뉴스+채널 한 줄 (2026-11-26) */
  newsFeed: (minutes = 180) => getJson<NewsFeed>(`/api/feed/news/feed?minutes=${minutes}`),
  topicPulse: (w: PulseWindow) => getJson<TopicPulse>(`/api/signal/topic-pulse?window=${w}`),

  buzzConfig: () => getJson<BuzzConfig>("/api/signal/buzz/config"),
  buzzConfigSave: (patch: Partial<BuzzConfig>) =>
    putJson<BuzzConfig>("/api/signal/buzz/config", patch),

  buzzBoard: (hours: number) => getJson<BuzzBoard>(`/api/signal/buzz/board?hours=${hours}`),
  buzzTerm: (term: string) =>
    getJson<BuzzTermDetail>(`/api/signal/buzz/term/${encodeURIComponent(term)}`),

  keywordFlow: (windowMin: number) =>
    getJson<KeywordFlow>(`/api/news-keywords/flow?window=${windowMin}`),
  keywordCollect: () =>
    postJson<{ articles: number; terms: number }>("/api/news-keywords/collect"),

  realtimeStatus: () => getJson<RealtimeStatus>("/api/realtime/status"),
  realtimeStoreInfo: () => getJson<RealtimeStoreInfo>("/api/realtime/store"),

  dataReport: () => getJson<DataReport>("/api/data"),
  dataKeep: (key: string, days: number | null) =>
    postJson<DataReport>(`/api/data/${key}/keep`, { days }),
  /** 지난 로그 압축 — 지우기 전에 줄인다 (실측 4.2:1) */
  dataCompress: () =>
    postJson<{ done: number; saved: number; report: DataReport }>("/api/data/compress", {}),
  /** 일별 원장 현황 — 며칠치 쌓였나 · 한도까지 얼마나 · 지금 수집 중인가 */
  dataLedger: () =>
    getJson<{ ledger: LedgerStatus; collect: CollectProgress; history: CollectRun[] }>(
      "/api/data/ledger",
    ),
  /** 실패한 날 다시 수집 — 그날 값이 아니라 「지금 다시 받아 빈 곳을 메운다」 */
  /**
   * **마감 뒤 파이프라인** — 손으로 돌린다. `steps` 를 주면 그 단계만.
   *
   * 일봉 → 원장 → 장세 → 추적기 → 슈퍼신호등 → 신호등 분석 → 표본 순서다.
   * 앞의 것이 뒤의 것의 바탕이라, 순서를 지켜야 제 값이 난다.
   */
  afterCloseRun: (steps?: string[]) =>
    postJson<{ started: boolean; status: AfterCloseRun | null }>("/api/signal/after-close", {
      steps,
    }),
  afterCloseStatus: () =>
    getJson<{
      status: AfterCloseRun | null;
      /** 최근 회차 — 새 것부터. 파일이라 서버가 다시 떠도 남는다 (2026-09-08) */
      history?: AfterCloseRun[];
      /** 단계별 마지막 성적 — 줄마다 「언제 · 성공 · 몇 건」을 다는 데 쓴다 */
      lastByStep?: Record<string, StepResult & { day: string }>;
      historyError?: string;
    }>("/api/signal/after-close"),
  dataLedgerCollect: () =>
    postJson<{ started: boolean; progress: CollectProgress }>("/api/data/ledger/collect", {}),
  dataPrune: () =>
    postJson<{ removed: number; bytes: number; report: DataReport }>("/api/data/prune"),

  naverSync: () => getJson<NaverSyncConfig>("/api/naver-sync"),
  naverSyncEnable: (key: string, on: boolean) =>
    postJson<NaverSyncConfig>(`/api/naver-sync/${key}/enabled`, { on }),
  naverSyncPeriod: (key: string, min: number | null) =>
    postJson<NaverSyncConfig>(`/api/naver-sync/${key}/period`, { min }),
  naverSyncRun: (key: string) =>
    postJson<{ ok: boolean; msg: string; config: NaverSyncConfig }>(
      `/api/naver-sync/${key}/run`,
    ),

  authState: () => getJson<AuthState>("/api/auth/state"),
  /**
   * 로그인. 던지지 않고 **결과를 돌려준다** — 「비밀번호가 틀렸다」는 예외가 아니라
   * 정상적인 답이고, 화면은 그걸 칸 아래에 적어야지 오류로 터뜨리면 안 된다.
   */
  login: async (
    username: string,
    password: string,
  ): Promise<{ ok: true } | LoginNeedsOtp | { ok: false; error: string }> => {
    const res = await req("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    return (await res.json()) as { ok: true } | LoginNeedsOtp | { ok: false; error: string };
  },
  loginOtp: async (
    ticket: string,
    code: string,
    deviceName: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const res = await req("/api/auth/otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket, code, deviceName }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  },
  logout: () => postJson<{ ok: boolean }>("/api/auth/logout"),

  /* 비밀번호 찾기 — 이 둘도 던지지 않고 결과를 돌려준다(로그인 칸 안에서 쓴다) */
  authForgot: async (): Promise<{
    ok: boolean;
    ticket?: string;
    sentTo?: string;
    error?: string;
  }> => {
    const res = await req("/api/auth/forgot", { method: "POST" });
    return (await res.json()) as { ok: boolean; ticket?: string; sentTo?: string; error?: string };
  },
  authReset: async (
    ticket: string,
    code: string,
    next: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const res = await req("/api/auth/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket, code, next }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  },

  mcpKey: () => getJson<McpKeyState>("/api/mcp-key"),
  mcpKeyCreate: () => postJson<{ key: string }>("/api/mcp-key"),
  mcpKeyDelete: () => deleteJson<{ ok: boolean }>("/api/mcp-key"),
  river: () => getJson<RiverState>("/api/river"),
  riverJournal: (date: string) => getJson<{ day: RiverDay | null }>(`/api/river/journal/${date}`),
  riverSwitch: (area: string, on: boolean) => putJson<RiverState>("/api/river/switch", { area, on }),
  riverUndo: (id: string, force: boolean) => postJson<RiverState>(`/api/river/undo/${id}`, { force }),
  riverPlanDelete: (id: string) => deleteJson<RiverState>(`/api/river/plan/${id}`),
  authConfig: () => getJson<AuthConfigView>("/api/auth/config"),
  authSetPassword: (current: string, next: string) =>
    postJson<{ ok: boolean }>("/api/auth/password", { current, next }),
  authSetUsername: (username: string) =>
    postJson<AuthConfigView>("/api/auth/username", { username }),
  authEnable: (on: boolean) => postJson<{ ok: boolean }>("/api/auth/enable", { on }),
  authOptions: (o: { sessionHours?: number; otpForNewDevice?: boolean; otpMethod?: OtpMethod }) =>
    putJson<AuthConfigView>("/api/auth/options", o),
  authRemoveDevice: (id: string) =>
    deleteJson<AuthConfigView>(`/api/auth/device/${encodeURIComponent(id)}`),
  authRevokeAll: () => postJson<{ ok: boolean }>("/api/auth/revoke-all"),

  /* 구글 OTP 등록 — begin 으로 키를 받아 앱에 넣고, confirm 으로 확인해야 켜진다 */
  authTotpBegin: () => postJson<{ secret: string; uri: string }>("/api/auth/totp/begin"),
  authTotpConfirm: (code: string) => postJson<AuthConfigView>("/api/auth/totp/confirm", { code }),
  authTotpClear: () => deleteJson<AuthConfigView>("/api/auth/totp"),
  authTotpNow: () => getJson<{ code: string }>("/api/auth/totp/now"),
  accountSummary: () => getJson("/api/account/summary"),
  /**
   * 복기노트 제목줄 — 당일 손익·총평가손익·예탁자산 (2026-11-30).
   * `holdings` 와 같은 TR 이지만 숫자 넷만 받는다.
   */
  journalHead: () =>
    getJson<{
      todayPnl: number | null;
      todayRate: number | null;
      totalPnl: number | null;
      totalRate: number | null;
      assets: number | null;
    }>("/api/account/journal-head"),
  accountDeposit: () => getJson("/api/account/deposit"),
  holdings: () => getJson("/api/account/holdings"),
  /** 보유 집중도 — 업종·내 테마별 비중 (2026-08-27) */
  accountConcentration: () =>
    getJson<{
      total: number;
      stocks: {
        code: string;
        name: string;
        value: number;
        weight: number;
        sector: string;
        themes: string[];
      }[];
      bySector: { name: string; value: number; count: number; weight: number }[];
      byTheme: { name: string; value: number; count: number; weight: number }[];
    }>("/api/account/concentration"),
  manualBrokers: () => getJson<{ brokers: string[] }>("/api/account/manual/brokers"),
  manualAccounts: () => getJson<{ accounts: EvaluatedAccount[] }>("/api/account/manual"),
  /** 수동 계좌의 총 잔액 흐름 — 계좌 id 마다 하루 한 점 (2026-09-14) */
  manualHistory: () => getJson<{ history: Record<string, ManualPoint[]> }>("/api/account/manual/history"),
  manualAccountAdd: (broker: string, name: string) =>
    postJson<{ accounts: EvaluatedAccount[] }>("/api/account/manual", { broker, name }),
  /** 계좌 차례 — id 를 보이고 싶은 순서대로 (2026-09-16) */
  /**
   * CSV 로 수동계좌 한꺼번에 들여오기 (2026-10-07). `dryRun` 이면 **무엇이 바뀌는지만** 받는다 —
   * 사람이 보고 나서 적용한다.
   */
  manualImport: (csv: string, mode: "merge" | "replace", dryRun: boolean) =>
    postJson<{ plan: ManualImportPlan; accounts?: EvaluatedAccount[] }>("/api/account/manual/import", { csv, mode, dryRun }),
  manualAccountOrder: (ids: string[]) => putJson<{ accounts: EvaluatedAccount[] }>("/api/account/manual/order", { ids }),
  manualAccountRemove: (id: string) =>
    deleteJson<{ accounts: EvaluatedAccount[] }>(`/api/account/manual/${id}`),
  /** anchor "total" 이면 총자산을 붙박이로 둔다 — 예수금이 주식평가액을 따라 저절로 (2026-09-08) */
  manualAccountCash: (id: string, cash: number, anchor: "cash" | "total" = "cash") =>
    putJson<{ accounts: EvaluatedAccount[] }>(`/api/account/manual/${id}/cash`, { cash, anchor }),
  /** 입금·출금 — 양수면 들어온 돈, 음수면 뺀 돈 (2026-09-14) */
  manualDeposit: (id: string, delta: number) =>
    postJson<{ accounts: EvaluatedAccount[] }>(`/api/account/manual/${id}/deposit`, { delta }),
  manualHoldingAdd: (id: string, h: { code: string; name: string; avgPrice: number; qty: number; boughtAt?: string }) =>
    postJson<{ accounts: EvaluatedAccount[] }>(`/api/account/manual/${id}/holdings`, h),
  manualHoldingRemove: (id: string, code: string) =>
    deleteJson<{ accounts: EvaluatedAccount[] }>(`/api/account/manual/${id}/holdings/${code}`),
  /** 코스피200 선물 투자자별 순매수(계약) — 네이버. 키움엔 없는 값 */
  futuresFlow: (days = 30) =>
    getJson<{ days: { date: string; individual: number; foreign: number; institution: number }[] }>(
      `/api/market/futures-flow?days=${days}`,
    ),
  /** ETF 구성종목 — ETF 가 아니면 {etf:false}. 구성은 네이버, 과세·NAV·추적오차는 키움 병합 */
  etfInfo: (code: string) =>
    getJson<{
      etf: boolean;
      name?: string;
      issuer?: string;
      baseIndex?: string;
      fee?: number | null;
      nav?: number | null;
      deviation?: number | null;
      /** "비과세" | "보유기간과세" — 키움 ka40002. 퇴직연금 세금 판단용 */
      taxType?: string;
      /** 추적오차율(%) — 키움 ka40004 */
      traceErr?: number | null;
      constituents?: { code: string; name: string; weight: number | null }[];
      sectors?: { name: string; weight: number }[];
    }>(`/api/market/etf/${code}`),
  /** ETF 전체 시세 — ka40004, 서버 3분 캐시. 괴리율은 서버가 (현재가−NAV)/NAV 로 계산 */
  etfList: (fresh = false) => getJson<{ rows: EtfListRow[]; at: number }>(`/api/etf/list${fresh ? "?fresh=1" : ""}`),
  /* ETF 분석 묶음 (2026-09-17, etfFlow.ts) — 일봉 캐시라 조회는 거의 0. fresh 는 카드 ↻(30초 지난 캐시만 버림) */
  /** 국내 ETF 자금흐름 — 대표 ETF 30여 개의 1·5·20일 등락과 거래대금 배수 */
  etfFlow: (fresh = false) => getJson<{ at: number; rows: EtfFlowRow[]; note: string; asOf: "오늘" | "어제" }>(`/api/etf/flow${fresh ? "?fresh=1" : ""}`),
  /* 전체 보기 — 거래대금 상위 N. pending 은 아직 일봉을 못 받아 배수가 빈 수 */
  etfFlowAll: (limit?: number) =>
    getJson<{ rows: EtfFlowRow[]; pending: number; note: string; asOf: "오늘" | "어제" }>(
      `/api/etf/flow-all${limit ? `?limit=${limit}` : ""}`,
    ),
  /* 테마 자금흐름 — ETF 와 같은 잣대의 네이버 테마 판. 조회 0회 */
  themeFlow: (market: "kr" | "etf" = "kr") =>
    getJson<{ at: string; rows: ThemeFlowRow[]; note: string }>(`/api/market/theme-flow/${market}`),
  /** 레버리지·인버스 심리 — 인버스(+곱버스) ÷ 레버리지 거래대금, 20일 */
  etfSentiment: (fresh = false) => getJson<{ at: number; sides: EtfSentimentSide[]; note: string }>(`/api/etf/sentiment${fresh ? "?fresh=1" : ""}`),
  /** 이 미국 종목을 담은 국내 ETF — 영문명으로 맞춘다. 비중은 모름 (2026-12-06) */
  etfUsHolders: (symbol: string) =>
    getJson<{ holders: EtfHolder[]; builtAt: string; scanned: number; englishName: string }>(`/api/etf/us-holders/${encodeURIComponent(symbol)}`),
  /** 이 종목을 담은 ETF — 서버 역인덱스(파일)를 읽는다. 조회 0회 */
  etfHolders: (code: string) =>
    getJson<{ holders: EtfHolder[]; builtAt: string; scanned: number }>(`/api/etf/holders/${code}`),
  /* VNTG 방 뷰어 (2026-08-27) — 봇이 보낸 방들을 브라우저에서 텔레그램처럼 */
  tgRooms: () => getJson<{ rooms: TgRoom[] }>("/api/tg-feed/rooms"),
  tgRoom: (ch: string, limit = 120) =>
    getJson<{ channel: string; label: string; messages: TgMsg[]; readAt: string }>(
      `/api/tg-feed/room/${ch}?limit=${limit}`,
    ),
  tgRoomRead: (ch: string) => postJson<{ ok: boolean }>(`/api/tg-feed/room/${ch}/read`, {}),
  tgStar: (channel: string, m: TgMsg) =>
    postJson<{ starred: boolean }>("/api/tg-feed/star", { channel, ...m }),
  tgStars: () => getJson<{ stars: TgStar[] }>("/api/tg-feed/stars"),
  /** 슈퍼신호등 배지용 — 마지막 수집일 + 당일 상승/하락 수 + 추적 종목 목록(가벼움) */
  signalSuperStatus: () =>
    getJson<{
      lastRunDate: string | null;
      up: number | null;
      down: number | null;
      stocks: { code: string; name: string }[];
    }>("/api/signal/super/status"),
  /** 데일리 리포트 최신 발행분 — 사이드바 N 배지용 */
  reportStatus: () => getJson<{ latest: string | null }>("/api/report/status"),
  /** 알림 점검 — 갈래별 켜짐·방·마지막 발송 (2026-08-27) */
  alertHealth: () => getJson<AlertHealth>("/api/settings/alert-health"),
  /** 밤사이 버즈 — 채널 언급 급증 (장전 브리핑룸) */
  buzz: () =>
    getJson<{
      hits: {
        term: string;
        kind: "theme" | "myTheme" | "stock" | "event" | "entity";
        recent: number;
        baseline: number;
        ratio: number;
        codes: string[];
        samples: { at: string; channel: string; text: string; link: string }[];
      }[];
      baselineDays: number;
      topToday: { term: string; kind: string; recent: number }[];
      /** 문턱에 못 미친 것들 — 「왜 안 오나」의 답 (2026-08-30) */
      nearMiss?: {
        term: string;
        kind: string;
        recent: number;
        baseline: number;
        ratio: number;
      }[];
      /** 지금 걸려 있는 문턱 */
      threshold?: { minCount: number; zMin: number };
      windowHours: number;
      at: string;
      /** 살아 있나 — 「안 온다」가 고장인지 조용한 것인지 (2026-08-27) */
      health?: {
        reader: boolean;
        todayCount: number;
        days: number;
        lastCollect: string | null;
        needDays: number;
      };
    }>("/api/signal/buzz"),
  /** 호가창 — 종목 상세·종목분석이 같은 것을 쓴다 */
  /** 거래원 — 부를 때마다 시계열이 한 점씩 쌓인다 */
  /** 종목별 프로그램매매 (일자별) — 단위 백만원 */
  programTradesByStock: (code: string) => getJson<RawRecord>(`/api/market/program/${code}`),
  brokerFlow: (code: string) => getJson<BrokerFlow>(`/api/market/broker-flow/${code}`),
  orderBook: (code: string) => getJson<OrderBook>(`/api/market/orderbook/${code}`),
  stockInfo: (code: string) => getJson(`/api/market/info/${code}`),
  quote: (code: string) => getJson(`/api/market/quote/${code}`),
  /** 내 체결 — 차트 복기 (2026-09-10). 최근 days 일 */
  myTrades: (code: string, days = 365) =>
    getJson<{ trades: TradeFill[]; from: string | null; to: string | null; days: number; sync: { at: string; day: string; count: number; error?: string } | null }>(
      `/api/market/trades/${code}?days=${days}`,
    ),
  myTradesSync: (days = 3) => postJson<{ count: number }>("/api/market/trades/sync", { days }),
  dailyChart: (code: string) => getJson(`/api/market/chart/daily/${code}`),
  /** 체결금액대별 매매비중 — 소액이 사고 고액이 팔면 개인이 받는 중이다 */
  tradeSize: (code: string) =>
    getJson<{ rows: TradeSizeRow[] }>(`/api/market/trade-size/${code}`),
  opinion: (code: string) => getJson<OpinionSummary>(`/api/market/opinion/${code}`),
  weeklyChart: (code: string) => getJson(`/api/market/chart/weekly/${code}`),
  monthlyChart: (code: string) => getJson(`/api/market/chart/monthly/${code}`),
  yearlyChart: (code: string) => getJson(`/api/market/chart/yearly/${code}`),
  tickChart: (code: string, tic: string) => getJson(`/api/market/chart/tick/${code}?tic_scope=${tic}`),
  minuteChart: (code: string, tic: string) =>
    getJson(`/api/market/chart/minute/${code}?tic_scope=${tic}`),
  /** days 를 주면 그만큼 채울 때까지 연속조회한다 (한 번 = 100줄, 2026-08-31) */
  investorChart: (code: string, days?: number) =>
    getJson(`/api/market/chart/investor/${code}${days ? `?days=${days}` : ""}`),
  broker: (code: string) => getJson(`/api/market/broker/${code}`),
  snapshot: (code: string) => getJson(`/api/market/snapshot/${code}`),
  credit: (code: string) => getJson(`/api/market/credit/${code}`),
  dailyDetail: (code: string, days = 30) => getJson(`/api/market/daily-detail/${code}?days=${days}`),
  strength: (code: string, mode: "time" | "daily") =>
    getJson(`/api/market/strength/${code}?mode=${mode}`),
  investorDaily: (code: string) => getJson(`/api/market/investor-daily/${code}`),
  programTrend: (code: string) => getJson(`/api/market/program/${code}`),
  sectorMood: (code: string) => getJson<MoodResult>(`/api/market/sector-mood/${code}`),
  foreignTrend: (code: string) => getJson(`/api/market/foreign/${code}`),
  /** 차트 아래 「지분·공매도」 칸 — 일별 원장에서, 조회 0회 (2026-12-03) */
  ownership: (code: string) => getJson<OwnershipSeries>(`/api/market/ownership/${code}`),
  shortSale: (code: string, days = 60) => getJson(`/api/market/shortsale/${code}?days=${days}`),
  stockLending: (code: string, days = 60) => getJson(`/api/market/lending/${code}?days=${days}`),
  searchStocks: (q: string) =>
    getJson<{ results: StockSearchResult[] }>(`/api/market/search?q=${encodeURIComponent(q)}`),
  volumeRanking: (market: string, sort: string) => getJson(`/api/ranking/volume?market=${market}&sort=${sort}`),
  sameNetTradeRanking: (market: string, trade: string) =>
    getJson(`/api/ranking/same-net-trade?market=${market}&trade=${trade}`),
  continuousTradeRanking: (market: string, days: string) =>
    getJson(`/api/ranking/continuous-trade?market=${market}&days=${days}`),
  algoConfigDefault: () => getJson<AlgoConfig>("/api/algo/config/default"),
  algoScanStart: (config: AlgoConfig) =>
    postJson<{ jobId: string; config: AlgoConfig }>("/api/algo/scan/start", config),
  algoScanStatus: (jobId: string) => getJson<AlgoJob>(`/api/algo/scan/status/${jobId}`),
  marketStatus: () => getJson<MarketStatus>("/api/overview/status"),
  marketLeaders: () => getJson<MarketLeaders>("/api/overview/leaders"),
  /** fresh=1 은 카드 ↻ — 서버 주기를 기다리지 않고 지금 받는다 (2026-09-17) */
  overviewSection: <T>(name: string, fresh = false) => getJson<SectionResult<T>>(`/api/overview/section/${name}${fresh ? "?fresh=1" : ""}`),
  indexDetail: (code: string, range: IndexRange) =>
    getJson<IndexDetailData>(`/api/overview/index/${code}?range=${range}`),
  flowIntraday: (date?: string) =>
    getJson<{ day: FlowIntradayDay | null; dates: string[] }>(
      `/api/overview/flow-intraday${date ? `?date=${date}` : ""}`,
    ),
  watchlist: () => getJson<{ items: WatchItem[] }>("/api/watchlist"),
  /**
   * 관심종목 그룹 — **자동 그룹 목록을 같이 받는다** (2026-09-01).
   *
   * 화면이 「슈퍼신호등」·「슈퍼신호등+교차」 둘을 박아 두고 있었는데, 서버가
   * 점수대 그룹 넷(90/80/70/60점대)을 늘리자 화면만 모르는 상태가 됐다 —
   * 자물쇠가 안 그려지고 사용자는 고칠 수 있는 줄 알고 고치다 오류를 본다.
   */
  watchGroups: () =>
    getJson<{ groups: string[]; autoGroups?: string[] }>("/api/watchlist/groups"),
  watchGroupAdd: (name: string) => postJson<{ groups: string[] }>("/api/watchlist/groups", { name }),
  watchGroupRename: (from: string, name: string) =>
    patchJson<{ groups: string[] }>(`/api/watchlist/groups/${encodeURIComponent(from)}`, { name }),
  /** 그룹 안 종목 순서 — 보이는 순서를 통째로 보낸다 */
  watchReorder: (group: string, codes: string[]) =>
    putJson<{ items: unknown[] }>("/api/watchlist/reorder", { group, codes }),
  /** 구분선 한 줄 넣기 */
  watchAddDivider: (group: string, label = "") =>
    postJson<{ items: unknown[] }>("/api/watchlist/divider", { group, label }),
  watchGroupReorder: (order: string[]) =>
    putJson<{ groups: string[] }>("/api/watchlist/groups/reorder", { order }),
  watchGroupRemove: (name: string) =>
    deleteJson<{ groups: string[] }>(`/api/watchlist/groups/${encodeURIComponent(name)}`),
  watchlistAdd: (item: {
    code: string;
    name: string;
    addedPrice: number;
    memo?: string;
    group?: string;
    /** 한 종목을 여러 그룹에 담을 수 있다 */
    groups?: string[];
  }) => postJson<{ items: WatchItem[] }>("/api/watchlist", item),
  /** 그룹 하나를 넣거나 뺀다 — 표에서 칩을 눌러 토글 */
  watchGroupToggle: (code: string, group: string) =>
    postJson<{ items: WatchItem[] }>(
      `/api/watchlist/${code}/groups/${encodeURIComponent(group)}`,
    ),
  watchlistSetGroup: (code: string, group: string) =>
    patchJson<{ items: WatchItem[] }>(`/api/watchlist/${code}`, { group }),
  watchStatuses: () =>
    getJson<{ statuses: { key: WatchStatus; label: string; hint: string }[] }>(
      "/api/watchlist/statuses",
    ),
  /** 섹터 집중도 — 관심·보유가 어느 업종에 쏠렸나 */
  watchConcentration: () =>
    getJson<{
      all: { total: number; top: { sector: string; count: number; pct: number }[] };
      holding: { total: number; top: { sector: string; count: number; pct: number }[] };
    }>("/api/watchlist/concentration"),
  /** 관찰/대기/보유/청산 — 그룹(성격)과 **다른 축**이다 */
  watchlistSetStatus: (code: string, status: WatchStatus) =>
    patchJson<{ items: WatchItem[] }>(`/api/watchlist/${code}`, { status }),
  watchlistRemove: (code: string) => deleteJson<{ items: WatchItem[] }>(`/api/watchlist/${code}`),
  /**
   * **일괄 처리** (2026-09-01) — 42종목을 하나씩 부르면 요청이 42번 나가고,
   * 중간에 실패하면 어디까지 됐는지도 모른다. 한 번에 보내고 결과를 받는다.
   *
   * `done`/`failed` 로 갈라 오므로 화면이 「40개만 됐다」를 말할 수 있다.
   */
  watchlistBulk: (codes: string[], action: "remove" | "group" | "status", group?: string, status?: string) =>
    postJson<{ done: string[]; failed: string[]; items: WatchItem[] }>("/api/watchlist/bulk", {
      codes,
      action,
      group,
      status,
    }),
  watchlistTracking: (force = false) =>
    getJson<{ items: TrackedStock[] }>(`/api/watchlist/tracking${force ? "?force=1" : ""}`),
  kiwoomGroups: () => getJson<{ groups: KiwoomGroup[] }>("/api/watchlist/kiwoom/groups"),
  kiwoomGroupStocks: (code: string) =>
    getJson<{ items: KiwoomGroupStock[] }>(`/api/watchlist/kiwoom/groups/${code}`),
  channels: () =>
    getJson<{ configured: boolean; channels: ChannelEntry[] }>("/api/channels"),
  channelsRefresh: () => postJson<{ channels: ChannelEntry[] }>("/api/channels/refresh"),
  channelsSetEnabled: (updates: { id: string; enabled: boolean }[]) =>
    putJson<{ channels: ChannelEntry[] }>("/api/channels/enabled", { updates }),
  /* 주요 채널 (2026-08-27) — 골라 둔 채널의 글을 빠짐없이 원문 그대로 */
  channelsSetMajor: (updates: { id: string; major: boolean }[]) =>
    putJson<{ channels: ChannelEntry[] }>("/api/channels/major", { updates }),
  majorRooms: () => getJson<{ rooms: MajorRoom[] }>("/api/channels/major-rooms"),
  majorRoom: (id: string, limit = 200) =>
    getJson<{ name: string; messages: MajorMsg[]; readAt: string }>(
      `/api/channels/major-room/${encodeURIComponent(id)}?limit=${limit}`,
    ),
  majorRoomRead: (id: string) =>
    postJson<{ ok: boolean }>(`/api/channels/major-room/${encodeURIComponent(id)}/read`, {}),
  channelsReportStatus: (jobId: string) => getJson<PublishJob>(`/api/channels/report/${jobId}`),
  /** 끝날 때까지 기다리는 옛 방식 — 진행 표시가 필요 없는 짧은 확인용 */
  channelsReportSync: (o: { ai?: boolean; send?: boolean; minutes?: number } = {}) => {
    const q = new URLSearchParams();
    if (o.ai === false) q.set("ai", "0");
    if (o.send) q.set("send", "1");
    if (o.minutes) q.set("minutes", String(o.minutes));
    return postJson<ChannelReport>(`/api/channels/report-sync${q.toString() ? "?" + q : ""}`);
  },
  /** 곧바로 jobId 를 돌려준다. 진행은 channelsReportStatus 로 폴링 */
  channelsReport: (o: { ai?: boolean; send?: boolean; minutes?: number } = {}) => {
    const q = new URLSearchParams();
    if (o.ai === false) q.set("ai", "0");
    if (o.send) q.set("send", "1");
    if (o.minutes) q.set("minutes", String(o.minutes));
    return postJson<{ jobId: string }>(`/api/channels/report${q.toString() ? "?" + q : ""}`);
  },
  askStatus: () => getJson<{ ready: boolean }>("/api/ask/status"),
  ask: (
    question: string,
    history: AskTurn[] = [],
    opts: { useSearch?: boolean; useMarketData?: boolean } = {},
  ) => postJson<AskResult>("/api/ask", { question, history, ...opts }),
  /* 시스 도우미 — 일반(우리 데이터만) / AI(묶음을 문맥으로 Claude + 웹 검색) */
  sysStatus: () => getJson<{ aiReady: boolean }>("/api/sys/status"),
  /**
   * 서버 메모리 계기판·손으로 비우기 (2026-10-08).
   * `/api/sys/` 는 과부하 관문을 안 타므로 **서버가 바쁠 때도 답한다** — 바쁠 때 못 보는
   * 계기판과 못 누르는 버튼은 있으나 마나다.
   */
  sysMem: () => getJson<SysMem>("/api/sys/mem"),
  sysRecover: () =>
    postJson<{ 놓은것: string; 이전MB: number; 이후MB: number; 거둔MB: number; 한투줄비움: number; GC가능: boolean }>(
      "/api/sys/recover",
    ),
  sysInterpret: (question: string, focus?: SysStockRef | null) =>
    postJson<{ intent: SysPack["intent"]; titles: string[] }>("/api/sys/interpret", { question, focus }),
  /* 정지 버튼이 있어야 해서 signal 을 받는다 — postJson 은 그걸 못 넘긴다 */
  sysRecap: () => getJson<SysRecap>("/api/sys/recap"),
  sysTopics: () => getJson<{ topics: SysTopicExamples[] }>("/api/sys/topics"),
  sysTopicsSave: (custom: Record<string, string[]>) => putJson<{ topics: SysTopicExamples[] }>("/api/sys/topics", { custom }),
  /*
   * 일반 모드는 바로 답이 오고, AI 모드는 **작업 번호**가 온다(터널 100초 한계 때문). 그러면 2초마다
   * 물어서 끝날 때까지 기다린다. signal 이 끊기면 폴링만 멈춘다 — 서버는 마저 한다.
   */
  sysAsk: async (
    question: string,
    opts: { mode: "plain" | "ai"; history?: AskTurn[]; focus?: SysStockRef | null; useSearch?: boolean; noClarify?: boolean },
    signal?: AbortSignal,
  ): Promise<SysAnswer> => {
    const res = await req("/api/sys/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, ...opts }),
      signal,
    });
    const parsed = (await res.json()) as (SysAnswer | { jobId: string }) & { error?: string };
    if (!res.ok) throw new Error(parsed.error ?? `요청 실패 (${res.status})`);
    if (!("jobId" in parsed)) return parsed as SysAnswer;
    const jobId = parsed.jobId;
    for (;;) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      await new Promise((r) => setTimeout(r, 2000));
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      const jr = await req(`/api/sys/job/${encodeURIComponent(jobId)}`, { signal });
      const j = (await jr.json()) as { status: "running" | "done" | "error"; result?: SysAnswer; error?: string };
      if (!jr.ok) throw new Error(j.error ?? `작업 조회 실패 (${jr.status})`);
      if (j.status === "done" && j.result) return j.result;
      if (j.status === "error") throw new Error(j.error ?? "AI 작업 실패");
    }
  },
  sysAct: (kind: string, payload: Record<string, unknown>) =>
    postJson<{ ok: boolean; message: string }>("/api/sys/act", { kind, payload }),
  sysSearchProgress: () =>
    getJson<{ running: boolean; done: number; total: number; name: string }>("/api/channels/search-progress"),

  /*
   * ── 주문 (2026-09-03) ───────────────────────────────────────────────────
   *
   * 상태를 바꾸는 요청은 전부 `X-VNTG-Order: 1` 을 달고 POST 로 간다. 이 헤더가
   * 없으면 서버가 **404** 를 준다 — 다른 사이트에서 몰래 던지는 폼은 이 헤더를
   * 못 붙이기 때문이다(단순 요청이 아니게 되어 프리플라이트에서 죽는다).
   *
   * `/status` 말고는 주문 세션 쿠키가 없으면 전부 404 라, 화면은 404 를
   * 「세션 끊김」으로 읽고 로그인 칸을 다시 올린다.
   */
  orderStatus: () => getJson<OrderStatus>("/api/order/status"),
  /** 등록 안 된 기기면 403 + needDevice — 화면이 메일 확인으로 넘어간다 */
  orderOpenSession: (username: string, password: string) =>
    orderPost<{ ok: boolean }>("/api/order/session", { username, password }),
  /** PIN 으로 열기 — 등록된 기기에서만 (서버가 강제) */
  orderOpenSessionPin: (pin: string) => orderPost<{ ok: boolean }>("/api/order/session", { pin }),
  /** kind 가 "pattern" 이면 3×3 점 인덱스를 이은 숫자열(4~9자리)로 본다 */
  /** 잠금(비밀번호·PIN 5회 실패)을 앱 아이디·비밀번호로 푼다 (2026-09-08) */
  orderUnlock: (username: string, password: string) => orderPost<{ ok: boolean }>("/api/order/unlock", { username, password }),
  /** 주문 비밀번호를 옛 것 없이 새로 — 앱 아이디·비밀번호로 (2026-09-08) */
  orderPasswordReset: (username: string, password: string, next: string, kind: "text" | "pattern") =>
    orderPost<{ ok: boolean }>("/api/order/password/reset", { username, password, next, kind }),
  orderSetPin: (nextPin: string, current: string, kind: "pin" | "pattern" = "pin") =>
    orderPost<{ ok: boolean }>("/api/order/pin", { next: nextPin, current, kind }),
  orderDeviceStart: (username: string, password: string) =>
    orderPost<{ ticket: string }>("/api/order/device/start", { username, password }),
  orderDeviceVerify: (ticket: string, code: string, name: string) =>
    orderPost<{ ok: boolean; device: OrderDevice }>("/api/order/device/verify", { ticket, code, name }),
  orderAudit: (hours = 24) => getJson<AccessAudit>(`/api/order/audit?hours=${hours}`),
  orderDevices: () => getJson<{ devices: OrderDevice[]; mailReady: boolean }>("/api/order/devices"),
  orderDeviceRename: (id: string, name: string) =>
    orderPost<{ devices: OrderDevice[] }>("/api/order/devices/rename", { id, name }),
  orderDeviceRemove: (id: string) => orderPost<{ devices: OrderDevice[] }>("/api/order/devices/remove", { id }),
  orderCloseSession: () => deleteJson<{ ok: boolean }>("/api/order/session"),
  /** kind 가 "pattern" 이면 3×3 점 인덱스를 이은 숫자열(4~9자리)로 본다 */
  orderSetPassword: (nextPw: string, current: string | null, kind: "text" | "pattern" = "text") =>
    orderPost<{ ok: boolean }>("/api/order/password", { next: nextPw, current, kind }),
  orderOpen: () => getJson<{ rows: OrderRow[]; error?: string }>("/api/order/open"),
  orderFills: () => getJson<{ rows: OrderRow[]; error?: string }>("/api/order/fills"),
  orderAccount: () => getJson<OrderAccount>("/api/order/account"),
  /** 계좌 자리의 손절선 — 0 을 주면 지운다. 지울 때만 주문 비밀번호 (2026-09-18 B12) */
  orderSetStop: (code: string, stop: number, name: string, password?: string) =>
    orderPost<{ stops: OrderAccount["stops"] }>("/api/order/stop", { code, stop, name, ...(password !== undefined ? { password } : {}) }),
  /** 여러 종목의 지금 값 + 내 보유·관심 여부 — 뉴스 카드의 종목 칩 (2026-09-19) */
  marketQuotes: (codes: string[]) =>
    getJson<{ quotes: Record<string, { price: number; changeRate: number; mine: "hold" | "watch" | null }> }>(
      `/api/market/quotes?codes=${codes.join(",")}`,
    ),
  orderLog: (limit = 100) => getJson<{ rows: OrderLogRow[] }>(`/api/order/log?limit=${limit}`),
  orderPrepare: (input: {
    side: "buy" | "sell";
    code: string;
    name: string;
    qty: number;
    price: number | null;
    condPrice: number | null;
    tradeType: string;
    venue: OrderVenue;
    /** 신용(융자) — 안 보내면 현금 */
    credit?: boolean;
    loanDate?: string | null;
    /** 자동감시 — 조건에 닿으면 (2026-09-07 밤) */
    watch?: WatchInput | null;
    /** 즉시 매수의 출구 계획 (개편 ①) */
    exit?: WatchLeg[] | null;
  }) => orderPost<{ nonce: string; expiresAt: number; ticket: OrderTicket }>("/api/order/prepare", input),
  orderPositions: () => getJson<PositionsView>("/api/order/positions"),
  orderLedger: (days: number) => getJson<LedgerView>(`/api/order/ledger?days=${days}`),
  orderWatch: () =>
    getJson<{ rows: AutoWatch[]; prices: Record<string, { price: number; from: string }>; allowed: boolean; waiting: number; fired: number }>(
      "/api/order/watch",
    ),
  orderWatchQuote: (code: string) =>
    getJson<{ price: number; prevClose: number; changeRate: number; avg: number | null; held: number; ableQty: number; deposit: number }>(
      `/api/order/watch/quote?code=${code}`,
    ),
  orderWatchDelete: (id: string) => orderPost<{ ok: boolean }>("/api/order/watch/delete", { id }),
  orderWatchClear: () => orderPost<{ ok: boolean; removed: number }>("/api/order/watch/clear", {}),
  orderWatchCancel: (id: string) => orderPost<{ ok: boolean; row: AutoWatch }>("/api/order/watch/cancel", { id }),
  /** 어느 가격에 몇 주까지 — 현금만·증거금·신용 셋을 한 번에 (주문 세션 안에서만) */
  orderBuyPower: (code: string, price: number) =>
    getJson<BuyPower>(`/api/order/buy-power?code=${code}&price=${Math.round(price)}`),
  orderModifyPrepare: (input: { ordNo: string; code: string; name: string; side: "buy" | "sell"; qty: number; price: number; condPrice: number | null; venue: OrderVenue; remain: number }) =>
    orderPost<{ nonce: string; expiresAt: number; ticket: ModifyTicket }>("/api/order/modify/prepare", input),
  orderCancelPrepare: (input: { ordNo: string; code: string; name: string; qty: number; venue: OrderVenue }) =>
    orderPost<{ nonce: string; expiresAt: number; ticket: CancelTicket }>("/api/order/cancel/prepare", input),
  orderExecute: (nonce: string, password: string, remember = false) =>
    orderPost<{ ok: boolean; ordNo: string; msg: string; kind: "order" | "cancel"; remembered: boolean }>(
      "/api/order/execute",
      { nonce, password, remember },
    ),
  /** 한도·규칙 편집 — 비밀번호를 같이 (2026-09-08) */
  orderGuardSave: (password: string, patch: Partial<OrderGuard>) =>
    orderPost<{ guard: OrderGuard }>("/api/order/guard", { password, patch }),
  orderSettings: () => getJson<{ settings: OrderSettings }>("/api/order/settings"),
  orderSettingsSave: (patch: Partial<OrderSettings>) =>
    orderPost<{ settings: OrderSettings }>("/api/order/settings", patch),
  /** 비밀번호 기억을 지금 끊는다 */
  orderForget: () => orderPost<{ ok: boolean }>("/api/order/forget"),
  orderLock: (locked: boolean, password?: string) =>
    orderPost<{ ok: boolean }>("/api/order/lock", { locked, password }),
  aiConfig: () =>
    getJson<{
      config: AiConfig;
      defaults: AiConfig;
      models: VisionModelOption[];
      purposes: Record<string, string>;
      fallback: string | null;
    }>("/api/ai/config"),
  aiConfigSave: (config: AiConfig) => putJson<{ config: AiConfig }>("/api/ai/config", config),
  /** 목록의 모델을 실제로 불러 본다 — 죽은 모델이 목록에 산 것처럼 남는 걸 막는다 */
  aiCheck: () =>
    postJson<{ results: { model: string; provider: string; ok: boolean; ms: number; error: string | null }[]; at: string }>(
      "/api/ai/check",
      {},
    ),
  calendarEconomic: () =>
    getJson<{ verifiedAt: string; events: { date: string; title: string }[] }>(
      "/api/calendar/economic",
    ),
  calendarEconomicInstall: () =>
    postJson<{ added: number; replaced: number; verifiedAt: string }>("/api/calendar/economic"),
  calendarVisionStatus: () =>
    getJson<{ ready: boolean; providers: string[]; models: VisionModelOption[] }>(
      "/api/calendar-vision/status",
    ),
  calendarVisionParse: (
    image: string,
    mimeType: string,
    provider?: string,
    model?: string,
  ) =>
    postJson<{
      events: ParsedEvent[];
      provider: string | null;
      model: string | null;
      inputTokens: number;
      outputTokens: number;
      error?: string;
    }>("/api/calendar-vision/parse", { image, mimeType, provider, model }),
  calendarVisionCommit: (events: ParsedEvent[], fileName: string) =>
    postJson<{ added: number }>("/api/calendar-vision/commit", { events, fileName }),
  channelReports: (limit = 10) =>
    getJson<{ reports: ChannelReport[] }>(`/api/channels/reports?limit=${limit}`),
  alertConfig: () =>
    getJson<{ config: AlertConfig; defaults: AlertConfig; channels: TelegramChannelStatus[] }>(
      "/api/alert/config",
    ),
  alertConfigSave: (config: AlertConfig) =>
    putJson<{ config: AlertConfig }>("/api/alert/config", config),
  /** 텔레그램 방 재배정 — 갈래별 보내는 방을 화면에서 바꾼다 */
  telegramRooms: () => getJson<TelegramRoomsData>("/api/alert/telegram-rooms"),
  telegramRoomsSave: (store: TelegramRoomStore) =>
    putJson<{ store: TelegramRoomStore; channels: TelegramChannelStatus[] }>(
      "/api/alert/telegram-rooms",
      store,
    ),
  telegramRoomTest: (channel: string) =>
    postJson<{ ok: boolean; error?: string }>(`/api/alert/telegram-rooms/test/${channel}`, {}),
  alertScan: (send = false) =>
    postJson<{ alerts: FiredAlert[]; sent: boolean; error?: string; preview: string }>(
      `/api/alert/scan${send ? "?send=1" : ""}`,
    ),
  /** 종목 한 장 요약 — 몸값 + 오늘 수급. 서버가 조회 넷을 합쳐 준다 */
  stockSummary: (code: string) => getJson<StockSummaryData>(`/api/market/summary/${code}`),
  /* 현미경 (2026-09-07) */
  scopeList: () => getJson<{ rows: ScopeRow[]; ledgerNote: string | null }>("/api/scope"),
  scopeDetail: (code: string) => getJson<ScopeDetail>(`/api/scope/${code}`),
  scopeNote: (code: string, note: string) =>
    putJson<{ note: { note: string; updatedAt: string } }>(`/api/scope/${code}/note`, { note }),
  scopeRemove: (code: string) => deleteJson<{ ok: boolean }>(`/api/scope/${code}`),
  /** 장중 기준선 — 분봉+일봉 2회 조회다. 종목을 「들여다보는」 화면에서만 부른다 */
  intraday: (code: string) =>
    getJson<{ levels: IntradayLevels | null }>(`/api/market/intraday/${code}`),
  /** 키움 미국 세부 — 업종·프리장·52주·10호가. 한투 상세에 **얹는** 값이다(교체 아님) */
  usKiwoomDetail: (symbol: string) =>
    getJson<UsKiwoomDetailData>(`/api/us-kiwoom/detail/${encodeURIComponent(symbol)}`),
  /** 풍부한 해외 상세 (2026-09-07) — SEC·야후·키움·국내 연동. summary=true 면 뉴스 한글 요약까지 */
  usRich: (symbol: string, summary = false) =>
    getJson<UsRich>(`/api/us-kiwoom/rich/${encodeURIComponent(symbol)}${summary ? "?summary=1" : ""}`),
  /* 마켓 브리핑 — 셋 다 서버 캐시·파일만 읽는다. 외부 호출 0 */
  briefingTimeline: (limit = 60) =>
    /* eventDay: 로그 이벤트(급증·시그널·손절·키워드)가 어느 날 것인가 — 자정 넘어 오늘 것이 없으면 마지막 장일 */
    getJson<{ items: BriefingEvent[]; eventDay?: string }>(`/api/briefing/timeline?limit=${limit}`),
  briefingHeat: () =>
    getJson<{ traded: boolean; tiles: BriefingTile[] }>("/api/briefing/heat"),
  briefingBrief: () =>
    getJson<{ brief: { date: string; label: string; text: string } | null }>("/api/briefing/brief"),
  backtestRules: () => getJson<{ rules: BacktestRuleDef[] }>("/api/backtest/rules"),
  backtestRun: (cfg: BacktestConfig) => postJson<{ id: string }>("/api/backtest/run", cfg),
  backtestJob: (id: string) => getJson<BacktestJob>(`/api/backtest/job/${id}`),
  /** 네이버 증권 주요뉴스 — 편집자가 고른 목록, 썸네일 포함 */
  newsMain: (size = 20) =>
    getJson<{
      items: { title: string; summary: string; thumb: string | null; press: string; link: string; at: string }[];
    }>(`/api/feed/news/main?size=${size}`),
  /**
   * 네이버 뉴스 카테고리 + 페이지 (2026-08-26) —
   * main 주요 · flash 속보 · market 시황·전망 · company 기업·종목 · world 해외증시 · estate 부동산
   */
  /** 뉴스 카드 채우기 — 본문 앞 400자 + 관련 종목 (2026-09-08) */
  /** 기사 전문 — 조회순위 팝업이 창 안에서 읽는다 (네이버 뉴스 링크만) */
  newsBody: (link: string) => getJson<{ text: string; reason?: string }>(`/api/feed/news/body?link=${encodeURIComponent(link)}`),
  /** 한투 뉴스창 제목 — 종목코드 달린 속보. srno 로 다음 장 */
  hantooNews: (srno?: string, code?: string) =>
    getJson<{ items: HantooNewsItem[]; next: string | null; ready: boolean }>(
      `/api/feed/hantoo-news?${new URLSearchParams({ ...(srno ? { srno } : {}), ...(code ? { code } : {}) }).toString()}`,
    ),
  /** 거래원 일별 매매 (ka10043) — 한 창구가 며칠째 사고 있나 */
  brokerDays: (code: string, mmcm: string, days = 10) =>
    getJson<{ code: string; mmcm: string; rows: BrokerDayRow[] }>(`/api/market/broker-days/${code}?mmcm=${mmcm}&days=${days}`),
  /** 기사 썸네일(og:image) — 네이버 기사만. 없으면 null */
  newsThumbs: (links: string[]) => postJson<{ thumbs: Record<string, string | null> }>("/api/feed/news/thumbs", { links }),
  /** 조회순위 줄의 뉴스·텔레그램 24시간 수 */
  rankBuzz: (codes: string[], days = 1) =>
    getJson<{ items: { code: string; news: number | null; tg: number | null }[]; windowMin: number; days: number }>(
      `/api/rank/buzz?codes=${codes.join(",")}&days=${days}`,
    ),
  rankBuzzDetail: (code: string, days = 1) => getJson<BuzzDetail>(`/api/rank/buzz/${code}?days=${days}`),
  newsLeads: (items: { link: string; title: string; summary: string }[]) =>
    postJson<{ leads: { link: string; lead: string; stocks: { code: string; name: string }[] }[] }>("/api/feed/news/naver/leads", { items }),
  newsNaver: (cat: NaverNewsCat, page = 1) =>
    getJson<{ items: NaverNewsItem[]; hasMore: boolean }>(
      `/api/feed/news/naver?cat=${cat}&page=${page}`,
    ),
  /** 돌려 본 조건들 — 엣지 순 리더보드. 통찰은 실행들 사이의 비교에서 나온다 */
  backtestRuns: () =>
    getJson<{
      runs: {
        id: string;
        at: string;
        label: string;
        hit: BacktestStat;
        base: BacktestStat;
        edge: number | null;
        from: string;
        to: string;
        codes: number;
        /** 밤 그리드가 돌린 것 */
        auto?: boolean;
        verdict: { tone: "good" | "weak" | "thin" | "bad"; text: string };
      }[];
    }>("/api/backtest/runs"),
  /** 밤 그리드를 지금 돌린다 — 조합 ~18개, 조회는 종목 50 + 순위 1 */
  backtestGrid: () => postJson<{ ran: boolean; combos?: number }>("/api/backtest/grid", {}),
  /** 손절 감시 상태 — 보내지 않는다. 「감시 못 하는 자리가 몇인가」를 보는 창 */
  stopWatch: () =>
    getJson<{
      /** 들고 있는 자리 수 (복기 노트의 매수·매도를 FIFO 로 맞춘 것) */
      positions: number;
      /** 그중 손절선을 적어 둬 감시되는 자리 */
      watched: number;
      /** 손절선이 없어 감시 못 하는 자리 */
      unwatched: number;
      /** 감시 중인 자리 — 여기서 바로 스톱주문을 건다 (2026-09-04) */
      guarded: { code: string; name: string; stop: number; qty: number; entry: number }[];
      breaks: {
        code: string;
        name: string;
        price: number;
        stop: number;
        entry: number;
        qty: number;
        lossPct: number;
        from: string;
      }[];
      preview: string;
    }>("/api/alert/stop-watch"),
  trade: (force = false) =>
    getJson<{
      items: TradeSummary[];
      fetchedAt: string;
      configured: boolean;
      error?: string;
    }>(`/api/trade${force ? "?force=1" : ""}`),
  /* ── 태그 (2026-09-01) — 「내 테마」를 종목 쪽에서 본 것 ───────────
     벤티지: "각 종목 상세에 메모 적잖아. 그 위에 #태그 칸 하나 두어서 태그를
     적는 거지. 태그 있는 애들은 그 태그 집단의 등락률을 옆에 표시해주고." */
  /** 이 종목에 붙은 태그 + 그 태그 집단의 오늘 등락률 */
  stockTags: (code: string) =>
    getJson<{ tags: StockTag[] }>(`/api/custom-themes/tags/${code}`),
  /** `#반도` → 「반도체」·「반도체 소부장」. 없으면 태그가 부서진다 */
  tagSuggest: (q: string) =>
    getJson<{ tags: { name: string; count: number }[] }>(
      `/api/custom-themes/tags?q=${encodeURIComponent(q)}`,
    ),
  tagAdd: (code: string, name: string) =>
    postJson<{ tags: string[] }>(`/api/custom-themes/tags/${code}`, { name }),
  tagRemove: (code: string, name: string) =>
    deleteJson<{ tags: string[] }>(
      `/api/custom-themes/tags/${code}/${encodeURIComponent(name)}`,
    ),
  customThemes: (force = false) =>
    getJson<{ themes: EvaluatedTheme[]; snapshotAt: number; coverage: string }>(
      `/api/custom-themes${force ? "?force=1" : ""}`,
    ),
  disclosureAlert: () =>
    getJson<{ config: DisclosureAlertConfig; intervals: number[]; telegramReady: boolean }>(
      "/api/disclosure-alert",
    ),
  disclosureAlertSave: (config: DisclosureAlertConfig) =>
    putJson<{ config: DisclosureAlertConfig }>("/api/disclosure-alert", config),
  disclosureAlertRun: (send: boolean) =>
    postJson<DisclosureRunResult>(`/api/disclosure-alert/run${send ? "?send=1" : ""}`),
  keywordConfig: () =>
    getJson<{ config: KeywordConfig; keywords: KeywordSource[]; intervals: number[] }>("/api/keyword"),
  keywordSave: (config: KeywordConfig) =>
    putJson<{ config: KeywordConfig; keywords: KeywordSource[] }>("/api/keyword", config),
  keywordRun: (send: boolean) =>
    postJson<KeywordRunResult>(`/api/keyword/run${send ? "?send=1" : ""}`),
  /**
   * 해외 관심종목 본 시세.
   *
   * ⚠️ **같은 순간의 요청은 하나로 묶는다** (2026-09-08 실측). 이 앱은 탭을 열어 두면 그 판이
   * 안 보여도 계속 도는 구조라, 시황 대시보드·전광판·관심종목(해외)가 각자 이걸 부른다 —
   * 재 보니 **한 주기에 세 번**이 같은 밀리초에 나갔다. 한투·야후 부하가 세 배고, 막히면
   * 그때부터 화면이 느려진다(제일 알아채기 어려운 실패다). 이미 날아간 요청이 있으면 그
   * 약속을 같이 쓴다 — 서버 캐시와 달리 **여기서 아끼는 것은 요청 수 자체**다.
   */
  usWatch: (force = false) => {
    if (force) return getJson<UsWatchResult>("/api/us-watch?force=1");
    if (!usWatchInFlight) {
      usWatchInFlight = getJson<UsWatchResult>("/api/us-watch").finally(() => {
        usWatchInFlight = null;
      });
    }
    return usWatchInFlight;
  },
  /** 빠른 시세(야후 spark 배치) — 현재가·등락률만, 4초 캐시. 표 오버레이용 */
  /** `sub=false` 면 소켓 구독을 안 건드린다 — 타일·칩이 전 종목을 물을 때 */
  usWatchFast: (symbols: string[], sub = true) =>
    getJson<{ quotes: Record<string, { price: number; changeRate: number | null; at: number }> }>(
      `/api/us-watch/fast?symbols=${encodeURIComponent(symbols.join(","))}${sub ? "" : "&sub=0"}`,
    ),
  usWatchSearch: (q: string) =>
    getJson<{ results: UsSearchResult[] }>(`/api/us-watch/search?q=${encodeURIComponent(q)}`),
  usWatchGroupAdd: (name: string, memo = "") =>
    postJson<{ groups: UsWatchGroup[] }>("/api/us-watch/groups", { name, memo }),
  usWatchGroupRemove: (id: string) =>
    deleteJson<{ groups: UsWatchGroup[] }>(`/api/us-watch/groups/${id}`),
  usWatchGroupOrder: (ids: string[]) =>
    putJson<UsWatchResult>("/api/us-watch/groups/order", { ids }),
  usWatchStockAdd: (groupId: string, symbol: string, name: string) =>
    postJson<{ groups: UsWatchGroup[] }>(`/api/us-watch/groups/${groupId}/stocks`, { symbol, name }),
  usWatchStockOrder: (groupId: string, symbols: string[]) =>
    putJson<{ groups: UsWatchGroup[] }>(`/api/us-watch/groups/${groupId}/stocks/order`, { symbols }),
  usWatchStockRemove: (groupId: string, symbol: string) =>
    deleteJson<{ groups: UsWatchGroup[] }>(`/api/us-watch/groups/${groupId}/stocks/${symbol}`),
  dartToday: (force = false) =>
    getJson<{ day: string; events: DartEvent[] }>(`/api/dart/today${force ? "?force=1" : ""}`),

  /* ── 종목 정보 (2026-09-01) ──────────────────────────────────────
     정적 사실은 열 때 저절로, AI 서술은 **버튼을 눌러야만**.
     GET 은 절대 AI 를 안 부른다 — 그래야 종목을 훑기만 해도 토큰이 나가는 일이 없다. */
  /**
   * 회사 명세(대표·설립·본사·업종).
   *
   * ⚠️ **화면은 안 쓴다.** 「무슨 일로 버나·왜 지금·벌고 있나」 어디에도 답을 안 해서
   * 뺐다. 서버가 계속 받는 것은 모델이 회사를 특정하는 재료로 쓰기 때문이다 —
   * 사람이 읽을 값이 아니라 모델이 읽을 값이다. 이 함수는 그 값을 눈으로 확인할
   * 자리를 남겨 둔 것이다.
   */
  companyFacts: (code: string) => getJson<{ facts: CompanyFacts | null }>(`/api/company/${code}/facts`),
  /** 이 종목이 신용으로 살 수 있나 — 계좌와 무관한 종목 성질 (2026-09-08). allowed:null = 못 받았다 */
  stockCredit: (code: string) =>
    getJson<{ allowed: boolean | null; grade: string | null; text: string | null; why?: string | null }>(`/api/company/${code}/credit`),
  /**
   * 네이버 종목토론실 (2026-09-09). `offset` 은 앞 쪽 응답의 `next` 를 그대로 넘긴다.
   * 화면이 열려 있을 때만 나간다 — 서버에 배경 수집기가 없다.
   */
  stockBoard: (code: string, offset?: string) =>
    getJson<BoardPage>(`/api/company/${code}/board${offset ? `?offset=${encodeURIComponent(offset)}` : ""}`),
  /** 이미 엮어 둔 것만 본다. 없으면 null — 화면은 그때 버튼을 보인다 */
  companyBrief: (code: string) => getJson<{ brief: CompanyBrief | null }>(`/api/company/${code}/brief`),
  /** ⚠️ 실제로 AI 를 부른다. 버튼에서만 */
  companyBriefRun: (code: string, name: string, opts: { force?: boolean; price?: number | null } = {}) =>
    postJson<{ brief: CompanyBrief | null; ran: boolean; error?: string }>(
      `/api/company/${code}/brief`,
      { name, force: opts.force ?? false, price: opts.price ?? null },
    ),
  /* ── 항해일지 — 시스가 굴리는 모의 계좌 (2026-08-31, 2026-09-04 개명) ──
     모든 조회가 account 를 받는다. 안 주면 트레이딩 계좌다. */
  /** ETF 분석 — 테마·상대강도·추세·품질. 무거우니 화면이 부를 때만 */
  etfAnalysis: (detail = 30) => getJson<EtfAnalysis>(`/api/etf/analysis?detail=${detail}`),
  /** 구성종목 분석 — signal=true 면 구성종목마다 신호등을 잰다(무겁다) */
  etfHoldings: (signal = false, limit = 40) =>
    getJson<HoldingsAnalysis>(`/api/etf/holdings-analysis?limit=${limit}${signal ? "&signal=1" : ""}`),
  cisAccounts: () => getJson<{ accounts: CisProfile[] }>("/api/cis/accounts"),
  cisAccount: (account: string) =>
    getJson<CisAccountView>(`/api/cis/account?account=${account}`),
  /** 데스크 — 계좌 넷을 한 줄로. 시세 조회 한 번으로 낸다 */
  cisDesk: () => getJson<CisDesk>("/api/cis/desk"),
  /* ── 채널 글 창고 ── */
  channelStore: () => getJson<ChannelStoreStatus>("/api/channels/store"),
  channelStoreSeed: () =>
    postJson<{ ran: boolean; added: number; why: string }>("/api/channels/store/seed"),

  /* ── 시뮬레이터 ── */
  simSeries: () => getJson<{ series: SimSeriesDef[] }>("/api/sim/series"),
  simRules: () => getJson<{ rules: SimRule[] }>("/api/sim/rules"),
  simSaveRule: (r: Partial<SimRule>) => putJson<{ rule: SimRule }>("/api/sim/rules", r),
  simDeleteRule: (id: string) => deleteJson<{ ok: boolean }>(`/api/sim/rules/${id}`),
  /** 저장된 규칙이면 id, 아직 안 저장한 초안이면 rule — 초안은 창고에 안 들어간다 */
  simBacktest: (body: { id?: string; rule?: Partial<SimRule>; days?: number }) =>
    postJson<{ rule: SimRule; result: SimResult }>("/api/sim/backtest", body),
  /** 상세 분석 — 조건별 영향과 달마다의 흐름 */
  simAnalyze: (body: { id?: string; rule?: Partial<SimRule>; days?: number }) =>
    postJson<{ analysis: SimAnalysis }>("/api/sim/analyze", body),
  simLive: (id: string) => getJson<{ result: SimResult | null }>(`/api/sim/live/${id}`),
  simLiveStep: (id: string) =>
    postJson<{ steps: number; result: SimResult | null }>(`/api/sim/live/${id}/step`),
  simLiveReset: (id: string) => postJson<{ ok: boolean }>(`/api/sim/live/${id}/reset`),
  cisFills: (account: string, limit = 200) =>
    getJson<{ fills: CisFill[]; total: number; today: string; todayCount: number; unverified: number; badStamps: number }>(
      `/api/cis/fills?account=${account}&limit=${limit}`,
    ),
  /** 장부 자가점검 (2026-09-07 밤) */
  cisAudit: (account: string) => getJson<CisAudit>(`/api/cis/audit?account=${account}`),
  /** 도장 없는 옛 체결에 뒤늦게 도장 */
  cisVerifyFills: (account: string, limit = 30) =>
    postJson<{ stamped: number; bad: number; left: number }>("/api/cis/fills/verify", { account, limit }),
  cisDay: (account: string, date?: string) =>
    getJson<CisDay>(`/api/cis/day?account=${account}${date ? `&date=${date}` : ""}`),
  cisDays: (account: string, limit = 60) =>
    getJson<{ days: CisDay[]; state: CisPersonaState }>(
      `/api/cis/days?account=${account}&limit=${limit}`,
    ),
  cisStats: (account: string) => getJson<CisStats>(`/api/cis/stats?account=${account}`),
  /** 꾸러미 나란히 재기 — 계좌와 무관하다(사지 않으므로) */
  cisShadow: () => getJson<CisShadowFile>("/api/cis/shadow"),
  cisRaces: () => getJson<CisRaceStore>("/api/cis/races"),
  cisUsage: (account: string) =>
    getJson<{ rows: CisUsageRow[] }>(`/api/cis/usage?account=${account}`),
  cisConfig: () =>
    getJson<{
      config: CisConfig;
      /** 시스의 신조 — 화면 머리에 늘 박아 둔다 */
      creed: CisCreed;
      ruleLabels: Record<string, CisRuleLabel>;
      methodLabels: Record<string, string>;
      aiReady: boolean;
      /** 고를 수 있는 모델 — 싼 것부터 */
      aiModels: { provider: string; model: string; label: string; hint: string }[];
    }>("/api/cis/config"),
  cisSaveConfig: (c: Partial<CisConfig>) =>
    putJson<{ config: CisConfig }>("/api/cis/config", c),
  /**
   * 손으로 돌리기. force 는 이미 쓴 시간대를 덮는다 — 「다시 쓰기」에서만.
   *
   * ⚠️ **작업 id 만 돌아온다.** 안에서 주도주 스캔·신호등이 수십 초 걸려
   * 동기로 기다리면 화면이 멈춘다. 진행은 cisRunProgress 로 묻는다.
   */
  cisRun: (account: string, slot: string, force = false) =>
    postJson<{ jobId: string }>("/api/cis/run", { account, slot, force }),
  cisRunProgress: (jobId: string) => getJson<PublishJob>(`/api/cis/run-progress/${jobId}`),
  /** 연금 주간 배분 — 무거워서(ETF 분석 한 판) 작업 id 만 돌아온다 */
  cisPensionRun: (account: string, force = false) =>
    postJson<{ jobId: string }>("/api/cis/pension-run", { account, force }),
  cisWatch: (account: string) =>
    getJson<{
      open: boolean;
      lastRun: string | null;
      lastBuyScan: string | null;
      events: CisWatchEvent[];
      /** 자동 실행이 실패한 것 — 화면이 「왜 안 썼나」를 말할 수 있게 */
      failures: { key: string; fails: number; error?: string; at: string }[];
    }>(
      `/api/cis/watch?account=${account}`,
    ),
  cisReset: (account: string) =>
    postJson<{ ok: boolean; seed: number }>("/api/cis/reset", { account, confirm: "초기화" }),
  cisReview: (account: string) =>
    postJson<{ text: string | null; ai: boolean; error?: string }>("/api/cis/review", { account }),

  journal: () => getJson<JournalData>("/api/journal"),
  /** 시황보드 (2026-12-17) — 날짜 하나에 판 하나, 통째로 저장 */
  journalBoard: (date: string) => getJsonOnce<JournalBoard>(`/api/journal/board/${date}`),
  journalBoardSave: (date: string, b: { notes: JournalBoardNote[]; summary: string; summaryAi: boolean }) =>
    putJson<JournalBoard>(`/api/journal/board/${date}`, b),
  /** AI 초안 — 그날 데일리 리포트를 나눠 붙인다(안 고친 AI 메모만 갈아 끼움) */
  journalBoardAi: (date: string) => postJson<JournalBoard>(`/api/journal/board/${date}/ai`),
  journalBoardDates: () => getJsonOnce<{ dates: string[] }>("/api/journal/board"),
  /** 내 판단 추적 — 종목마다 일봉을 받아 몇 십 초 걸릴 수 있다 */
  journalTrack: () => getJson<TradeTrackResult>("/api/journal/track"),
  /** 11번 오늘의 주문·체결 — 로그에서 바로 (2026-09-10) */
  /** 내 종목 현황 — 보유/정리 + 어제 대비 변화 (2026-11-25) */
  journalPositions: (date?: string) =>
    getJson<{ rows: JournalPosition[]; prevDate: string | null; sells: SellFill[] }>(`/api/journal/positions${date ? `?date=${date}` : ""}`),
  /** 종목 한 생애 — 산 날부터 판 날까지 (2026-11-30) */
  journalRounds: (date?: string) =>
    getJson<{ rounds: StockRound[] }>(`/api/journal/rounds${date ? `?date=${date}` : ""}`),
  /** 전일 매매복기 — 어제 줄을 오늘 값으로 채점 (2026-11-25) */
  /** #매일읽기 — 내 원칙·매수전략·매도전략 (2026-11-25) */
  journalCreed: () => getJson<{ text: string; updatedAt: string }>("/api/journal/creed"),
  journalCreedSave: (text: string) =>
    putJson<{ text: string; updatedAt: string }>("/api/journal/creed", { text }),
  journalPrevReview: (date?: string) =>
    getJson<{ date: string | null; rows: PrevTradeReview[] }>(`/api/journal/prev-review${date ? `?date=${date}` : ""}`),
  /** 구간별 매매·수익 현황 (2026-11-27) */
  journalWindows: (date?: string) =>
    getJson<{ windows: JournalWindow[] }>(`/api/journal/windows${date ? `?date=${date}` : ""}`),
  /** 아직 저장 안 한 날의 시장 — 저장할 때 박히는 것과 같은 함수 (2026-11-27) */
  journalContext: (date?: string) =>
    getJson<{ date: string; context: DayContext | null }>(`/api/journal/context${date ? `?date=${date}` : ""}`),
  journalOrders: (date?: string) =>
    getJson<{ date: string; rows: JournalOrder[]; summary: OrderSummary; diary: Diary | null }>(`/api/journal/orders${date ? `?date=${date}` : ""}`),
  journalOrdersSync: (date?: string) =>
    postJson<{ date: string; count: number; summary: OrderSummary }>("/api/journal/orders/sync", { date }),
  journalSave: (e: Partial<JournalEntry> & { date: string }) =>
    putJson<{ entries: JournalEntry[]; stats: JournalStats }>("/api/journal", e),
  paperTrades: () => getJson<PaperResult>("/api/paper"),
  paperTradeAdd: (t: { code: string; name: string; entryPrice: number; qty: number; thesis?: string }) =>
    postJson<PaperResult>("/api/paper", t),
  paperTradeClose: (id: string, exitPrice: number, exitNote?: string) =>
    postJson<PaperResult>(`/api/paper/${id}/close`, { exitPrice, exitNote }),
  paperTradeRemove: (id: string) => deleteJson<PaperResult>(`/api/paper/${id}`),
  marketSignal: (force = false) =>
    getJson<MarketSignal>(`/api/signal/market${force ? "?force=1" : ""}`),
  marketSignalVerify: () => getJson<SignalVerification>("/api/signal/market/verify"),
  signalScreenStart: (market: string, level: "green" | "yellow", limit: number, universe = "trade-value") =>
    postJson<{ jobId: string }>(
      `/api/signal/screen/start?market=${market}&level=${level}&limit=${limit}&universe=${encodeURIComponent(universe)}`,
    ),
  /** 고를 수 있는 모집단 — 서버가 정한다. 화면에 박아 두면 서버와 갈린다 */
  /**
   * 신호등 찾기에 뜰 모집단 — **켠 것만** 온다 (2026-09-01).
   * 카탈로그 전체는 `signalUniverseCatalog()` 다.
   */
  /** 카탈로그 전체 + 지금 선택 — 설정 화면용 */
  signalUniverseCatalog: () =>
    getJson<{ catalog: ScreenUniverse[]; config: { items: UniverseChoice[] } }>(
      "/api/signal/screen/universes/all",
    ),
  signalUniverseSave: (items: UniverseChoice[]) =>
    putJson<{ config: { items: UniverseChoice[] } }>("/api/signal/screen/universes/all", { items }),
  signalScreenUniverses: () =>
    getJson<{ universes: ScreenUniverse[] }>(
      "/api/signal/screen/universes",
    ),
  signalScreenStatus: (jobId: string) => getJson<ScreenJob>(`/api/signal/screen/${jobId}`),
  /** 슈퍼신호등 — 여러 목록에 동시에 걸린 초록의 관찰 목록 */
  /** 표식 근거 — 이 종목은 왜 🌟⚡🌈·신호등·★ 가 붙었나 (2026-09-08) */
  markWhy: (code: string) => getJson<{ code: string; marks: MarkWhy[]; at: string }>(`/api/signal/super/why/${code}`),
  signalSuper: () =>
    getJson<{
      entries: SuperEntry[];
      lastRunDate: string | null;
      minLists: number;
      /** 지금 쓰이는 문턱 — 화면이 조절 칸의 현재값으로 쓴다 */
      config?: {
        minLists: number;
        rainbowDays: number;
        universeSize: number;
        maxEval: number;
        /** 폭이 좁은 날 새 편입 — 담되 표시(mark) / 안 담음(skip) */
        weakRegimeMode?: "mark" | "skip";
      };
      grade: SuperGradeRow[];
      /** 목록 키 → 한글 라벨 (2026-09-08) */
      listLabels?: Record<string, string>;
      /** 전체와 값이 똑같아 서버가 뺀 줄 수 (편입 규칙이 이미 요구하는 조건들) */
      gradeHidden?: number;
      stats: SuperStats;
    }>("/api/signal/super"),
  /**
   * 슈퍼신호등 문턱 — 교집합 몇 곳, 무지개 며칠.
   * ⚠️ 바꾸면 **이미 쌓인 기록의 뜻이 달라진다** — 옛 편입은 옛 문턱으로 걸린 것이다.
   */
  signalSuperConfig: (c: {
    minLists?: number;
    rainbowDays?: number;
    universeSize?: number;
    maxEval?: number;
    /** 폭이 좁은 날 새 편입을 어떻게 할까 — 담되 표시(mark) / 안 담음(skip) */
    weakRegimeMode?: "mark" | "skip";
  }) =>
    putJson<{
      config: {
        minLists: number;
        rainbowDays: number;
        universeSize: number;
        maxEval: number;
        /** 폭이 좁은 날 새 편입 — 담되 표시(mark) / 안 담음(skip) */
        weakRegimeMode?: "mark" | "skip";
      };
    }>("/api/signal/super/config", c),
  /** 대시보드 상세 — 주가·지수·수급 흐름. 클릭했을 때만 */
  signalSuperDetail: (code: string) => getJson<SuperDetail>(`/api/signal/super/detail/${code}`),
  /**
   * 테마 지수 — 상세와 **따로** 받는다.
   * 테마엔 지수가 없어 구성종목 일봉으로 만드는 값이라(최대 8콜) 시트 열림을
   * 잡아두면 안 된다. 서버 캐시 6시간.
   */
  signalSuperTheme: (code: string) =>
    getJson<{ theme: ThemeSeries | null }>(`/api/signal/super/theme/${code}`),
  /** ETF 뒷배 비교선 — 뒷배 점수와 같은 규칙으로 고른 ETF 하나 (6시간 캐시) */
  signalSuperEtf: (code: string) =>
    getJson<{
      etf: {
        code: string;
        name: string;
        weight: number | null;
        series: { date: string; close: number }[];
      } | null;
    }>(`/api/signal/super/etf/${code}`),
  signalSuperExit: (code: string, note: string) =>
    postJson<{ ok: boolean }>(`/api/signal/super/exit/${code}`, { note }),
  signalSuperNote: (code: string, note: string) =>
    putJson<{ ok: boolean }>(`/api/signal/super/note/${code}`, { note }),
  /*
   * **신호등 분석 쪽 짝** (2026-09-01) — 응답이 슈퍼와 **같은 모양**이라
   * `SuperDetailSheet` 하나가 두 원장을 다 그린다(`source` 로 갈린다).
   *
   * 두 원장은 편입 규칙만 다르고 묻는 것은 똑같다 — 시트를 두 벌로 두면
   * 한쪽만 고쳐지는 일이 반드시 생긴다.
   */
  signalListTrackDetail: (code: string) =>
    getJson<SuperDetail>(`/api/signal/list-track/detail/${code}`),
  signalListTrackExit: (code: string, note: string) =>
    postJson<{ ok: boolean }>(`/api/signal/list-track/exit/${code}`, { note }),
  signalListTrackNote: (code: string, note: string) =>
    postJson<{ ok: boolean }>(`/api/signal/list-track/note/${code}`, { note }),
  /** 원장에서 아예 뺀다 — 못 사는 종목이 성적 평균을 오염시키지 않게 */
  signalListTrackRemove: (code: string) =>
    deleteJson<{ ok: boolean; removed: number }>(`/api/signal/list-track/${code}`),
  /**
   * **원장에 선 긋기** — 지우는 게 아니라 옮긴다.
   *
   * `preview` 는 세어만 본다. 무엇이 얼마나 비워지는지 먼저 보여 줘야 사람이
   * 누를지 정한다 — 되돌릴 수 있다 해도 「눌렀더니 뭔가 사라졌다」는 나쁘다.
   */
  signalResetLedgersPreview: () =>
    getJson<LedgerResetReport>("/api/signal/reset-ledgers/preview"),
  signalResetLedgers: () => postJson<LedgerResetReport>("/api/signal/reset-ledgers", {}),
  /** 보관함 (2026-09-02) — 선 긋기로 보관한 옛 원장을 계속 쫓아간다 */
  signalArchives: () => getJson<{ archives: ArchiveMeta[] }>("/api/signal/archives"),
  signalArchive: (stamp: string) => getJson<ArchiveReport>(`/api/signal/archives/${encodeURIComponent(stamp)}`),
  signalSuperJob: () =>
    getJson<{
      status: "idle" | "running" | "done" | "error";
      step: string;
      done: number;
      total: number;
      added: number;
      error?: string;
      /** 약한 장세라 안 담은 수 (설정이 skip 일 때만) */
      skippedWeak?: number;
      regimeWhy?: string | null;
      /**
       * **교집합을 통과한 수**와 **평가 상한에 잘린 수**.
       * 없으면 「후보가 적었다」와 「후보는 많았는데 잘렸다」가 구분이 안 된다 —
       * 처방이 정반대인데도.
       */
      qualified?: number;
      cut?: number;
    }>("/api/signal/super/job"),
  signalSuperRun: () =>
    postJson<{ status: string }>("/api/signal/super/run", {}),
  signalSuperRemove: (code: string) => deleteJson<{ ok: boolean }>(`/api/signal/super/${code}`),
  /** 지금 돌고 있는 찾기 — 전역 작업 띠와 화면 복귀가 본다 */
  signalScreenActive: () =>
    getJson<{
      jobs: {
        id: string;
        done: number;
        total: number;
        market: string;
        universe: string;
        universeLabel: string;
        hits: number;
      }[];
    }>("/api/signal/screen/active"),
  /** 해외·환율·선물·코인 줄의 당일 선 — 야후 spark 배치 3분 캐시 (2026-12-04 시황 개편) */
  globalSparks: (symbols: string[]) =>
    getJson<{ sparks: Record<string, { pts: number[]; prev: number | null }> }>(
      `/api/market/global-sparks?symbols=${encodeURIComponent(symbols.join(","))}`,
    ),
  yahooChart: (symbol: string, range: string) =>
    getJson<YahooChart>(
      `/api/market/yahoo-chart?symbol=${encodeURIComponent(symbol)}&range=${range}`,
    ),
  /* ── 테마 DB (2026-08-28) — 분류는 네이버, 숫자는 우리가 계산 ── */
  /** 저장된 분류 원본 */
  naverThemes: () => getJson<NaverThemeStore>("/api/market/naver-themes"),
  naverThemeSummary: () => getJson<ThemeDbSummary>("/api/market/naver-themes/summary"),
  naverThemeProgress: () =>
    getJson<{ done: number; total: number; at: string; running: boolean }>(
      "/api/market/naver-themes/progress",
    ),
  naverThemeFetch: () => postJson<{ started: boolean }>("/api/market/naver-themes/fetch", {}),
  naverThemeFetchUs: () => postJson<{ started: boolean }>("/api/market/naver-themes/fetch-us", {}),
  /** 테마 강도 — 등락률·상승비율·연속성. **조회 0회**(분류는 파일, 시세는 스냅샷) */
  /** 대세 테마 분석 (2026-10-08) — 기간별 흐름. 조회 0회라 마음껏 눌러도 된다 */
  themeTrend: (market: "kr" | "etf" | "us", days: number) =>
    getJson<TrendResult>(`/api/market/theme-trend/${market}?days=${days}`),
  /** 한눈에 — 시장 셋 × 기간 넷 × 줄 세우기 둘을 한 번에 (2026-10-08) */
  themeTrendOverview: (top = 5) =>
    getJson<OverviewResult>(`/api/market/theme-trend-overview?top=${top}`),
  /** 테마 추이 차트 (2026-12-15) — 테마별 동일가중 지수(첫날 100)와 통계. 조회 0회 */
  themeChart: (source: "mine" | "naver", days: number, imported = false) =>
    getJson<ThemeChartResult>(`/api/market/theme-chart?source=${source}&days=${days}${imported ? "&imported=1" : ""}`),
  /** 테마 구성종목 상세 (2026-12-19) — 기간 등락률 · 외국인·주포 수급(억) */
  themeMembers: (codes: string[]) =>
    getJson<{ rows: ThemeMemberRow[] }>(`/api/market/theme-members?codes=${encodeURIComponent(codes.join(","))}`),
  /** X-Ray — 외국계 창구 순간체결 (2026-12-20). code 없으면 전 종목 */
  xray: (code: string | undefined, min: number) =>
    getJson<{ live: boolean; events: XrayEvent[]; names: Record<string, string> }>(
      `/api/realtime/xray?min=${min}${code ? `&code=${encodeURIComponent(code)}` : ""}`,
    ),
  /** 체결 탭 — 같은 수량 반복 체결 (2026-12-20). win 분, null 이면 담은 전부 */
  /** J레이더 (2026-12-20) — 대세 테마 + 수급 + 차트 + 체결 → 후보 3단, 매도 전략, 백테스트 */
  jradarConfig: () => getJson<{ cfg: JRadarConfig; defaults: JRadarConfig }>("/api/jradar/config"),
  jradarSaveConfig: (cfg: Partial<JRadarConfig>) => putJson<{ cfg: JRadarConfig; defaults: JRadarConfig }>("/api/jradar/config", cfg),
  jradarResetConfig: () => postJson<{ cfg: JRadarConfig; defaults: JRadarConfig }>("/api/jradar/config/reset"),
  jradarScan: (force = false) => getJson<JRadarScan>(`/api/jradar/scan${force ? "?force=1" : ""}`),
  jradarBacktest: () => getJson<JRadarBtState>("/api/jradar/backtest"),
  /** 옛 신호등(세대 6) vs J — 실전 나란히 (2026-12-21) */
  jradarDuel: () => getJson<JRadarDuel>("/api/jradar/duel"),
  jradarRunBacktest: (days: number) => postJson<JRadarBtState>("/api/jradar/backtest", { days }),
  jradarHold: () => getJson<{ rows: JRadarHold[] }>("/api/jradar/hold"),
  jradarAddHold: (h: { code: string; name: string; entryDate: string; entryPrice: number; memo?: string }) =>
    postJson<{ rows: JRadarHold[] }>("/api/jradar/hold", h),
  jradarRemoveHold: (code: string) => deleteJson<{ rows: JRadarHold[] }>(`/api/jradar/hold/${encodeURIComponent(code)}`),
  tape: (code: string, win: number | null) =>
    getJson<TapeResult>(`/api/realtime/tape/${encodeURIComponent(code)}?win=${win == null ? "all" : win}`),
  themeStrength: (market: "kr" | "etf" | "us", includeHidden = false) =>
    getJson<{ themes: ThemeStrength[]; at: string; warming?: boolean; hidden: string[] }>(
      `/api/market/theme-strength/${market}${includeHidden ? "?hidden=1" : ""}`,
    ),
  /**
   * 테마 숨기기 — **지우는 게 아니라 가린다.**
   *
   * 네이버 분류라 지워도 다음 동기화에 그대로 돌아온다. 원본은 두고 가리개만
   * 우리가 갖는다. 서버가 `themeStrength` 한 곳에서 거르므로 테마 DB·MAP·신호등이
   * 전부 따라온다.
   */
  /** names 를 같이 보내면 그 테마가 나중에 사라져도 이름을 보여 줄 수 있다 */
  themeHide: (keys: string[], hidden: boolean, names?: Record<string, string>) =>
    putJson<{ hidden: string[] }>("/api/market/theme-hidden", { keys, hidden, names }),
  themeHideClear: () => deleteJson<{ hidden: string[] }>("/api/market/theme-hidden"),
  naverThemeFetchEtf: () => postJson<{ count: number }>("/api/market/naver-themes/fetch-etf", {}),
  /** 시장 렌즈 — 체온계 + 테마 로테이션 + 미국 밤사이. 조회 0회 */
  marketLens: () => getJson<MarketLens>("/api/market/lens"),
  /* 일봉 캐시 — 5·20·60일 누적의 바탕. 없으면 그 칸들이 통째로 「—」다 */
  dailyClosesBuild: () => postJson<{ started: boolean }>("/api/market/daily-closes/build", {}),
  dailyClosesProgress: () =>
    getJson<{ done: number; total: number; running: boolean }>("/api/market/daily-closes/progress"),
  dailyClosesSummary: () =>
    getJson<{ builtAt: string; total: number }>("/api/market/daily-closes/summary"),
  /** 테마 브리핑 — 국내·미국이 같은 이야기를 하는 짝과 「누가 앞서나」 */
  themeLinks: () => getJson<{ pairs: ThemeLink[]; note: string }>("/api/market/theme-links"),
  /** 국내 테마 하나의 미국 짝 — 업종(회사 언급·낱말)과 편입 사유에 나온 미국 회사 (2026-09-15) */
  themeBridge: (no: number) => getJson<{ bridge: ThemeBridge | null }>(`/api/market/theme-bridge/${no}`),
  /* ── 네이버 증권(개편판) 에서 받는 것들 (2026-09-16, server/naverMarket.ts) ── */
  /** 증시자금동향 — 고객예탁금·신용잔고·펀드(억원), 하루 한 번 바뀐다 */
  naverDeposit: (days = 60) => getJson<{ days: DepositDay[]; at: number; stale: boolean }>(`/api/market/naver/deposit-trend?days=${days}`),
  /** 시장 전체 공매도·대차잔고 — 하루 한 번 센 것을 그대로 준다 (2026-11-27) */
  shortLoan: () => getJson<ShortLoanMarket>("/api/market/short-loan"),
  /** 시장 캘린더 — 경제지표·만기·배당·공모주 */
  naverCalendar: (from?: string, to?: string) =>
    getJson<{ events: CalEvent[]; more: Record<string, number>; at: number; stale: boolean }>(
      `/api/market/naver/calendar${from ? `?from=${from}${to ? `&to=${to}` : ""}` : ""}`,
    ),
  /** 리서치 — 목표주가 변화·애널리스트 집중 산업·요즘 많이 보는·최신 */
  naverResearch: () => getJson<ResearchBoard>("/api/market/naver/research"),
  /** 네이버 AI 시황 브리핑 — 한 시간마다. 우리 리포트와 견주는 「다른 눈」 */
  naverBriefing: () => getJson<{ latest: NaverBriefing | null; recent: NaverBriefing[]; at: number; stale: boolean }>("/api/market/naver/briefing"),
  /** 종목토론 랭킹 — 개인 투자자 관심이 몰린 곳 */
  naverDiscussion: () => getJson<{ rankTime: string; items: DiscussionRank[]; at: number; stale: boolean }>("/api/market/naver/discussion"),
  /** 네이버페이 이용자 랭킹 — 수익률 상위가 담은 종목 · 보유금액 상위 */
  naverNpayRank: (kind: "earningRate" | "assetAmount", age = "all") =>
    getJson<{ day: string; rows: NpayRankRow[]; at: number; stale: boolean }>(`/api/market/naver/npay-rank?kind=${kind}&age=${age}`),
  /** 시세분석(해외) — 미국 순위판(거래대금·거래량·시가총액·상승·하락). 네이버 실시간, 거래소 합침 (2026-09-16) */
  usRank: (kind: UsRankKind, ex: "all" | "NASDAQ" | "NYSE" | "AMEX" = "all", minValue = 0) =>
    getJson<UsRankResult>(`/api/market/us-rank?kind=${kind}&ex=${ex}&minValue=${minValue}&limit=50`),
  /** Kiwoom US rankings (usa24290 gap / usa20880 kiwoom customers), 60s server cache (2026-12-06) */
  usKwRank: (kind: "gap" | "kw", opt: { sort?: "0" | "3"; qry?: "1" | "2" | "3"; unit?: "1" | "2" | "3" } = {}) =>
    getJson<UsKwRankResult>(`/api/us-kiwoom/rank?kind=${kind}&sort=${opt.sort ?? "0"}&qry=${opt.qry ?? "3"}&unit=${opt.unit ?? "1"}`),
  /** 돈의 흐름 「지금」 (2026-09-17, moneyNow.ts) — 판정 띠·돈이 가는 곳·사는 손·내 계좌·시간대 플랜. 60초 캐시, fresh 는 ↻ */
  moneyNow: (fresh = false) => getJson<MoneyNow>(`/api/market/money-now${fresh ? "?fresh=1" : ""}`),
  /* ── 종목분석(해외) 묶음 (2026-09-17) — usMarket.ts. 한투 42업종 · 야후 ETF/트렌딩/일정 · 네이버 인기/종목토론(USA) ── */
  /** 업종 MAP(해외) — 한투 42업종 × 나스닥·뉴욕. 15분 캐시, 첫 로딩은 30초쯤 */
  usSectors: () => getJson<UsSectorMap>("/api/market/us/sectors"),
  /** ETF 자금흐름(해외) — 지수·섹터·채권/금/달러 ETF 스물의 1·5·20일 등락과 거래대금 배수 */
  usEtfFlow: (fresh = false) => getJson<{ at: number; rows: UsEtfRow[]; stale: boolean }>(`/api/market/us/etf-flow${fresh ? "?fresh=1" : ""}`),
  /** 인기·화제(해외) — 네이버 인기 + 야후 trending + 네이버 미국 종목토론(글 제목) */
  usBuzz: () => getJson<UsBuzz>("/api/market/us/buzz"),
  /** 실적·일정(해외) — 심볼들의 다음 실적 발표일·예상 EPS·배당락 (야후, 심볼별 6시간 캐시) */
  usEvents: (symbols: string[]) =>
    getJson<{ at: number; events: UsEvent[] }>(`/api/market/us/events?symbols=${encodeURIComponent(symbols.join(","))}`),
  /** 한미 짝 타일 — 국내 테마마다 대표 미국 업종 하나 (2026-09-15). 국내 등락은 themeStrength 로 붙인다 */
  themeBridgePairs: () => getJson<{ usAt: string; pairs: BridgePairRow[] }>("/api/market/theme-bridge/pairs"),
  /** 미국 업종 하나의 대표 종목(시총 순) — 미국 짝 칸에서 업종을 누르면 (2026-09-15) */
  themeBridgeUsIndustry: (code: string) =>
    getJson<{ industry: UsIndustryTop | null }>(`/api/market/theme-bridge/us-industry/${encodeURIComponent(code)}`),
  /** 어젯밤 크게 움직인 미국 업종 → 붙은 국내 테마와 오늘 등락 (2026-09-15) */
  themeBridgeOvernight: () => getJson<{ usAt: string; rows: OvernightBridgeRow[] }>("/api/market/theme-bridge/overnight"),
  /** 미국 ETF 구성종목 — 섹터 MAP 타일을 눌렀을 때. 하루 캐시라 여닫아도 조회가 안 는다 */
  /** 미국 테마 MAP 타일 크기 — 20일 평균 거래대금(달러). 6시간 캐시 (2026-12-07) */
  usThemeSizes: (symbols: string[]) =>
    getJson<{ sizes: Record<string, number | null> }>(`/api/market/us-theme-sizes?symbols=${encodeURIComponent(symbols.join(","))}`),
  usEtfHoldings: (symbol: string) =>
    getJson<UsEtfHoldings>(`/api/market/us-etf-holdings?symbol=${encodeURIComponent(symbol)}`),
  /** 섹터 ETF 한 장 — 타일을 눌러 「이 섹터」 탭을 열었을 때만 (2026-11-30) */
  /** 화제 솎기 — 없으면 null. 화면은 띠만 빼고 그대로 그린다 (2026-12-02) */
  newsTriage: () => getJson<{ triage: TriageResult | null }>("/api/feed/news/triage"),
  /**
   * **지금부터 다시 재기** (2026-12-02) — 편입일·편입가를 지금 값으로.
   * 값은 서버가 받는다(화면이 보낸 가격을 믿으면 낡은 값이 원장에 박힌다).
   */
  watchRebase: (codes: string[]) =>
    postJson<{ ok: boolean; 다시잰것: number; 건너뜀: string[] }>("/api/watchlist/rebase", { codes }),
  /** 코드를 붙여 넣어 한 번에 담기 — 줄바꿈·쉼표·공백 아무거나 (2026-12-02) */
  watchBulkAdd: (group: string, codes: string) =>
    postJson<{ ok: boolean; group: string; 담음: number; 모름: string[] }>("/api/watchlist/bulk-add", {
      group,
      codes,
    }),
  /** ETF 펼치기 — 관심종목 그룹의 ETF 와 그 편입종목 (2026-12-02) */
  /** `quotes: false` — 구성종목만(키움 0회). 시세를 따로 받는 화면용 (시세분석 펼치기) */
  /** `etfs` — 이 ETF 들만(쪽 하나). 비우면 그룹 전체 */
  etfExpand: (group = "ETF", quotes = true, etfs?: string[]) =>
    getJson<EtfExpand>(
      `/api/watchlist/etf-expand?group=${encodeURIComponent(group)}${quotes ? "" : "&quotes=0"}${
        etfs && etfs.length > 0 ? `&etfs=${encodeURIComponent(etfs.join(","))}` : ""
      }`,
    ),
  usEtfBrief: (symbol: string) =>
    getJson<UsEtfBrief>(`/api/market/us-etf-brief?symbol=${encodeURIComponent(symbol)}`),
  /** 주도섹터 띠의 뉴스 — 여러 심볼을 한 번에. 구성종목까지 받지 않는다 */
  usSectorNews: (symbols: string[]) =>
    getJson<Record<string, UsEtfNews[]>>(
      `/api/market/us-sector-news?symbols=${encodeURIComponent(symbols.join(","))}`,
    ),
  usDetail: (symbol: string) => getJson<UsDetail>(`/api/market/us-detail/${encodeURIComponent(symbol)}`),
  usChart: (symbol: string, period: "D" | "W" | "M") =>
    getJson<{
      candles: { t: string; open: number; high: number; low: number; close: number; volume: number }[];
      error: string | null;
    }>(`/api/market/us-chart/${encodeURIComponent(symbol)}?period=${period}`),
  /** 네이버 컨센서스·추정치 (2026-09-24) — 국내: 추정 PER·EPS·목표주가·다음 해 추정·같은 업종 / 미국: 목표주가 평균·최고·최저 */
  naverOutlook: (code: string) => getJson<{ outlook: KrOutlook | null }>(`/api/market/naver-outlook/${encodeURIComponent(code)}`),
  /**
   * 이 종목이 속한 업종의 **시총가중 평균 PER·PBR** (2026-10-21).
   * 어디서도 안 주므로 우리가 집계한다 — 서버 `sectorValuation.ts` 머리말 참고.
   * 기준은 **작년 결산**이라 밸류에이션 띠의 첫 칸과만 견준다.
   */
  sectorValuation: (code: string) =>
    getJson<{ sector: SectorValue | null }>(`/api/market/sector-valuation/${encodeURIComponent(code)}`),
  /** 종목별 증권사 리포트 — 본문 요약·PDF·목표주가 변경 (2026-09-25) */
  stockReports: (code: string, limit = 8) => getJson<{ reports: StockReport[] }>(`/api/market/reports/${encodeURIComponent(code)}?limit=${limit}`),
  usConsensus: (symbol: string) => getJson<{ consensus: UsConsensus | null }>(`/api/market/us-consensus/${encodeURIComponent(symbol)}`),
  /** `I` = 당일 1분봉 (2026-09-01). 나머지는 기간별시세 일·주·월봉 */
  futuresChart: (
    code: string,
    period: "I" | "D" | "W" | "M",
    days: number,
    market: "F" | "CM" = "CM",
  ) =>
    getJson<{
      code: string;
      candles: { t: string; open: number; high: number; low: number; close: number; volume: number }[];
      error: string | null;
      /** 오늘 밤 야간 세션이 없다(다음 거래일이 휴장) — 시트가 한 줄 적는다 (2026-09-23) */
      nightClosed?: boolean;
    }>(
      `/api/market/futures-chart?code=${encodeURIComponent(code)}&period=${period}&days=${days}&market=${market}`,
    ),
  /** 표 칸 너비 — 화면 이름 → 칸 키 → 픽셀. 카드 배치와 같은 층이라 서버에 둔다 */
  columnWidths: () => getJson<Record<string, Record<string, number>>>("/api/settings/columns"),
  columnWidthsSave: (o: Record<string, Record<string, number>>) =>
    putJson<Record<string, Record<string, number>>>("/api/settings/columns", o),
  cardOrder: () => getJson<Record<string, string[]>>("/api/settings/cards"),
  cardOrderSave: (o: Record<string, string[]>) =>
    putJson<Record<string, string[]>>("/api/settings/cards", o),
  /** `saved` 는 서버에 한 번이라도 저장된 적이 있는지 — 첫 이사 때 필요하다 */
  menuPrefs: () => getJson<MenuPrefsDto & { saved: boolean }>("/api/settings/menu"),
  menuPrefsSave: (p: MenuPrefsDto) => putJson<MenuPrefsDto>("/api/settings/menu", p),
  signalTrack: () => getJson<TrackSummary>("/api/signal/track"),
  /** 시작만 시킨다 — 몇 분짜리 일이라 붙들고 기다리면 프록시가 먼저 끊는다 */
  signalTrackRun: (force = false) =>
    postJson<TrackJob>(`/api/signal/track/run${force ? "?force=1" : ""}`),
  signalTrackJob: () => getJson<TrackJob | null>("/api/signal/track/job"),
  signalTrackConfig: () => getJson<TrackConfig>("/api/signal/track/config"),
  signalTrackConfigSave: (c: TrackConfig) =>
    putJson<TrackConfig>("/api/signal/track/config", c),
  signalScreenRuns: () => getJson<{ runs: ScreenRunSummary[] }>("/api/signal/screen/runs"),
  signalScreenRun: (id: string) => getJson<ScreenRun>(`/api/signal/screen/runs/${id}`),
  signalScreenDiff: (from: string, to: string) =>
    getJson<{ added: ScreenHit[]; removed: ScreenHit[]; stayed: ScreenHit[] }>(
      `/api/signal/screen/diff?from=${from}&to=${to}`,
    ),
  reviewableReports: () =>
    getJson<{ reports: ReviewableReport[] }>("/api/report/reviewable"),
  reviewReport: (date: string, edition: string) =>
    getJson<{ result: ReviewResult | null }>(
      `/api/report/review?date=${date}&edition=${encodeURIComponent(edition)}`,
    ),
  /** 매매 참고 종목 — 리포트와 같은 목록. 마켓 브리핑 「지금」이 쓴다 (2026-10-21) */
  reportPicks: () => getJson<{ picks: ReportPicks | null }>("/api/report/picks"),
  reportSchedule: () =>
    getJson<{
      schedule: { slots: EditionSlot[]; earningsMode?: boolean };
      defaults: { slots: EditionSlot[] };
    }>("/api/report/schedule"),
  /** `earningsMode` — 실적 시즌에만 켜는 묶음 (2026-10-21) */
  reportScheduleSave: (slots: EditionSlot[], earningsMode?: boolean) =>
    putJson<{ schedule: { slots: EditionSlot[]; earningsMode?: boolean } }>("/api/report/schedule", {
      slots,
      earningsMode,
    }),
  /** 곧바로 jobId 를 돌려준다. 진행 상황은 reportPublishStatus 로 폴링한다 */
  reportPublishNow: (deliver = false) =>
    postJson<{ jobId: string }>("/api/report/publish-now", { deliver }),
  reportPublishStatus: (jobId: string) => getJson<PublishJob>(`/api/report/publish/${jobId}`),
  /** 지금 돌고 있는 작업 — 페이지를 옮겨도 진행 상황을 되찾으려고 */
  activeJobs: () => getJson<{ jobs: { id: string; job: PublishJob }[] }>("/api/report/jobs/active"),
  exchangeQuotes: (code: string) =>
    getJson<{ code: string; exchanges: ExchangeQuote[] }>(`/api/market/exchanges/${code}`),
  channelConfig: () =>
    getJson<{
      config: { pickAuto: PickAutoConfig; pinned: string[] };
      defaults: { pickAuto: PickAutoConfig; pinned: string[] };
      intervals: number[];
      mailConfigured: boolean;
    }>("/api/channels/config"),
  channelConfigSave: (config: { pickAuto: PickAutoConfig; pinned: string[] }) =>
    putJson<{ config: { pickAuto: PickAutoConfig; pinned: string[] } }>(
      "/api/channels/config",
      config,
    ),
  /** 고정 채널 원문 — 선별·AI 를 안 거친다 */
  channelPinned: (edition: string, limit = 3, force = false) =>
    getJson<{ posts: PinnedPost[]; summary?: string | null; health?: PinnedHealth }>(
      `/api/channels/pinned?edition=${edition}&limit=${limit}${force ? "&force=1" : ""}`,
    ),
  /** 주도주 탐색기. 뉴스는 섹터마다 네이버를 부르므로 원할 때만 켠다 */
  /** 일정 매매 — 목록은 가볍고, 추적은 종목마다 일봉을 받아 몇 십 초 걸린다 */
  /** 종가배팅 — 지금 시장 조건 */
  betGauge: () => getJson<{ day: BetGaugeDay; verdicts: BetVerdict[] }>("/api/pulse/closebet/gauge"),
  /** 과거 검증. 종목마다 일봉을 받아 몇 십 초 걸린다 */
  /*
   * 유가·환율은 **일부러 안 건다**(999). 둘은 조건별 표에서 따로 보는 쪽이 낫다 —
   * 넷을 한꺼번에 걸면 남는 날이 너무 적어서 승률이 아무 말도 못 한다.
   * 금리는 사용자가 정한 상승폭 상한을 그대로 넘긴다.
   */
  betBacktest: (
    codes: string,
    days: number,
    venue: "krx" | "nxt",
    futuresMin: number,
    y10MaxRise: number,
    y30MaxRise: number,
  ) =>
    getJson<BetBacktest>(
      `/api/pulse/closebet/backtest?codes=${encodeURIComponent(codes)}&days=${days}&venue=${venue}` +
        `&futuresMin=${futuresMin}&oilMax=999&fxMax=999` +
        `&y10MaxRise=${y10MaxRise}&y30MaxRise=${y30MaxRise}`,
    ),
  betLog: (settled = false) =>
    getJson<BetLogSummary>(`/api/pulse/closebet/log${settled ? "?settled=1" : ""}`),
  betLogRun: () => postJson<{ days: number; scored: number }>("/api/pulse/closebet/log/run"),
  eventPlays: () => getJson<{ plays: EventPlay[] }>("/api/event-plays"),
  eventPlaysTrack: () => getJson<{ plays: EventPlayResult[] }>("/api/event-plays/track"),
  eventPlaySave: (p: Partial<EventPlay>) =>
    putJson<{ plays: EventPlay[] }>("/api/event-plays", p),
  eventPlayRemove: (id: string) =>
    deleteJson<{ plays: EventPlay[] }>(`/api/event-plays/${encodeURIComponent(id)}`),
  leaderScan: (withNews = false) =>
    getJson<LeaderScan>(`/api/pulse/leaders${withNews ? "" : "?news=0"}`),
  /** 탐색기 성적 — 종목마다 일봉을 받아 몇 십 초 걸린다 */
  leaderTrack: () => getJson<LeaderTrackResult>("/api/pulse/leaders/track"),
  /** 판의 흐름 — 날짜 × 섹터 격자 (2026-09-08) */
  leaderFlow: (days = 10) => getJson<LeaderFlow>(`/api/pulse/leaders/flow?days=${days}`),
  leaderConfig: () => getJson<LeaderConfig>("/api/pulse/leaders/config"),
  leaderConfigSave: (c: LeaderConfig) => putJson<LeaderConfig>("/api/pulse/leaders/config", c),
  pulse: (force = false) => getJson<MarketPulse>(`/api/pulse${force ? "?force=1" : ""}`),
  pulseBrief: (force = false) =>
    getJson<PulseBrief>(`/api/pulse/brief${force ? "?force=1" : ""}`),
  usKr: () => getJson<{ links: EvaluatedLink[]; themeNames: string[]; at: string }>("/api/us-kr"),
  usKrCorrelation: () => getJson<{ result: CorrelationResult | null }>("/api/us-kr/correlation"),
  usKrCorrelate: (days = 60) =>
    postJson<{ result: CorrelationResult }>(`/api/us-kr/correlation?days=${days}`),
  /**
   * 보드 화면 구성 — **서버(전역)**.
   *
   * localStorage 는 창끼리 공유돼서 창 하나가 다른 창의 구성을 덮어썼다.
   * `saved` 가 false 면 아직 서버에 올린 적이 없다는 뜻이라, 화면이 예전 로컬 값을
   * 그때 한 번 올려 준다(빈 값으로 덮어쓰면 짜 둔 구성이 사라진다).
   */
  boardPrefs: () =>
    getJson<{ presets: BoardPresetDto[]; saved: boolean }>("/api/settings/board"),
  boardPrefsSave: (presets: BoardPresetDto[]) =>
    putJson<{ presets: BoardPresetDto[] }>("/api/settings/board", { presets }),

  rankSpecs: () => getJson<{ groups: RankSpecGroup[] }>("/api/rank/specs"),
  rank: (
    key: string,
    market = "000",
    exchange = "3",
    limit = 100,
    /** 명세가 고를 수 있게 열어 둔 파라미터 (`RankResult.spec.choices`) */
    chosen?: Record<string, string>,
    /** 당일 봉(시·고·저)도 받을까 — 켤 때만 ka10095 가 나간다 (2026-09-22) */
    candle = false,
    /**
     * 화면이 들고 가는 종목 코드 — **「최근조회」와 「관심종목」** (2026-09-22 · 12-01).
     *
     * 최근 본 목록은 **이 브라우저의 localStorage 에만** 있다 — 서버는 그 목록을 모른다.
     * 관심종목은 서버에 있지만 **어느 그룹을 보고 있는지는 화면만 안다.**
     * 둘 다 서버의 같은 입구(`codeTable`)가 표를 입힌다. 「ETF」는 코드를 서버가 고른다.
     */
    codes?: string[],
  ) => {
    const extra = Object.entries(chosen ?? {})
      .map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("");
    const codeParam = codes && codes.length > 0 ? `&codes=${encodeURIComponent(codes.join(","))}` : "";
    return getJson<RankResult>(
      `/api/rank/${key}?market=${market}&exchange=${exchange}&limit=${limit}${extra}${candle ? "&candle=1" : ""}${codeParam}`,
    );
  },
  /* 시세분석 › 전광판의 판(쪽·레이블·종목) — 시세는 `rank("signboard", …, codes)` 로 따로 (2026-12-10) */
  signboard: () => getJson<SignboardDto>("/api/rank/signboard/board"),
  signboardSave: (b: SignboardDto) => putJson<SignboardDto>("/api/rank/signboard/board", b),
  /* 종목 → 네이버 테마(지수·제도 묶음 뺌) — 시세분석 「테마로 묶기」(2026-12-10) */
  themesOf: (codes: string[]) =>
    getJson<{ themes: Record<string, string[]>; sizes: Record<string, number> }>(`/api/rank/themes-of?codes=${encodeURIComponent(codes.join(","))}`),
  /** 종가 베팅 후보 (2026-12-10) — 다섯 칸 + 거르기. 서버 90초 캐시 위에서 거른다 */
  /** 종배 테스트 (2026-12-11) — 고른 종목의 「종가에 샀다면 다음날」. 일봉 원장만 읽는다 */
  closeBetTest: (picks: { code: string; name: string; date: string }[], days: number) =>
    getJson<CloseBetTestResult>(
      `/api/rank/closebet-test?days=${days}&picks=${encodeURIComponent(picks.map((p) => `${p.code}:${p.name.replace(/[:,]/g, " ")}:${p.date}`).join(","))}`,
    ),
  closeBetPick: (q: { minCap: number; minTv: number; minVol: number; minRate: number | null; commonOnly: boolean }) =>
    getJson<CloseBetPickResult>(
      `/api/rank/closebet-pick?minCap=${q.minCap}&minTv=${q.minTv}&minVol=${q.minVol}&minRate=${q.minRate ?? ""}&commonOnly=${q.commonOnly ? 1 : 0}`,
    ),
  signboardTop: () =>
    getJson<{
      at: string;
      labels: {
        id: string;
        label: string;
        page: number;
        pageName: string;
        avg: number | null;
        up: number;
        dn: number;
        n: number;
        /** 레이블 속 종목 (2026-12-17 — 전광판 팝업). 옛 서버엔 없다 */
        stocks?: { code: string; name: string; rate: number | null }[];
      }[];
    }>("/api/rank/signboard/top"),
  sectorFlow: (subject = "foreign", window = 5) =>
    getJson<SectorFlowResult>(`/api/sector-flow?subject=${subject}&window=${window}`),
  sectorFlowStocks: (market: string, code: string) =>
    getJson<{
      stocks: { code: string; name: string; price: number; changeRate: number }[];
      /** 전 종목 등락률이 0 — 아직 장이 열리지 않았다는 뜻 */
      beforeTrading: boolean;
    }>(`/api/sector-flow/stocks?market=${market}&code=${code}`),
  sectorFlowBackfill: (days = 60) =>
    postJson<{ added: number; skipped: number; total: number }>(
      `/api/sector-flow/backfill?days=${days}`,
    ),
  /** 내 태그 원본 — 이름·종목만, 계산 없이 빠르게 (같은 이름 확인용, 2026-09-15) */
  customThemesRaw: () =>
    getJson<{ themes: { id: string; name: string; codes: string[] }[] }>("/api/custom-themes/raw"),
  customThemeCreate: (t: {
    name: string;
    memo?: string;
    codes?: string[];
    source?: "manual" | "infostock";
  }) =>
    postJson<{ themes: unknown[] }>("/api/custom-themes", t),
  customThemeUpdate: (id: string, patch: { name?: string; memo?: string; codes?: string[] }) =>
    patchJson<{ themes: unknown[] }>(`/api/custom-themes/${id}`, patch),
  customThemeRemove: (id: string) => deleteJson<{ themes: unknown[] }>(`/api/custom-themes/${id}`),
  customThemeToggleStock: (id: string, code: string) =>
    postJson<{ themes: unknown[] }>(`/api/custom-themes/${id}/stocks/${code}`),
  customThemeFromWatchlist: (name: string, group?: string, memo?: string) =>
    postJson<{ themes: unknown[] }>("/api/custom-themes/from-watchlist", { name, group, memo }),
  tradeStocks: (key: string) =>
    getJson<{
      stocks: { code: string; name: string; changeRate: number; marketCap?: number | null }[];
      from: "theme" | "sector" | "none";
      label: string;
    }>(`/api/trade/${key}/stocks`),
  /** 관심종목 통합(KRX+NXT) 시세 — NXT 프리·애프터에 0B 오버레이가 조용할 때의 값 */
  watchQuotes: () =>
    getJson<{ quotes: Record<string, { price: number; changeRate: number }> }>(
      "/api/watchlist/quotes",
    ),
  /* 추적기 (2026-11-30) — 바구니별 성적. 구워 둔 작은 파일을 읽는다 */
  basketReport: () => getJson<{ report: BasketReport | null; stale: boolean; job: BasketJob }>("/api/basket"),
  basketJob: () => getJson<BasketJob>("/api/basket/job"),
  basketRun: (force = false) => postJson<{ ok: boolean; job: BasketJob }>("/api/basket/run", { force }),
  /* 하루 루틴 (2026-11-30) — 항목·체크·명언을 한 번에 받는다 */
  routineDay: (date?: string, quoteCategory?: string) =>
    getJson<RoutineDay>(
      `/api/routine?${date ? `date=${date}&` : ""}${quoteCategory ? `quoteCategory=${encodeURIComponent(quoteCategory)}` : ""}`,
    ),
  routineMonth: (year: number, month: number) =>
    getJson<{ year: number; month: number; days: RoutineDaySummary[] }>(
      `/api/routine/month?year=${year}&month=${month}`,
    ),
  /** 그날의 독한 한마디 — 체크 기록으로 센다 */
  routineVerdict: (date: string) => getJson<RoutineVerdict>(`/api/routine/verdict?date=${date}`),
  routineQuoteCategories: () =>
    getJson<{ total: number; categories: { c: string; n: number }[] }>("/api/routine/quote-categories"),
  routineItemAdd: (patch: Partial<RoutineItem> & { label: string }) =>
    postJson<{ item: RoutineItem }>("/api/routine/items", patch),
  routineItemUpdate: (id: string, patch: Partial<RoutineItem>) =>
    patchJson<{ item: RoutineItem }>(`/api/routine/items/${id}`, patch),
  /** 기본은 **보관**이라 지난 기록이 남는다. `purge` 면 기록까지 지운다 */
  routineItemRemove: (id: string, purge = false) =>
    deleteJson<{ ok: boolean; items: RoutineItem[] }>(`/api/routine/items/${id}${purge ? "?purge=1" : ""}`),
  routineReorder: (slot: RoutineSlot, ids: string[]) =>
    postJson<{ items: RoutineItem[] }>("/api/routine/reorder", { slot, ids }),
  routineCheck: (date: string, itemId: string, patch: { done?: boolean; note?: string }) =>
    postJson<{ check: RoutineCheck; checks: Record<string, RoutineCheck>; streak: { current: number; best: number } }>(
      "/api/routine/check",
      { date, itemId, ...patch },
    ),
  /* 메모장 — 자유 메모 + 일기 (종목 메모와 다른 저장소) */
  memoList: (q = "", tag = "") =>
    getJson<{ items: MemoEntry[] }>(
      `/api/memo?q=${encodeURIComponent(q)}&tag=${encodeURIComponent(tag)}`,
    ),
  memoTags: () => getJson<{ tags: { tag: string; count: number }[] }>("/api/memo/tags"),
  memoAdd: (title: string, body: string, tags: string[]) =>
    postJson<{ memo: MemoEntry }>("/api/memo", { title, body, tags }),
  memoUpdate: (
    id: string,
    patch: Partial<Pick<MemoEntry, "title" | "body" | "tags" | "pinned" | "stocks">>,
  ) => patchJson<{ memo: MemoEntry }>(`/api/memo/${id}`, patch),
  /** 이 종목에 매어 둔 메모 — 종목 상세가 읽는다 */
  memosOfStock: (code: string) => getJson<{ items: MemoEntry[] }>(`/api/memo/stock/${code}`),
  memoRemove: (id: string) => deleteJson<{ ok: boolean }>(`/api/memo/${id}`),
  /**
   * 붙임 파일 올리기 — **바이너리 그대로** 보낸다(base64 는 3분의 1 부푼다).
   * 이름은 한글·공백이 흔해 헤더에 그냥 넣으면 깨지므로 base64 로 감싼다.
   */
  memoFileAdd: async (id: string, file: File): Promise<{ file: MemoFile }> => {
    const res = await fetch(`/api/memo/${id}/files`, {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "x-file-name": btoa(String.fromCharCode(...new TextEncoder().encode(file.name))),
        "x-file-type": file.type || "application/octet-stream",
      },
      body: file,
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "올리지 못했습니다");
    return res.json() as Promise<{ file: MemoFile }>;
  },
  memoFileRemove: (id: string, fileId: string) =>
    deleteJson<{ ok: boolean }>(`/api/memo/${id}/files/${fileId}`),
  /** 미리보기·내려받기 주소 — `inline` 이면 브라우저가 열고, 아니면 받는다 */
  memoFileUrl: (id: string, fileId: string, inline = false) =>
    `/api/memo/${id}/files/${fileId}${inline ? "?inline=1" : ""}`,
  /** 장중 투자자별 누적 순매수 — 01 코스피 · 02 코스닥 · 03 K200선물. 시트 열 때만 */
  intradayFlow: (market: "01" | "02" | "03") =>
    getJson<{ date: string; points: IntraFlowPoint[] }>(
      `/api/market/intraday-flow?market=${market}`,
    ),
  /** 큰 변화 브리핑 — 분기·반기·연간으로 크게 움직인 품목. pending>0 이면 아직 채우는 중 */
  tradeBrief: () =>
    getJson<{
      rows: {
        key: string;
        label: string;
        watch: "export" | "import";
        quarter: { cur: number; prev: number; rate: number | null } | null;
        half: { cur: number; prev: number; rate: number | null } | null;
        year: { cur: number; prev: number; rate: number | null } | null;
        top: number;
      }[];
      pending: number;
    }>("/api/trade/brief"),
  /** 품목의 월별 수출·수입 시계열 (36개월) — 품목을 펼칠 때만 부른다 */
  tradeHistory: (key: string) =>
    getJson<{ months: { month: string; exportUsd: number; importUsd: number }[] }>(
      `/api/trade/${key}/history`,
    ),
  /** 품목의 나라별 상위 — 어느 나라로 얼마나 + 그 나라 안의 세부 품목 구성 */
  tradeCountries: (key: string) =>
    getJson<{
      month: string;
      watch: "export" | "import";
      rows: {
        country: string;
        exportUsd: number;
        importUsd: number;
        yoy: number | null;
        top: { name: string; usd: number; share: number }[];
      }[];
      /** 상위 5개 나라의 최근 13개월 흐름 — 값은 보는 방향(수출/수입) */
      series: { months: string[]; countries: { country: string; values: number[] }[] } | null;
    }>(`/api/trade/${key}/countries`),
  breadth: (days = 60) =>
    getJson<{ days: number; points: BreadthPoint[]; summary: string }>(
      `/api/breadth?days=${days}`,
    ),
  signal: (code: string, force = false) =>
    getJson<SignalResult>(`/api/signal/${code}${force ? "?force=1" : ""}`),
  signalBatch: (codes: string[]) =>
    getJson<{ results: Record<string, SignalResult> }>(
      `/api/signal/batch?codes=${codes.join(",")}`,
    ),
  signalConfig: () =>
    getJson<{ config: SignalConfig; defaults: SignalConfig }>("/api/signal/config"),
  signalConfigSave: (config: SignalConfig) =>
    putJson<{ config: SignalConfig }>("/api/signal/config", config),
  /** 엔진 히스토리 (2026-09-03) — 목록과 지금 고른 것 */
  signalEngines: () =>
    getJson<{ engines: SignalEngine[]; current: string | null }>("/api/signal/engines"),
  /** 엔진을 고른다 — 그 값이 통째로 저장된다 */
  signalEngineApply: (id: string) =>
    postJson<{ config: SignalConfig; engine: string }>(`/api/signal/engines/${id}/apply`, {}),
  /** 판정 요약 — 「몇 점부터 값을 하나」. 파일에서 읽으므로 조회 0회 */
  signalVerdict: () => getJson<{ verdict: SignalVerdict | null }>("/api/signal/verdict"),

  /* ── 조건 검색 (2026-09-01) — 증권사 조건검색식처럼 ────────────────
     신호등이 **점수**라면 이건 **이분법**이다. 점수는 한두 기준이 나빠도 나머지가
     좋으면 걸리는데, 그래서 「정배열인 것만」을 못 고른다 — 점수 안에 묻힌다. */
  condStart: (query: CondQuery) => postJson<{ jobId: string }>("/api/signal/cond/start", query),
  condJob: (id: string) => getJson<CondJob>(`/api/signal/cond/${id}`),
  /**
   * **조건 필드 사전** (2026-09-01) — 이름 · 단위 · 뜻 · 쓸 만한 값.
   *
   * 예전엔 화면이 신호등 기준 목록을 그대로 깔았다. 그래서 「덩치 (클수록 안
   * 움직인다)」 같은 것이 조건 이름으로 나왔고, 단위를 아무 데서도 말해 주지
   * 않아 「덩치 ≥ 3000」이 3천억인지 3천만원인지 알 수 없었다.
   */
  condFields: () =>
    getJson<{
      fields: CondField[];
      /** 밸류 칸(PER·PBR)이 얼마나 차 있나 — 결과가 적을 때 「조건이 빡센가 자료가 덜 찼나」를 가른다 */
      valuation?: { 종목수: number; 수집중: boolean };
    }>("/api/signal/cond/fields"),
  /** 조건식 자동 실행 설정 (2026-10-26) — 켜고 끄기·언제 돌릴지. 방은 텔레그램 동향에서 */
  condAutoConfig: () => getJson<CondAutoConfig>("/api/signal/cond/auto-config"),
  condAutoConfigSave: (next: Partial<CondAutoConfig>) =>
    putJson<CondAutoConfig>("/api/signal/cond/auto-config", next),
  condPresets: () => getJson<{ presets: CondPreset[] }>("/api/signal/cond/presets"),
  condPresetSave: (name: string, query: CondQuery) =>
    postJson<{ presets: CondPreset[] }>("/api/signal/cond/presets", { name, query }),
  condPresetAuto: (id: string, on: boolean) => putJson<{ presets: CondPreset[] }>(`/api/signal/cond/presets/${id}/auto`, { on }),
  /** 전종목 마크 집계 — 수뿐 (데일리 리포트) */
  /** 당일 수급 우위 — 외국인·기관계·쌍끌이 상위 10 (억원, 데일리 리포트, 2026-12-17) */
  flowToday: () => getJson<FlowToday>("/api/rank/flow-today"),
  marksStats: () => getJson<MarksStats>("/api/signal/marks/stats"),
  condPresetRemove: (id: string) =>
    deleteJson<{ presets: CondPreset[] }>(`/api/signal/cond/presets/${id}`),
  /**
   * 신호등 백테스트 — 기준을 바꿔 과거를 다시 매긴다. **저장하지 않는다.**
   * 일봉으로 되살릴 수 있는 기준만 쓴다(테마·ETF·수급·재무는 그때의 구성을 모른다).
   */
  /** 백그라운드 시작 (2026-08-28) — 결과는 /result 를 폴링해서 받는다 */
  signalBacktest: (body: {
    limit: number;
    days: number;
    config: SignalConfig;
    /** 000 전체 · 001 코스피 · 101 코스닥 */
    market?: string;
  }) =>
    postJson<{ started: boolean }>("/api/signal/backtest", body),
  signalBacktestProgress: () =>
    getJson<{ done: number; total: number; running: boolean }>("/api/signal/backtest/progress"),
  /** 마지막 결과 — 탭을 떠났다 돌아와도 그대로 (서버 재시작이면 없다) */
  signalBacktestResult: () =>
    getJson<{ result: SignalBacktestResult | null; at: string; error?: string }>(
      "/api/signal/backtest/result",
    ),
  /*
   * 시뮬레이터 (2026-08-31) — 백테스트가 남긴 **원시값 창고**를 설정만 바꿔
   * 다시 채점한다. API 를 안 부르므로 즉답이고, 파일이라 서버 재시작에도 남는다.
   */
  signalSamples: () =>
    getJson<{ has: boolean; builtAt?: string; days?: number; codeCount?: number; obs?: number }>(
      "/api/signal/samples",
    ),
  /**
   * **원장으로 표본 만들기** (2026-09-01) — 조회 0회, 몇 초.
   *
   * 예전엔 백테스트를 돌려야 표본이 생겼다(40~60분 · 거래대금 상위 500종목).
   * 이제 전종목 원장과 일봉이 매일 쌓이므로 파일만 읽어 만든다.
   *
   * `minVolEok` 은 **그날 거래대금 하한(억)** 이다. 기본 100 —
   * 거래가 거의 없는 종목은 종가가 안 변해 수익률 0 이 쌓이고, 그 0 들이 시장
   * 기준선을 끌어올려 모든 기준이 실제보다 나빠 보이게 만든다. 게다가 살 수도 없다.
   */
  signalSamplesFromLedger: (body?: { minFlowDays?: number; minVolEok?: number }) =>
    postJson<LedgerSampleProgress>("/api/signal/samples/fromLedger", body ?? {}),
  signalSamplesFromLedgerProgress: () =>
    getJson<LedgerSampleProgress>("/api/signal/samples/fromLedger/progress"),
  signalSimulate: (config?: SignalConfig) =>
    postJson<{ result: SignalSimResult }>("/api/signal/simulate", config ? { config } : {}),
  /**
   * 전수 훑기 — 켤 수 있는 기준의 **모든 조합**.
   * 순위는 뒤쪽 절반(검증 구간) 성적으로 매긴다 — 앞에서만 좋은 조합을 거르려는 것이다.
   */
  signalSweep: (config?: SignalConfig, top = 20) =>
    postJson<{ result: SignalSweepResult }>("/api/signal/sweep", { config, top }),
  /**
   * 조건부 성적표 — **어디서 먹히고 어디서 안 먹히나.**
   * 표본 안에서 그날 시장을 되짚으므로 조회가 0회다.
   */
  signalConditional: (config?: SignalConfig) =>
    postJson<{ result: SignalCondResult }>("/api/signal/conditional", { config }),
  /**
   * 슈퍼신호등 재구성 — **두 겹 문이 각각 값을 하나.**
   * 표본에서 일곱 목록 중 여섯을 되살려 「교집합만」·「초록만」·「둘 다」를 견준다.
   */
  /* ---------------- 신호등 분석 (목록별 추적, 2026-08-31) ---------------- */
  listTrack: () => getJson<ListTrackSummary>("/api/signal/list-track"),
  /**
   * **실전 성적표** (2026-10-07) — 원장을 점수·장세·연속일·순위·경보로 가로지른다.
   * 서버가 파일만 읽으므로 조회 0회.
   */
  scoreCard: () => getJson<{ list: ScoreCard; super: ScoreCard }>("/api/signal/scorecard"),
  listTrackJob: () =>
    getJson<{
      status: string;
      step: string;
      done: number;
      total: number;
      added: number;
      error?: string;
      counts?: Record<string, { universe: number; green: number }>;
    }>("/api/signal/list-track/job"),
  /** 지금 돌리기 — 40분쯤, 백그라운드 */
  listTrackRun: () => postJson<{ started: boolean }>("/api/signal/list-track/run", {}),

  signalSuperSim: (config?: SignalConfig, minLists = 3) =>
    postJson<{ result: SignalSuperSimResult }>("/api/signal/super-sim", { config, minLists }),

  /* ---------------- 알림함 + 장세 점검 (2026-08-31) ---------------- */

  /**
   * 종 옆 배지와 목록을 **한 번에** 받는다 — 배지 때문에 따로 부르면 폴링이 두 배다.
   */
  notices: (
    opts: { limit?: number; kind?: NoticeKind | "all"; group?: string; unreadOnly?: boolean } = {},
  ) =>
    getJson<{
      items: Notice[];
      unread: number;
      unreadBy: Record<NoticeKind, number>;
      /** 묶음별 안 읽은 수 — 탭 배지 (2026-09-02) */
      unreadByGroup: Record<string, number>;
    }>(
      `/api/notify?limit=${opts.limit ?? 50}&kind=${opts.kind ?? "all"}` +
        `&group=${opts.group ?? "all"}` +
        (opts.unreadOnly ? "&unread=1" : ""),
    ),
  /** `ids` 를 안 주면 전부 읽음으로 */
  noticesRead: (ids?: string[]) => postJson<{ marked: number }>("/api/notify/read", { ids }),
  /** 읽은 것만 비운다 — 안 읽은 것은 남는다 */
  noticesClear: () => postJson<{ removed: number }>("/api/notify/clear", {}),
  /**
   * **알림 센터 설정** (2026-09-02) — 출처별 켬/끔.
   *
   * `kind`(stock/market/system)는 성격이라 system 하나에 마감 뒤 정리·표본·원장이
   * 다 들어 있다. 「표본 알림만 끄기」를 하려면 출처 단위여야 한다.
   *
   * 목록도 서버가 준다 — 화면이 하드코딩하면 출처가 늘었을 때 화면만 모른다.
   */
  noticeConfig: () =>
    getJson<{
      sources: { key: string; group: string; label: string; hint: string; def: boolean }[];
      groups: { key: string; label: string }[];
      config: Record<string, boolean>;
    }>("/api/notify/config"),
  noticeConfigSave: (patch: Record<string, boolean>) =>
    putJson<{ config: Record<string, boolean> }>("/api/notify/config", patch),

  regimeConfig: () =>
    getJson<{ config: RegimeConfig; defaults: RegimeConfig }>("/api/notify/regime/config"),
  regimeConfigSave: (config: Partial<RegimeConfig>) =>
    putJson<{ config: RegimeConfig }>("/api/notify/regime/config", config),
  /** `notify` 는 문턱을 넘은 항목을 알림으로도 만들지 — 화면에서 눌러 볼 땐 끈다 */
  regimeCheck: (notify = false) =>
    postJson<RegimeResult>("/api/notify/regime/check", { notify }),
  notes: (code: string) => getJson<{ name: string; notes: StockNote[] }>(`/api/notes/${code}`),
  notesRecent: (limit = 30) =>
    getJson<{ items: { code: string; name: string; note: StockNote }[] }>(
      `/api/notes/recent?limit=${limit}`,
    ),
  noteAdd: (code: string, name: string, text: string) =>
    postJson<{ name: string; notes: StockNote[] }>(`/api/notes/${code}`, { name, text }),
  noteUpdate: (code: string, id: string, text: string) =>
    patchJson<{ name: string; notes: StockNote[] }>(`/api/notes/${code}/${id}`, { text }),
  noteRemove: (code: string, id: string) =>
    deleteJson<{ name: string; notes: StockNote[] }>(`/api/notes/${code}/${id}`),
  calendarList: (month?: string) =>
    getJson<{ events: CalendarEvent[] }>(`/api/calendar${month ? `?month=${month}` : ""}`),
  /** 기간 조회 — 주·일 보기가 월 경계를 넘는다. 반복은 서버가 기간 인스턴스로 편다 */
  calendarRange: (from: string, to: string) =>
    getJson<{ events: CalendarEvent[] }>(`/api/calendar?from=${from}&to=${to}`),
  calendarUpcoming: (days = 14) =>
    getJson<{ events: CalendarEvent[] }>(`/api/calendar/upcoming?days=${days}`),
  calendarAdd: (e: Omit<CalendarEvent, "id">) =>
    postJson<{ events: CalendarEvent[] }>("/api/calendar", e),
  calendarSubs: () =>
    getJson<{ subs: { label: string; masked: string; url: string; count: number }[] }>(
      "/api/calendar/subs",
    ),
  calendarSubAdd: (url: string, label: string) =>
    postJson<{ added: number; events: CalendarEvent[] }>("/api/calendar/subs", { url, label }),
  calendarSubRemove: (url: string) =>
    deleteJson<{ events: CalendarEvent[] }>(`/api/calendar/subs?url=${encodeURIComponent(url)}`),
  calendarSync: () =>
    postJson<{ results: { label: string; added: number; error?: string }[]; events: CalendarEvent[] }>(
      "/api/calendar/sync",
    ),
  calendarImport: (filename: string, text: string, kind: EventKind) =>
    postJson<{ added: number; replaced: number; events: CalendarEvent[] }>("/api/calendar/import", {
      filename,
      text,
      kind,
    }),
  calendarRemove: (id: string) => deleteJson<{ events: CalendarEvent[] }>(`/api/calendar/${id}`),
  calendarUpdate: (id: string, patch: Partial<Omit<CalendarEvent, "id">>) =>
    patchJson<{ events: CalendarEvent[] }>(`/api/calendar/${id}`, patch),
  apiUsage: () => getJson<{ day: string; providers: ProviderUsage[] }>("/api/settings/usage"),
  apiUsageTotals: (days = 30) => getJson<UsageTotals>(`/api/settings/usage/totals?days=${days}`),
  apiUsageHistory: (days = 14) =>
    getJson<{ history: { day: string; counts: Record<string, number> }[] }>(
      `/api/settings/usage/history?days=${days}`,
    ),
  apiKeys: () =>
    getJson<{ keys: { name: string; configured: boolean }[]; isMock: boolean }>("/api/settings/keys"),
  /** `days` 를 주면 그 기간을 덮을 때까지 받는다(최대 1,000건) — 2026-12-03 */
  news: (q: string, opts: { scope?: "major" | "all"; display?: number; days?: number } = {}) =>
    getJson<{
      items: NewsItem[];
      counts: { major: number; all: number };
      /** 기간을 줬을 때만. `capped` 면 네이버 상한에 걸려 `oldest` 까지만 덮었다 */
      span?: { days: number; capped: boolean; oldest: string | null } | null;
    }>(
      `/api/feed/news?q=${encodeURIComponent(q)}&display=${opts.display ?? (opts.days ? 1000 : 30)}&scope=${opts.scope ?? "major"}${opts.days ? `&days=${opts.days}` : ""}`,
    ),
  publishedReport: (date?: string, edition?: string) => {
    const q = new URLSearchParams();
    if (date) q.set("date", date);
    if (edition) q.set("edition", edition);
    const qs = q.toString();
    return getJson<PublishedReportResponse>(`/api/report/published${qs ? `?${qs}` : ""}`);
  },
  reportPublish: (edition: string) =>
    postJson<{ report: PublishedReport }>("/api/report/publish", { edition }),
  reportDeliver: (date: string, edition: string) =>
    postJson<{ telegram: { ok: boolean; error?: string }; mail: { ok: boolean; error?: string } }>(
      "/api/report/deliver",
      { date, edition },
    ),
  indexIntraday: (code: string, tic = "5") =>
    getJson(`/api/market/index-intraday/${code}?tic=${tic}`),
  marketDrivers: (top = 5) => getJson<MarketDriverReport>(`/api/report/drivers?top=${top}`),
  newsSectors: (scope: "major" | "all" = "major", per = 20, sort: "importance" | "recent" = "importance") =>
    getJson<{
      sectors: { key: string; label: string; items: ScoredNews[] }[];
      fetchedAt: string;
      /** 어느 목록에서 종목을 뽑아 검색했는지 — 안 밝히면 왜 이 기사가 떴는지 모른다 */
      mineSources?: string[];
      mineNames?: string[];
    }>(
      `/api/feed/news/sectors?scope=${scope}&per=${per}&sort=${sort}`,
    ),
  /** 속보 — [속보]·[단독]·[긴급] 머리표가 붙은 것만. 증시·기업 갈래가 먼저다 */
  newsBreaking: () =>
    getJson<{
      categories: { key: string; label: string; items: NewsItem[] }[];
      fetchedAt: string;
    }>("/api/feed/news/breaking"),
  finance: (code: string) => getJson<FinanceResult>(`/api/feed/finance/${code}`),
  /** KRX(KIND) 공시 — 시장조치 포함 (2026-09-10) */
  krxNotices: (code: string, days = 30) => getJson<{ items: KrxNotice[] }>(`/api/feed/krx/${code}?days=${days}`),
  krxMeasures: (code: string) =>
    getJson<{ items: KrxNotice[]; flags: StatusFlag[]; events?: StockEvent[] }>(`/api/feed/krx/measures/${code}`),
  investorEstimate: (code: string) =>
    getJson<{ rows: InvestorEstimateRow[]; ready: boolean }>(`/api/market/investor-estimate/${code}`),
  krxDay: (date?: string, measures = false) =>
    getJson<{ date: string; items: KrxNotice[]; collector: { at: string; count: number; error: string | null } | null }>(
      `/api/feed/krx/day?${date ? `date=${date}&` : ""}${measures ? "measures=1" : ""}`,
    ),
  disclosures: (code: string, days = 180) =>
    getJson<{ items: DisclosureItem[] }>(`/api/feed/disclosures/${code}?days=${days}`),
  programTrades: (market: string, scope: string) =>
    getJson<{ items: ProgramRow[] }>(`/api/overview/program/${market}/${scope}`),
  themeStocks: (code: string) => getJson<{ items: StockRow[] }>(`/api/overview/theme/${code}/stocks`),
  sectorStocks: (market: string, code: string) =>
    getJson<{ items: StockRow[] }>(`/api/overview/sector/${market}/${code}/stocks`),
};

/** 증권사 투자의견 한 건 (한국투자증권) */
export interface OpinionItem {
  date: string;
  broker: string;
  opinionRaw: string;
  stance: "매수" | "중립" | "매도" | "기타";
  prevStance: "매수" | "중립" | "매도" | "기타";
  /** 직전 대비 상향(+1)·하향(-1)·유지(0) */
  move: number;
  goalPrice: number | null;
  prevGoalPrice: number | null;
  /** 같은 증권사의 직전 목표가 대비 % */
  goalChange: number | null;
}

export interface OpinionSummary {
  code: string;
  items: OpinionItem[];
  brokerCount: number;
  goalMedian: number | null;
  goalMin: number | null;
  goalMax: number | null;
  upside: number | null;
  price: number | null;
  stanceCount: { 매수: number; 중립: number; 매도: number; 기타: number };
  goalTrend: number | null;
  truncated: boolean;
  upgrades: OpinionItem[];
  downgrades: OpinionItem[];
  fetchedAt: string;
}

export interface WatchItem {
  /**
   * 그룹 안에서의 자리 — 그룹 이름 → 순번. 없으면 맨 아래(새로 담은 것).
   * 한 종목이 여러 그룹에 드므로 **그룹마다 따로** 둔다.
   */
  order?: Record<string, number>;
  /** 구분선인가 — 종목이 아니라 눈으로 묶음을 가르는 빈 줄 */
  divider?: boolean;
  code: string;
  name: string;
  addedAt: string;
  addedPrice: number;
  memo: string;
  /** @deprecated 한 그룹만 담던 옛 필드 */
  group?: string;
  /** 소속 그룹들 — 한 종목이 여러 그룹에 담긴다 */
  groups: string[];
  /**
   * 지금 이 종목과 나의 관계 — **그룹(성격)과 다른 축**이다.
   * 같은 종목이 「반도체」이면서 동시에 「진입 대기」일 수 있다.
   */
  status?: WatchStatus;
}

export type WatchStatus = "watching" | "ready" | "holding" | "closed";

export interface KiwoomGroup {
  code: string;
  name: string;
}

export interface KiwoomGroupStock {
  code: string;
  name: string;
  price: number;
  change: number;
  changeRate: number;
  volume: number;
  tradeAmount: number;
}

export interface TrackedStock extends WatchItem {
  /** ETF 인가 — 목록에서 기본으로 빼고 「ETF」 칩을 눌렀을 때만 본다 */
  isEtf: boolean;
  price: number;
  changeRate: number;
  returnRate: number | null;
  foreign5: number;
  foreign10: number;
  foreign20: number;
  inst5: number;
  inst60: number;
  /** 종가가 5일선/20일선 위인가 */
  above5: boolean | null;
  above20: boolean | null;
  /** 최근 3일 추세 +1 늘었다 / -1 줄었다 / 0 그대로 / null 모름 */
  shortTrend: number | null;
  lendingTrend: number | null;
  profitUp: boolean | null;
  sectorStrong: boolean | null;
  /** 조건 충족 수 / 판단 가능한 수 */
  passCount: number;
  passTotal: number;
  /** 목표가(컨센서스 중앙값)까지 남은 폭 % */
  upside: number | null;
  /** 최근 60일 의견 변경: +1 상향, -1 하향, 0 없음 */
  opinionMove: number | null;
  brokerCount: number | null;
  inst20: number;
  trendPass: boolean | null;
  ma5: number | null;
  ma20: number | null;
  ma60: number | null;
  ma120: number | null;
  error: string | null;
}

export interface MarketStatus {
  state: "pre" | "open" | "closed" | "holiday";
  label: string;
  /**
   * 지금 체결이 도는가 — 시간외를 포함한다.
   *
   * 프리 08:00~09:00 · 애프터는 **9/13 까지 15:30~20:00(NXT)**, **9/14 부터 16:00~20:00
   * (KRX 애프터마켓 + NXT)** 이다. 개편 뒤 **15:30~16:00 은 `false`** — 어느 시장도
   * 안 연다 (2026-09-12).
   */
  live?: boolean;
  /** 어느 판인가 — `"krx+nxt"` 는 9/14~ 애프터마켓(둘 다 연다) */
  venue?: "none" | "nxt" | "krx" | "krx+nxt";
  /** 국면 이름 그대로 — 「공백」(15:30~16:00)을 「마감」과 구별하려면 이게 필요하다 */
  session?: "장전" | "프리" | "정규장" | "공백" | "애프터" | "마감";
}

export interface SectionResult<T> {
  data: T | null;
  updatedAt: number | null;
  error: string | null;
  stale: boolean;
  /** 서버가 이 섹션을 얼마마다 새로 만드는가(ms) — 화면 폴링의 하한 (2026-08-31) */
  ttlMs?: number;
}

/** 메모장 글 하나 — 자유 메모 + 일기 */
/** 메모 붙임 파일 — 파일은 서버 디스크에, 여기엔 이름표만 */
export interface MemoFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  at: string;
}

export interface MemoEntry {
  id: string;
  at: string;
  updatedAt: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  /** 옛 메모에는 이 칸이 없다 */
  files?: MemoFile[];
  /** 이어 둔 종목 — 종목 상세에서도 이 메모가 보인다 */
  stocks?: {
    code: string;
    name: string;
    /** **적을 때의 값** — 나중에 「그때 왜 이렇게 봤나」를 되짚는 자리 (2026-09-08) */
    atPrice?: number | null;
    atChangeRate?: number | null;
    atScore?: number | null;
    atLevel?: string | null;
    atScoreDate?: string | null;
    atSuper?: boolean | null;
  }[];
}

/** 장중 투자자별 누적 순매수 한 점 — 코스피/코스닥 억원, 선물 계약 */
export interface IntraFlowPoint {
  t: string;
  individual: number;
  foreign: number;
  institution: number;
  /** 표본이 아니라 마감 확정치로 못 박은 점 — 세로 축을 잴 때 뺀다 (2026-11-30) */
  fixed?: true;
}

/**
 * 네이버 뉴스 카테고리 — 서버 NaverCat 과 같은 값.
 *
 * 2026-09-22 개편: market·company·world·estate 는 옛 PC 금융뉴스가 죽어 **news.naver.com 경제
 * 섹션**으로 옮겼고(증권 258 · 산업·재계 261 · 글로벌 경제 262 · 부동산 260), money(금융 259)를
 * 더했다. 라벨이 네이버 갈래 이름으로 바뀐 이유는 server/src/naverMainNews.ts 에 적어 뒀다.
 */
export type NaverNewsCat = "main" | "flash" | "market" | "company" | "world" | "estate" | "money";

export interface NaverNewsItem {
  title: string;
  summary: string;
  thumb: string | null;
  press: string;
  link: string;
  at: string;
}

export interface IndexCard {
  code: string;
  name: string;
  price: number;
  change: number;
  changeRate: number;
  sparkline: number[];
  upperLimit: number;
  rising: number;
  flat: number;
  falling: number;
  lowerLimit: number;
  /** 코스피200 에만 붙는다 — 그 옆의 선물 (한국투자증권) */
  futures?: FuturesQuote | null;
}

export interface FuturesQuote {
  code: string;
  name: string;
  price: number | null;
  change: number | null;
  changeRate: number | null;
  theoretical: number | null;
  openInterest: number | null;
  volume: number | null;
  /** 선물 − 현물. 음수면 백워데이션이고 프로그램 매도가 붙기 쉽다 */
  basis: number | null;
}

export interface FlowSample {
  /** HHmm (한국시간) */
  t: string;
  foreign: number;
  institution: number;
  individual: number;
}

export interface FlowIntradayDay {
  date: string;
  kospi: FlowSample[];
  kosdaq: FlowSample[];
}

export type IndexRange = "day" | "week" | "month";

export interface IndexCandle {
  dt: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** 그날 시장 전체 거래대금(억원) — 지수가 오르는 날과 돈이 들어오는 날은 다르다 */
  tradeValue: number;
  /** 거래량(천주) */
  volume: number;
}

/* VNTG 방 뷰어 */
export interface TgRoom {
  channel: string;
  label: string;
  lastAt: string | null;
  preview: string;
  unread: number;
  total: number;
}
export interface TgMsg {
  id: string;
  at: string;
  text: string;
}
export interface TgStar extends TgMsg {
  channel: string;
  starredAt: string;
}

/** ETF 전체 시세 한 줄 (ka40004 실측 필드 기반) */
/** 이 종목을 담은 ETF 한 줄 (2026-08-27) — 서버가 하루 1회 뒤집어 만든 인덱스에서 */
export interface EtfHolder {
  code: string;
  name: string;
  /** 이 ETF 안에서 그 종목의 비중(%) */
  weight: number | null;
  /** 순자산총액 — 사람이 읽는 형태("25조 4,885억") */
  aum: string;
  aumRaw: number;
  changeRate: number | null;
  w1: number | null;
  m1: number | null;
  m3: number | null;
  index: string;
}

export interface EtfListRow {
  code: string;
  name: string;
  price: number;
  change: number;
  changeRate: number;
  volume: number;
  /** 거래대금(억원) — 현재가 × 거래량 어림 */
  tradeValue: number;
  nav: number | null;
  /** 괴리율(%) — 양수면 NAV 보다 비싸게(프리미엄) 거래 중 */
  deviation: number | null;
  traceErr: number | null;
  index: string;
}

/* ── ETF 분석 묶음 (2026-09-17) — server/src/etfFlow.ts 의 모양 그대로 ── */
/**
 * ⚠️ 「테마·업종」은 검증한 묶음이 아니라 **통 이름**이다 — ETF 이름만으로는 업종과 테마를
 * 못 가른다. 「그 밖에」는 자동으로 찾았으나 분류를 모르는 것들 (2026-10-12).
 */
export type EtfFlowGroup = "지수" | "테마·업종" | "미국(국내상장)" | "자산·채권" | "그 밖에";
export interface EtfFlowRow {
  code: string;
  name: string;
  /** 무엇을 대표하나 — 「반도체」「금」 */
  label: string;
  group: EtfFlowGroup;
  price: number;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /** 최근 5일 평균 거래대금 ÷ 그 앞 20일 (어제까지) — 1.5 면 돈이 몰리는 중 */
  volRatio: number | null;
  /** 최근 5일 평균 거래대금(억) */
  value5: number | null;
  /** 오늘 거래대금(억) */
  todayValue: number;
}
/* ── 테마 자금흐름 (2026-10-12) — server/src/themeFlow.ts 의 모양 그대로 ── */
export interface ThemeFlowRow {
  key: string;
  name: string;
  members: number;
  measured: number;
  leadCode: string | null;
  leadName: string | null;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /** 최근 5일 평균 거래대금 ÷ 그 앞 20일 — 1.5 면 돈이 몰리는 중 */
  volRatio: number | null;
  value5: number | null;
  todayValue: number;
}

export interface EtfSentimentDay {
  d: string;
  lev: number;
  inv: number;
  ratio: number | null;
}
export interface EtfSentimentSide {
  market: "코스피" | "코스닥";
  names: { lev: string; inv: string[] };
  days: EtfSentimentDay[];
  today: EtfSentimentDay | null;
  avg20: number | null;
}

export interface IndexFlowRow {
  date: string;
  changeRate: number;
  foreign: number;
  institution: number;
  individual: number;
  pension: number;
  trust: number;
  /** 사모펀드 (2026-08-27) */
  privateFund: number;
  /** 금융투자 — 수집 스키마에 2026-08-27 추가돼 그 전 날짜는 null("-") */
  securities: number | null;
  /* 아래 다섯은 2026-08-31 추가 — 그 전 날짜는 null("-"). 0 이 아니라 「모름」이다 */
  insurance: number | null;
  bank: number | null;
  otherFinance: number | null;
  nation: number | null;
  otherCorp: number | null;
}

export interface IndexDetailData {
  code: string;
  name: string;
  range: IndexRange;
  candles: IndexCandle[];
  flows: IndexFlowRow[];
}

export interface TradeSizeRow {
  /** "3백이하", "5억초과" 같은 구간 이름 */
  band: string;
  buyQty: number;
  sellQty: number;
  totalQty: number;
  netQty: number;
  buyRate: number;
  sellRate: number;
  netRate: number;
  buyAvgPrice: number;
  sellAvgPrice: number;
}

export interface TopTraderRow {
  rank: number;
  code: string;
  name: string;
  price: number;
  changeRate: number;
  /** 순매수 금액 (억원) */
  netAmount: number;
  netQty: number;
  /** 이 종목을 들고 있는 상위 계좌 수 */
  accounts: number;
  avgBuyPrice: number;
  /** 그 계좌들의 수익률(%) */
  profitRate: number;
}

export interface RateRow {
  code: string;
  name: string;
  /** 금리 (%) */
  rate: number | null;
  /** 전일대비 (%p) — 등락률이 아니다 */
  change: number | null;
  group: "국내" | "해외";
  /**
   * 이 값의 기준영업일 (YYYY-MM-DD). **해외 금리는 전일 종가다** —
   * 미국장이 열려 있는 동안에도 안 움직인다. 화면은 이걸 밝혀야 한다.
   */
  asOf: string | null;
}

/** 미장 표의 줄 단위 경고 — 신호등(green/yellow/red)과는 다른 개념이다 */
export type RowLevel = "danger" | "warn" | "ok";

export interface RowSignal {
  level: RowLevel;
  why: string;
}

export interface UsMajorRow {
  key: string;
  label: string;
  symbol: string;
  price: number | null;
  change: number | null;
  changeRate: number | null;
  /** 금리는 값 자체가 % 다 */
  isRate: boolean;
  digits: number;
  quotedAt: number | null;
  /** 어디서 받은 값인가 — 야후가 막히면 한투로 메운다 */
  source: "yahoo" | "hantoo";
  /** 지금 눈여겨볼 상태인가 (없으면 평범한 것) */
  signal: RowSignal | null;
  error: string | null;
}

export interface UsBoardSignal {
  level: "green" | "yellow" | "red";
  summary: string;
  reasons: string[];
}

/**
 * **레이더** 섹션이 새로 받는 것 (2026-11-24) — 미국 20년물 하나뿐이다.
 *
 * 나머지(코스피·코스닥 수급, 코스피200 선물, 나스닥100 선물, VKOSPI, 유가, 미국 10/30년)는
 * 이미 `indices`·`flow`·`global`·`usMajor` 가 받고 있어 레이더 화면이 그 훅을 그대로 쓴다.
 */
export interface UsLongRatesData {
  /** 확정치 날짜 — FRED 는 전 영업일이라 화면이 이 날짜를 꼭 적는다 */
  date: string | null;
  y10: number | null;
  y20: number | null;
  y30: number | null;
  why: string;
}

export interface RadarData {
  usRates: UsLongRatesData;
}

export interface UsMajorResult {
  /** 줄 경고들을 한 덩어리로 굴린 판정. 판정은 서버에서만 한다 */
  boardSignal: UsBoardSignal;
  rows: UsMajorRow[];
  /** 코스피 야간선물 — 이것만 지금 움직인다 */
  nightFutures: UsMajorRow | null;
  /** 장단기 금리차 한 줄 */
  curveNote: string | null;
  fetchedAt: number;
}

export interface InvestorFlow {
  individual: number;
  foreign: number;
  institution: number;
  financialInvestment: number;
  investmentTrust: number;
  pensionFund: number;
  privateFund: number;
  insurance: number;
  bank: number;
  otherFinance: number;
  nation: number;
  otherCorp: number;
}

export interface MarketFlow {
  kospi: InvestorFlow;
  kosdaq: InvestorFlow;
  /**
   * 이 숫자가 **어느 날 것인가** (2026-10-15). 오늘이면 없다.
   * 장 전에는 오늘이 전부 0 이라 서버가 **지난 장**을 대신 싣는다 — 날짜를 안 적으면
   * 아침 브리핑에서 그게 오늘로 읽힌다.
   */
  asOf?: string;
  /** 5·10·20·60 거래일 누적 (억원) */
  windows?: { days: number; kospi: InvestorFlow; kosdaq: InvestorFlow }[];
}

/** 시가총액(marketCap)은 억원 단위. 상장주식수를 못 찾으면 null */
export interface EvaluatedHolding {
  code: string;
  name: string;
  avgPrice: number;
  qty: number;
  /** 평단을 적은 시각 (ISO). 오늘이면 당일 손익을 어제 종가가 아니라 평단부터 잰다 */
  pricedAt?: string;
  /** 산 날 (YYYY-MM-DD). 오늘이면 당일 손익을 내가 적은 평단부터 잰다 */
  boughtAt?: string;
  price: number;
  changeRate: number;
  value: number;
  cost: number;
  profit: number;
  returnRate: number | null;
}

/** 수동 계좌 잔액 흐름의 한 점 (2026-09-14) */
export interface ManualPoint {
  /** YYYY-MM-DD (KST) */
  date: string;
  total: number;
  stock: number;
  cash: number;
  cost: number;
}

export interface EvaluatedAccount {
  id: string;
  broker: string;
  name: string;
  holdings: EvaluatedHolding[];
  totalCost: number;
  /** 주식 평가금액 */
  totalValue: number;
  totalProfit: number;
  totalReturnRate: number | null;
  /** 예수금 */
  cash: number;
  /** 주식 + 예수금 = 실제 잔고 */
  totalAssets: number;
  /** 총자산 대비 주식 비중(%) */
  stockRatio: number | null;
  cashUpdatedAt?: string;
  /** 무엇을 붙박이로 두나 — 안 적혀 있으면 예수금 (2026-09-08) */
  anchor?: "cash" | "total";
  totalAnchor?: number;
}

export interface AskTurn {
  role: "user" | "assistant";
  text: string;
}

export interface AskResult {
  text: string | null;
  searches: string[];
  sources: { title: string; url: string }[];
  inputTokens: number;
  outputTokens: number;
  model: string;
  error?: string;
}

export interface AiChoice {
  provider: string;
  model: string;
}

export interface AiConfig {
  report: AiChoice | null;
  channel: AiChoice | null;
  research: AiChoice | null;
  /** 시황 질문하기 — Claude 만 고를 수 있다 */
  ask: AiChoice | null;
  /** 시장 흐름 요약. 안 고르면 report 를 따라간다 */
  pulse: AiChoice | null;
  /** 고정 채널 AI 세줄 — 안 고르면 report 를 따라간다 */
  pinned: AiChoice | null;
  /** 캘린더 이미지 인식 — 안 고르면 싼 제공자부터 시도한다 */
  vision: AiChoice | null;
  /** 종목 정보 엮기 (버튼) */
  company?: AiChoice | null;
  /** 시스 도우미 AI 모드 — Claude 만. 안 고르면 ask 를 따라간다 */
  sys?: AiChoice | null;
}

/* ── 시스 도우미 (2026-09-03) — 서버 sysAssist.ts 의 공통 섹션 모델 그대로 ── */
export type SysTone = "up" | "down" | "good" | "warn" | "bad" | "muted";
export interface SysStockRef {
  code: string;
  name: string;
}
export interface SysFact {
  label: string;
  value: string;
  tone?: SysTone;
  hint?: string;
}
export interface SysItem {
  text: string;
  sub?: string;
  link?: string;
  stock?: SysStockRef;
  tone?: SysTone;
}
export interface SysBlock {
  title?: string;
  facts?: SysFact[];
  items?: SysItem[];
  lines?: { text: string; tone?: SysTone }[];
  text?: string;
}
export interface SysSection {
  key: string;
  topic: string;
  title: string;
  stock?: SysStockRef;
  head?: SysFact[];
  blocks: SysBlock[];
  missing?: string[];
  ms: number;
  /** 조각별 걸린 시간(ms) — -1 은 시간 초과 */
  took?: Record<string, number>;
  error?: string;
}
/** 시스가 「이렇게 할까?」 하고 내미는 것 — 「넣기」를 눌러야 저장된다 */
export interface SysProposal {
  id: string;
  kind: "addEvent" | "addMemo" | "addWatch" | "setStop";
  title: string;
  facts: SysFact[];
  payload: Record<string, unknown>;
}
export interface SysClarify {
  question: string;
  options: { label: string; send: string }[];
}
export interface SysPack {
  question: string;
  at: string;
  intent: { topics: string[]; stocks: SysStockRef[]; themes: string[]; note: string };
  sections: SysSection[];
  proposals?: SysProposal[];
  /** 모호해서 되묻는 중 — sections 는 비어 있다 */
  clarify?: SysClarify;
  ms: number;
}
export interface SysRecap {
  day: string;
  asked: number;
  stocks: { code: string; name: string; askedAt: string; then: number | null; now: number | null; move: number | null; foreign: number | null; inst: number | null; line: string }[];
  topics: string[];
}
export interface SysTopicExamples {
  key: string;
  title: string;
  builtin: string[];
  custom: string[];
}
export interface SysAnswer {
  pack: SysPack;
  ai: AskResult | null;
}

export interface VisionModelOption {
  provider: string;
  model: string;
  label: string;
  hint: string;
}

export interface ParsedEvent {
  date: string;
  time?: string;
  title: string;
  kind: string;
  memo?: string;
}

export interface ChannelEntry {
  id: string;
  name: string;
  username: string | null;
  broadcast: boolean;
  participants: number | null;
  lastAt: string | null;
  enabled: boolean;
  /** 주요 채널 — 글을 빠짐없이 아카이브해 「주요 채널」 방에서 읽는다 */
  major?: boolean;
}

/** 주요 채널 피드 한 건 — 원문 그대로 */
export interface MajorMsg {
  id: string;
  channelId: string;
  at: string;
  channel: string;
  text: string;
  link: string;
}

/** 주요 채널 방 목록 한 줄 — 받은 방과 같은 모양 */
export interface MajorRoom {
  id: string;
  name: string;
  lastAt: string | null;
  preview: string;
  unread: number;
  total: number;
}

/** 고정 채널이 어디서 막혔나 — 빈 목록만으로는 원인을 못 가린다 */
export interface PinnedHealth {
  triedAt: string | null;
  /** 마지막으로 **글을 실제로 가져온** 시각 */
  okAt: string | null;
  okCount: number;
  stage: string | null;
  pinned: string[];
  visible: string[];
  detail: string;
}

export interface PinnedPost {
  channelName: string;
  username: string | null;
  at: string;
  text: string;
  link: string;
}

export interface ScoredChannelItem {
  /** AI 에게 보낼 몫 — 400자로 자른 것. 사람에게 보일 때는 fullText 를 쓴다 */
  text: string;
  /** 자르지 않은 원문 (2026-08-31) */
  fullText?: string;
  at: string;
  channels: string[];
  channelName?: string;
  link?: string;
  coverage: number;
  mentions: string[];
  /** 본문에서 찾아낸 종목 (관심종목 + 내 테마 종목). 비어 있으면 못 찾은 것 */
  stocks?: string[];
  /** 그 종목들이 속한 내 테마 */
  themes?: string[];
  score: number;
}

export interface ChannelReport {
  date: string;
  generatedAt: string;
  /** 정리본에서 찾은 상장사 — 이름을 칩으로 */
  digestStocks?: { code: string; name: string }[];
  channels: number;
  rawCount: number;
  usedCount: number;
  items: ScoredChannelItem[];
  summary: string | null;
  inputTokens: number;
  outputTokens: number;
  error?: string;
  skipped: string[];
  /** 몇 시간치를 훑었는지 */
  windowMinutes?: number;
  /** 실제로 잡힌 메시지의 시각 범위 */
  oldestAt?: string | null;
  newestAt?: string | null;
}

export interface AlertRule {
  key: string;
  label: string;
  enabled: boolean;
  threshold: number;
  hint: string;
}

export interface AlertConfig {
  enabled: boolean;
  intervalMin: number;
  /** 점수대 자동 그룹(60~90점대)만 든 종목도 볼까 — 기본 끔 */
  scanBands?: boolean;
  rules: AlertRule[];
}

/* ---------------- 슈퍼신호등 대시보드 (2026-08-26) ---------------- */

export interface SuperDaily {
  date: string;
  close: number;
  score: number;
  level: string;
  /** 그날 체크별 판정 (라벨·grade 0/50/100/null) — 점수 변동 사유의 재료 (2026-08-27) */
  checks?: { l: string; g: number | null }[];
  /** 그날의 시장 신호등 — 메모 복기 브리핑용 (2026-08-27부터 기록) */
  market?: { level: string; score: number };
}

export interface SuperExit {
  date: string;
  price: number | null;
  score: number | null;
  marketLevel: string | null;
  marketScore: number | null;
  note: string;
  auto: boolean;
}

export interface MarkWhy {
  /** twin = 쌍끌이(외인·주포 5·10·20일 전부 순매수) — 표식만, 점수에는 안 들어간다 (2026-09-11) */
  key: "super" | "cross" | "rainbow" | "signal" | "twin" | "hot" | "late" | "watch" | "exited";
  icon: string;
  label: string;
  why: string;
  level?: "green" | "yellow" | "red" | "unknown";
}

export interface SuperEntry {
  /** 편입 당시 경보 태그 (2026-09-02) — 「경보 있던 편입 vs 없던 편입」을 나중에 견준다 */
  alerts?: SignalAlerts;
  /**
   * **편입 당시 장세** — 서버는 처음부터 보내고 있었는데 타입에만 없었다
   * (2026-09-02). 그래서 화면이 이 값을 쓸 수가 없었다.
   *
   * 폭이 좁은 날의 초록은 실측에서 시장에 -2.15%p 졌다. 그런 날 담은 종목인지는
   * 성적을 읽을 때 먼저 보게 되는 값이다.
   */
  regime?: { breadth: number | null; newHigh: number | null; weak: boolean };
  /**
   * 편입일로부터 며칠 (2026-08-31). **편입 당일은 0.**
   * `seenCount`(걸린 날 수)와 다른 질문의 답이다 — 8/28 편입 후 다시 안 걸렸으면
   * seenCount 는 1 인데 오늘이 8/31 이면 여기는 3 이다.
   */
  daysSince?: number;
  /**
   * 지수 대비 초과수익(%p) — 같은 날짜 코스피 수익률을 뺀 값 (2026-08-31).
   * 이게 없으면 절대수익률이 좋은 건지 나쁜 건지 알 수 없다.
   */
  excess?: { d1: number | null; d5: number | null; d20: number | null };
  /**
   * 이탈 후 성적 — 이탈일 종가 대비. **양수면 나오고 나서 올랐다는 뜻**(이탈이 일렀다).
   * 이탈 규칙이 맞았는지 재는 유일한 길이다.
   */
  afterExit?: { d1: number | null; d5: number | null; d20: number | null };
  /** 오늘 편입됐나 — N 배지 */
  isNew?: boolean;
  /**
   * **무지개** — 사흘 이상 계속 교집합에 걸린 활성 종목 (2026-08-31).
   * 점수가 아니라 **지속성**에 등급을 뒀다 — 성적을 가른 유일한 축이라서다.
   */
  rainbow?: boolean;
  /** ⚡ 근거 — 편입 때 주도주 탐색 태그 (2026-09-08 화면이 읽기 시작) */
  leader?: { tags: string[]; was: boolean; sector?: string };
  code: string;
  name: string;
  addedDate: string;
  addedPrice: number;
  score: number;
  lists: string[];
  seenCount: number;
  lastSeenDate: string;
  returns?: { d1: number | null; d5: number | null; d20: number | null };
  active?: boolean;
  daily?: SuperDaily[];
  exits?: SuperExit[];
  note?: string;
  /** 메모 이력 (2026-08-27) — 날짜와 함께 쌓인다. note 는 마지막 것의 사본 */
  notes?: { date: string; text: string }[];
  /** 어느 그룹에서 온 줄인가 — super=슈퍼 원장, cross=「슈퍼신호등+교차」 관심 그룹 */
  groupTags?: ("super" | "cross")[];
  /* 서버가 스냅샷에서 붙여 주는 현재 값 */
  price: number | null;
  changeRate: number | null;
  sinceAdded: number | null;
  /** 지금 이 종목의 무리 — 든 네이버 테마 중 오늘 가장 강한 것 (2026-08-28) */
  theme?: { key: string; name: string; changeRate: number; streak: number } | null;
  /** ETF 뒷배 — 상위 3 ETF 오늘 평균 (신호등 뒷배와 같은 규칙) */
  etfBack?: { rate: number; top: string } | null;
}

export interface SuperGradeRow {
  label: string;
  /** 어느 묶음의 줄인가 — 화면이 구획을 나눠 그린다 (서버 superSignal.ts 와 같다) */
  group: "base" | "lists" | "streak" | "score" | "universe" | "regime";
  d1: { avg: number | null; n: number };
  d5: { avg: number | null; n: number };
  d20: { avg: number | null; n: number };
  /** 지수 대비 초과수익 평균(%p) — 이 줄이 없으면 위의 셋은 뜻이 없다 */
  ex1?: { avg: number | null; n: number };
  ex5?: { avg: number | null; n: number };
  ex20?: { avg: number | null; n: number };
  /** 승률(%) — 평균과 같이 봐야 뜻이 산다 */
  win1?: { rate: number | null; n: number };
  win20?: { rate: number | null; n: number };
  /** 줄을 펼쳤을 때의 속 (2026-09-04) — 신호등 분석과 같은 셈 */
  detail?: GradeDetail;
}

export interface SuperStats {
  activeCount: number;
  exitedCount: number;
  todayAdded: number;
  win: {
    d1: { rate: number | null; n: number };
    d5: { rate: number | null; n: number };
    d20: { rate: number | null; n: number };
  };
  best: { name: string; v: number } | null;
  worst: { name: string; v: number } | null;
}

/** 백테스트 성적 — 평균 수익률과 승률 */
export interface BacktestSummary {
  n: number;
  d1: { avg: number | null; win: number | null };
  d5: { avg: number | null; win: number | null };
  d20: { avg: number | null; win: number | null };
}

/** 신호등 백테스트 결과 — 서버 signalBacktest.ts 와 같은 모양 */
export interface SignalBacktestResult {
  used: string[];
  skipped: string[];
  days: number;
  codes: number;
  rows: {
    date: string;
    code: string;
    name: string;
    score: number;
    close: number;
    d1: number | null;
    d5: number | null;
    d20: number | null;
  }[];
  green: BacktestSummary;
  base: BacktestSummary;
  /** 점수대별 — 위 칸이 아래 칸보다 잘 갔는지가 기준이 맞는지를 증명한다 */
  buckets: { label: string; from: number; to: number; s: BacktestSummary }[];
  note: string;
}

/** 기준 하나가 **혼자서** 무엇을 가르나 — 서버 signalSimulate.ts 와 같은 모양 */
export interface SignalCheckStat {
  key: string;
  label: string;
  axis: string;
  weight: number;
  threshold: number;
  strongAt: number;
  /** 표본으로 되짚을 수 있나 — 없으면 아래 성적이 전부 비어 있다 */
  inSamples: boolean;
  hit: BacktestSummary;
  mid: BacktestSummary;
  miss: BacktestSummary;
  /** 만점 무리의 20일 성적에서 0점 무리를 뺀 값(%p). 0 이면 아무것도 안 가른다 */
  edge: number | null;
}

/** 신호등 시뮬레이터 결과 */
/* ---- 보관함 (2026-09-02) — 서버 `ledgerArchive.ts` 와 같은 모양 ---- */
export type ArchiveKind = "superSignal" | "signalTrack" | "listTrack";
export interface ArchiveMeta {
  stamp: string;
  label: string;
  files: { kind: ArchiveKind; label: string; file: string; count: number }[];
  configFile?: string;
  fingerprints: Record<string, number>;
  total: number;
}
export interface ArchiveHorizon {
  n: number;
  avg: number | null;
  med: number | null;
  win: number | null;
}
export interface ArchiveGroupStat {
  label: string;
  n: number;
  d1: ArchiveHorizon;
  d5: ArchiveHorizon;
  d20: ArchiveHorizon;
}
export interface ArchiveRow {
  kind: ArchiveKind;
  code: string;
  name: string;
  date: string;
  price: number;
  score: number;
  tier?: number;
  list?: string;
  configHash?: string;
  alerts?: SignalAlerts;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  barsAfter: number;
}
export interface ArchiveConfigSummary {
  configVersion?: number;
  configLabel?: string;
  greenAt: number;
  yellowAt: number;
  axisWeights: Record<"trend" | "flow" | "value", number>;
  minCoverage: number;
  regimeSwitch: boolean;
  checks: {
    key: string;
    label: string;
    axis: string;
    weight: number;
    threshold: number;
    strongAt: number;
    capAt?: number;
    regime?: string;
    veto?: boolean;
    vetoAt?: number;
    span?: number;
  }[];
}
export interface ArchiveReport {
  meta: ArchiveMeta;
  archived: { kind: ArchiveKind; label: string; total: ArchiveGroupStat; groups: ArchiveGroupStat[]; rows: ArchiveRow[] }[];
  live: { kind: ArchiveKind; label: string; total: ArchiveGroupStat; groups: ArchiveGroupStat[] }[];
  config: ArchiveConfigSummary | null;
  diff: string[];
  closesBuiltAt: string;
}

/** 원장에 선 긋기 결과 — 서버의 `ResetReport` 와 같은 모양이어야 한다 */
export interface LedgerResetReport {
  at: string;
  /** 그을 때의 기준 지문 — 「여기서부터는 이 기준」 */
  fingerprint: string | null;
  ledgers: { label: string; file: string; moved: number; archive?: string; error?: string }[];
  /** 자동 그룹에서 뺀(뺄) 종목 수 */
  groups: Record<string, number>;
  totalMoved: number;
}

/** 원장으로 표본을 만드는 중 — 서버의 `BuildProgress` 와 같은 모양이어야 한다 */
export interface LedgerSampleProgress {
  running: boolean;
  done: number;
  total: number;
  obs: number;
  skipped: number;
  /** 거래대금이 모자라 버린 **날** 수 */
  thinDays: number;
  /** 이번에 쓴 거래대금 하한(억) */
  minVolEok: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface SignalSimResult {
  builtAt: string;
  days: number;
  codeCount: number;
  obs: number;
  used: string[];
  skipped: string[];
  base: BacktestSummary;
  green: BacktestSummary;
  yellow: BacktestSummary;
  red: BacktestSummary;
  buckets: { label: string; s: BacktestSummary }[];
  checks: SignalCheckStat[];
  /** 초록선을 옮겨 보며 잰 성적 — lift 는 전체 대비 20일 초과분(%p) */
  cuts: { cut: number; s: BacktestSummary; lift: number | null }[];
}

/** 조합 하나의 성적 — 앞/뒤로 갈라 잰다 */
export interface SignalSweepRow {
  keys: string[];
  labels: string[];
  n: number;
  lift: number | null;
  win: number | null;
  /** 앞쪽 절반(고르는 구간)에서의 초과분 */
  trainLift: number | null;
  /** 뒤쪽 절반(검증 구간) — **순위는 이것으로 매긴다** */
  testLift: number | null;
  testN: number;
}

/** 전수 훑기 결과 */
export interface SignalSweepResult {
  obs: number;
  splitDate: string;
  trainBase: number | null;
  testBase: number | null;
  combos: number;
  rows: SignalSweepRow[];
  current: SignalSweepRow | null;
}

export interface SuperSeriesPoint {
  date: string;
  close: number;
}

/**
 * 테마 지수 — 구성종목 일봉의 **동일가중** 평균 (첫날 = 100).
 *
 * 테마엔 지수라는 물건이 없어서 서버가 만든다. 시가총액 가중이 아닌 이유는,
 * 큰 종목 하나가 테마 전체를 대변해 버리면 「이 묶음이 같이 움직이나」에 답을
 * 못 하기 때문이다. `used < total` 이면 시가총액 상위 몇 개만 쓴 것이다.
 */
export interface ThemeSeries {
  kind: "custom" | "naver" | "kiwoom";
  name: string;
  used: number;
  total: number;
  series: SuperSeriesPoint[];
}

export interface SuperDetail {
  entry: Omit<SuperEntry, "price" | "changeRate" | "sinceAdded">;
  /** 지금 시세 — 시트 머리에 현재가(등락률)를 단다 */
  now: { price: number | null; changeRate: number | null } | null;
  stock: SuperSeriesPoint[];
  index: { code: string; name: string; series: SuperSeriesPoint[] };
  flows: { date: string; foreign: number; inst: number }[];
  signalNow: { level: string; score: number } | null;
  marketNow: { level: string; score: number; summary: string } | null;
}

/** 알림 점검 (2026-08-27) — 「왜 조용한가」를 갈래마다 */
export interface AlertHealth {
  readerConfigured: boolean;
  botConfigured: boolean;
  senders: {
    key: string;
    label: string;
    enabled: boolean | null;
    needsReader?: boolean;
    inWindow?: boolean | null;
    room: boolean;
    lastSent: string | null;
  }[];
}

export interface TelegramChannelStatus {
  /** 서버 telegram.ts 의 TelegramChannel 과 같은 목록이어야 한다 */
  /** 서버 `TelegramChannel` 과 같은 목록이어야 한다 — 갈래가 빠지면 화면에서 안 보인다 */
  channel:
    | "report"
    | "signal"
    | "log"
    | "channel"
    | "disclosure"
    | "keyword"
    | "super"
    | "buzz"
    /** 주문·체결 (2026-09-04에 추가 — 방은 09-03 에 팠는데 이 목록에 빠져 있었다) */
    | "order"
    /** 시스템 로그 (2026-09-04) — 접근 점검·잠금·기기 등록·감시 고장 */
    | "syslog";
  chatId: string;
  dedicated: boolean;
  /** 화면에서 재배정된 갈래인가 (.env 대신 저장된 배정이 정함) */
  overridden: boolean;
  envChatId: string;
}

export interface TelegramRoomStore {
  assign: Record<string, string>;
  custom: { name: string; chatId: string }[];
}

export interface TelegramRoomsData {
  channels: TelegramChannelStatus[];
  envRooms: { key: string; label: string; chatId: string }[];
  store: TelegramRoomStore;
}

export interface FiredAlert {
  code: string;
  name: string;
  rule: string;
  ruleLabel: string;
  detail: string;
  price: number;
  changeRate: number;
  context: string[];
}

export interface EvaluatedTheme {
  id: string;
  name: string;
  memo: string;
  codes: string[];
  color: string;
  createdAt: string;
  /** 시총 가중평균 등락률 */
  changeRate: number | null;
  /** 단순평균 — 가중과 크게 다르면 대형주가 끌고 있다는 뜻 */
  simpleRate: number | null;
  stocks: {
    code: string;
    name: string;
    changeRate: number;
    /** 현재가·전일대비 — 스냅샷에 없는 종목(ETF·리츠 등)은 0 */
    price: number;
    change: number;
    marketCap: number | null;
    /** 오늘 거래대금(억원) — 내 테마도 거래대금으로 볼 수 있게 (2026-08-30) */
    tradeValue: number | null;
    weight: number | null;
    found: boolean;
  }[];
  risingCount: number;
  fallingCount: number;
  missing: number;
  /** manual = 내가 만든 것, infostock = 인포스탁 테마표에서 옮겨온 것 */
  source?: "manual" | "infostock";
}

/** 리포트 발행 판 하나 */
/**
 * 신호등 모집단 하나 — 카탈로그의 한 줄.
 *
 * `spans` 가 있으면 **기간을 고를 수 있는 목록**이다. 없으면 기간 개념이 없다
 * (거래대금 상위·연속순매매 등).
 */
export interface ScreenUniverse {
  key: string;
  label: string;
  hint: string;
  /** 고를 수 있는 기간(거래일) */
  spans?: number[];
  /** 안 고르면 쓸 값 */
  defaultSpan?: number;
  /** 지금 고른 값 (켜진 목록 응답에만) */
  span?: number;
}

/** 사용자가 고른 것 — 켤까, 며칠로 볼까 */
export interface UniverseChoice {
  key: string;
  enabled: boolean;
  span?: number;
}

export interface ScreenHit {
  code: string;
  name: string;
  price: number;
  changeRate: number;
  /** 거래대금(백만원). 장 밖이면 직전 거래일 어림값 — 그때 `stale` 이 선다 */
  tradeValue: number;
  level: "green" | "yellow" | "red" | "unknown";
  score: number;
  passed: string[];
  failed: string[];
  /** 경보 태그 (2026-09-02) */
  alerts?: SignalAlerts;
  /**
   * **외국인 세 칸 · 쌍끌이** (2026-09-11) — 점수에는 안 들어간다. 거르개·표식용.
   * 실측 29,570관측: 초록 +1.8%p/55% → **초록 ∩ 외인3 = +3.2%p/59%** (하루 32.8 → 17.3개).
   */
  fgn3?: boolean;
  twin?: boolean;
  /** 등락률·거래대금이 **직전 거래일 값**으로 메워진 줄 (장 밖에 돌렸을 때) */
  stale?: boolean;
  /** 렌즈 (2026-08-28) — 이 종목의 무리(가장 강한 사업 테마)와 ETF 뒷배 */
  theme?: { key: string; name: string; changeRate: number; streak: number } | null;
  etfBack?: { rate: number; top: string } | null;
}

export interface ScreenJob {
  status: "running" | "done" | "error";
  total: number;
  done: number;
  results: ScreenHit[];
  market: string;
  minLevel: string;
  /** 어느 목록에서 찾았나 — 예전 기록에는 없다(거래대금 상위였다) */
  universe?: string;
  startedAt: string;
  error?: string;
  /** 지금 슈퍼신호등 원장에 있는 종목들 — 결과표가 🌟 를 단다 */
  superCodes?: string[];
}

export interface ScreenRunSummary {
  id: string;
  at: string;
  market: string;
  minLevel: string;
  universe?: string;
  total: number;
  hits: number;
}

export interface ScreenRun extends ScreenRunSummary {
  results: ScreenHit[];
}

export interface ReviewableReport {
  date: string;
  edition: string;
  label: string;
  publishedAt: string;
  count: number;
  /** 발행 후 며칠 지났나. 0이면 아직 채점할 수 없다 */
  elapsedDays: number;
}

export interface ScoredCheckpoint {
  kind: "stock" | "theme" | "market";
  key: string;
  label: string;
  direction: "up" | "down" | "flat";
  reason: string;
  basePrice: number | null;
  lastPrice: number | null;
  /** 실제 등락률(%) */
  actual: number | null;
  verdict: "hit" | "miss" | "partial" | "pending" | "unknown";
  note: string;
  /** 실제로 견준 두 거래일 — 달력 날수와 다를 수 있다 (2026-08-31) */
  baseDate?: string;
  lastDate?: string;
}

export interface ReviewResult {
  date: string;
  edition: string;
  label: string;
  publishedAt: string;
  elapsedDays: number;
  items: ScoredCheckpoint[];
  hit: number;
  miss: number;
  partial: number;
}

export interface EditionSlot {
  id: string;
  label: string;
  hour: number;
  minute: number;
  /** 어떤 프롬프트를 쓸지 */
  kind: "morning" | "intraday" | "closing" | "weekend";
  enabled: boolean;
  days: "weekday" | "weekend" | "always";
  /** 발행 후 텔레그램·메일로 보낼지 */
  deliver: boolean;
}

export interface PickAutoConfig {
  enabled: boolean;
  /** 발송 주기(분) */
  intervalMin: number;
  /** 몇 시간치를 훑을지 */
  windowHours: number;
  telegram: boolean;
  mail: boolean;
  weekdayOnly: boolean;
  startHour: number;
  endHour: number;
}

export interface ExchangeQuote {
  key: "krx" | "nxt" | "all";
  label: string;
  price: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  /** 거래대금(백만원) — 08~09시 NXT 프리마켓에는 KRX 쪽이 0 이라 이게 있어야 한다 */
  tradeValue: number | null;
  /** 상장주식수(천주) — 회전율의 분모 */
  shares: number | null;
  changeRate: number;
  error: string | null;
}

export interface UsQuote {
  symbol: string;
  name: string;
  price: number | null;
  changeRate: number | null;
  error: string | null;
}

export interface LinkStat {
  us: string;
  kr: string;
  /** 미국 D일 → 국내 D+1일 상관계수 */
  corr: number;
  /** 미국 1% 당 국내 평균 % */
  beta: number;
  samples: number;
}

export interface CorrelationResult {
  at: string;
  days: number;
  pairs: {
    label: string; us: string; kr: string;
    sameDay: number | null; nextDay: number | null;
    samples: number; beta: number | null;
  }[];
  krFetched: number;
  krFailed: number;
}

export interface EvaluatedLink {
  label: string;
  us: string[];
  kr: string[];
  memo?: string;
  usQuotes: UsQuote[];
  usAvg: number | null;
  krThemes: { name: string; changeRate: number | null; found: boolean }[];
  krAvg: number | null;
  /** 미국 대비 국내가 얼마나 따라왔는가(%p) */
  gap: number | null;
  /** 검증된 연동 강도. 아직 계산 전이면 null */
  stat: LinkStat | null;
  /** 평소 연동대로면 국내가 갔어야 할 등락률 */
  expected: number | null;
  /** 기대 대비 실제(%p) */
  surprise: number | null;
}

export interface RankSpecGroup {
  group: string;
  items: { key: string; label: string }[];
}

/** 시세분석 › 전광판 (2026-12-10) — 쪽 → 레이블 → 종목 코드. 같은 종목이 여러 레이블에 겹쳐도 된다 */
export interface SignboardDto {
  pages: { id: string; name: string; sections: { id: string; label: string; codes: string[]; color?: string }[] }[];
  missing?: { page: string; label: string; name: string }[];
  updatedAt?: string;
  packed?: number;
}

export interface RankResult {
  /** 서버가 덧붙이는 사정 — 새 날 값이 아직 없어 어제 마감 값을 주는 중 등 (rankLast) */
  note?: string;
  spec: {
    key: string;
    label: string;
    /** `ratio` = 늘 양수인 비율(체결강도·신용비율 등) — % 는 붙이되 부호·색은 안 붙인다 (2026-09-22) */
    columns: { key: string; label: string; type?: "text" | "price" | "num" | "pct" | "signed" | "ratio" }[];
    exchange: boolean;
    /**
     * **화면에서 고를 수 있는 파라미터** (2026-09-01).
     *
     * 여태 순위 조회의 파라미터는 고정이었다. 그래서 「장중 투자자별 매매상위」가
     * `orgn_tp: "9000"` 하나에 묶여 있었는데 — 실측해 보니 **외국인 순매도**였다.
     * 이름과 내용이 달랐던 것이라, 무엇을 보는지 고를 수 있어야 한다.
     */
    choices?: {
      param: string;
      label: string;
      options: { value: string; label: string }[];
      def: string;
    }[];
    note: string;
  };
  /** 지금 무엇으로 골라 부른 것인가 */
  chosen?: Record<string, string>;
  market: string;
  exchange: string;
  /**
   * code·name 은 항상 있고, 나머지는 명세의 컬럼 키로 들어온다.
   *
   * `cap`·`tv`·`mkt`·`sector`·`common` 은 **거르라고 서버가 얹어 주는 값**이다 —
   * 키움 순위 TR 에는 시가총액이 없어서 종목 목록(하루 캐시)에서 붙인다.
   */
  rows: (Record<string, unknown> & {
    code: string;
    name: string;
    /** 시가총액(억원). 상장주식수를 못 찾으면 null */
    cap: number | null;
    /** 거래대금(억원). 못 내면 null */
    tv: number | null;
    /** 거래대금이 어림값(거래량 × 현재가)인가 */
    tvEst: boolean;
    /** KRX 몫의 거래대금(억원). `tv` 는 통합(=KRX+NXT)이다 */
    tvKrx: number | null;
    /** 통합(NXT 최종) 가격 — KRX 로 덮기 전 원값. KRX 와 같으면 null */
    nxtPrice?: number | null;
    nxtRate?: number | null;
    /** 당일 봉 — 시·고·저·현재가·전일종가 (`candle=1` 로 물었을 때만, 2026-09-22) */
    cd?: { o: number; h: number; l: number; c: number; pc: number } | null;
    /** 회전율(%) — 거래량 ÷ 상장주식수. 「그 종목 치고 얼마나 돌았나」 */
    turn: number | null;
    /** 코스피 / 코스닥 */
    mkt: string;
    sector: string;
    /** ETF·ETN·리츠·우선주가 아닌 보통주인가 */
    common: boolean;
    /** ETF 인가 — 「ETF만」 필터가 쓴다 */
    etf: boolean;
    /**
     * **원장에서 더한 수급(억원)** — 5·10·20거래일 합을 한꺼번에 (2026-09-09). 순위 TR 은
     * 안 주는 값이라 서버가 원장에서 얹는다. 원장이 없는 종목은 값이 null, `days` 는
     * 실제로 더한 날 수(원장이 얕으면 기간보다 적다).
     */
    flow?: Record<string, FlowSum>;
    /** 수급 원장의 마지막 날(YYYYMMDD) (2026-12-28) */
    flowAsOf?: string | null;
    /** 조회순위 — 직전 응답에 없던 종목이면 들어온 시각, 아니면 null */
    enteredAt?: string | null;
  })[];
}

export interface SectorFlowStat {
  code: string;
  name: string;
  /** "코스피 전기/전자" */
  label: string;
  market: "kospi" | "kosdaq";
  /** 기간 누적 순매수(억원) */
  sum: number;
  today: number;
  delta: number;
  rank: number;
  /** 직전 기간 대비 순위 변화. +면 올라온 것 */
  rankChange: number | null;
}

export interface SectorConsensus {
  code: string;
  name: string;
  label: string;
  market: "kospi" | "kosdaq";
  /** consensusSubjects 순서대로의 기간 누적 */
  values: number[];
  /** 같은 방향으로 움직인 주체 수 */
  agree: number;
  side: 1 | -1;
  total: number;
}

export interface SectorFlowResult {
  subject: string;
  subjectLabel: string;
  window: number;
  dates: string[];
  stats: SectorFlowStat[];
  streaks: {
    code: string;
    name: string;
    label: string;
    market: "kospi" | "kosdaq";
    streak: number;
    sum: number;
  }[];
  splits: {
    code: string;
    name: string;
    label: string;
    market: "kospi" | "kosdaq";
    pension: number;
    trust: number;
  }[];
  /** 여러 주체가 같은 방향으로 움직인 업종 */
  consensusBuy: SectorConsensus[];
  consensusSell: SectorConsensus[];
  /** values 배열의 순서와 이름 */
  consensusSubjects: { key: string; label: string }[];
  sizes: { label: string; foreign: number; institution: number }[];
  subjects: { key: string; label: string }[];
}

export interface TradeSummary {
  key: string;
  label: string;
  hs: string;
  sectors: string[];
  note: string;
  /** 이 품목에서 봐야 할 쪽. 원유처럼 사오기만 하는 품목은 수입을 본다 */
  watch: "export" | "import";
  month: string;
  exportUsd: number;
  importUsd: number;
  balanceUsd: number;
  exportYoy: number | null;
  importYoy: number | null;
  top: { name: string; exportUsd: number; yoy: number | null }[];
}

export interface BreadthPoint {
  date: string;
  advanceDecline: number;
  adLine: number;
  risingPct: number;
  newHigh: number;
  newLow: number;
  highLowDiff: number;
  kospiRate: number;
  kosdaqRate: number;
  foreign: number;
  institution: number;
  individual: number;
  foreignCum: number;
  instCum: number;
  individualCum: number;
}

export type SignalLevel = "green" | "yellow" | "red" | "unknown";

export type SignalAxis = "trend" | "flow" | "value" | "risk";

export interface SignalCheck {
  key: string;
  label: string;
  axis: SignalAxis;
  /** 0 · 50 · 100. 판단 불가면 null */
  grade: number | null;
  /**
   * 통과 여부. 일반 기준은 grade >= 50, **위험 기준은 반대로** grade < 50(안전)이 통과다.
   * 그래서 위험 기준의 이름은 「매물 부담 낮음」처럼 안전한 상태로 적혀 있다.
   */
  pass: boolean | null;
  value: string;
  weight: number;
  link?: { kind: "sector" | "theme"; code: string; name: string };
  /** ETF 뒷배 — 상위 셋. 눌러서 각 ETF 를 연다 (2026-08-28) */
  etfs?: { code: string; name: string; weight: number | null; changeRate: number | null }[];
}

export interface SignalAxisResult {
  key: SignalAxis;
  label: string;
  /** 0~100. 위험 축은 **위험도**(높을수록 나쁘다), 나머지는 높을수록 좋다 */
  score: number | null;
  level: SignalLevel;
}

/**
 * **경보 태그** (2026-09-02) — 🔥쏠림(장세 무관) · ⏳늦음(약세장만). 점수·색은 안 건드린다.
 * 서버 `hotAlerts.ts` 와 같은 모양. `label` 은 「회전율 3.4%」처럼 바로 보여 주는 글.
 */
export interface SignalAlert {
  key: string;
  label: string;
  value: number;
}
export interface SignalAlerts {
  hot: SignalAlert[];
  late: SignalAlert[];
}

export interface SignalResult {
  code: string;
  level: SignalLevel;
  /** 추세·수급·실적 세 축의 가중평균. 위험은 섞지 않는다 */
  score: number;
  /** 경보 태그 — 조건 검색 결과에는 없다 */
  alerts?: SignalAlerts;
  checks: SignalCheck[];
  axes: SignalAxisResult[];
  /** 위험이 빨강이라 초록이 막혔나 */
  riskCapped: boolean;
  /**
   * **탈락 조건에 걸린 기준 이름들** (2026-09-01) — 비어 있으면 탈락 없음.
   *
   * 탈락은 위험 축과 다르다. 위험은 평균이라 하나가 커도 묻히는데, 탈락은
   * **하나라도 걸리면 그것으로 빨강**이다. 「점수가 높아도 이건 안 된다」를
   * 말하는 자리다.
   */
  vetoedBy?: string[];
  /**
   * **지금 장세와, 그 때문에 빠진 기준들** (2026-09-01).
   *
   * 같은 기준이 장세에 따라 부호가 뒤집힌다 — 60일 신고가는 강세장에서 승률
   * +1.4%p 인데 약세장에서는 -3.9%p 다. 그래서 장세에 맞는 기준만 켠다.
   *
   * 자동 전환은 편하지만 **「왜 오늘은 이 점수인가」를 모르면 도구를 못 믿는다.**
   * 무엇이 빠졌는지 화면이 말할 수 있게 실어 온다.
   */
  /** breadth 는 자동 판정일 때만 — 사람이 고른 장세(세대 5)는 null */
  regime?: { kind: "bull" | "bear"; label: string; breadth: number | null; skipped: string[] };
  /**
   * **몇 %나 재고 매긴 점수인가** (2026-09-01, 무게 기준 0~1).
   *
   * 이걸 안 보여 주면 「덜 잰 90점」과 「다 잰 90점」이 화면에서 똑같아 보인다.
   * 실측에서 그 차이가 초과분 중앙 -1.92 대 +0.71 이었다.
   */
  coverage?: number;
  /** 커버리지 미달이라 초록이 막혔나 */
  lowCoverage?: boolean;
  /** 못 잰 기준 이름들 — 「무엇이 비어서 초록이 막혔나」 */
  missing?: string[];
  /** 상한을 넘어 초록이 막혔나 */
  overHeated?: boolean;
  /** 그날 거래대금(억) — 못 쟀으면 null */
  tradeEok?: number | null;
  /** 거래대금이 문턱 미만이라 초록이 막혔나 — 호가가 얇아 못 산다 */
  tooThin?: boolean;
  evaluatedAt: string;
}

/* ── 조건 검색 ──────────────────────────────────────────────────── */

/**
 * 조건 한 줄 — **기준 · 견줄 방법 · 값 · 다음 줄과의 연결자.**
 *
 * 예전엔 그룹 안의 모든 조건이 같은 AND/OR 을 공유해서 「A AND B OR C」를 못 썼다.
 * 줄마다 다음 줄과의 연결자를 잡으면 그 제약이 사라진다.
 */
export interface CondLine {
  key: string;
  /**
   *   gte   잰 값이 `value` 이상
   *   lte   잰 값이 `value` 이하
   *   pass  신호등 기준을 통과 (문턱은 설정을 따른다)
   *   fail  신호등 기준에 미달
   *
   * `pass`/`fail` 이 필요한 이유: 「정배열」처럼 값이 뜻을 갖지 않는 기준이 있다.
   */
  op: "gte" | "lte" | "pass" | "fail";
  value?: number;
  /** 다음 줄과 어떻게 잇나 — 마지막 줄에는 뜻이 없다 */
  join?: "and" | "or";
}

export interface CondQuery {
  universe: string;
  market: string;
  limit: number;
  /** 시가총액(억원) — 조회 0회로 미리 거른다 */
  capMin?: number | null;
  capMax?: number | null;
  /** 조건식 — **위에서부터 차례로** 잇는다. `A AND B OR C` = `(A AND B) OR C` */
  lines: CondLine[];
}

export interface CondHit {
  code: string;
  name: string;
  /** 시세를 모르면 null — 마크 모집단은 장 뒤에 스냅샷이 없다 (2026-09-16) */
  price: number | null;
  changeRate: number | null;
  /** 백만원 */
  tradeValue: number;
  marketCap: number | null;
  /** 어느 조건에 걸렸나 — 「왜 나왔는지」를 화면이 말할 수 있게 */
  matched: string[];
  stale?: boolean;
}

export interface CondJob {
  status: "running" | "done" | "error";
  total: number;
  done: number;
  /** 사전 필터(시장·시총) 뒤 남은 수 — 「500 중 80을 봤다」 */
  prefiltered: number;
  results: CondHit[];
  query: CondQuery;
  startedAt: string;
  error?: string;
}

/**
 * 조건 검색의 **필드 사전** (2026-09-01).
 *
 * 신호등 기준을 그대로 깔던 것을 바꿨다. 신호등의 이름은 채점표의 항목 이름이라
 * 「덩치 (클수록 안 움직인다)」처럼 채점 방향이 붙어 있고, 조건식에서는 뜻이
 * 없거나 방해가 된다. 무엇보다 **단위를 아무 데서도 말해 주지 않았다.**
 *
 * 서버(`condFields.ts`)가 갖는다 — 화면에 두면 서버의 판정과 갈린다.
 */
export interface CondField {
  key: string;
  /** 조건검색용 이름 — 신호등 라벨과 다르다 */
  label: string;
  group: "가격·추세" | "수급" | "실적" | "규모" | "위험";
  /** 값의 단위. 빈 문자열이면 통과/미달 전용 */
  unit: string;
  /** 이 숫자가 뭘 뜻하나 — 예까지 */
  hint: string;
  ops: ("gte" | "lte" | "pass" | "fail")[];
  def?: number;
  presets?: { v: number; label: string }[];
  /** 조건 전용(신호등에 없음)인가 */
  own?: boolean;
  /** 이 조건을 쓰면 조회가 얼마나 느나 */
  cost?: string;
}

/** 조건식 자동 실행 설정 — 서버 `condAutoConfig.ts` */
export interface CondAutoConfig {
  enabled: boolean;
  /** pipeline = 마감 정리 안에서 · fixed = 정한 시각에 따로 */
  mode: "pipeline" | "fixed";
  hour: number;
  minute: number;
}
export interface CondPreset {
  id: string;
  name: string;
  query: CondQuery;
  savedAt: string;
  lastRunAt?: string;
  lastHits?: number;
  /** ⏰ 마감 뒤 자동 실행 (2026-09-16) — 마크 전용 식만 실제로 돈다 */
  auto?: boolean;
  lastAutoAt?: string;
  lastAutoHits?: number;
  lastAutoNew?: number;
}

export interface MarksStats {
  day: string;
  total: number;
  counts: { twin: number; fgn3: number; trend: number; newHigh250: number; hot: number; kill: number; super: number };
  prev: { day: string; counts: MarksStats["counts"] } | null;
}

/* ── 판정 요약 (2026-09-01) — 「이 점수가 무슨 뜻인가」 ──────────────
   신호등을 돌리면 점수만 나오고 그 뜻은 안 보였다. 시뮬레이터가 앞/뒤로 갈라
   낸 값을 서버가 파일에 남기고 화면이 읽는다 — **하드코딩하면 표본이 바뀌어도
   그대로 남아 곧 거짓말이 된다.** */
export interface LiftCut {
  med: number | null;
  trim: number | null;
  win: number | null;
  n: number;
}

export interface SplitRow {
  cut: number;
  front: LiftCut;
  back: LiftCut;
  /** 앞뒤 여섯 값이 **전부 양수**이고 뒤쪽 표본이 넉넉한가 */
  good: boolean;
}

/**
 * 점수 **구간** 하나 — 「이상」이 아니다.
 *
 * 누적으로는 「위쪽이 고점신호인가」에 답할 수 없다. 90점 이상이 좋아 보여도
 * 그건 70~89 가 만든 값일 수 있다.
 */
export interface BandRow {
  lo: number;
  hi: number;
  front: LiftCut;
  back: LiftCut;
  good: boolean;
}

/** walk-forward 한 단계 — 학습 구간만 보고 고른 문턱을 아직 안 본 구간에서 채점 */
export interface FoldRow {
  trainTo: string;
  testFrom: string;
  testTo: string;
  trainN: number;
  /** 학습 구간이 고른 문턱. null 이면 「쓸 문턱이 없다」 */
  cut: number | null;
  test: LiftCut | null;
}

/**
 * **walk-forward** (2026-09-01) — 앞/뒤 2분할보다 엄한 검증.
 *
 * 2분할의 `bestCut` 은 채점 구간을 이미 본 채로 고른 값이라 과적합이 섞인다.
 * 이건 학습 구간만 보고 고른 문턱을 **아직 안 본 구간**에서 채점하는 것을 되풀이한다.
 */
export interface WalkSummary {
  /** 문턱을 어떻게 골랐나 — lowest(가장 낮은) · best(초과분 최대) */
  rule: "lowest" | "best";
  folds: FoldRow[];
  graded: number;
  /** 중앙값·승률이 둘 다 양수였던 단계 */
  won: number;
  wonMed: number;
  wonWin: number;
  skipped: number;
}

export interface SignalVerdict {
  at: string;
  builtAt: string;
  obs: number;
  codeCount: number;
  days: number;
  configHash?: string;
  greenAt: number;
  /** 초록의 상한 — 100 이면 상한 없음 */
  greenTo: number;
  /** 몇 %나 재야 점수를 믿나 (무게 기준 0~1) */
  minCoverage: number;
  /** 덜 재서 채점에서 뺀 관측 수 */
  thin: number;
  splitAt: string;
  splits: SplitRow[];
  /** 점수 구간별 */
  bands: BandRow[];
  /** walk-forward — 「가장 낮은 문턱」 규칙 */
  walk: WalkSummary;
  /** 같은 검증을 「초과분 최대」 규칙으로 */
  walkBest: WalkSummary;
  /** 앞뒤 모두 통하는 문턱 중 가장 높은 것 */
  bestCut: number | null;
  /** 채점에서 빠진 기준 — 있으면 판정이 반쪽이다 */
  skipped: string[];
}

export interface SignalCheckConfig {
  key: string;
  label: string;
  axis: SignalAxis;
  enabled: boolean;
  weight: number;
  /** 50점 선 */
  threshold: number;
  /** 100점 선 */
  strongAt: number;
  hint: string;
  /**
   * **이 기준이 며칠을 되짚나** — 뜻은 기준마다 다르다(`hint` 참고).
   *
   *   수급 지속    여기까지의 구간만 본다 (60 이면 5·10·20·60 넷)
   *   수급 가속    견줄 긴 쪽. 짧은 쪽은 늘 그 1/4
   *   주포·프로그램  누적 거래일 수
   *   외국인 지분율  며칠 전과 견주나
   *
   * 없으면 기간이라는 개념이 없는 기준이다(신고가·정배열처럼).
   */
  span?: number;
  /** 봉우리형 기준의 상한 (2026-09-02) — 값이 이보다 크면 `capGrade`(기본 0) */
  capAt?: number;
  capGrade?: 0 | 50;
  /** 원래 없는 종목이 많은 기준 — 못 잰 것을 커버리지 결손으로 안 센다 */
  optional?: boolean;
  /** 이 기준이 「심각」이면 다른 게 아무리 좋아도 빨강 */
  veto?: boolean;
  vetoAt?: number;
  /** 어느 장세에서만 쓰나 — 없으면 늘 */
  regime?: "bull" | "bear";
  /** 켜면 종목당 조회가 몇 번 더 나가나 — 「신호등 찾기」 100종목이면 그 100배다 */
  cost: number;
  /** 같은 호출을 나눠 쓰는 기준끼리 묶는 이름. 비용을 셀 때 묶음마다 한 번만 센다 */
  costGroup?: string;
}

export interface SignalConfig {
  /**
   * **기준 세대** (2026-09-02) — 코드의 추천 기본값이 통째로 바뀐 판. 저장본이 이보다
   * 낡으면 서버가 알아서 갈아 끼운다(`getConfig`).
   */
  configVersion?: number;
  /** 그 세대의 날짜시각 — `260902_1900`. 번호만으로는 언제 것인지 못 읽는다 */
  configLabel?: string;
  checks: SignalCheckConfig[];
  greenAt: number;
  yellowAt: number;
  flowDays: 5 | 10 | 20;
  maLines: number[];
  /** 축끼리의 가중치 */
  axisWeights: Record<"trend" | "flow" | "value", number>;
  /** 위험도가 이 이상이면 노랑 */
  riskYellowAt: number;
  /** 위험도가 이 이상이면 빨강 */
  riskRedAt: number;
  /** 위험이 빨강이면 종합을 초록으로 올리지 않는다 */
  riskBlocksGreen: boolean;
  /**
   * **장세에 따라 기준을 갈아 끼울까** (2026-09-01).
   *
   * 끄면 `regime` 이 붙은 기준도 늘 쓴다 — 예전처럼 도는 것이다.
   * 「어제 초록이던 게 오늘 노랑」인 이유가 장세일 수 있고, 그게 싫으면 끌 수 있어야 한다.
   */
  regimeSwitch: boolean;
  /** 강세장으로 보는 선 — 전종목 중 20일선 위인 비율(%). 기본 50 */
  bullAt: number;
  /**
   * **몇 %나 재고 점수를 매길까** (2026-09-01, 무게 기준 0~1). 기본 0.9
   *
   * 렌즈가 없는 기준은 채점에서 빠지고 남은 것으로 평균이 난다 — 그래서 **덜 잰
   * 종목이 더 쉽게 높은 점수를 받았다.** 실측에서 커버리지 0.80~0.89 구간의 70점
   * 통과가 중앙 **-1.92**·승률 **-5.04** 였다. 0.9 문턱을 걸자 40~90점 전 구간이
   * 앞·뒤 여섯 값 모두 양수가 됐다.
   *
   * 미달이면 점수는 그대로 내되 **초록을 안 준다**(노랑까지).
   */
  minCoverage: number;
  /**
   * **초록의 상한** — 100 이면 상한 없음(기본).
   *
   * ⚠️ 실측은 상한을 지지하지 않는다. 커버리지를 고친 뒤 90~100점이 앞 +1.19·뒤
   * +1.61 로 **가장 좋은 구간**이 됐다 — 「꼭대기가 나쁘다」는 렌즈 결손이 만든
   * 착시였다. 칸은 열어 두지만 켜면 가장 좋은 구간을 버린다.
   */
  greenTo: number;
  /**
   * **거래대금 하한(억)** — 이만큼 안 도는 종목에는 초록을 주지 않는다. 기본 100.
   *
   * 벤티지: "호가 슬리피지 나겠어." 그리고 더 조용한 이유가 하나 더 있다 —
   * 거래가 거의 없는 종목은 종가가 며칠씩 안 변해 수익률이 `0` 으로 쌓이고,
   * 그 0 들이 시장 기준선을 끌어올려 **모든 기준이 실제보다 나빠 보이게** 만든다
   * (실측: 문턱 없이 20일 중앙값 -5.36% → 10억 문턱에서 -11.23%).
   *
   * 점수는 그대로 내고 초록만 막는다. 못 잰 경우(0)에는 막지 않는다. 0 이면 문턱 없음.
   */
  minTradeValue: number;
  /* ── 세대 5 (2026-09-03) ── */
  /** 장세를 누가 정하나 — auto(서버, 20일선 위 비율) · bull · bear(사람이 고름) */
  regimeMode?: "auto" | "bull" | "bear";
  /** 🔥⏳ 경보 넷을 탈락으로 승격할까 (세대 4 켬, 세대 5 끔) */
  alertKill?: boolean;
  /** 기본조건: 시가총액 하한(억). 0 = 없음 */
  minMarketCap?: number;
  /** 기본조건: 20일 평균 거래대금 하한(억). 0 = 없음 */
  minTradeValue20?: number;
  /** 고른 엔진 id (`signalEngines`). 있으면 서버가 세대를 갈아 끼우지 않는다 */
  engine?: string;
}

/** 신호등 엔진 (2026-09-03) — 기본값 한 벌 + 설명. 서버 `signalEngines.ts` */
export interface SignalEngine {
  id: string;
  version: number;
  label: string;
  name: string;
  date: string;
  summary: string;
  focus: string;
  settings: string[];
  changes: string;
  caveat: string;
  config: SignalConfig;
}

/**
 * 종목에 붙은 태그 — **그 태그 집단의 오늘 등락률까지.**
 *
 * 「이 종목에 로봇 태그가 붙었고, 오늘 로봇은 −3.14%」가 한 줄로 읽혀야 태그가
 * 쓸모를 갖는다. 이름만 있으면 그냥 꼬리표다.
 */
export interface StockTag {
  name: string;
  /** 시총 가중평균 등락률(%) — 소형주 하나가 태그 전체를 흔들지 않게 */
  rate: number | null;
  count: number;
  color: string;
  /** 그 태그에 담긴 종목 — 칩을 누르면 펴진다 */
  stocks: { code: string; name: string; changeRate: number }[];
}

export interface StockNote {
  id: string;
  at: string;
  price: number;
  changeRate: number;
  text: string;
}

/** 서버 `calendar.ts` 의 EventKind 와 같아야 한다 (2026-08-28 이벤트·학회 추가) */
export type EventKind =
  | "market"
  | "personal"
  | "earnings"
  | "holiday"
  | "event"
  | "conference"
  /* 리서치 캘린더 양식 (2026-08-30) — 「증시」 하나에 뭉쳐 있던 것을 가른다 */
  | "indicator"
  | "meeting"
  | "bond"
  | "deriv"
  /** 날짜 일정이 아니라 **그 주의 요약** — 그 주 일요일에 달아 둔다 */
  | "weekly";

export interface CalendarEvent {
  id: string;
  date: string;
  time?: string;
  /** 끝나는 시각. 없고 time 만 있으면 화면에서 한 시간짜리로 본다 */
  endTime?: string;
  /** 며칠짜리 일정의 마지막 날. 없으면 하루짜리 (2026-08-31) */
  endDate?: string;
  /**
   * **화면에서만 붙는 표시** — 서버에 이런 값은 없다 (2026-08-31).
   *
   * 며칠짜리 일정을 날짜별 묶음으로 펼칠 때 「3일 중 2일째」를 적으려고 사본에 단다.
   * 저장 요청에 실어 보내면 안 된다.
   */
  span?: { i: number; of: number };
  /**
   * **같은 날 같은 제목이 몇 건이었나** — 서버에 이런 값은 없다 (2026-10-18).
   * 증권사 캘린더·구독·직접 입력이 같은 사건을 따로 넣어 둔 것을 화면에서만 하나로
   * 접고, 접힌 수를 여기 적는다. 저장 요청에 실어 보내면 안 된다.
   */
  dup?: number;
  title: string;
  kind: EventKind;
  memo?: string;
  /** 반복 — date 가 첫 회. 조회 시 인스턴스(id 에 @날짜)로 전개돼 온다 */
  repeat?: "weekly" | "monthly" | "yearly";
  /** 할 일 — 체크로 끝내는 것 */
  /**
   * **중요도** (2026-09-13). 없으면 「안 정함」이다 — 「보통」이 아니다.
   * 정렬은 상 → 중 → 안 정함 → 하. 「중」은 한 번 본 것이고 「안 정함」은 아직 안 본 것이다.
   */
  importance?: "high" | "mid" | "low";
  todo?: boolean;
  done?: boolean;
  /** (전개 인스턴스에만) 원본 날짜 */
  anchor?: string;
  /** 어느 나라 일정인가 — 비우면 화면이 아무것도 안 쓴다 */
  country?: string;
  /** 그날의 대표 일정 — 주간 브리핑 맨 위로 올라간다 */
  headline?: boolean;
  /** 서버가 붙여 주는 나라 후보 (읽기 전용) */
}

export interface AiSummary {
  text: string | null;
  basedOn: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  error?: string;
  digest?: string;
}

/** 리포트에 붙는 매매용 종목 목록 (2026-10-21) — 서버 `reportPicks.ts` 와 같은 모양 */
export interface ReportPick {
  code: string;
  name: string;
  why: string;
}
export interface ReportPickGroup {
  key: string;
  label: string;
  picks: ReportPick[];
  /** 이 묶음을 어떻게 읽어야 하나 — 실측이 있으면 그 말 */
  note: string;
}
export interface ReportPicks {
  date: string;
  /** 원장이 며칠 묵었나. 0 이면 오늘 */
  ageDays: number;
  groups: ReportPickGroup[];
}

export interface PublishedReport {
  date: string;
  edition: string;
  label: string;
  publishedAt: string;
  summary: AiSummary;
  picks?: ReportPicks;
}

export interface PublishedReportResponse {
  report: PublishedReport | null;
  requested: { date: string; edition: string };
  editions: { key: string; label: string; hour: number }[];
  recent: { date: string; edition: string }[];
}

export interface ThemeWithReason {
  code: string;
  name: string;
  changeRate: number;
  stockCount: number;
  mainStock: string;
  reasons: ScoredNews[];
}

export interface SectorWithReason {
  code: string;
  name: string;
  changeRate: number;
  market: "코스피" | "코스닥";
  reasons: ScoredNews[];
}

/** 웹·메일·텔레그램이 공유하는 리포트 조립 결과 */
export interface MarketDriverReport {
  fetchedAt: string;
  themes: { up: ThemeWithReason[]; down: ThemeWithReason[] };
  sectors: SectorWithReason[];
}

export interface StockRow {
  marketCap?: number | null;
  code: string;
  name: string;
  price: number;
  change: number;
  changeRate: number;
}

export interface SectorRow {
  code: string;
  name: string;
  changeRate: number;
}

export interface ThemeRow {
  code: string;
  name: string;
  changeRate: number;
  stockCount: number;
  mainStock: string;
}

export interface GlobalQuote {
  key: string;
  label: string;
  group: string;
  symbol: string;
  price: number | null;
  change: number | null;
  changeRate: number | null;
  isRate: boolean;
  error: string | null;
  /** 묶음 색 — 서버가 정한다. 시황과 리포트가 같은 색을 쓰게 하려는 것이다 */
  color: string;
  /** 줄 단위 경고. 색만 있으면 왜 빨간지 모르므로 why 를 같이 준다 */
  signal: RowSignal | null;
  /** 시세의 기준 시각(ms) — 야후는 거래소 지연이 실려 있다. 화면이 「n분 전」을 단다 */
  quotedAt?: number | null;
  source?: "yahoo" | "upbit" | "hantoo" | "kiwoom";
  /**
   * **곁들이는 원화** — 암호화폐만 (2026-11-12).
   *
   * `price` 는 야후 달러다. 이건 업비트 **실거래** 원화라 달러×환율과 어긋난다
   * (김치프리미엄). 그래서 화면이 「업비트」라고 밝히고 괄호로 작게 적는다.
   */
  krw?: { price: number; changeRate: number; at: number } | null;
}

export interface ProviderUsage {
  provider: string;
  label: string;
  limit: number | null;
  note: string;
  total: number;
  ok: number;
  failed: number;
  rateLimited: number;
  usageRate: number | null;
  topEndpoints: { endpoint: string; count: number }[];
  /** 실패 사유별 — 실패 건수만 보면 무엇을 고쳐야 할지 알 수 없다 */
  failReasons: { reason: string; count: number }[];
  /** AI provider 전용 — 토큰과 추정 비용(USD) */
  tokens: {
    input: number;
    output: number;
    cacheWrite: number;
    cacheRead: number;
    webSearches: number;
    estimatedUsd: number;
    byModel: { model: string; calls: number; input: number; output: number; usd: number }[];
    byFeature: { feature: string; label: string; calls: number; usd: number }[];
    detail: {
      feature: string;
      label: string;
      model: string;
      calls: number;
      input: number;
      output: number;
      usd: number;
    }[];
    hasLegacy: boolean;
  } | null;
}

export interface UsageTotals {
  from: string;
  to: string;
  days: number;
  estimatedUsd: number;
  byFeature: { feature: string; label: string; calls: number; usd: number }[];
  byModel: { model: string; calls: number; input: number; output: number; usd: number }[];
  byDay: { day: string; usd: number }[];
  hasLegacy: boolean;
}

export interface FinancialPeriod {
  label: string;
  revenue: number | null;
  operatingProfit: number | null;
  netIncome: number | null;
  assets: number | null;
  liabilities: number | null;
  equity: number | null;
}

export interface DividendInfo {
  yieldRate: number | null;
  perShare: number | null;
  payoutRatio: number | null;
  eps: number | null;
}

export interface QuarterRow {
  period: string;
  /** 2026 3Q */
  label: string;
  /** **그 분기만의** 값 (한투가 주는 누적을 되돌린 것). 단위 억원 */
  revenue: number | null;
  operatingProfit: number | null;
  netIncome: number | null;
  /** 영업이익률 (%) */
  margin: number | null;
  /** 직전 분기 대비 영업이익 증감률 (%) */
  qoq: number | null;
  /** 1년 전 같은 분기 대비 (%) */
  yoy: number | null;
  /**
   * 이 줄이 **누적인 채**인가 (2026-09-11 숫자 점검) — 직전 분기 자료가 빠져 되돌리지
   * 못한 줄이다. 「그 분기만의 값」이 아니라 연초부터의 누적이므로 표에 그렇게 적는다.
   */
  cumulative?: boolean;
}

export interface EstimateColumn {
  /** 2026.12E 처럼 뒤에 E 가 붙으면 추정치다 */
  period: string;
  revenue: number | null;
  revenueGrowth: number | null;
  operatingProfit: number | null;
  operatingGrowth: number | null;
  netIncome: number | null;
  netGrowth: number | null;
  roe: number | null;
  debtRatio: number | null;
  per: number | null;
  eps: number | null;
}

export interface EstimateResult {
  code: string;
  name: string;
  opinion: string | null;
  estimatedAt: string | null;
  columns: EstimateColumn[];
}

/** 네이버 국내 컨센서스·추정치 (서버 naverOutlook.ts 와 같은 모양) */
/** 업종 시총가중 평균 (2026-10-21) — 서버 `sectorValuation.ts` */
export interface SectorValue {
  sector: string;
  per: number | null;
  pbr: number | null;
  /** 집계에 쓴 종목 수 */
  used: number;
  /** 적자·무자료로 뺀 종목 수 */
  skipped: number;
}
export interface KrOutlook {
  code: string;
  per: number | null;
  pbr: number | null;
  eps: number | null;
  bps: number | null;
  dividendYield: number | null;
  /** 이 EPS·BPS 가 언제까지를 센 것인가 — "2026.06" (2026-10-21). 서버 주석 참고 */
  asOf: string | null;
  estPer: number | null;
  estEps: number | null;
  targetMean: number | null;
  /** 1~5, 5 가 적극매수 */
  recommMean: number | null;
  consensusDate: string | null;
  /** 억원 */
  est: { year: string; sales: number | null; op: number | null; net: number | null } | null;
  last: { year: string; sales: number | null; op: number | null; net: number | null } | null;
  /** 시총은 백만원 */
  /** 같은 업종 — 분류는 네이버, 등락률·현재가는 우리 스냅샷 (2026-10-08) */
  peers: { code: string; name: string; changeRate: number | null; marketCap: number | null; price?: number | null }[];
}
/** CSV 들여오기 미리보기 (서버 manualImport.ts 와 같은 모양) */
export interface ManualImportPlan {
  mode: "merge" | "replace";
  accounts: {
    broker: string;
    name: string;
    isNew: boolean;
    add: { code: string; name: string; qty: number; avgPrice: number }[];
    update: { code: string; name: string; qty: number; avgPrice: number; wasQty: number; wasAvg: number }[];
    remove: { code: string; name: string; qty: number }[];
    cash: number | null;
  }[];
  skipped: { line: number; why: string; text: string }[];
  rows: number;
}

/** 증권사 리포트 한 건 (서버 naverResearch.ts) */
export interface StockReport {
  id: number;
  broker: string;
  title: string;
  date: string;
  reads: number | null;
  opinion: string | null;
  goal: number | null;
  prevGoal: number | null;
  priceAt: number | null;
  pdf: string | null;
  body: string;
}
export interface UsConsensus {
  reuters: string;
  /** 1 매도 ~ 5 적극매수 (리피니티브 척도) */
  recommMean: number | null;
  targetMean: number | null;
  targetHigh: number | null;
  targetLow: number | null;
  currency: string;
  createDate: string;
}

export interface FinanceResult {
  basis: "연결" | "별도" | null;
  /** DART 연간 — 단위는 **원**이다 */
  periods: FinancialPeriod[];
  /** 한투 분기 — 단위는 **억원**이다. 연간과 단위가 다르니 섞어 쓰면 안 된다 */
  quarters: QuarterRow[];
  /** 분기를 **못 받은** 이유 — 빈 quarters 가 「없는 종목」인지 「한투 실패」인지 가른다 (2026-09-23) */
  quartersError?: string | null;
  /** 애널리스트 추정 (한투). 160여 개 대형주만 있고 없으면 null 이다 */
  estimate: EstimateResult | null;
  dividend: DividendInfo | null;
  note: string | null;
}

export interface SectorMood {
  code: string;
  name: string;
  changeRate: number;
  rank: number | null;
  total: number | null;
  market: "코스피" | "코스닥";
  marketKey: "kospi" | "kosdaq";
}

export interface ThemeMood {
  code: string;
  name: string;
  changeRate: number;
  stockCount: number;
  risingCount: number;
  fallingCount: number;
  periodReturn: number;
  mainStocks: string;
}

export interface MoodResult {
  sector: SectorMood | null;
  themes: ThemeMood[];
  note?: string;
  /** 표준산업분류 (한투). 키움 업종보다 자세하다 — 등락률은 없고 이름만 있다 */
  industry?: string | null;
  /**
   * 네이버 테마 (2026-08-28) — **종목마다 편입 사유가 붙는다.**
   * 「가온전선: LS그룹 계열사로 전력케이블 및 통신케이블 등을 생산하는…」
   * 키움 테마는 왜 묶였는지를 말해 주지 않아서, 이 한 줄이 이 화면에서 제일 쓸모 있다.
   * 서버가 파일에서 읽어 붙여 주므로 조회가 늘지 않는다.
   */
  naverThemes?: { no: number; name: string; desc: string }[];
}

export interface NewsItem {
  title: string;
  press: string;
  link: string;
  originalLink: string;
  publishedAt: string;
  major: boolean;
  summary: string;
}

/** 한 종목의 N거래일 순매수 합(억원) — 시세분석 줄마다 붙는다 */
export interface FlowSum {
  fgn: number | null;
  trust: number | null;
  pen: number | null;
  samo: number | null;
  smart: number | null;
  days: number;
}

/** 조회순위 「뉴스 N회 · 텔레그램 N회」를 눌렀을 때 — 24시간 안의 목록 (2026-09-09) */
export interface BuzzDetail {
  code: string;
  name: string;
  /** 며칠 안 */
  days?: number;
  news: NewsItem[];
  tg: { channelId: string; channelName: string; messageId: number; at: string; text: string; link: string; matched: string[] }[];
  /** 텔레그램에서 찾은 낱말 — 종목명과 앞 네 글자 */
  words: string[];
}

/** 섹터 뉴스는 점수·보도량 정보가 더 붙는다 */
export interface ScoredNews extends NewsItem {
  coverage: number;
  alsoPress: string[];
  mentions: string[];
  score: number;
  /** 제목·요약에서 찾은 상장사 — 눌러서 종목 상세 */
  stocks?: { code: string; name: string }[];
  /** 왜 중요한가 — 급등락·실적·수주… */
  impact?: string[];
}

/**
 * 차트 아래 「지분·공매도」 칸의 재료 (2026-12-03) — 날짜는 `YYYYMMDD`.
 * `org` 는 기관계 순매수(백만원), `loan` 은 대차잔고(주) — 둘 다 화면이 상장주식수로 나눈다.
 */
export interface OwnershipSeries {
  code: string;
  shares: number | null;
  fgn: { d: string; v: number }[];
  org: { d: string; v: number }[];
  short: { d: string; v: number }[];
  loan: { d: string; v: number }[];
  /** 일별 순매수(백만원) — 거래량 탭의 급증일 표. 옛 서버는 안 준다 */
  flow?: { d: string; fgn: number | null; org: number | null; ind: number | null }[];
}

/** KRX(KIND) 공시 한 줄 — 서버 krxNotices.ts 와 같은 모양 */
export type KrxNoticeKind =
  | "shortOverheat" | "overheat" | "overheatNotice" | "warning" | "warningNotice" | "danger"
  | "dangerNotice" | "caution" | "managed" | "halt" | "haltNotice" | "release" | "market" | "company";
export interface KrxNotice {
  date: string;
  time: string;
  code: string | null;
  name: string;
  title: string;
  by: string;
  kind: KrxNoticeKind;
  acptNo: string | null;
  market: string | null;
}
export const KRX_KIND_LABEL: Record<KrxNoticeKind, string> = {
  shortOverheat: "공매도 과열",
  overheat: "단기과열",
  overheatNotice: "단기과열 예고",
  warning: "투자경고",
  warningNotice: "투자경고 예고",
  danger: "투자위험",
  dangerNotice: "투자위험 예고",
  caution: "투자주의",
  managed: "관리종목",
  halt: "거래정지",
  haltNotice: "거래정지 예고",
  release: "해제",
  market: "거래소",
  company: "공시",
};
/** 종목 상태 플래그 — 서버 stockStatus.ts (한투 시세2 + 키움 auditInfo + KIND) */
/** 한투 예탁원 일정 — 주총·합병분할·신주 상장·배당 (종목 머리 배너) */
export interface StockEvent {
  date: string;
  kind: "meeting" | "merger" | "listing" | "dividend";
  label: string;
  desc: string;
}
/** 장중 외인·기관 추정 (한투) — 주 단위 */
export interface InvestorEstimateRow {
  time: string;
  fgn: number;
  orgn: number;
  sum: number;
}
/** 주도주·급소 (시황 카드) — 서버 marketPulse.ts 와 같은 모양 */
export interface PulseStock {
  code: string;
  name: string;
  price: number;
  rate: number;
  v: number;
  v2?: number;
}
export interface MarketLeaders {
  at: string;
  upper: PulseStock[];
  lower: PulseStock[];
  surge: PulseStock[];
  renew: PulseStock[];
  program: { kospi: PulseStock[]; kosdaq: PulseStock[]; kospiSell: PulseStock[]; kosdaqSell: PulseStock[] };
  errors: string[];
}
/** 한투 뉴스창 한 줄 — 서버 hantooNews.ts */
export interface HantooNewsItem {
  id: string;
  at: string;
  title: string;
  org: string;
  cat: string;
  stocks: { code: string; name: string }[];
  auto: boolean;
}
/** 거래원 일별 매매 한 줄 (ka10043) — 주 단위 */
export interface BrokerDayRow {
  date: string;
  close: number;
  change: number;
  sell: number;
  buy: number;
  net: number;
  total: number;
  weight: number;
}
/** 내 체결 한 건 — 서버 fillStore.ts */
export interface TradeFill {
  at: string;
  code: string;
  name: string;
  side: "buy" | "sell";
  price: number;
  qty: number;
  ordNo: string;
  mock: boolean;
  kind: string;
}
export interface StatusFlag {
  kind: string;
  label: string;
  desc: string;
  level: "danger" | "warn" | "info";
  source: ("hantoo" | "kiwoom" | "kind")[];
  since?: string;
  acptNo?: string | null;
}

/** 공시 분류 — 제목·제출인으로 (증권플러스의 칩과 같은 결) */
export type NoticeCategory = "measure" | "earnings" | "bond" | "contract" | "equity" | "other";
export const NOTICE_CATEGORY_LABEL: Record<NoticeCategory, string> = {
  measure: "시장조치",
  earnings: "실적",
  bond: "사채",
  contract: "판매·계약",
  equity: "지분·증자",
  other: "기타",
};
export function noticeCategory(title: string, by = ""): NoticeCategory {
  const t = title.replace(/\s+/g, "");
  if (/시장본부|시장감시위원회|한국거래소/.test(by) || /공매도과열|단기과열|투자경고|투자주의|투자위험|관리종목|매매거래정지|거래정지|정리매매|상장폐지|불성실공시/.test(t))
    return "measure";
  if (/영업\(?잠정\)?실적|잠정실적|매출액또는손익|손익구조|실적|결산|영업실적|매출액/.test(t)) return "earnings";
  if (/전환사채|신주인수권부사채|교환사채|사채|CB|BW|채권/.test(t)) return "bond";
  if (/공급계약|판매|수주|계약|납품/.test(t)) return "contract";
  if (/주식등의대량보유|임원ㆍ주요주주|임원·주요주주|자기주식|유상증자|무상증자|감자|주식분할|합병|분할|최대주주|지분|증자|배당|주주총회/.test(t)) return "equity";
  return "other";
}

/** KIND 뷰어 링크 */
export function krxViewerUrl(acptNo: string): string {
  return `https://kind.krx.co.kr/common/disclsviewer.do?method=search&acptno=${acptNo}`;
}

export interface DisclosureItem {
  reportName: string;
  filerName: string;
  receiptDate: string;
  receiptNo: string;
  url: string;
}

export interface ProgramRow {
  time: string;
  arbSell: number;
  arbBuy: number;
  arbNet: number;
  nonArbSell: number;
  nonArbBuy: number;
  nonArbNet: number;
  allSell: number;
  allBuy: number;
  allNet: number;
}

export interface ViRow {
  code: string;
  name: string;
  motionPrice: number;
  openChangeRate: number;
  releaseTime: string;
  motionCount: number;
}

/** 콤마 포함 숫자 포맷. 값이 숫자가 아니면 "-" */
/**
 * ISO 시각 → 「MM-DD HH:mm」 **한국시각** (2026-09-10).
 *
 * 벤티지: "세 시간 동안 떠들어댔다고 나왔는데 막상 들어가 보니 오후 아홉 시가 가장 최신".
 * 서버는 UTC ISO 로 주는데 화면 몇 곳이 `at.slice(5, 16)` 으로 글자만 잘라 찍어서 **UTC 그대로**
 * 보였다 — 06:30 KST 글이 「09-09 21:30」으로. 시각을 글자로 자르지 말고 이걸 쓴다.
 */
export function fmtKst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 16).replace("T", " ");
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(5, 16).replace("T", " ");
}

/** ISO → 「YYYY-MM-DD」 한국 날짜. 밤 0~9시엔 UTC 날짜가 하루 전이라 글자를 자르면 틀린다 */
export function kstYmd(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}
/** ISO → 「HH:mm」 한국시각 */
export function fmtKstHm(iso: string): string {
  return fmtKst(iso).slice(6);
}
/** ISO → 「HH:mm:ss」 한국시각 */
export function fmtKstHms(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(11, 19);
}

export function fmtNum(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString("ko-KR");
}

/** cur_prc 등 "부호가 포함된 숫자"로 오는 가격 필드용 - 절댓값으로 표시 */
export function fmtAbsNum(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return Math.abs(n).toLocaleString("ko-KR");
}

/** 양수면 positive(빨강), 음수면 negative(파랑) 클래스 */
export function signClass(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "";
  return n > 0 ? "positive" : "negative";
}

/**
 * 키움 응답 필드는 문서 접근 없이는 100% 확정하기 어려워, 흔히 쓰이는 후보 키 여러 개를
 * 순서대로 시도해서 값을 찾는다. 실제 응답을 콘솔/원본 JSON 뷰로 확인 후 필요하면
 * 이 목록에 실제 필드명을 추가하면 된다.
 */
/**
 * **화면에 쓸 종목명** (2026-09-03 — 벤티지: "코스닥 041460 종목명이 안 불러와지네?").
 *
 * 넘어온 이름이 **비었거나 코드와 같으면** 서버가 준 `stk_nm` 을 쓴다. 종목 상세는 어차피
 * `ka10001`(`/api/market/info/:code`)을 1초마다 받고 있고 거기 이름이 들어 있다 — 그런데
 * 두 화면이 **넘겨받은 이름만** 그려서, 코드만 들고 들어온 자리(알림 바로가기·주소창·이름을
 * 못 채운 목록)에서는 「041460 (041460)」로 보였다. 값은 이미 있는데 안 쓰고 있었다.
 *
 * 조회를 새로 하지 않는다 — 이미 받은 응답에서 꺼낼 뿐이다.
 */
export function stockNameOf(info: RawRecord | null | undefined, code: string, name?: string): string {
  const given = (name ?? "").trim();
  if (given && given !== code) return given;
  const fromServer = String(info?.stk_nm ?? "").trim();
  return fromServer || given || code;
}

export function pick(record: RawRecord | undefined, keys: string[]): string {
  if (!record) return "-";
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null && value !== "") {
      return String(value);
    }
  }
  return "-";
}

export function pickList(record: RawRecord | undefined, keys: string[]): RawRecord[] {
  if (!record) return [];
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value as RawRecord[];
  }
  // 후보 키에 못 찾으면, 배열 타입인 첫 필드를 자동으로 사용
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) return value as RawRecord[];
  }
  return [];
}

/**
 * 종목코드를 순수 6자리로 정규화한다.
 * 키움은 응답에 따라 접두어("A005930": 주식/J:ELW/Q:ETN)나
 * 거래소 접미어("226340_AL": 통합, "_NX": NXT)를 붙여 보낸다.
 */
export function normalizeStockCode(code: string): string {
  const withoutSuffix = code.replace(/_(AL|NX)$/, "");
  return /^[A-Z]\d{6}$/.test(withoutSuffix) ? withoutSuffix.slice(1) : withoutSuffix;
}

/** 발행 진행 상황 — 서버가 단계별로 채운다 */
export type JobKind = "report" | "channel" | "cis";

export interface ProgressStep {
  key: string;
  label: string;
  state: "pending" | "running" | "done" | "failed" | "skipped";
  note?: string;
  ms?: number;
}

export interface PublishJob {
  status: "running" | "done" | "error";
  /** 어느 화면이 시작한 작업인가 — 돌아왔을 때 자기 작업을 되찾는 데 쓴다 */
  kind: JobKind;
  label: string;
  steps: ProgressStep[];
  startedAt: string;
  report?: { date: string; edition: string; label: string };
  error?: string;
}


/** 시장 전체 신호등 */
export interface MarketCheck {
  /** 값은 있으나 방향 없음 — pass 가 null 이어도 「모름」이 아니다 (2026-09-07) */
  neutral?: boolean;
  /** 개선 중 / 악화 중 / 그대로 */
  arrow?: "up" | "down" | "flat" | null;
  key: string;
  label: string;
  pass: boolean | null;
  value: string;
  why: string;
  weight: number;
}

export interface MarketRegime {
  key: "up" | "rebound" | "range" | "down" | "fear" | "split";
  name: string;
  action: string;
  side?: "코스피" | "코스닥";
  why: string[];
}
export interface MarketSignal {
  level: "green" | "yellow" | "red" | "unknown";
  score: number;
  checks: MarketCheck[];
  summary: string;
  evaluatedAt: string;
  /** 국면 판정 (2026-09-07 밤) */
  regime?: MarketRegime;
  note?: string;
}
export interface SignalVerification {
  days: number;
  backfilled: number;
  rows: { level: "green" | "yellow" | "red"; n: number; avg5: number | null; avg20: number | null; win5: number | null; win20: number | null }[];
  byRegime: { regime: string; n: number; avg5: number | null; avg20: number | null; win5: number | null }[];
  latest: { date: string; level: string; score: number; regime: string; kospi: number | null; backfilled?: boolean }[];
}


/** 모의투자 */
export interface EntryEvidence {
  level: "green" | "yellow" | "red" | "unknown";
  score: number;
  checks: { key: string; label: string; pass: boolean | null; value: string }[];
  market: { level: string; score: number; summary: string } | null;
  themes: { name: string; changeRate: number | null }[];
  sector: { name: string; foreign5: number; inst5: number } | null;
  marketBreadth: string | null;
}

export interface EvaluatedTrade {
  id: string;
  code: string;
  name: string;
  entryAt: string;
  entryPrice: number;
  qty: number;
  thesis: string;
  evidence: EntryEvidence;
  exitAt?: string | null;
  exitPrice?: number | null;
  exitNote?: string | null;
  price: number;
  pnl: number;
  returnRate: number;
  open: boolean;
  holdingDays: number;
}

export interface EvidenceEdge {
  key: string;
  label: string;
  withCount: number;
  withWinRate: number | null;
  withAvgReturn: number | null;
  withoutCount: number;
  withoutWinRate: number | null;
  withoutAvgReturn: number | null;
  edge: number | null;
}

export interface PaperResult {
  trades: EvaluatedTrade[];
  stats: {
    invested: number;
    value: number;
    pnl: number;
    returnRate: number;
    openCount: number;
    closedCount: number;
    winRate: number | null;
    avgReturn: number | null;
  };
  edges: EvidenceEdge[];
}


/** 종목 한 장 요약 */
export interface StockSummaryData {
  code: string;
  date: string;
  facts: {
    price: number;
    changeRate: number;
    /** 억원 */
    marketCap: number | null;
    shares: number | null;
    /** 억원 */
    tradeValue: number | null;
    volume: number;
    /** % */
    turnover: number | null;
    strength: number | null;
    prevClose: number;
    high: number;
    low: number;
    open: number;
    upperLimit: number;
    lowerLimit: number;
  };
  /** 순매수 금액(백만원). 부호가 방향이다 */
  main: { key: string; label: string; amount: number }[];
  institution: { key: string; label: string; amount: number }[];
  /** 프로그램 순매수(백만원) — 위 셋과 **겹치는 값**이라 더하면 안 된다 */
  program: number | null;
  /** 못 받은 조각 — 「0」과 「못 받음」은 다르다 */
  missing: string[];
  /**
   * 일자별 **누적** 수급(백만원) — 같은 응답의 나머지 날로 만든다(조회 0회 추가).
   * ⚠️ 장중이 아니라 일자별이다 — 개별 종목의 장중 투자자별 누적은 출처가 없다.
   */
  flowSeries: { date: string; main: Record<string, number>; inst: Record<string, number> }[];
  /**
   * 오늘 **장중** 누적 — 종목 화면이 부를 때마다 한 점씩 쌓인 것이다.
   * ⚠️ **보고 있는 동안만 쌓인다.** 안 열어 둔 시간은 빈다.
   */
  intraday: {
    /** HH:MM */
    t: string;
    ind: number;
    frgn: number;
    orgn: number;
    etc: number;
    fnnc: number;
    invt: number;
    penf: number;
    samo: number;
    insr: number;
    bank: number;
    etcf: number;
  }[];
}


/* ── 현미경 — 매수 직전 종목 (2026-09-07) ──────────────────────────
   관심종목 「현미경」 그룹에 담긴 종목을 수급·공매도·차트·뉴스까지 한 자리에서.
   여기서 주문은 안 나간다 — 「뭘 살지 고르는」 화면이다. */

export interface ScopeFlow {
  /** 억원 */
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /** 연속 순매수(+)/순매도(−) 일수 */
  streak: number;
}

export interface ScopeRow {
  code: string;
  name: string;
  /** 코스피 / 코스닥 */
  market?: "코스피" | "코스닥" | null;
  sector: string | null;
  marketCap: number | null;
  price: number | null;
  changeRate: number | null;
  tradeValue: number | null;
  since: string;
  sincePrice: number | null;
  /** 담은 뒤 등락(%) */
  sinceRet: number | null;
  note: string;
  /** 원장 마지막 날짜(YYYYMMDD) */
  ledgerAt: string | null;
  /** 오늘 수급(억원) — 장 시작 전이면 null */
  today: {
    fgn: number | null;
    org: number | null;
    ind: number | null;
    pen: number | null;
    trust: number | null;
    samo: number | null;
  } | null;
  fgn: ScopeFlow;
  org: ScopeFlow;
  pen: ScopeFlow;
  trust: ScopeFlow;
  samo: ScopeFlow;
  /** 연기금+투신+사모 */
  big3: ScopeFlow;
  short: { ratio: number | null; ratio5: number | null; ratio20: number | null };
  loan: { rmnd: number | null; chg5: number | null; chg20: number | null };
  fgnRatio: { now: number | null; chg20: number | null };
  chart: {
    closes: number[];
    ma5Gap: number | null;
    ma20Gap: number | null;
    ma60Gap: number | null;
    hi20Gap: number | null;
    ret5: number | null;
    ret20: number | null;
    volRatio: number | null;
  };
}

export interface LedgerBar { d: string; o: number; h: number; l: number; c: number; v: number }
/** 하루치 투자자별 순매수(백만원) — 열세 주체 */
export interface LedgerFlow {
  d: string;
  ind: number | null; fgn: number | null; org: number | null;
  fin: number | null; ins: number | null; trust: number | null; bank: number | null;
  pen: number | null; samo: number | null; natn: number | null; corp: number | null;
  natfor: number | null; etcFin: number | null;
}

export interface ScopeDetail {
  row: ScopeRow;
  bars: LedgerBar[];
  flow: LedgerFlow[];
  short: { d: string; qty: number | null; ratio: number | null }[];
  loan: { d: string; rmnd: number | null }[];
  fgnRatio: { d: string; ratio: number | null }[];
  prog: { d: string; net: number | null }[];
  today: StockSummaryData | null;
  news: NewsItem[];
  telegram: { channelId: string; channelName: string; messageId: number; at: string; text: string; link: string }[];
  telegramOldest: string | null;
  instLabels: Record<string, string>;
}

/** 장중 기준선 — VWAP·시가갭·전일고저·장초반 30분 */
export interface IntradayLevels {
  code: string;
  date: string;
  price: number;
  open: number;
  high: number;
  low: number;
  /** ⚠️ 분봉 전형가로 낸 **어림값** — 진짜 VWAP 은 체결 단위라 REST 로 못 받는다 */
  vwap: number | null;
  vsVwap: number | null;
  prevClose: number | null;
  prevHigh: number | null;
  prevLow: number | null;
  gapPct: number | null;
  /** 갭이 ±0.5% 안이면 `null` — 메울 갭이 없다 */
  gapFilled: boolean | null;
  or30High: number | null;
  or30Low: number | null;
  bars: number;
}

/* ── 키움 미국 세부 ────────────────────────────────────────── */

/* ── 풍부한 해외 상세 (2026-09-07) — 서버 usRich.ts 와 같은 모양 ── */
export interface FinPeriod {
  frame: string;
  end: string;
  fy: number;
  fp: string;
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  eps: number | null;
  operatingCashFlow: number | null;
  assets: number | null;
  liabilities: number | null;
  equity: number | null;
}
export interface UsRich {
  symbol: string;
  at: string;
  extra: {
    uncertainty: string;
    competitiveAdvantage: string;
    yearHigh: number | null;
    yearHighDate: string;
    yearHighGap: number | null;
    yearLow: number | null;
    yearLowDate: string;
    yearLowGap: number | null;
    upperLimit: number | null;
    lowerLimit: number | null;
    settleMonth: string;
    prevOpen: number | null;
    prevHigh: number | null;
    prevLow: number | null;
    open: number | null;
    high: number | null;
    low: number | null;
    suspended: string;
    sectorLg: string;
    sectorSm: string;
    stex: string;
  } | null;
  sector: { lg: UsSectorPerf | null; sm: UsSectorPerf | null; all: UsSectorPerf[] } | null;
  peers: { symbol: string; name: string; price: number | null; changeRate: number | null; marketCap: number | null; volume: number | null }[] | null;
  financials: { cik: string; entity: string; quarterly: FinPeriod[]; annual: FinPeriod[]; concepts: Record<string, string> } | null;
  opinion: {
    currentPrice: number | null;
    targetHigh: number | null;
    targetLow: number | null;
    targetMean: number | null;
    targetMedian: number | null;
    recommendationMean: number | null;
    recommendationKey: string;
    analysts: number | null;
    revenueTtm: number | null;
    revenueGrowth: number | null;
    grossMargin: number | null;
    operatingMargin: number | null;
    profitMargin: number | null;
    returnOnEquity: number | null;
    debtToEquity: number | null;
    freeCashflow: number | null;
    forwardPE: number | null;
    trailingPE: number | null;
    peg: number | null;
    beta: number | null;
    shortRatio: number | null;
    shortPctFloat: number | null;
    floatShares: number | null;
    enterpriseValue: number | null;
    evToEbitda: number | null;
    trend: { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number }[];
    epsHistory: { quarter: string; actual: number | null; estimate: number | null; surprisePct: number | null }[];
    nextEarnings: string;
    nextEarningsIsEstimate: boolean;
    epsEstimateNext: number | null;
    revenueEstimateNext: number | null;
    holders: { insidersPct: number | null; institutionsPct: number | null; institutionsCount: number | null };
    insiders: { name: string; relation: string; text: string; shares: number | null; value: number | null; date: string }[];
    profile: { sector: string; industry: string; employees: number | null; website: string; summary: string; city: string; country: string };
    pre: { price: number | null; changeRate: number | null } | null;
    post: { price: number | null; changeRate: number | null } | null;
  } | null;
  news: { title: string; link: string; at: string; source: string }[] | null;
  newsKo: string | null;
  krLinks: { label: string; krThemes: { name: string; changeRate: number | null }[]; gap: number | null; nextDay: number | null; beta: number | null; samples: number }[] | null;
  missing: { part: string; why: string }[];
}
export interface UsSectorPerf {
  code: string;
  name: string;
  d1: number | null;
  d5: number | null;
  m1: number | null;
  m3: number | null;
  m6: number | null;
  ytd: number | null;
  y1: number | null;
}

export interface UsKiwoomDetailData {
  summary: {
    symbol: string;
    stex: string;
    name: string;
    sectorLg: string;
    sectorSm: string;
    /** 백만 달러 */
    marketCap: number | null;
    shares: number | null;
    price: number | null;
    changeRate: number | null;
    volume: number | null;
    week52: {
      high: number | null;
      highDate: string;
      highGap: number | null;
      low: number | null;
      lowDate: string;
      lowGap: number | null;
    };
    pre: { open: number | null; high: number | null; low: number | null };
    baseClose: number | null;
    exchangeRate: number | null;
  } | null;
  book: {
    asks: { price: number | null; qty: number }[];
    bids: { price: number | null; qty: number }[];
    totalAsk: number;
    totalBid: number;
    tradeValue: number | null;
    turnover: number | null;
    at: string;
    date: string;
  } | null;
  unsupported?: string;
}

/* ── 마켓 브리핑 ───────────────────────────────────────────── */

/** 타임라인 한 줄. `t` 가 "HH:mm" 이 아니면(공시) 시각 없는 묶음이다 */
export interface BriefingEvent {
  t: string;
  kind: string;
  badge: string;
  code?: string;
  name: string;
  summary: string;
  source?: string;
  watch: boolean;
  link?: string;
}

export interface BriefingTile {
  code: string;
  name: string;
  rate: number | null;
  /** 억원 — 툴팁에만 (칸 크기는 균등 격자로 바뀜) */
  cap: number | null;
  status: string;
  /** 대표 그룹 — 슈퍼신호등이 있으면 그것, 아니면 그룹 정렬순 첫 그룹 */
  group: string;
}

/* ── 조건 백테스트 ─────────────────────────────────────────── */

export type BacktestRuleKey =
  | "maAlign"
  | "aboveMa"
  | "volSurge"
  | "newHigh"
  | "minRate"
  | "nearHigh52"
  | "disparity"
  | "volValue"
  | "gapUp"
  | "minScore";

export interface BacktestRuleDef {
  key: BacktestRuleKey;
  label: string;
  hint: string;
  hasValue: boolean;
  defaultValue: number;
}

export interface BacktestConfig {
  market: string;
  universe: number;
  /** 며칠 들고 있다 파나 (거래일) */
  holdDays: number;
  rules: { key: BacktestRuleKey; value: number }[];
}

export interface BacktestStat {
  count: number;
  avg: number;
  median: number;
  winRate: number;
  best: number;
  worst: number;
}

export interface BacktestResult {
  config: BacktestConfig;
  hit: BacktestStat;
  /** 조건을 안 걸고 같은 기간·같은 종목에서 잰 것 — 이게 없으면 위 숫자는 못 읽는다 */
  base: BacktestStat;
  /** 조건이 만든 차이(%p) — 진짜 봐야 할 숫자 */
  edge: number | null;
  codes: number;
  failed: number;
  from: string;
  to: string;
  samples: { code: string; name: string; date: string; rate: number }[];
}

export interface BacktestJob {
  status: "running" | "done" | "error";
  total: number;
  done: number;
  startedAt: string;
  result: BacktestResult | null;
  error?: string;
}

/** 복기 노트 */
export interface DayContext {
  marketLevel: string;
  marketScore: number;
  marketSummary: string;
  breadth: string | null;
  trend: string | null;
  topThemes: { name: string; changeRate: number }[];
  bottomThemes: { name: string; changeRate: number }[];
  /** 그날 국내 선물 순매수(계약) — 2026-08-27 박제 */
  futures?: { foreign: number; institution: number; individual: number } | null;

  /*
   * **그날 시장 통째로** (2026-11-25) — 벤티지가 블로그·업노트에서 매일 손으로 캡처해
   * 붙이던 [지수 현황] 표가 이 자리다. 모두 옵션이라 옛 기록에는 없다.
   */
  indices?: { name: string; close: number; rate: number; up: number; flat: number; down: number }[];
  futuresQuote?: { name: string; price: number | null; rate: number | null; basis: number | null; openInterest: number | null } | null;
  /** 현물 수급(억원) — 위 `futures`(선물, 계약)와 **다른 값**이다 */
  investor?: { kospi: { foreign: number; institution: number; individual: number }; kosdaq: { foreign: number; institution: number; individual: number }; asOf?: string } | null;
  usRates?: { y10: number | null; y30: number | null } | null;
  overseas?: { nasdaqFut: number | null; nasdaqFutRate: number | null; vkospi: number | null; vix: number | null } | null;
}

/** 예측 종목 (2026-08-27) — 내일 오를까 내릴까. 다음 거래일 종가로 채점된다 */
export interface JournalPick {
  id: string;
  code: string;
  name: string;
  dir: "up" | "down";
  note?: string;
  basePrice?: number;
  market?: { level: string; score: number };
  signal?: { level: string; score: number };
  futForeign?: number;
  result?: { date: string; close: number; rate: number; hit: boolean };
}

/** 예측 성적 */
export interface PickStats {
  graded: number;
  pending: number;
  hitRate: number | null;
  avgEdge: number | null;
  up: { n: number; hitRate: number | null };
  down: { n: number; hitRate: number | null };
  byMarket: { level: string; n: number; hitRate: number; avgEdge: number }[];
  byFutures: { band: "매수" | "중립" | "매도"; n: number; hitRate: number; avgEdge: number }[];
  byStock: { code: string; name: string; n: number; hitRate: number; avgEdge: number }[];
  /** 예측한 순간 그 종목 신호등 색깔별 적중률 (2026-08-29) */
  bySignal: { level: string; n: number; hitRate: number; avgEdge: number }[];
  /** 나아지고 있나 — 최근 10건 vs 그 이전 (표본이 적으면 null) */
  trend: { recent: number | null; earlier: number | null; recentN: number; earlierN: number };
  recent: {
    date: string;
    code: string;
    name: string;
    dir: "up" | "down";
    rate: number;
    hit: boolean;
    note?: string;
    market?: { level: string; score: number };
    signal?: { level: string; score: number };
    gradedAt: string;
  }[];
}

export interface JournalTrade {
  id: string;
  kind: "buy" | "sell";
  code: string;
  name: string;
  price: number;
  qty: number;
  note: string;
  /** 근거 태그 — 자유 서술은 그대로 두고, 셀 수 있는 형태를 같이 받는다 */
  reasons?: string[];
  /** 왜 팔았나 태그 — 매수의 `reasons` 와 섞지 않는다 (서버 `SELL_TAGS`) */
  sellReasons?: string[];
  level?: string;
  score?: number;
  passed?: string[];
  /** 기록 시점의 당일 외인·기관 순매수 (백만원) */
  flow?: { foreign: number; inst: number };
  /** 손절선(원) — 살 때만 적는다. R 배수의 분모 */
  stop?: number;
  /** 목표가(원) */
  target?: number;
  /** 이 매매에 건 위험 — 계좌 대비 % */
  risk?: number;
  /** 적을 때 시세 (자동) — 매입가를 안 적어도 등락률을 재려고 (2026-11-25) */
  autoPrice?: number;
}

export interface JournalEntry {
  date: string;
  updatedAt: string;
  /** 오늘 매매했나 쉬었나 — 안 사는 것도 판단이다 */
  stance?: "trade" | "watch" | null;
  /** 쉰 이유 */
  watchReasons?: string[];
  what: string;
  why: string;
  followedRules: boolean | null;
  brokenRule: string;
  trades: JournalTrade[];
  mistakes: string[];
  mood: string;
  lesson: string;
  tomorrow: string;
  /** 오늘의 예측 */
  picks?: JournalPick[];
  /** 11번 — 주문 메뉴에서 오간 것(자동) */
  orders?: JournalOrder[];
  /** 전일 매매복기 고찰 (2026-11-25) — 채점은 기계가, 생각은 사람이 */
  prevReview?: string;
  /** 오늘 눈여겨본 섹터·종목 — **산 것 말고 본 것** (2026-11-25) */
  watchSector?: string;
  watchStocks?: string;
  /** 시스가 적어 준 복기 — 사람 글을 덮지 않게 따로 둔다 */
  aiReview?: string;
  aiReviewAt?: string;
  context: DayContext | null;
}

/** 11번 한 줄 — 서버 journalOrders.ts 와 같은 모양 */
/** 어제 매매가 오늘 어떻게 됐나 (2026-11-25) */
export interface PrevTradeReview {
  date: string;
  kind: "buy" | "sell";
  code: string;
  name: string;
  price: number;
  /** 등락률을 무엇으로 쟀나 */
  basis: "매입가" | "적을 때 시세" | "그날 종가" | null;
  basePrice: number | null;
  note: string;
  /** 못 읽었으면 null — 0 으로 적지 않는다 */
  now: number | null;
  change: number | null;
  stop?: number;
  target?: number;
  hitStop?: boolean;
  hitTarget?: boolean;
}

/** 구간별 매매·수익 현황 (2026-11-27) — 최근 5·10·20일(달력) */
export interface JournalWindow {
  days: number;
  from: string;
  wrote: number;
  traded: number;
  watched: number;
  buys: number;
  sells: number;
  /** 그 구간에 판 것 */
  realized: { n: number; avg: number | null; winRate: number | null };
  /** 그 구간에 산 것이 지금 — 아직 안 판 것 포함이라 확정이 아니다 */
  bought: { n: number; avg: number | null };
}

/** 내 종목 현황 (2026-11-25) — 복기 노트에 적힌 것의 합. 실제 계좌가 아니다 */
export interface JournalPosition {
  code: string;
  name: string;
  holding: boolean;
  base: number | null;
  basis: "매입가" | "적을 때 시세" | "그날 종가" | "섞임" | null;
  last: number | null;
  change: number | null;
  qty: number | null;
  firstDate: string;
  lastDate: string;
  moveToday: "신규" | "추가매수" | "일부매도" | "전량매도" | null;
}

/**
 * **판 줄 하나의 성적** — 서버가 FIFO 로 맞춰 준다 (2026-11-30).
 * 통계(`JournalStats`)와 **같은 규칙**이라 둘이 갈리지 않는다.
 */
export interface SellFill {
  tradeId: string;
  code: string;
  name: string;
  /** 맞물린 매수의 가중평균 단가 */
  avgBuy: number;
  matchedQty: number;
  /** 실현 손익(원) — 세금·수수료는 안 뺀다 */
  pnl: number;
  rate: number;
  /** 실현 R — 손절선을 적어 둔 로트가 있을 때만 */
  r: number | null;
  heldDays: number | null;
  /** 살 때 적어 둔 목표가·손절선과 견준 결과. 둘 다 안 적었으면 null */
  plan: "목표가" | "손절" | "계획 밖" | null;
  planTarget: number | null;
  planStop: number | null;
}

/**
 * **종목 한 생애** (2026-11-30) — 처음 산 날부터 전량 판 날까지 한 덩어리.
 * 노트는 하루에 하나라, 정작 복기해야 할 이 단위가 화면에 없었다.
 */
export interface RoundLeg {
  date: string;
  kind: "buy" | "sell";
  price: number;
  qty: number;
  note: string;
  reasons: string[];
  sellReasons: string[];
  stop: number | null;
  target: number | null;
  level: string | null;
  marketLevel: string | null;
}

export interface StockRound {
  code: string;
  name: string;
  openDate: string;
  /** 전량 판 날. 아직 들고 있으면 null */
  closeDate: string | null;
  legs: RoundLeg[];
  buyQty: number;
  sellQty: number;
  avgBuy: number;
  realizedPnl: number;
  realizedRate: number | null;
  r: number | null;
  heldDays: number | null;
  open: boolean;
  /** 수량을 안 적은 줄이 섞였다 — 보유인지 정리인지 모른다 */
  vague: boolean;
}

export interface JournalOrder {
  at: string;
  kind: "order" | "modify" | "cancel" | "fill" | "reject";
  side: "buy" | "sell" | null;
  code: string;
  name: string;
  qty: number | null;
  price: number | null;
  amount: number | null;
  ordNo: string | null;
  msg: string;
  mock: boolean;
  src: "log" | "kiwoom";
}
/** 키움 당일매매일지(ka10170) — 11번 결산 */
export interface DiaryRow {
  code: string;
  name: string;
  buyQty: number;
  buyAvg: number;
  buyAmt: number;
  sellQty: number;
  sellAvg: number;
  sellAmt: number;
  fee: number;
  pl: number;
  plRate: number;
}
export interface Diary {
  rows: DiaryRow[];
  total: { buyAmt: number; sellAmt: number; fee: number; pl: number; plRate: number };
}
export interface OrderSummary {
  buyCount: number;
  buyAmount: number;
  sellCount: number;
  sellAmount: number;
  fillCount: number;
  rejectCount: number;
  cancelCount: number;
}

export interface JournalStats {
  /** 예측 성적 — 「내 판단이 실제로 맞는가」 */
  picks: PickStats;
  days: number;
  streak: number;
  ruleRate: number | null;
  mistakes: { key: string; label: string; count: number }[];
  moods: { key: string; label: string; count: number; ruleRate: number | null }[];
  ruleEdge: {
    keptDays: number;
    keptAvgReturn: number | null;
    brokeDays: number;
    brokeAvgReturn: number | null;
  };
  /** 전체 실현 R — 손절선을 적은 매매에서만 */
  rStat: { count: number; avg: number | null; best: number | null; worst: number | null };
  reasonEdge: EdgeRow[];
  /** 판 까닭별 성적 — 「내가 어떻게 파는 사람인가」 (2026-11-30) */
  sellEdge: EdgeRow[];
  /** 계획대로 팔았나 — 살 때 목표가·손절선을 적어 둔 매도만 */
  sellPlan: { target: number; stop: number; off: number };
  signalEdge: EdgeRow[];
  marketEdge: EdgeRow[];
  watch: {
    days: number;
    tradeDays: number;
    reasons: { key: string; label: string; count: number }[];
    byMarket: { key: string; count: number }[];
    tradeByMarket: { key: string; count: number }[];
  };
  /** 판단 vs 실행 — 예측 적중률과 실현 매매 승률 (둘 다 있을 때만) */
  judgeVsAct: { pickHit: number | null; tradeWin: number | null; tradeN: number } | null;
  lessons: { date: string; lesson: string }[];
}

/** 무엇으로 묶든 성적은 같은 모양 */
export interface EdgeRow {
  key: string;
  label: string;
  /** 판 건수 — 적으면 평균이 우연이다 */
  count: number;
  avgReturn: number;
  winRate: number;
  /** 평균 실현 R — 손절선을 적은 매매에서만. 승률 옆에 꼭 같이 본다 */
  avgR: number | null;
  /** R 을 낼 수 있었던 건수 */
  rCount: number;
}

export interface JournalData {
  entries: JournalEntry[];
  stats: JournalStats;
  mistakeTags: { key: string; label: string; hint: string }[];
  moodTags: { key: string; label: string }[];
  reasonTags: { key: string; label: string; hint: string }[];
  sellTags: { key: string; label: string; hint: string }[];
  watchTags: { key: string; label: string; hint: string }[];
}


/** 오늘 공시 (DART) */
export interface DartEvent {
  corpName: string;
  stockCode: string;
  market: string;
  title: string;
  date: string;
  url: string;
  weight: number;
  watched: boolean;
  themes: string[];
  amended: boolean;
}

/**
 * 종목의 **정적** 사실 — DART 기업개황 + 한투 표준산업분류.
 *
 * 설립일·대표자·본사는 한 달에 한 번만 받으면 된다. 「최근 동향」처럼 낡는 값이
 * 여기 섞이면 안 된다 — 그건 아래 `CompanyBrief` 가 날짜를 달고 따로 산다.
 */
export interface CompanyFacts {
  code: string;
  corpName: string | null;
  corpNameEng: string | null;
  ceo: string | null;
  /** YYYYMMDD */
  establishedAt: string | null;
  accountMonth: string | null;
  address: string | null;
  /** 프로토콜이 없이 오기도 한다 — 링크로 쓸 땐 붙여야 한다 */
  homepage: string | null;
  irUrl: string | null;
  marketName: string | null;
  indutyCode: string | null;
  sectorLarge: string | null;
  sectorMid: string | null;
  sectorSmall: string | null;
  /** 표준산업분류 이름 — "반도체 제조업" */
  industry: string | null;
  fetchedAt: string;
}

/** 네이버 종목토론실 글 한 건 (2026-09-09) */
export interface BoardPost {
  id: string;
  title: string;
  /** 본문 — 태그를 턴 글자. 제목만 쓴 글은 빈 문자열 */
  body: string;
  writer: string;
  /** 주주 인증 — 실제로 이 종목을 들고 있는 계정 */
  holder: boolean;
  at: string;
  views: number;
  good: number;
  bad: number;
  /** 답글이면 1 이상 */
  depth: number;
  /** 네이버 클린봇이 거른 글 */
  filtered: boolean;
  images: number;
  link: string;
}

export interface BoardPage {
  posts: BoardPost[];
  /** 다음 쪽을 부를 자리. null 이면 끝 */
  next: string | null;
  error?: string;
}

/** AI 가 엮은 서술. **날짜를 달고 산다** — 같은 날이면 다시 안 엮는다 */
export interface CompanyBrief {
  code: string;
  name: string;
  /** YYYY-MM-DD (KST) */
  day: string;
  at: string;
  text: string;
  model: string | null;
  /** 무엇을 엮었는지 */
  sources: string[];
  inputTokens: number;
  outputTokens: number;
}

/** 관심종목 (미국) */
export interface UsSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  /** 국가 (USA/JPN/HKG/CHN…) — 네이버 검색 결과에만 있다 */
  nation?: string;
}

export interface UsQuoteRow {
  symbol: string;
  name: string;
  price: number | null;
  changeRate: number | null;
  returnRate: number | null;
  addedPrice: number | null;
  memo: string;
  marketState: string | null;
  /** Yahoo 가 알려준 체결 시각(ms) */
  quotedAt: number | null;
  error: string | null;
  /** 원화 환산가 (한국투자증권) */
  /*
   * 미국 주간거래(오버나이트) — **프리마켓이 아니다.**
   * 미 동부 프리마켓은 한국 밤이라 우리가 볼 때는 이미 끝나 있다.
   * 이건 한국 낮에 열리는 세션이고, 국내장이 도는 동안 움직이는 미국 가격은 이것뿐이다.
   */
  /** 애프터장 (미 동부 16:00~20:00) — 괄호에 들어간다 */
  afterPrice: number | null;
  afterChangeRate: number | null;
  dayPrice: number | null;
  dayChangeRate: number | null;
  dayVolume: number | null;
  wonPrice: number | null;
  /** 오늘 거래량 ÷ 전일 거래량 × 100 */
  volumeVsPrev: number | null;
  /** 52주 구간에서 지금 위치 (0=저가, 100=고가) */
  pos52: number | null;
  high52: number | null;
  low52: number | null;
  /** 체결강도 — 100 보다 크면 사는 쪽이 세다 */
  power: number | null;
  /** 전일 종가 — 봉의 기준선 */
  base: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  /** 한투가 알려준 장 상태 */
  state: string | null;
  /** 통화 — 나라가 섞이면 78.89 가 달러인지 엔인지 알 수 없다 */
  currency: string | null;
  country: string | null;
  flag: string | null;
  source: "hantoo" | "yahoo";
}

export interface UsWatchGroup {
  id: string;
  name: string;
  memo: string;
  changeRate: number | null;
  rising: number;
  falling: number;
  stocks: UsQuoteRow[];
}

export interface UsWatchResult {
  groups: UsWatchGroup[];
  /** 거래소 마지막 체결 시각(ms) */
  quotedAt: number | null;
  /** 우리가 받아온 시각(ms) */
  fetchedAt: number;
  /** 어느 출처로 채웠나 — 원화·52주·강도·봉은 한투만 준다 (2026-11-07 진단) */
  source?: { hantoo: number; yahoo: number; total: number; error: string | null };
}


/** 내 관심 키워드 */
export interface KeywordConfig {
  enabled: boolean;
  intervalMin: number;
  keywords: string[];
  useWatchlist: boolean;
  useThemes: boolean;
  weekdayOnly: boolean;
  startHour: number;
  endHour: number;
  maxPerRun: number;
}

export interface KeywordSource {
  word: string;
  from: string;
}

export interface KeywordHit {
  key: string;
  channelName: string;
  at: string;
  text: string;
  link: string;
  words: string[];
}

export interface KeywordRunResult {
  scanned: number;
  matched: number;
  sent: number;
  skipped: number;
  hits: KeywordHit[];
  error?: string;
}


/** 관심종목 공시 알림 */
export interface DisclosureAlertConfig {
  enabled: boolean;
  intervalMin: number;
  watchedOnly: boolean;
  /* 내 테마(태그) 갈래는 2026-09-02 에 없앴다 — 서버 disclosureAlert.ts 주석 참고 */
  marketWeightMin: number;
  weekdayOnly: boolean;
  startHour: number;
  endHour: number;
  maxPerRun: number;
}

export interface DisclosureHit {
  event: DartEvent;
  reason: string;
}

export interface DisclosureRunResult {
  scanned: number;
  matched: number;
  sent: number;
  skipped: number;
  hits: DisclosureHit[];
  error?: string;
}


/* ------------------------------------------------------------------ */
/* 시장 맥박 — 돈이 어디로 가고 있나                                    */
/* ------------------------------------------------------------------ */

export type PhaseKey =
  | "foreignLed"
  | "instLed"
  | "bothIn"
  | "retailOnly"
  | "bothOut"
  | "mixed";

export interface PulseFlow {
  /** 5일 누적 순매수 (억원) */
  foreign5: number;
  inst5: number;
  individual5: number;
  foreign20: number;
  inst20: number;
  individual20: number;
  /** 양수면 연속 순매수 일수, 음수면 연속 순매도 일수 */
  foreignStreak: number;
  instStreak: number;
  /** 실제 계산에 쓴 일수 — 「20일 누적」이 9일치면 화면이 그렇게 적는다 */
  days5: number;
  days20: number;
}

/** 교차 신호 — 주도주 태그 ∩ 슈퍼신호등 */
export interface PulseCrossStock {
  code: string;
  name: string;
  sector: string;
  tags: string[];
  sectorInflow: boolean;
  changeRate: number;
}

export interface MarketPulse {
  /** 며칠치가 쌓였나. 적으면 아래 판정은 전부 잠정이다 */
  days: number;
  phase: { key: PhaseKey; label: string; note: string };
  flow: PulseFlow;
  divergence: {
    warning: boolean;
    indexMove: number | null;
    breadthMove: number | null;
    note: string;
  };
  /** 누적과 최근 방향이 어긋나는가 — 변곡점 */
  turn: { turning: boolean; who: string | null; note: string };
  signal: { level: string; score: number; summary: string } | null;
  basis: number | null;
  /** basis 를 못 받았을 때의 설명 — 「못 봤다」와 「정상」을 가른다 */
  basisNote: string | null;
  /** 교차 신호 — 없으면 null */
  cross: { stocks: PulseCrossStock[]; note: string } | null;
  risks: { key: string; label: string; detail: string; level: "warn" | "danger" }[];
  external: { label: string; value: string; changeRate: number | null; note?: string }[];
  at: string;
}

export interface PulseBrief {
  text: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  at: string;
  error: string | null;
}


/* ------------------------------------------------------------------ */
/* 신호등 추적기 — 신호등이 정말 맞는지 스스로 검증한다                  */
/* ------------------------------------------------------------------ */

export interface TrackResult {
  days: number;
  price: number;
  /** 편입가 대비 (%) */
  rate: number;
  at: string;
}

export interface TrackEntry {
  id: string;
  code: string;
  name: string;
  /** 어느 문턱(70·80·90)으로 들어왔나 */
  tier: number;
  date: string;
  score: number;
  level: string;
  /** 편입 당시 축별 점수 */
  axes: Partial<Record<"trend" | "flow" | "value" | "risk", number | null>>;
  riskCapped: boolean;
  /**
   * **탈락 조건에 걸린 기준 이름들** (2026-09-01) — 비어 있으면 탈락 없음.
   *
   * 탈락은 위험 축과 다르다. 위험은 평균이라 하나가 커도 묻히는데, 탈락은
   * **하나라도 걸리면 그것으로 빨강**이다. 「점수가 높아도 이건 안 된다」를
   * 말하는 자리다.
   */
  vetoedBy?: string[];
  /** 편입 당시 경보 태그 (2026-09-02) */
  alerts?: SignalAlerts;
  basePrice: number;
  /** 그때의 신호등 기준 지문 — 기준이 바뀌면 같은 90점도 다른 뜻이다 */
  configHash: string;
  results: TrackResult[];
  closed: boolean;
}

export interface TrackSummary {
  entries: TrackEntry[];
  tiers: {
    tier: number;
    count: number;
    pending: number;
    byHorizon: {
      days: number;
      n: number;
      winRate: number;
      avg: number;
      median: number;
      best: number;
      worst: number;
    }[];
  }[];
  currentConfig: string;
  mixedConfig: boolean;
  lastRunDate: string | null;
}


/** 사이드바 메뉴 설정 — 서버에 둔다(기기가 달라도 같은 메뉴여야 한다) */
export interface MenuPrefsDto {
  order: string[];
  hidden: string[];
  labels: Record<string, string>;
  groupOf: Record<string, string>;
  extraGroups: string[];
  favorites: string[];
}


/** 추적기 편입 조건 — 무엇을 담았는지 눈에 보여야 나중 숫자를 믿을 수 있다 */
export interface TrackConfig {
  tiers: number[];
  universe: number;
  market: "000" | "001" | "101";
  minTradeValue: number;
  includeRiskCapped: boolean;
}

export interface TrackJob {
  status: "running" | "done" | "error";
  total: number;
  done: number;
  current: string;
  added: number;
  skippedDuplicate: number;
  /** 평가 자체가 실패한 종목 수 — 0건일 때 이유를 가르는 숫자다 */
  failed: number;
  firstError?: string;
  startedAt: string;
  report?: {
    date: string;
    scanned: number;
    added: number;
    skippedDuplicate: number;
    failed: number;
    belowTier: number;
    byTier: Record<string, number>;
    note: string;
  };
  error?: string;
}


/* ── 테마 DB (2026-08-28) ────────────────────────────────────── */

/** 네이버에서 받아 둔 분류 원본 — 화면은 대개 `themeStrength` 쪽을 쓴다 */
export interface NaverThemeStore {
  fetchedAt: string;
  themes: { no: number; name: string; stocks: { code: string; name: string; desc: string }[] }[];
  us: {
    code: string;
    name: string;
    stocks: {
      symbol: string;
      name: string;
      exchange: string;
      changeRate: number | null;
      marketCap: number | null;
    }[];
  }[];
  usFetchedAt: string;
}

export interface ThemeDbSummary {
  fetchedAt: string;
  themes: number;
  stocks: number;
  /** 편입 사유가 붙은 종목 수 — 국내는 전부 붙는다 */
  withDesc: number;
  usFetchedAt: string;
  usThemes: number;
  usStocks: number;
  etfFetchedAt: string;
  etfs: number;
}

/**
 * 테마 강도 — **분류는 네이버, 숫자는 우리 것.**
 * 등락률은 구성종목의 단순평균이다(시총 가중이면 큰 종목 하나가 테마를 대변해 버린다).
 */
export interface ThemeStrength {
  /**
   * 네이버 분류에서 **사라진 테마** (2026-08-31).
   *
   * 숨겨 둔 사이에 네이버가 그 테마를 뺀 경우다. 숫자는 없지만 되살리기 화면에는
   * 띄운다 — 안 띄우면 숨김만 남고 되돌릴 길이 없다.
   */
  gone?: boolean;
  key: string;
  name: string;
  changeRate: number;
  up: number;
  down: number;
  /** 오른 종목 비율(%) — 몇몇이 끄는지 다 같이 가는지 */
  breadth: number;
  /** 며칠째 **연속으로** 오르고 있나. 기록이 없으면 0 */
  streak: number;
  /** 최근 5일 중 오른 날 — `of` 는 실제로 가진 날 수다(기록이 모자라면 그만큼만) */
  hit5: { n: number; of: number };
  hit10: { n: number; of: number };
  /** 테마 거래대금 합계(억원, 어림값). ETF 는 순자산 */
  tradeValue: number;
  /** 테마 전체 시가총액 합계(억원, 어림값) — MAP 타일 크기이자 표 정렬 기준 */
  marketCap: number;
  /**
   * **기간 값이 어림인가** (2026-10-22 — 서버 `themeStrength.ts` 참고).
   *
   * 없거나 false = 일봉으로 낸 값. true = 우리가 적어 둔 일별 등락률을 곱한 값이라
   * 기록이 빠진 날만큼 어긋난다. 실측으로 KODEX 200선물인버스2X 가 기록 누적 +52.8%,
   * 실제 20일 +32.47% 였다 — 어느 기간에도 없는 숫자가 화면에 나갔다.
   */
  approx?: boolean;
  /** 5거래일 누적(%). 기록이 모자라면 null */
  w1: number | null;
  /** 20거래일 누적(%). 기록이 모자라면 null */
  m1: number | null;
  /** 60거래일 누적(%) — 「이 테마가 원래 오던 자리인가」 */
  m60: number | null;
  /** 3개월 수익률(%) — ETF 만. 네이버가 주는 값이라 월간(m1)과 칸이 다르다 */
  m3: number | null;
  /** ETF 만 — 분류(국내 업종/테마 · 해외 주식 · 원자재…) */
  group?: string;
  stocks: {
    code: string;
    name: string;
    desc: string;
    changeRate: number | null;
    /** 현재가·전일대비 — 미국 테마는 둘 다 null, ETF 는 현재가만 있다 */
    price?: number | null;
    change?: number | null;
    tradeValue?: number | null;
    /** 서버는 처음부터 보내고 있었는데 이 타입에만 없었다 */
    marketCap?: number | null;
  }[];
}

/** 시장 렌즈 — 서버 `marketLens.ts` 와 같은 모양 */
export interface RotationTheme {
  key: string;
  name: string;
  changeRate: number;
  w1: number | null;
  m1: number | null;
  m60: number | null;
  streak: number;
  hit10: { n: number; of: number };
  breadth: number;
  tradeValue: number;
}

export interface MarketLens {
  thermo: {
    stocks: number;
    builtAt: string;
    series: { rise: number[]; above20: number[]; high60: number[]; low60: number[] };
    riseNow: number | null;
  };
  rotation: {
    lead: RotationTheme[];
    fresh: RotationTheme[];
    rest: RotationTheme[];
    universe: number;
    ready: boolean;
    at: string;
  };
  us: {
    top: { key: string; name: string; changeRate: number; streak: number }[];
    bottom: { key: string; name: string; changeRate: number; streak: number }[];
  };
}

/** 국내 테마 ↔ 미국 업종 다리 (2026-09-15, server/src/themeBridge.ts) */
export interface ThemeBridge {
  no: number;
  name: string;
  /** 어젯밤 기준 — 미국 쪽을 받은 시각 */
  usAt: string;
  industries: { code: string; name: string; via: "회사" | "낱말" | "둘 다"; changeRate: number | null }[];
  companies: {
    symbol: string;
    name: string;
    industry: string;
    industryCode: string;
    changeRate: number | null;
    by: { code: string; name: string }[];
  }[];
}
export type UsRankKind = "value" | "volume" | "cap" | "up" | "down" | "popular";

/* ── 시장 전체 공매도·대차잔고 (2026-11-27) — 우리 원장을 더한 것이라 조회 0회 ── */
export interface ShortLoanDay {
  /** YYYY-MM-DD */
  date: string;
  /** 공매도 **거래량**(주) — 그날 판 수량이지 잔고가 아니다 */
  shortQty: number;
  /** 공매도 거래대금(**원**) */
  shortAmt: number;
  shortCodes: number;
  /** 대차 **잔고** 수량(주) */
  loanQty: number;
  /** 대차잔고 금액(**원**) */
  loanAmt: number;
  loanCodes: number;
  /**
   * **가격을 고정한** 금액(원) — 모든 날을 각 종목의 지금 종가로 쳤다.
   * 「늘고 있나」는 이 칸으로 본다. `loanAmt` 로 추이를 내면 주가 변동이 포지션 변동으로
   * 둔갑한다(실측 2026-11-27: 10일 추이가 −0.8% ↔ +3.8% 로 **부호가 뒤집혔다**).
   */
  loanAmtFx: number;
  /** 공매도 거래대금도 같은 방식 — 가격 고정(원) */
  shortAmtFx: number;
  shortAmtKospi: number;
  shortAmtKosdaq: number;
  loanAmtKospi: number;
  loanAmtKosdaq: number;
}
export interface ShortLoanMover {
  code: string;
  name: string;
  rmnd: number;
  prev: number;
  /** 늘어난 **금액**(원) */
  diffAmt: number;
  diffPct: number;
  /** 지금 잔고 금액(원) */
  amt: number;
}
/** 한 구간(당일·5·10·20일)의 대차잔고 증감 상위 */
export interface ShortLoanSpan {
  /** 며칠 전과 견줬나 (1 = 당일, 곧 전 거래일 대비) */
  days: number;
  /** 견준 상대 날짜 */
  from: string;
  up: ShortLoanMover[];
  down: ShortLoanMover[];
}
export interface ShortLoanMarket {
  builtAt: string;
  upTo: string;
  days: ShortLoanDay[];
  spans: ShortLoanSpan[];
  codes: number;
  noPrice: number;
  dropped: string[];
}

/* ── 네이버 증권(개편판) 자료 모양 (2026-09-16) ── */
export interface DepositDay {
  date: string;
  deposit: number | null;
  depositDiff: number | null;
  credit: number | null;
  creditDiff: number | null;
  fundStock: number | null;
  fundBond: number | null;
  fundMixed: number | null;
}
export type CalCategory = "economicIndicators" | "expiration" | "dividends" | "ipo";
export interface CalEvent {
  date: string;
  category: CalCategory;
  nation: string | null;
  title: string;
  time: string | null;
  impact: string | null;
  info: { label: string; value: string; badge: string | null }[];
  code: string | null;
}
export interface GoalChange {
  code: string;
  name: string;
  broker: string;
  title: string;
  goal: number | null;
  prevGoal: number | null;
  diffRate: number | null;
  date: string;
}
export interface ResearchItem {
  nid: string;
  type: string;
  title: string;
  broker: string;
  date: string;
  reads: number | null;
  code: string | null;
  name: string | null;
  industry: string | null;
  body: string;
}
export interface ResearchBoard {
  goalUp: GoalChange[];
  goalDown: GoalChange[];
  industries: { name: string; count: number; latest: string }[];
  hot: ResearchItem[];
  latest: Record<string, ResearchItem[]>;
  at: number;
  stale: boolean;
}
export interface NaverBriefing {
  id: number;
  title: string;
  summary: string;
  when: string;
}
export interface DiscussionRank {
  code: string;
  name: string | null;
  rank: number;
  prevRank: number | null;
  score: number | null;
  price: number | null;
  rate: number | null;
  posts: string[];
}
export interface NpayRankRow {
  code: string;
  name: string;
  rank: number;
  prevRank: number | null;
  price: number | null;
  rate: number | null;
  value: number | null;
}
export interface UsRankRow {
  symbol: string;
  reuters: string;
  name: string;
  nameEng: string;
  exchange: "NASDAQ" | "NYSE" | "AMEX";
  kind: string;
  price: number | null;
  change: number | null;
  rate: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  /** 거래대금(달러) */
  value: number | null;
  /** 시가총액(달러) */
  cap: number | null;
  industry: string | null;
  over: { session: "pre" | "after"; price: number | null; rate: number | null } | null;
  tradedAt: string | null;
}
/* ── 돈의 흐름 「지금」 (2026-09-17) — server/src/moneyNow.ts 의 모양 그대로 ── */
export type MoneySlotKey = "night" | "pre" | "open" | "morning" | "lunch" | "afternoon" | "closing" | "auction" | "gap" | "after";
export interface MoneyVerdictPart {
  /* `index`(지수 등락률) 는 2026-10-15 에 더했다 — 그전까지 판정이 지수를 안 봤다 */
  key: "index" | "flow" | "program" | "sentiment" | "turnover" | "thermo";
  /**
   * **판정에 안 쓴 까닭** (2026-10-15 밤 — 벤티지: "여기 물음표는 왜 나오는 거야?").
   *
   * `sign: null` 한 가지에 **전혀 다른 두 가지**가 섞여 있었다:
   *   · 값은 멀쩡한데 **일부러 안 쓴 것** — 장 밖의 프로그램·거래대금
   *   · 값을 **못 받은 것** — 조회 실패
   *
   * 화면은 둘 다 `?` 로 그렸다. 그래서 멀쩡한 숫자 옆에 물음표가 붙어 **고장처럼**
   * 보인다. 앞의 것은 「참고」고 뒤의 것만 「모름」이다.
   */
  note?: "참고" | "모름";
  label: string;
  sign: 1 | -1 | 0 | null;
  text: string;
}
export interface MoneyWhereTheme {
  key: string;
  name: string;
  changeRate: number;
  m1: number | null;
  tradeValue: number;
  stocks: { code: string; name: string; changeRate: number | null }[];
}
export interface MoneyBuyerRow {
  code: string;
  name: string;
  price: number;
  rate: number | null;
  value30: number | null;
  boost: number | null;
  boostKind: "30분" | "오늘";
  strength: number | null;
  todayValue: number | null;
  tags: string[];
  theme: string | null;
  high60: number | null;
}
export interface MoneyBuyerBuckets {
  quiet: MoneyBuyerRow[];
  breakout: MoneyBuyerRow[];
  hot: MoneyBuyerRow[];
}
export interface MoneyVerdictPoint {
  hhmm: string;
  kind: "in" | "out" | "rotate" | "unknown";
  score: number;
}
export interface MoneyVerdictRecord {
  days: number;
  hit1000: number;
  hit1330: number;
  n1000: number;
  n1330: number;
  today: { t1000: "in" | "out" | "rotate" | "unknown" | null; t1330: "in" | "out" | "rotate" | "unknown" | null };
  note: string;
}
export interface MoneyAccountRow {
  code: string;
  name: string;
  account: string;
  isEtf: boolean;
  qty: number;
  price: number;
  rate: number | null;
  pnlRate: number | null;
  valueMan: number | null;
  rotation: "주도" | "부상" | "휴식" | null;
  theme: string | null;
  est: { time: string; fgn: number; orgn: number } | null;
  boost: number | null;
  strength: number | null;
  tags: string[];
  verdict: "in" | "out" | "quiet";
  why: string;
}
export interface MoneyNow {
  at: number;
  stale: boolean;
  slot: { key: MoneySlotKey; label: string; advice: string };
  verdict: { kind: "in" | "out" | "rotate" | "unknown"; line: string; parts: MoneyVerdictPart[] };
  trend: MoneyVerdictPoint[];
  record: MoneyVerdictRecord;
  buckets: MoneyBuyerBuckets;
  where: {
    fresh: MoneyWhereTheme[];
    lead: MoneyWhereTheme[];
    rest: MoneyWhereTheme[];
    krEtf: { label: string; name: string; code: string; d1: number | null; volRatio: number | null }[];
    usEtf: { symbol: string; name: string; d1: number | null; volRatio: number | null }[];
    ready: boolean;
  };
  buyers: MoneyBuyerRow[];
  account: { rows: MoneyAccountRow[]; kiwoomOk: boolean; manualOk: boolean; note: string };
  plan: { slot: MoneySlotKey; title: string; items: { code?: string; name: string; text: string }[]; note: string; cross?: { code?: string; name: string; text: string }[] };
  errors: string[];
}

/* ── 종목분석(해외) 묶음 (2026-09-17) — server/src/usMarket.ts 의 모양 그대로 ── */
export interface UsSectorStock {
  symbol: string;
  name: string;
  exchange: string;
  price: number | null;
  rate: number | null;
  volume: number | null;
}
export interface UsSector {
  code: string;
  name: string;
  /** 거래대금 가중 등락률(%) */
  rate: number | null;
  count: number;
  up: number;
  down: number;
  /** 거래대금 합($) — 칸 크기 */
  turnover: number;
  stocks: UsSectorStock[];
}
export interface UsSectorMap {
  at: number;
  stale: boolean;
  exchanges: string[];
  sectors: UsSector[];
  error?: string;
}
export interface UsEtfRow {
  symbol: string;
  name: string;
  group: "지수" | "섹터" | "채권·금·달러";
  price: number | null;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /** 최근 5일 평균 거래대금 ÷ 그 앞 20일 — 1.5 면 돈이 몰리는 중 */
  volRatio: number | null;
  dollar5: number | null;
}
export interface UsTrending {
  symbol: string;
  name: string | null;
  price: number | null;
  rate: number | null;
}
export interface UsDiscussionRow {
  rank: number;
  prevRank: number | null;
  symbol: string;
  reuters: string;
  name: string | null;
  price: number | null;
  rate: number | null;
  posts: string[];
}
export interface UsPopularRow {
  rank: number;
  prevRank: number | null;
  hits: number | null;
  symbol: string;
  reuters: string;
  name: string;
  exchange: string;
  kind: string;
  price: number | null;
  change: number | null;
  rate: number | null;
  volume: number | null;
  value: number | null;
  cap: number | null;
  industry: string | null;
}
export interface UsBuzz {
  at: number;
  popular: { rows: UsPopularRow[]; stale: boolean } | null;
  trending: UsTrending[] | null;
  discussion: { rankTime: string; items: UsDiscussionRow[]; stale: boolean } | null;
}
export interface UsEvent {
  symbol: string;
  /** 다음 실적 발표일(들) — 야후는 범위로 줄 때가 있다 */
  earnings: string[];
  epsEstimate: number | null;
  revenueEstimate: number | null;
  exDividend: string | null;
  dividendDate: string | null;
  error?: string;
}

export interface UsKwRankRow {
  rank: number;
  symbol: string;
  name: string;
  exchange: string;
  price: number | null;
  rate: number | null;
  regClose: number | null;
  regDiff: number | null;
  gap: number | null;
  strength: number | null;
  time: string | null;
  rankMove: { sig: string; by: number | null } | null;
}
export interface UsKwRankResult {
  kind: "gap" | "kw";
  at: string;
  rows: UsKwRankRow[];
}
export interface UsRankResult {
  kind: UsRankKind;
  at: number;
  marketStatus: string;
  rows: UsRankRow[];
}
export interface UsIndustryTop {
  code: string;
  name: string;
  changeRate: number | null;
  total: number;
  stocks: { symbol: string; name: string; changeRate: number | null; marketCap: number | null }[];
}
export interface BridgePairRow {
  no: number;
  name: string;
  us: { code: string; name: string; via: "회사" | "낱말" | "둘 다"; changeRate: number | null };
  usCount: number;
  companies: number;
}
export interface OvernightBridgeRow {
  code: string;
  name: string;
  changeRate: number;
  themes: { no: number; name: string; via: "회사" | "낱말" | "둘 다"; changeRate: number | null }[];
}

export interface ThemeLink {
  key: string;
  label: string;
  kr: ThemeStrength | null;
  us: ThemeStrength | null;
  etf: ThemeStrength | null;
  lead: "kr" | "us" | null;
  note: string;
}

/**
 * 미국 ETF 구성종목 (야후 topHoldings).
 * **상위 10종목 안팎이다** — 전량이 아니므로 화면이 그렇게 적어야 한다.
 */
export interface UsEtfHoldings {
  symbol: string;
  holdings: { symbol: string; name: string; weight: number | null }[];
  sectors: { name: string; weight: number }[];
  error: string | null;
}

/**
 * **섹터 ETF 한 장** (2026-11-30) — 설명·구성종목·섹터비중·뉴스.
 * `summary` 는 운용사 원문(영문)이다. 우리 한국어 한 줄은 `web/src/usEtfMeta.ts` 에 있다.
 */
export interface UsEtfNews {
  title: string;
  publisher: string;
  link: string;
  at: string | null;
  tickers: string[];
}
export interface UsEtfBrief {
  symbol: string;
  longName: string;
  category: string;
  family: string;
  /** 연보수(%) — 서버가 이미 100 을 곱해 둔다 */
  fee: number | null;
  summary: string;
  holdings: UsEtfHoldings["holdings"];
  sectors: UsEtfHoldings["sectors"];
  news: UsEtfNews[];
  error: string | null;
}

/**
 * **화제 솎기** (2026-12-02) — 미니PC 클로드가 고른 것.
 * 제목·링크는 **서버가 번호로 되찾아** 붙인 값이라 원문과 어긋날 일이 없다.
 */
export interface TriagePick {
  번호: number;
  중요도: number;
  이유: string;
  종목?: string[];
  /** 채널에서만 돌고 뉴스로 확인되지 않은 건 */
  확인필요?: boolean;
  제목?: string;
  출처?: string;
  링크?: string;
  시각?: string;
  종류?: string;
}
export interface TriageResult {
  기준: string;
  /** 몇 분 전 판정인가 — 낡음을 숨기지 않는다 */
  낡음분: number;
  /** "서버" 면 AI 가 아니라 서버 점수로 고른 것 (2026-12-03 미니PC AI 뺌) */
  방식?: "AI" | "서버";
  고른것: TriagePick[];
}

/** ETF 펼치기 (2026-12-02) — 관심종목 ETF 그룹을 키움식 「띠 + 편입종목」으로 */
export interface EtfExpandItem {
  code: string;
  name: string;
  /** ETF 안에서의 비중(%) */
  weight: number | null;
  price: number | null;
  rate: number | null;
  /** 거래대금(억) — 현재가 × 거래량 어림 */
  tv: number | null;
  /** 미국 종목 (2026-12-07) — `code` 가 티커, 가격은 달러, 시세는 야후 */
  us?: boolean;
}
export interface EtfExpandBlock {
  code: string;
  name: string;
  baseIndex: string | null;
  issuer: string | null;
  fee: number | null;
  deviation: number | null;
  price: number | null;
  rate: number | null;
  tv: number | null;
  /** 구성종목을 못 받았거나 ETF 가 아닐 때 — 숨기지 않는다 */
  error: string | null;
  items: EtfExpandItem[];
}
export interface EtfExpand {
  group: string;
  at: string;
  etfs: EtfExpandBlock[];
  empty?: string;
  note: string;
}

/** 야후 심볼 봉 데이터 — 전광판의 지수·원자재를 눌렀을 때 */
export interface YahooChart {
  symbol: string;
  range: string;
  interval: string;
  candles: { t: string; open: number; high: number; low: number; close: number; volume: number }[];
  prevClose: number | null;
  /**
   * 차트와 **같이 오는** 요약값 (2026-08-27).
   * 지수·원자재·금리는 개별종목 상세(us-detail)를 못 받는다 — 그런데 이 값들이
   * 차트 응답에 이미 들어 있어서, 조회를 늘리지 않고 시트를 채울 수 있다.
   */
  meta: {
    price: number | null;
    dayHigh: number | null;
    dayLow: number | null;
    high52: number | null;
    low52: number | null;
    volume: number | null;
    currency: string;
    exchange: string;
    name: string;
  } | null;
  error: string | null;
}


/** 내 매매 판단 추적 — 매도는 부호가 뒤집힌다(팔고 내렸으면 잘 판 것) */
export interface TradeTrackResult {
  trades: {
    id: string;
    date: string;
    kind: "buy" | "sell";
    code: string;
    name: string;
    price: number;
    qty: number;
    note: string;
    outcomes: { days: number; price: number; move: number; edge: number }[];
    error?: string;
  }[];
  buy: TradeHorizonStat[];
  sell: TradeHorizonStat[];
  soldTooEarly: { date: string; name: string; days: number; move: number; note: string }[];
  fetched: number;
  failed: number;
}

export interface TradeHorizonStat {
  days: number;
  n: number;
  hitRate: number;
  avgEdge: number;
  best: number;
  worst: number;
}


/**
 * 해외종목 상세 (한투).
 * ⚠️ **종목명은 안 온다** — 부르는 쪽이 이미 아는 이름을 쓴다. 재무제표·수급도 없다.
 */
export interface UsDetail {
  symbol: string;
  excd: string | null;
  sector: string;
  price: number | null;
  base: number | null;
  change: number | null;
  changeRate: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  prevVolume: number | null;
  high52: number | null;
  low52: number | null;
  marketCap: number | null;
  per: number | null;
  pbr: number | null;
  eps: number | null;
  bps: number | null;
  shares: number | null;
  currency: string;
  wonPrice: number | null;
  fxRate: number | null;
  tradable: string;
  error: string | null;
}


/** 주도주 탐색기 */
export interface LeaderConfig {
  minTradeValue: number;
  universe: number;
  surgeRate: number;
  volumeSpike: number;
  topSectors: number;
  minMembers: number;
}

/** 태그 하나 = 근거 한 줄 (2026-09-08) */
export interface LeaderTagDetail {
  tag: string;
  value: number;
  text: string;
  hint: string;
}
/** 표식 — 조회 0회 원장에서. signal null = 안 잼 */
export interface LeaderMark {
  super: boolean;
  cross: boolean;
  rainbow: boolean;
  signal: { level: "green"; score: number } | null;
  hot: string[];
  late: string[];
}
export interface LeaderStock {
  code: string;
  name: string;
  sector: string;
  price: number;
  changeRate: number;
  /** 억원 */
  tradeValue: number;
  marketCap: number | null;
  volumeRatio: number | null;
  tags: string[];
  tagDetail?: LeaderTagDetail[];
  mark?: LeaderMark;
  isNew?: boolean;
  score: number;
}
/** 조용한 후보 — 판은 도는데 아직 안 움직인 놈 (2026-09-08) */
export interface LeaderQuiet {
  code: string;
  name: string;
  sector: string;
  sectorBreadth: number;
  sectorStreak: number | null;
  price: number;
  changeRate: number;
  tradeValue: number;
  ma5Gap: number | null;
  mark: LeaderMark;
}
export interface LeaderTagCard {
  tag: string;
  n: number;
  green: number;
  sectors: { name: string; n: number }[];
  top: { code: string; name: string; changeRate: number }[];
}
/** 판의 흐름 — 날짜 × 섹터 (2026-09-08) */
export interface LeaderFlow {
  dates: string[];
  sectors: { name: string; days: number; streak: number; today: boolean }[];
  cells: Record<string, Record<string, { picks: number; breadth: number | null; rate: number | null }>>;
  overlap: Record<string, number | null>;
}

export interface LeaderScan {
  at: string;
  date: string;
  config: LeaderConfig;
  sectors: {
    name: string;
    /** 어제 폭 — 화살표용 (2026-09-08) */
    prevBreadth?: number | null;
    /** 거래대금 가중 등락률 */
    weightedRate: number;
    simpleRate: number;
    tradeValue: number;
    members: number;
    rising: number;
    /** 오른 종목 비율(%) — 낮으면 섹터가 아니라 종목 이슈 */
    breadth: number;
    leaders: LeaderStock[];
    streak: number | null;
    carryOver: number | null;
    news: { title: string; press: string; link: string }[];
  }[];
  stocks: LeaderStock[];
  scanned: number;
  belowThreshold: number;
  quiet?: LeaderQuiet[];
  newCount?: number;
  tagCards?: LeaderTagCard[];
  note: string;
  noTrade?: boolean;
  intraday?: boolean;
}


/** 주도주 탐색기 성적 */
export interface LeaderGroupStat {
  key: string;
  n: number;
  byHorizon: {
    days: number;
    n: number;
    winRate: number;
    avg: number;
    median: number;
    best: number;
    worst: number;
  }[];
}

export interface LeaderTrackResult {
  picks: {
    date: string;
    code: string;
    name: string;
    sector: string;
    price: number;
    changeRate: number;
    tradeValue: number;
    tags: string[];
    outcomes: { days: number; price: number; rate: number }[];
  }[];
  /** 태그별 — 내가 어떤 신호를 잘 고르는지 */
  byTag: LeaderGroupStat[];
  bySector: LeaderGroupStat[];
  overall: LeaderGroupStat;
  days: number;
  codes: number;
  failed: number;
  note: string;
}


/** 일정 매매 — 일정을 보고 미리 들어가서 일정 즈음에 나온다 */
export interface EventPlay {
  id: string;
  date: string;
  title: string;
  note: string;
  themeIds: string[];
  calendarId?: string;
  createdAt: string;
}

export interface EventPlayResult extends EventPlay {
  themes: {
    themeId: string;
    themeName: string;
    members: number;
    /** D-1 종가를 100 으로 놓은 상대 곡선 */
    points: { offset: number; index: number; rate: number }[];
    runUp: number | null;
    after: number | null;
    /** 일정일이 고점이었나 — 「소문에 사서 뉴스에 판다」가 맞았는지 */
    peakedAtEvent: boolean | null;
  }[];
  upcoming: boolean;
}


/* ── 종가배팅 ── */

export interface BetGaugeDay {
  date: string;
  futuresBody: number | null;
  oilMove: number | null;
  fxMove: number | null;
  /** 실제 값 — 변동률만으로는 수준을 모른다 */
  futuresPrice: number | null;
  oilPrice: number | null;
  fxPrice: number | null;
  /** 미 국채금리 — 하루 변화·5일 변화는 bp, 수준은 % */
  y10Move: number | null;
  y30Move: number | null;
  y10Trend: number | null;
  y30Trend: number | null;
  y10: number | null;
  y30: number | null;
}

export interface BetVerdict {
  key: "futures" | "oil" | "fx" | "y10" | "y30";
  label: string;
  level: "ok" | "warn" | "bad";
  value: string;
  /** 지금 값 */
  price: string;
  why: string;
}

export interface BetStat {
  key: string;
  n: number;
  openWin: number;
  openAvg: number;
  closeWin: number;
  closeAvg: number;
  /** 코스피 대비(%p) — 이게 없으면 시장이 오른 건지 종목을 고른 건지 모른다 */
  openExcess: number;
  closeExcess: number;
  excessWin: number;
}

export interface BetBacktest {
  venue: "krx" | "nxt";
  stocks: { code: string; name: string; days: number }[];
  matched: BetStat;
  unmatched: BetStat;
  perCondition: BetStat[];
  benchDays: number;
  note: string;
}

export interface BetLogStat {
  key: string;
  n: number;
  openWin: number;
  openAvg: number;
  openExcess: number;
  excessWin: number;
}

export interface BetLogSummary {
  days: number;
  scored: number;
  watch: { code: string; name: string }[];
  periods: { label: string; matched: BetLogStat; unmatched: BetLogStat }[];
  recent: {
    date: string;
    atClose: BetGaugeDay | null;
    settled: BetGaugeDay | null;
    scored: boolean;
    stocks: {
      code: string;
      name: string;
      close: number;
      nxtClose: number | null;
      openRate: number | null;
      openExcess: number | null;
      nxtOpenRate: number | null;
      nxtOpenExcess: number | null;
    }[];
  }[];
  note: string;
}


/** 호가창 */
export interface OrderBook {
  code: string;
  at: string;
  asks: { step: number; price: number; qty: number }[];
  bids: { step: number; price: number; qty: number }[];
  totalAsk: number;
  totalBid: number;
  overtimeAsk: number;
  overtimeBid: number;
  /** 매수잔량 ÷ 매도잔량. **체결강도가 아니다** — 대기 물량이다 */
  ratio: number | null;
  price: number;
  changeRate: number;
  open: number;
  krxHigh: number;
  krxLow: number;
  nxtHigh: number | null;
  nxtLow: number | null;
  high250: number;
  low250: number;
  upperLimit: number;
  lowerLimit: number;
  volume: number;
  /** 거래량 ÷ 상장주식수 (%) */
  turnover: number | null;
  /** 체결강도(%). 100 초과면 매수 체결이 우세. **잔량비와 다르다 — 실제 체결이다** */
  strength: number | null;
  /** 기준가(전일 종가) — 호가마다 등락률을 붙이는 기준 */
  basePrice: number;
  /** 누적거래대금(원). `ka10003` 이 준다 */
  tradeValue: number;
  /** 최근 체결 — 수량 부호가 방향이다(음수면 매도 체결) */
  ticks: { t: string; price: number; qty: number }[];
  error: string | null;
}


/** 거래원 */
export interface BrokerFlow {
  /** 장 전이라 오늘치가 비면 원장에서 꺼낸 지난 장 값 (2026-10-13) */
  prev?: { date: string; prog: number | null; fgnNet: number | null } | null;
  code: string;
  at: string;
  sell: { rank: number; code: string; name: string; qty: number; delta: number; foreign: boolean }[];
  buy: { rank: number; code: string; name: string; qty: number; delta: number; foreign: boolean }[];
  /** 키움이 주는 전체 외국계 추정 합계 — 상위 5 와 무관 */
  foreignSell: number;
  foreignBuy: number;
  foreignNet: number;
  /** @deprecated 상위 5 이름으로 센 옛 값 */
  foreignNetTop5: number;
  /** 우리가 쌓은 시간대별 — 화면을 안 본 시간은 빈다 */
  /** 프로그램 순매수(백만원). 못 받으면 null */
  program: number | null;
  /** fx·prog 는 REST 라 **부를 때만** 찍힌다 — 옛 점엔 없을 수 있다 */
  series: { t: string; net: Record<string, number>; fx?: { sell: number; buy: number }; prog?: number }[];
  names: Record<string, string>;
  /**
   * 이 종목을 **서버가 장중에 자동으로 따라가나** (2026-10-15).
   * 관심종목·오늘 초록(최대 80)이면 참 — 화면을 안 열어도 외국계가 쌓인다.
   * 옛 서버면 없다(undefined).
   */
  auto?: boolean;
  error: string | null;
}

/**
 * 보드 화면 구성 한 벌 — 서버가 주고받는 모양.
 * 화면 쪽 `Preset` 과 같은 모양이지만, 서버 계약이라 여기에도 적어 둔다.
 */
export interface BoardPresetDto {
  id: string;
  name: string;
  pick: string[];
  sizes: Record<string, { w: number; h: number }>;
  pins: string[];
  locks: Record<string, { code: string; name: string }>;
  /** 잠갔나 — 이름·순서·삭제·덮어쓰기가 막힌다 */
  locked?: boolean;
}

/* ────────────────────────────────────────────────────────────────────
 * 항해일지 (2026-08-31 · 2026-09-04 개명)
 *
 * 시스가 굴리는 **모의 계좌**. 이 HTS 는 조회 전용이라 실제 주문은 없고,
 * 「그때 그 값에 샀다면」을 장부로 남긴다. 서버의 cisAccount.ts 참고.
 * ──────────────────────────────────────────────────────────────────── */

export interface CisProfile {
  id: string;
  name: string;
  hint: string;
  seed: number;
  etfOnly: boolean;
  allowMisu: boolean;
  allowCredit: boolean;
  /** 위험자산 한도(%) — 퇴직연금만 70 */
  riskCap: number;
  allowLeveraged: boolean;
  cadence: string;
}

export interface CisPosition {
  code: string;
  name: string;
  qty: number;
  avg: number;
  funding: string;
  openedAt: string;
  dueDate?: string;
  why: string;
  used: string[];
  stop: number | null;
  target: number | null;
  safe?: boolean;
  /**
   * 흔들림 — 들고 있는 동안 어디까지 밀렸고 어디까지 갔나 (MAE/MFE).
   * 1분 감시가 갱신한다. 종가만 봐서는 절대 안 보이는 값이다.
   */
  worstPct?: number;
  worstAt?: string;
  bestPct?: number;
  bestAt?: string;
  /** 지금 값 — 못 읽었으면 null (0 이 아니다) */
  price: number | null;
  value: number;
  pnl: number | null;
  pnlPct: number | null;
}

export interface CisGoal {
  stage: number;
  next: number | null;
  pct: number;
  multiple: number | null;
  finalPct: number;
  label: string;
}

/**
 * 데스크 한 줄 — 계좌 넷을 견주는 재료 (2026-09-04).
 *
 * 시드가 계좌마다 달라 **금액으로는 못 견준다.** 그래서 `totalPct`(시드 대비)를
 * 같이 보낸다 — 카드가 나란히 설 때 비교되는 것은 이 값이다.
 */

/* ── 시뮬레이터 (2026-09-04) ──────────────────────────────────────
   조건을 걸어 종목 하나를 굴려 본다. 백테스트와 실전이 **같은 엔진**을 쓴다 —
   두 길로 만들면 「과거에 이랬으면 이랬다」가 거짓이 된다. */
export type SimCondSrc = "stock" | "series";
export type SimCondMetric = "chg1" | "chgN" | "close" | "vsMa";
/**
 * 뒤의 둘은 **부호를 뺀 크기**를 잰다 (2026-09-05) — 「보합(0 근처)」은 위아래 두 줄이라
 * 부등호 하나로 못 적는다. `absLte` = ±문턱 이내, `absGt` = ±문턱 밖.
 */
export type SimCondOp = "lt" | "lte" | "gt" | "gte" | "absLte" | "absGt";

export interface SimCond {
  src: SimCondSrc;
  /** src:"series" 일 때 — 아래 SimSeriesDef 의 key */
  key?: string;
  metric: SimCondMetric;
  op: SimCondOp;
  value: number;
  /** chgN·vsMa 가 쓰는 날 수 */
  n?: number;
}

export interface SimRule {
  id: string;
  name: string;
  code: string;
  stockName: string;
  seed: number;
  buyAmount: number;
  buy: SimCond[];
  sell: SimCond[];
  /** 이미 들고 있어도 또 살까 */
  addOn: boolean;
  /** 진행/정지 — 실전에만 걸린다. 백테스트는 정지 중이어도 돌아간다 */
  enabled: boolean;
  createdAt: string;
  note?: string;
}

export interface SimSeriesDef {
  key: string;
  label: string;
  kind: "stock" | "index" | "macro";
  unit: string;
  hint: string;
  /**
   * 어느 시계로 도나 (2026-09-05). `"us"` 면 한국 종가 15:30 에 **그날 값이 아직
   * 없어서**, 엔진이 그 이전 마지막 값을 쓴다. 화면은 그 사실을 적어야 한다 —
   * 안 적으면 사람은 오늘 값으로 판단한다고 믿는다.
   */
  clock: "kr" | "us";
  /** 목록을 묶는 이름 */
  group: string;
  /** 뒤로 얼마나 있나. 프리장은 60일뿐이다 */
  span: string;
  /**
   * **값 자체의 부호에 뜻이 있는 변수**의 말. 프리장 봉은 +면 「양봉」이다.
   * VIX·금리는 값이 늘 양수라 이 칸이 없고, 그래서 화면이 세 갈래 단추를 안 내놓는다.
   */
  zero?: { up: string; down: string; flat: string };
}

export interface SimTrade {
  d: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  amount: number;
  pnl?: number;
  why: string;
}

export interface SimResult {
  from: string;
  to: string;
  days: number;
  seed: number;
  equity: number;
  ret: number;
  /** 같은 기간 그냥 들고 있었다면 — 규칙이 값을 했는지 견줄 자 */
  buyHold: number | null;
  trades: SimTrade[];
  closed: number;
  wins: number;
  mdd: number;
  curve: { d: string; equity: number }[];
  /** 거래가 없었으면 그 이유 */
  note: string | null;
  /**
   * 이 성적을 믿을 수 없게 만드는 것들 — 쓴 바깥 변수가 구간을 못 덮었을 때.
   * 백테스트에만 붙는다(옛 서버는 안 보낸다 — 그래서 optional).
   */
  limits?: string[];
  /** 실전 성적일 때만 */
  startedAt?: string | null;
}

/* ── 백테스트 상세 분석 (2026-09-05) ────────────────────────────────
   요약은 「얼마 벌었나」만 답한다. 규칙을 고치려면 **어떤 조건이 무엇을 했나**와
   **언제 벌고 언제 잃었나**를 알아야 한다. */

export interface SimLeg {
  buyD: string;
  sellD: string;
  /** 낀 거래일 수 */
  held: number;
  pnl: number;
  pnlPct: number;
  buyWhy: string;
  sellWhy: string;
}

export interface SimCondStat {
  side: "buy" | "sell";
  /** 규칙 안 몇 번째 조건인가 — 화면이 이 번호로 문장을 붙인다 */
  index: number;
  hit: number;
  /** 못 잰 날. 자료가 없으면 「안 맞음」으로 세어지므로 갈라 본다 */
  unknown: number;
  alone: { ret: number; closed: number } | null;
  /** `emptied` 면 이 조건이 그쪽 조건의 전부였다는 뜻 */
  without: { ret: number; closed: number; emptied: boolean } | null;
}

export interface SimMonthRow {
  m: string;
  ret: number;
  legs: number;
  exposure: number;
}

export interface SimAnalysis {
  rule: SimRule;
  result: SimResult;
  days: string[];
  /** 그냥 보유했다면의 평가액 — 규칙 곡선과 겹쳐 그린다 */
  hold: number[];
  /** 그날 들고 있었나 (0/1) */
  pos: number[];
  exposure: number;
  months: SimMonthRow[];
  legs: SimLeg[];
  conds: SimCondStat[];
  buyAllDays: number;
  sellAllDays: number;
  worstSpell: { from: string; to: string; dd: number; days: number; recovered: boolean } | null;
}


/** 채널 글 창고 상태 (2026-09-05) — 검색이 여기서 나온다 */
export interface ChannelStoreStatus {
  days: { day: string; bytes: number; lines: number }[];
  totalLines: number;
  totalBytes: number;
  oldest: string | null;
  newest: string | null;
  keepDays: number;
  /** 마지막 수집 결과 — 없으면 아직 한 번도 안 돌았다 */
  collector: { at: string; got: number; added: number; error: string | null } | null;
}

export interface CisDeskRow {
  id: string;
  name: string;
  hint: string;
  seed: number;
  etfOnly: boolean;
  riskCap: number;
  cadence: "daily" | "weekly" | "monthly";
  style: "swing" | "closeBet";
  equity: number;
  cash: number;
  debt: number;
  positions: number;
  totalPct: number;
  /** 어제 찍은 평가액과의 차이. 곡선이 하루뿐이면 null */
  dayPnl: number | null;
  dayPct: number | null;
  startedAt: string;
  /** 퇴직연금만 — 위험자산 비중이 한도 안인가 */
  risk: { risky: number; safe: number; riskyPct: number; cap: number; over: boolean } | null;
  /**
   * **지금 무엇을 기다리나.** 서버가 스케줄러와 **같은 조건**을 보고 낸다 —
   * 「아직 안 썼습니다」만 있으면 안 산 것인지 못 산 것인지 알 수 없다.
   */
  status: { tone: "ok" | "wait" | "off"; text: string };
}

export interface CisDesk {
  date: string;
  rows: CisDeskRow[];
}

export interface CisAccountView {
  profile: CisProfile;
  cash: number;
  misu: number;
  credit: number;
  equity: number;
  stockValue: number;
  debt: number;
  leverage: number;
  startedAt: string;
  positions: CisPosition[];
  risk: { risky: number; safe: number; riskyPct: number; cap: number; over: boolean };
  goal: CisGoal;
  curve: { date: string; equity: number; cash: number; debt: number }[];
}

export interface CisFill {
  id: string;
  date: string;
  slot: string;
  side: "buy" | "sell";
  code: string;
  name: string;
  qty: number;
  price: number;
  funding: string;
  cost: number;
  pnl?: number;
  heldDays?: number;
  why: string;
  used: string[];
  /** 근거 줄들 (2026-09-08) — 매수: 시장·종목·자리·계획·비중 / 매도: 규칙·산 값·흔들림·살 때 이유 */
  basis?: string[];
  /** 검증 도장 (2026-09-07 밤). 없으면 도장 전 옛 체결 */
  verify?: {
    ok: boolean;
    notes: string[];
    seen?: { open: number | null; high: number | null; low: number | null; close: number | null; prevClose: number | null };
    at?: string;
  };
}

export interface CisAudit {
  account: string;
  at: string;
  items: { level: "bad" | "warn"; what: string; detail: string }[];
  rebuilt: { cash: number; misu: number; credit: number; positions: { code: string; name: string; qty: number; avg: number; funding: string; firstBuy: string }[] };
  fillsToday: number;
  badStamps: number;
}

export interface CisCandidate {
  code: string;
  name: string;
  price: number;
  changeRate: number;
  tradeValue: number;
  sector: string;
  signalScore: number | null;
  signalLevel: string | null;
  leaderScore: number;
  score: number;
  used: string[];
  why: string;
  rejected?: string;
}

export interface CisSlotEntry {
  slot: string;
  at: string;
  text: string;
  market: { ok: boolean; score: number; label: string; reason: string } | null;
  candidates: CisCandidate[];
  plans: {
    name: string;
    code: string;
    qty: number;
    price: number;
    funding: string;
    stop: number;
    target: number;
    why: string;
  }[];
  actions: {
    side: "buy" | "sell";
    code: string;
    name: string;
    qty: number;
    price: number;
    funding: string;
    why: string;
    used: string[];
    pnl?: number;
  }[];
  exits: { name: string; code: string; kind: string; reason: string }[];
  used: string[];
  equity: number;
  cash: number;
  debt: number;
}

/** 장중 일기 한 줄 (2026-09-08) */
export interface CisIntradayNote {
  at: string;
  kind: "scan" | "buy" | "sell" | "trail" | "status" | "note";
  text: string;
  name?: string;
  code?: string;
  basis?: string[];
}

export interface CisDay {
  date: string;
  account: string;
  morning: CisSlotEntry | null;
  noon: CisSlotEntry | null;
  evening: CisSlotEntry | null;
  intraday?: CisIntradayNote[];
  review: {
    planned: number;
    executed: number;
    realized: number;
    equityChange: number;
    violations: string[];
    text: string;
  } | null;
}

/** 시스의 지금 상태 — 최근 성적에서 나온다. 글에만 쓰이고 매매를 바꾸지 않는다 */
export interface CisPersonaState {
  condition: "cold" | "steady" | "hot" | "bruised" | "new";
  streak: number;
  recentPnl: number;
  violations: string[];
  lastWord: string | null;
  basedOn: number;
}

export interface CisBucket {
  key: string;
  label: string;
  trades: number;
  wins: number;
  winRate: number;
  pnl: number;
  avgPnl: number;
  payoff: number | null;
  avgHold: number;
}

/**
 * **꾸러미 나란히 재기** (2026-11-17) — 서버 `cisShadow.ts` 와 같은 모양.
 *
 * 새 꾸러미가 매일 고른 다섯. **사지 않는다** — 고른 것만 적고 성적을 쌓는다.
 * 성적은 **고른 날 다음 봉의 시가**부터 센다(표본과 같은 규칙).
 */
export interface CisShadowPick {
  code: string;
  name: string;
  score: number;
  parts: { k: string; v: number }[];
  price: number;
  volEok: number;
  mktCap: number | null;
  entry: number | null;
  d1: number | null;
  d5: number | null;
  d10: number | null;
  d20: number | null;
  mfe20: number | null;
  mae20: number | null;
}
export interface CisShadowDay {
  date: string;
  pickedAt: string;
  /** 체를 지난 종목 수 */
  pool: number;
  picks: CisShadowPick[];
  /**
   * **대조군** — 같은 날·같은 체 안에서 20일 상승폭 상위 다섯(실측 -3.5/41%/블록 0/4).
   * 11/17 밤에 붙였으므로 **그 전 줄에는 없다** — 화면이 「없음」과 「0승」을 가를 것.
   */
  base?: CisShadowPick[];
}
export interface CisShadowFile {
  updatedAt: string;
  days: CisShadowDay[];
}

export interface CisStats {
  account: string;
  accountName: string;
  seed: number;
  equity: number;
  totalReturn: number;
  days: number;
  mdd: number;
  realized: number;
  cost: number;
  trades: number;
  wins: number;
  winRate: number;
  payoff: number | null;
  avgHold: number;
  best: { name: string; pnl: number; date: string } | null;
  worst: { name: string; pnl: number; date: string } | null;
  byExit: CisBucket[];
  byReason: CisBucket[];
  byFunding: CisBucket[];
  bySlot: CisBucket[];
  planRate: number | null;
  violationDays: number;
  violations: { text: string; count: number }[];
  /** 흔들림 요약 — 손절폭이 적당한지에 숫자로 답한다 */
  swing: { tracked: number; avgWorst: number | null; avgBest: number | null; nearStop: number | null };
  curve: { date: string; equity: number }[];
}

export interface CisUsageRow {
  name: string;
  used: number;
  trades: number;
  winRate: number | null;
  pnl: number;
}

export interface CisRules {
  maxPerStock: number;
  maxPositions: number;
  stopPct: number;
  /** 0 = 익절 없음 */
  targetPct: number;
  /** 고점 대비 되돌림 매도 (%) — 0 = 끔 */
  trailDropPct: number;
  maxHoldDays: number;
  minScore: number;
  minTradeValue: number;
  /**
   * **최소 시가총액(억)** — 기본 1,000 (2026-09-01). 벤티지: "잡주는 안되!"
   *
   * 거래대금만으로는 부족하다 — 시총 300억짜리가 테마에 걸려 하루 800억이 돌면
   * 통과하지만 그건 유동성이 아니라 소나기다. 다음 날 30억으로 돌아가면 못 판다.
   */
  minMarketCap: number;
  minMarketScore: number;
  trailAfterPct: number;
  /** 🔥쏠림·⏳늦음 경보가 붙은 종목은 안 산다 — 신조 ① 의 체 */
  rejectAlerts: boolean;
  useListTrack: boolean;
  useRegimeGate: boolean;
  useOpen: boolean;
  useIntra: boolean;
  useClose: boolean;
  maxOpenGap: number;
  intraMinFromOpen: number;
  closeMinRate: number;
}

/** 시스의 신조 — 「먼저 거르고, 남은 것 중에서 추세를 탄다」 (2026-09-02) */
export interface CisCreed {
  title: string;
  steps: { n: string; head: string; body: string }[];
  short: string;
}

export interface CisRuleLabel {
  label: string;
  unit: string;
  hint: string;
}

export interface CisConfig {
  enabled: boolean;
  auto: boolean;
  /** 장중 내내 볼까 (1분마다). 끄면 하루 세 번만 본다 */
  watch: boolean;
  /** 몇 분마다 살 자리를 찾을까 (0 이면 하루 세 번만) */
  buyScanMin: number;
  times: { morning: string; noon: string; evening: string };
  useMisu: boolean;
  useCredit: boolean;
  rules: CisRules;
  goals: number[];
  /** 연금이 무엇을 보고 ETF 를 고를까 — theme·holdings·simple */
  pensionMethod: string;
  /** 연금을 무슨 요일에 굴릴까 (0=일 … 6=토) */
  /** @deprecated `pensionDays` 로 옮겼습니다 (2026-09-04) */
  pensionDay: number;
  /** 연금을 점검할 요일들 (0=일 … 6=토). 기본 월·수·금 */
  pensionDays: number[];
  /** 규칙 판 번호 — 기본값이 바뀌면 서버가 이 항목들만 되돌립니다 */
  rulesVersion: number;
  ai: {
    narrate: boolean;
    screen: boolean;
    weekly: boolean;
    /** 켜면 AI 가 후보를 뺄 수 있다 — 그 순간 재현 불가능해진다 */
    screenVeto: boolean;
    model: { provider: string; model: string } | null;
  };
}

/** 장중 감시가 실제로 한 일 — 「아무 일 없음」은 안 담는다 */
export interface CisWatchEvent {
  at: string;
  account: string;
  kind: "sell" | "trail" | "buy";
  name: string;
  code: string;
  qty?: number;
  price?: number;
  pnl?: number;
  reason: string;
}

export interface CisRunResult {
  ok: boolean;
  account: string;
  slot: string;
  date: string;
  skipped?: string;
  entry?: CisSlotEntry;
  day?: CisDay;
  screenNotes?: { code: string; name: string; verdict: string; note: string }[];
  aiError?: string;
}


/* ────────────────────────────────────────────────────────────────────
 * ETF 분석 (2026-08-31) — 테마를 축으로 본다.
 *
 * 개별 주도주 신호는 ETF 안에서 희석되지만 **테마·섹터 강세는 ETF 와 단위가
 * 같다.** 「2차전지(생산)가 2일 연속 강세」면 그것을 담은 ETF 가 그 강세를
 * 그대로 받는다. 서버의 etfAnalysis.ts 참고.
 * ──────────────────────────────────────────────────────────────────── */

export interface EtfScore {
  code: string;
  name: string;
  price: number;
  changeRate: number;
  tradeValue: number;
  group: string;
  safe: boolean;
  deviation: number | null;
  traceErr: number | null;
  /** 이어진 판. `via` 는 **무엇으로 이어졌나** — 잘못 이어진 것을 눈으로 잡으라고 띄운다 */
  theme: { name: string; rate: number; streak: number; via: string } | null;
  themeScore: number;
  /** 지수 대비 초과수익(%p). 못 쟀으면 null — 절대수익률로 대신하지 않는다 */
  rs20: number | null;
  rs60: number | null;
  rsScore: number;
  trend: { ma20: number; ma60: number; ma120: number | null; aligned: boolean; above20: boolean } | null;
  trendScore: number;
  qualityScore: number;
  score: number;
  why: string;
}

export interface EtfAnalysis {
  at: string;
  boards: { name: string; rate: number; streak: number }[];
  rows: EtfScore[];
  /** 안전자산은 따로 — 하락장에서 늘 지수를 이겨 순위를 망친다 */
  safe: EtfScore[];
  benchmark: { name: string; r20: number | null; r60: number | null } | null;
  scanned: number;
  detailed: number;
  note: string;
}


export interface EtfHoldingStock {
  code: string;
  name: string;
  /** 이 ETF 안에서의 비중(%) */
  weight: number | null;
  changeRate: number | null;
  sector: string | null;
  signal?: { level: string; score: number } | null;
}

export interface EtfHoldingScore {
  code: string;
  name: string;
  group: string;
  safe: boolean;
  aumRaw: number;
  holdings: EtfHoldingStock[];
  /** Top10 이 이 ETF 를 얼마나 덮나(%) — 낮으면 판단의 대표성이 떨어진다 */
  coverage: number;
  /** 구성종목 등락률의 비중 가중평균 */
  weighted: number | null;
  breadth: number | null;
  signalAvg: number | null;
  green: number;
  red: number;
  score: number;
  why: string;
}

export interface HoldingsAnalysis {
  at: string;
  builtAt: string | null;
  rows: EtfHoldingScore[];
  /** 순위에서 뺀 것 — 안전자산이거나 Top10 이 너무 적게 덮는 ETF */
  aside: EtfHoldingScore[];
  scanned: number;
  withSignal: boolean;
  note: string;
}

/** 알림 갈래 — 서버 notifyCenter.ts 와 같다 */
export type NoticeKind = "stock" | "market" | "system";

/** 알림함의 한 줄 */
export interface Notice {
  id: string;
  at: string;
  /** 같은 사건이 이어지면 여기만 올라간다 */
  lastAt: string;
  /** 겹쳐 들어온 횟수 */
  hits: number;
  kind: NoticeKind;
  level: "info" | "warn" | "urgent";
  title: string;
  body?: string;
  /** 누르면 갈 곳 — 앱 안의 해시 경로 (#/watchlist 처럼) */
  link?: string;
  code?: string;
  name?: string;
  read: boolean;
}

/** 장세 점검 설정 */
export interface RegimeConfig {
  enabled: boolean;
  breadthDropPp: number;
  newHighDropPct: number;
  volSpikeX: number;
  lookbackDays: number;
  sampleStaleDays: number;
  /** 이 아래면 「오늘은 신호등이 잘 안 듣는 장세」로 본다 (실측 삼등분 경계) */
  breadthTrustAt: number;
  newHighTrustAt: number;
}

/** 어느 하루의 장세 */
export interface RegimeSnap {
  date: string;
  /** 20일선 위 종목 비율 % */
  breadth: number | null;
  /** 60일 신고가 근처 종목 비율 % */
  newHigh: number | null;
  /** 전 종목 일간 등락률의 표준편차 % */
  vol: number | null;
  /** 전 종목 일간 등락률 중앙값 % */
  med: number | null;
  n: number;
}

export interface RegimeFinding {
  key: string;
  level: "info" | "warn" | "urgent";
  title: string;
  detail: string;
  now: number | null;
  then: number | null;
}

export interface RegimeResult {
  today: RegimeSnap;
  past: RegimeSnap | null;
  /** 견준 대상이 실측 이력인가, 캐시에서 되짚은 것인가 */
  pastFrom: "history" | "cache" | null;
  lookbackDays: number;
  history: RegimeSnap[];
  findings: RegimeFinding[];
  sample: { has: boolean; builtAt?: string; ageDays?: number; obs?: number; codeCount?: number };
  cacheBuiltAt: string;
}

/** 조건부 성적표의 한 칸 */
export interface SignalCondCell {
  label: string;
  /** 이 칸의 전체 표본 */
  total: number;
  /** 그중 초록 */
  n: number;
  /** 이 칸 전체의 20일 평균 — 초록을 여기에 대고 읽는다 */
  base: number | null;
  green: number | null;
  /** 초과분(%p) */
  lift: number | null;
  win: number | null;
  trainLift: number | null;
  testLift: number | null;
  /** 뒤쪽(검증) 구간의 초록 표본 — 이게 얇으면 그 칸은 못 믿는다 */
  testN: number;
}

export interface SignalCondAxis {
  key: string;
  title: string;
  hint: string;
  cells: SignalCondCell[];
}

export interface SignalCondResult {
  obs: number;
  splitDate: string;
  axes: SignalCondAxis[];
}

/** 슈퍼신호등 재구성의 한 줄 */
export interface SignalSuperSimRow {
  label: string;
  n: number;
  d20: number | null;
  win: number | null;
  /** 전체 대비 초과분(%p) */
  lift: number | null;
  trainLift: number | null;
  testLift: number | null;
  testN: number;
}

export interface SignalSuperSimResult {
  obs: number;
  splitDate: string;
  /** 되살린 목록 수 / 전체 (장중 기관 매매상위는 못 살린다) */
  listsUsed: number;
  listsTotal: number;
  minLists: number;
  rows: SignalSuperSimRow[];
}

/* ───────── 대세 테마 분석 (2026-10-08) — 서버 themeTrend.ts 와 같은 모양 ───────── */

export interface TrendLeader {
  code: string;
  name: string;
  ret: number | null;
  tradeValue: number | null;
  /** 이 테마 거래대금에서 차지하는 비중(%) */
  share: number | null;
  desc: string;
}

export interface TrendTheme {
  key: string;
  name: string;
  group?: string;
  members: number;
  /** 그중 일봉으로 잴 수 있었던 수 — `members` 와 벌어지면 평균이 얇다 */
  measured: number;
  ret: number | null;
  breadth: number | null;
  tradeValue: number;
  marketCap: number;
  score: number;
  /** 점수의 속 — 어느 칸이 점수를 만들었나 (각 0~100) */
  parts: { ret: number; breadth: number; money: number };
  leaders: TrendLeader[];
}

export interface OverviewCell {
  days: number;
  byReturn: TrendTheme[];
  byScore: TrendTheme[];
}

export interface OverviewMarket {
  market: "kr" | "etf" | "us";
  label: string;
  total: number;
  note: string | null;
  cells: OverviewCell[];
}

export interface OverviewResult {
  at: string;
  top: number;
  markets: OverviewMarket[];
}

export interface TrendResult {
  market: string;
  days: number;
  at: string;
  total: number;
  /** 많이 오른 순 — 잡주가 끌어올린 것도 그대로 온다(관심이 쏠린 것도 정보다) */
  byReturn: TrendTheme[];
  /** 종합 점수 순 — 수익률·상승비율·거래대금을 묶은 것 */
  byScore: TrendTheme[];
  note: string | null;
}

/** 서버 메모리 — `/api/sys/mem` (2026-10-08). 서버 recovery.ts·loadGate.ts 와 같은 모양 */
/** 할당 추적의 한 장 — 서버 `heapWho.ts` 와 같은 모양 (2026-11-10) */
export interface 할당샷 {
  찍은시각: string;
  사이초: number;
  /** 그때 쪼들림(%) — 이게 높을 때의 장이 쓸모 있다 */
  쪼들림: number;
  상위: { 곳: string; MB: number }[];
}

export interface SysMem {
  복구: {
    상태: "정상" | "경계" | "복구";
    heapMB: number;
    상한MB: number;
    퍼센트: number;
    복구횟수: number;
    GC호출: number;
    GC가능: boolean;
    /** heap 과 램 중 **먼저 걸리는 쪽** (2026-11-10) — heap 만 보면 문턱에 안 닿았다 */
    쪼들림퍼센트?: number;
    쪼들림무엇?: string;
  };
  /**
   * **누가 메모리를 할당하나** (2026-11-10) — 서버가 1분마다 스스로 찍어 둔 것.
   * `최근` 은 지난 1분, `가장쪼들릴때` 는 **가장 나빴던 순간**의 한 장이다.
   */
  할당상위?: {
    최근: 할당샷 | null;
    가장쪼들릴때: 할당샷 | null;
  } | null;
  관문: {
    지금도는것: number;
    동시한도: number;
    기다리는것: number;
    최고동시: number;
    최고기다림: number;
    최대기다림ms: number;
    되돌려보냄: number;
    /** 화면을 떠나 줄에서 뺀 요청 수 (2026-11-10) — 「아낀 조회」로 읽는다 */
    떠나서버림?: number;
    상한MB: number;
  };
  /** 증권사 줄 — 「어느 줄에 걸렸나」는 이것과 관문을 같이 봐야 갈린다 (2026-10-08) */
  증권사줄: { 키움줄: number; 한투줄: number };
  /** 같은 조회를 겹쳐서 아낀 건수 (2026-10-08) — 창을 여럿 띄울수록 커진다 */
  합치기: { 겹쳐서아낌: number; 지금도는것: number };
}

/* ───────── 실전 성적표 (2026-10-07) — 서버 scoreCard.ts 와 같은 모양 ───────── */

/** 한 칸의 성적 — `n`(편입)과 `graded`(잰 것)를 **반드시 같이** 본다 */
export interface ScoreStat {
  n: number;
  graded: number;
  avg: number | null;
  med: number | null;
  win: number | null;
  worst: number | null;
}
export interface ScoreRow {
  label: string;
  d5: ScoreStat;
  d20: ScoreStat;
}
export interface ScoreCut {
  title: string;
  asks: string;
  rows: ScoreRow[];
}
export interface ScoreCard {
  builtAt: string;
  source: "listTrack" | "super";
  lastRunDate: string | null;
  total: number;
  graded: number;
  graded5: number;
  byHash: { hash: string; n: number; graded: number }[];
  warn: string | null;
  cuts: ScoreCut[];
}

/** 목록별 추적 원장의 한 줄 — 서버 listTrack.ts 와 같은 모양 */
export interface ListEntry {
  code: string;
  name: string;
  /** 어느 목록에서 왔나 (SCREEN_UNIVERSES key) */
  list: string;
  addedDate: string;
  addedPrice: number;
  score: number;
  /** 편입일 그 목록에서의 자리 */
  rank: number;
  configHash?: string;
  regime?: { breadth: number | null; newHigh: number | null; weak: boolean };
  seenCount: number;
  lastSeenDate: string;
  active?: boolean;
  exitedDate?: string;
  /** 편입일 종가 대비 — 슈퍼신호등과 같은 기준이라 견줄 수 있다 */
  returns?: { d1: number | null; d5: number | null; d20: number | null };
  /**
   * **지수 대비 초과수익**(%p) — 슈퍼신호등과 같은 자 (2026-09-01).
   * 이 줄이 없으면 `returns` 는 뜻이 없다 — 상승장에서는 아무거나 사도 오른다.
   */
  excess?: { d1: number | null; d5: number | null; d20: number | null };
}

/**
 * 화면용 한 줄 — **슈퍼신호등과 같은 칸** (2026-09-01).
 *
 * 원장 자체는 오히려 이쪽이 더 많이 들고 있었다(순위·이탈·연속미달). 모자란 것은
 * 화면에 붙는 값이었다 — 지금 가격, 편입 대비, 무리(테마·ETF). 전부 조회 0회로
 * 만들어진다(스냅샷 엿보기 + 파일 렌즈).
 */
export interface ListTrackRow extends ListEntry {
  price: number | null;
  changeRate: number | null;
  /** 편입가 대비(%) */
  sinceAdded: number | null;
  /** 편입일로부터 며칠(달력일) — `seenCount`(걸린 날 수)와 다른 질문의 답 */
  daysSince: number;
  isNew: boolean;
  theme: { key: string; name: string; changeRate: number; streak: number } | null;
  etfBack: { rate: number; top: string } | null;
}

export interface ListTrackSummary {
  entries: ListTrackRow[];
  lastRunDate: string | null;
  /** 목록별로 몇 개를 받았고 몇 개가 초록이었나 */
  counts: Record<string, { universe: number; green: number }>;
  byList: { key: string; label: string; active: number; exited: number; avgScore: number | null }[];
  /** 성적표 — 슈퍼신호등 채점표와 같은 모양이라 나란히 놓을 수 있다 */
  grade: ListGradeRow[];
  /** 추적 중 종목의 당일 상승/하락 수 — 사이드바 배지 (조회 0회) */
  up: number | null;
  down: number | null;
}

/** 성적 한 줄 */
/**
 * 채점표 한 줄의 **속** (2026-09-04) — 평균 뒤에 무엇이 있었나.
 * 서버 셈은 한 곳이다(`gradeStats`) — 신호등 분석과 슈퍼신호등이 같은 자를 쓴다.
 */
export interface GradeDetail {
  /** 몇 일 뒤로 잰 것인가 — 원장이 어리면 20일이 아닐 수 있다. 화면이 적어야 한다 */
  horizon: 1 | 5 | 20 | null;
  /** 성적이 확정된 표본 수 — 편입 수와 다르다 */
  n: number;
  /** 결과별 몇 건 — 지수 대비 %p 기준 다섯 통 */
  dist: { bad: number; down: number; flat: number; up: number; good: number };
  /** 중앙값(%p). 평균과 벌어지면 소수가 끌고 있다는 뜻 */
  median: number | null;
  /** 손익비 — 이긴 것 평균 ÷ 진 것 평균. 승률과 짝으로만 뜻이 선다 */
  payoff: number | null;
  /** 시장을 이긴 비율(%) — 절대 승률과 다르다 */
  exWin: number | null;
  best: number | null;
  worst: number | null;
  /** 통의 경계(%p) — 지평마다 다르다 */
  bins: { near: number; far: number };
}

export interface ListGradeRow {
  label: string;
  n: number;
  d1: { avg: number | null; n: number };
  d5: { avg: number | null; n: number };
  d20: { avg: number | null; n: number };
  /** 지수 대비 초과수익(%p) — 이게 없으면 위의 셋은 뜻이 없다 */
  ex1: { avg: number | null; n: number };
  ex5: { avg: number | null; n: number };
  ex20: { avg: number | null; n: number };
  win1: number | null;
  /** 20일 승률 — 평균과 같이 봐야 뜻이 산다 */
  win20: number | null;
  detail: GradeDetail;
}

/* ── 주문 (2026-09-03) ──────────────────────────────────────────────────── */

/** KRX 정규장 · NXT · SOR(통합 — 키움이 더 좋은 쪽으로 보낸다) */
export type OrderVenue = "KRX" | "NXT" | "SOR";

export interface OrderGuard {
  maxOrderKrw: number;
  maxDailyKrw: number;
  maxDailyCount: number;
  priceCollarPct: number;
  /** 스톱 발동가는 따로 — 손절선은 원래 멀리 둔다 */
  stopCollarPct: number;
  marketHoursOnly: boolean;
  allowedCodes: string[] | null;
  /** 신용 주문 허용 — orderGuard.json 에서만 켠다 (2026-09-07) */
  allowCredit?: boolean;
  /** 자동감시 허용 — 기본 true (2026-09-07 밤) */
  allowAutoWatch?: boolean;
  maxPositionPct?: number;
  maxDailyLossKrw?: number;
  rebuyCooldownMin?: number;
  dualStop?: boolean;
}

/** 매수 가능 수량 — 현금만 · 증거금 적용 · 신용 (2026-09-07) */
export interface BuyPower {
  code: string;
  price: number;
  cash: number;
  cashOnly: { amt: number; qty: number };
  margin: { rate: number; amt: number; qty: number };
  /** allowed null = 조회를 못 했다(모의투자) — 불가와 다르다 */
  /** grade: 신용 군(A/B/C) · text: 키움 원문 「< A군 신용융자 가능 >」 */
  credit: { allowed: boolean | null; rate: number | null; amt: number; qty: number; why?: string; grade?: string | null; text?: string } | null;
  creditEnabled: boolean;
  missing: string[];
}

/**
 * 왜 이렇게 많은 「왜 안 열리나」 값을 담나 — 주문 화면이 안 열릴 때 사람이
 * 서버 로그를 열어 볼 수는 없다. 막힌 겹의 이름을 화면이 그대로 말해야 한다.
 */
export interface OrderStatus {
  enabled: boolean;
  configured: boolean;
  mock: boolean;
  /** .env 의 하드 천장 — 규칙 편집에서 이 위로는 못 올린다. null = 천장 없음 (2026-09-08) */
  hardCeiling?: { maxOrderKrw: number | null; maxDailyKrw: number | null };
  reason: string | null;
  hasPassword: boolean;
  /** 진입 PIN 이 아직 기본값(0000)인가 */
  pinIsDefault: boolean;
  pinLockedUntilMs: number;
  session: boolean;
  sessionLeftSec: number;
  uiLocked: boolean;
  lockedUntilMs: number;
  guard: OrderGuard;
  settings: OrderSettings;
  /** 비밀번호를 다시 안 물을 남은 시간(초). 0 이면 다음 주문에 묻는다 */
  passwordLeftSec: number;
  today: { krw: number; count: number };
  open: Record<OrderVenue, boolean>;
  /** 지금 낼 수 있는 거래소 — 모의투자는 KRX 뿐 */
  venueAllowed: OrderVenue[];
  tradeTypes: TradeType[];
  watching: number;
  /** 자동감시 요약 (2026-09-07 밤) */
  autoWatch: { allowed: boolean; waiting: number; fired: number };
  /** 감시 루프가 마지막으로 돈 지 몇 초 — null 이면 아직 */
  watchTickAgoSec?: number | null;
}

/** 매매구분 — 서버의 표를 그대로 받는다 (2026-09-04). 화면이 목록을 들고 있지 않다 */
export interface TradeType {
  code: string;
  label: string;
  /** 주문단가를 보내나 — "req" 꼭 · "no" 안 씀 · "opt" 넣으면 보냄 */
  price: "req" | "no" | "opt";
  /** 조건단가(스톱 발동가)를 쓰나 */
  cond: boolean;
  /** 시간외 주문이라 정규장 시간창 검사를 건너뛰나 */
  late: boolean;
  hint: string;
}

/** 주문 화면 설정 — 한도(OrderGuard)와 다르다. 이쪽만 화면에서 고칠 수 있다 */
export interface OrderSettings {
  rememberPassword: boolean;
  rememberMinutes: number;
  defaultVenue: OrderVenue | "auto";
  defaultTradeType: string;
  /** 등록된 기기에서만 주문 */
  requireTrustedDevice: boolean;
  /** 접근 점검을 텔레그램으로도 보낼까 — 끄면 점검·기록은 그대로, 알림만 안 갑니다 */
  auditTelegram: boolean;
  /** 주문 메뉴를 무엇으로 여나 — "pin" 은 기기 등록이 켜져 있을 때만 */
  entryMode: "password" | "pin" | "pattern";
  /** 주문 비밀번호를 글자로 받나 패턴으로 받나 */
  passwordMode: "text" | "pattern";
  /** 가만히 두면 닫히는 시간(분) */
  idleMinutes: number;
  /** 계속 써도 닫히는 시간(분) */
  maxMinutes: number;
}

/** 주문에 등록된 기기 */
export interface OrderDevice {
  id: string;
  name: string;
  ua: string;
  addedAt: string;
  lastAt: string;
  lastIp: string;
  orders: number;
  current: boolean;
}

export interface OrderTicket {
  kind: "order";
  side: "buy" | "sell";
  code: string;
  name: string;
  qty: number;
  /** null = 값을 안 보내는 구분(시장가·최유리·시간외 종가 계열) */
  price: number | null;
  /** 스톱지정가 발동가 */
  condPrice: number | null;
  tradeType: string;
  tradeLabel: string;
  venue: OrderVenue;
  refPrice: number;
  amount: number;
  /** 신용(융자) 주문 — 확인 창이 크게 적어야 한다 */
  credit?: boolean;
  loanDate?: string | null;
  /** 자동감시 (2026-09-07 밤) — 있으면 실행이 곧 등록이다 */
  watch?: WatchSpec | null;
  /** 즉시 매수에 붙는 출구 계획 — 체결되면 단계마다 매도 감시 (개편 ①) */
  exit?: WatchLeg[] | null;
}

export type WatchDir = "le" | "ge";
export type WatchBasis = "price" | "prevClose" | "avg" | "now";
export type WatchExec = "market" | "limit_trigger" | "limit_now" | "limit_fixed";
export interface WatchLeg {
  pct: number;
  qtyPct: number;
  exec: "market" | "limit_now";
}
export interface WatchSpec {
  dir: WatchDir;
  basis: WatchBasis;
  pct: number | null;
  basisPrice: number | null;
  trigger: number;
  exec: WatchExec;
  limitPrice: number | null;
  validUntil: string;
  then: WatchLeg[] | null;
  legs?: WatchLeg[] | null;
  replaceId?: string | null;
  /** 이중 손절 — 키움 스톱지정가를 아침마다 같이 (개편 ②) */
  dual?: boolean;
}
export interface WatchInput {
  dir: WatchDir;
  basis: WatchBasis;
  pct: number | null;
  price: number | null;
  exec: WatchExec;
  limitPrice: number | null;
  validUntil: string | null;
  then: WatchLeg[] | null;
  legs: WatchLeg[] | null;
  /** 수정 — 이 id 의 감시를 대체 (2026-09-07 밤) */
  replaceId?: string | null;
  dual?: boolean;
}
export interface AutoWatch {
  id: string;
  at: string;
  ip: string;
  ticket: OrderTicket;
  spec: WatchSpec;
  status: "waiting" | "fired" | "filled" | "failed" | "expired" | "cancelled";
  firedAt?: string;
  firePrice?: number;
  ordNo?: string;
  fillQty?: number;
  fillPrice?: number;
  msg?: string;
  parentId?: string;
  childId?: string;
  childIds?: string[];
  groupId?: string;
  origin?: "watch" | "order";
  avgAtFire?: number;
  dualOrdNo?: string;
  dualDate?: string;
  dualMsg?: string;
}

/** 포지션 (개편 ①) — 종목 하나의 잔고·감시·미체결·체결·출구를 한 장으로 */
export interface Position {
  code: string;
  name: string;
  qty: number;
  ableQty: number;
  avg: number;
  cur: number;
  pnl: number;
  pnlRate: number;
  creditType: string | null;
  loanDate: string | null;
  watchQty: number;
  pendingQty: number;
  freeQty: number;
  watches: AutoWatch[];
  open: OrderRow[];
  fills: OrderRow[];
  stopLine: number | null;
  takeLine: number | null;
  kiwoomStop: OrderRow | null;
  noExit: boolean;
  boughtByWatch: boolean;
}
/** 잔고·수익률 현황 (2026-09-07 밤) — 서버 orderLedger.ts 와 같은 모양 */
export interface LedgerView {
  asOf: string;
  range: { from: string; to: string; days: number };
  now: {
    totalAsset: number | null;
    deposit: number;
    orderable: number;
    withdrawable: number | null;
    d1Deposit: number | null;
    d2Deposit: number | null;
    receivable: number;
    loan: number;
    investTotal: number;
    valueTotal: number;
    pnlTotal: number;
    pnlRateTotal: number;
    holdings: number;
    /** 키움이 준 평가손익 합 */
    pnlKiwoom: number;
    /** 사고팔며 나가는 비용 전부(수수료+거래세). 못 재면 null */
    sellCostNow: number | null;
    /** 그 비용의 출처 — 키움 평가손익에서 되짚었나, 내 실적 요율로 냈나 */
    costFrom: "kiwoom" | "measured" | null;
    /** 비용까지 뺀 손익 */
    netPnlNow: number | null;
  };
  period: { netStart: number; netEnd: number; deposits: number; withdrawals: number; evalPnl: number; rate: number } | null;
  assets: { date: string; asset: number; deposit: number }[];
  daily: { date: string; buyAmt: number; sellAmt: number; pnl: number; fee: number; tax: number }[];
  weekly: LedgerPeriodRow[];
  monthly: LedgerPeriodRow[];
  byStock: { code: string; name: string; trades: number; qty: number; pnl: number; wins: number; avgRate: number; bestRate: number; worstRate: number; lastDate: string }[];
  trades: { date: string; code: string; name: string; qty: number; buyPrice: number; sellPrice: number; pnl: number; pnlRate: number; fee: number; tax: number }[];
  realized: { pnl: number; buyAmt: number; sellAmt: number; fee: number; tax: number; wins: number; losses: number; winRate: number };
  /** 내 계좌에서 실제로 나간 비용으로 잰 요율 — 매매가 없으면 null */
  cost: {
    feeRate: number;
    taxRate: number;
    buyAmt: number;
    sellAmt: number;
    fee: number;
    tax: number;
    days: number;
  } | null;
  missing: string[];
}
export interface LedgerPeriodRow {
  key: string;
  label: string;
  from: string;
  to: string;
  assetEnd: number | null;
  assetChange: number | null;
  assetChangeRate: number | null;
  pnl: number;
  buyAmt: number;
  sellAmt: number;
  cost: number;
  days: number;
}

export interface PositionsView {
  /** 계좌 조회 실패 이유 — null 이면 정상 (2026-09-08) */
  accountError?: string | null;
  deposit: number;
  equity: number;
  investTotal: number;
  valueTotal: number;
  pnlTotal: number;
  pnlRateTotal: number;
  totalAsset: number | null;
  realizedToday: number | null;
  positions: Position[];
  entries: AutoWatch[];
  orphanOpen: OrderRow[];
  prices: Record<string, { price: number; from: string }>;
  todayLoss: number;
  buyLocked: string | null;
  /** 감시 파일을 못 읽었다 — 이 값이 있으면 손절·감시 표시가 **비어 있는 것**이다 (2026-09-08) */
  watchError?: string | null;
}

export interface CancelTicket {
  kind: "cancel";
  ordNo: string;
  code: string;
  name: string;
  qty: number;
  venue: OrderVenue;
}

/** 정정 (2026-09-08) — 미체결의 단가·수량을 고쳐 다시 낸다 */
export interface ModifyTicket {
  kind: "modify";
  ordNo: string;
  code: string;
  name: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  condPrice: number | null;
  venue: OrderVenue;
  amount: number;
}

/** 미체결·체결 한 줄. 필드명이 모의 실측 전이라 `raw` 를 같이 들고 다닌다 */
export interface OrderRow {
  ordNo: string;
  code: string;
  name: string;
  side: string;
  qty: number;
  price: number;
  remain: number;
  filled: number;
  venue: string;
  time: string;
  status: string;
  /** 스톱지정가 발동가 — 0 이면 스톱 주문이 아니다 */
  stopPrice: number;
  raw: Record<string, unknown>;
}

export interface OrderHolding {
  code: string;
  name: string;
  qty: number;
  /** 매매가능수량 — 미체결 매도·미결제가 빠진 수. 「전량 매도」의 기준 */
  ableQty: number;
  avg: number;
  cur: number;
  pnl: number;
  pnlRate: number;
  /** 신용 줄이면 「융자」 같은 구분명, 현금 줄이면 null */
  creditType: string | null;
  /** 신용 줄의 대출일(YYYYMMDD) — 신용 매도에 꼭 필요하다 */
  loanDate: string | null;
}

export interface OrderAccount {
  deposit: number;
  /** 총융자금액 — 0 이면 신용 없음 */
  creditLoan: number;
  holdings: OrderHolding[];
  /** 자리마다 적어 둔 손절선 — 종목코드로 (2026-09-04) */
  stops: Record<string, { stop: number; name: string; at: string }>;
}

/** 주문 접근 점검 — 줄을 늘어놓지 않고 판정만 (2026-09-04) */
export interface AccessAudit {
  hours: number;
  records: number;
  total: number;
  ips: string[];
  findings: { at: string; kind: OrderLogRow["kind"]; ip?: string; msg: string; level: "warn" | "info" }[];
  ok: boolean;
  checkedAt: string;
}

export interface OrderLogRow {
  at: string;
  kind: "session" | "order" | "cancel" | "fill" | "reject" | "error" | "lock" | "password" | "raw" | "watch" | "guard" | "modify";
  mock: boolean;
  ip?: string;
  side?: "buy" | "sell";
  code?: string;
  name?: string;
  qty?: number;
  price?: number | null;
  condPrice?: number | null;
  tradeType?: string;
  venue?: OrderVenue;
  ordNo?: string;
  origOrdNo?: string;
  amount?: number;
  msg?: string;
}


/** 시나리오 레이스 — 계좌마다 축을 달리한 설정 몇 개를 같은 표본으로 돌린 결과 (2026-10-27) */
export interface CisRaceRow {
  id: string;
  label: string;
  why: string;
  avg: number | null;
  /** 같은 자리를 규칙 없이 20일 들고 있었으면 — 비교의 기준 */
  hold: number | null;
  /** avg − hold. 줄을 세우는 자는 이것이다 */
  excess: number | null;
  winRate: number | null;
  trades: number;
  payoff: number | null;
  bothPositive: boolean;
  bothBeatHold: boolean;
  eligible: boolean;
  why_not?: string;
}
export interface CisRaceResult {
  account: string;
  accountName: string;
  at: string;
  current: CisRaceRow | null;
  rows: CisRaceRow[];
  winner: CisRaceRow | null;
  verdict: string;
}
export interface CisRaceStore {
  at: string | null;
  races: Record<string, CisRaceResult | undefined>;
  adopted: Record<string, { from: string; label: string; edge: number; why: string; at: string } | undefined>;
}

/* ---------------- 하루 루틴 (2026-11-30) ---------------- */

export type RoutineSlot = "오전" | "오후" | "저녁";

export interface RoutineItem {
  id: string;
  slot: RoutineSlot;
  label: string;
  icon: string;
  /** 권장 시각 `"HH:MM"`. 알림이 아니라 **눈으로 보는 기준**이다 */
  at: string | null;
  memo: string;
  /** 비면 매일. 0=일 … 6=토 */
  days: number[];
  order: number;
  /** 우리 앱 메뉴 키 — 누르면 그 화면으로 건너간다 */
  link: string | null;
  archived: boolean;
  createdAt: string;
}

export interface RoutineCheck {
  done: boolean;
  at: string;
  note: string;
}

export interface RoutineDaySummary {
  date: string;
  due: number;
  done: number;
}

export interface RoutineVerdict {
  date: string;
  mode: string;
  good: boolean;
  title: string;
  body: string;
  facts: string[];
  scenarios: { name: string; text: string }[];
  next: string | null;
}

export interface RoutineQuote {
  t: string;
  a: string;
  c: string;
  index: number;
  total: number;
}

export interface RoutineDay {
  date: string;
  items: RoutineItem[];
  checks: Record<string, RoutineCheck>;
  streak: { current: number; best: number };
  quote: RoutineQuote;
  quoteTotal: number;
}

/* ---------------- 추적기 (2026-11-30) ---------------- */

export interface BasketStat {
  key: string;
  label: string;
  icon: string;
  desc: string;
  group: "수급" | "신호등" | "교집합" | "기타";
  n: number;
  /** 하루 평균 몇 개 걸렸나 — 성적이 같으면 후보가 많은 쪽이 쓸모 있다 */
  perDay: number;
  /** 같은 날 전체 평균을 뺀 초과수익 % */
  e1: number | null;
  e5: number | null;
  e10: number | null;
  e20: number | null;
  win20: number | null;
  mfe: number | null;
  mae: number | null;
}

export interface BasketReport {
  builtAt: string;
  sampleBuiltAt: string;
  /** 표본 파일이 마지막으로 바뀐 때 — 다시 잴지는 이걸로 본다 */
  sampleMtime: string;
  n: number;
  codeCount: number;
  from: string;
  to: string;
  days: number;
  baskets: BasketStat[];
}

export interface BasketJob {
  status: "idle" | "running" | "done" | "error";
  at: string;
  msg: string;
}

/** 종가 베팅 후보 한 줄 (server/src/closeBetPick.ts PickRow) */
export interface CloseBetPickRow {
  code: string;
  name: string;
  price: number;
  rate: number | null;
  cap: number | null;
  tv: number | null;
  vol: number | null;
  turn: number | null;
  strength: number | null;
  volRenew: number | null;
  volRenewX: number | null;
  inqHits: number | null;
  inqBest: number | null;
  newHigh: boolean;
  forNet: number | null;
  instNet: number | null;
  common: boolean;
  etf: boolean;
  mkt: string;
  prevTv: number | null;
  pvr: number | null;
}
export type CloseBetCase = "strength" | "turn" | "volume" | "inquiry" | "newHigh" | "foreign" | "inst";
export interface CloseBetPickResult {
  at: number;
  inqSamples: number;
  inqFrom: number | null;
  inqError: string | null;
  cases: Record<CloseBetCase, string[]>;
  rows: CloseBetPickRow[];
}

/* 종배 테스트 (2026-12-11) — server/src/closeBetTest.ts */
export interface BetTrade {
  d: string;
  entry: number;
  nd: string | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  live: boolean;
}
export interface BetStats {
  n: number;
  openWin: number;
  openAvg: number;
  highAvg: number;
  high2: number;
  lowAvg: number;
  closeWin: number;
  closeAvg: number;
}
export interface BetTestRow {
  code: string;
  name: string;
  pick: BetTrade | null;
  pickPending: boolean;
  all: BetStats;
  strong: BetStats;
  recent: (BetTrade & { strong: boolean; rate: number | null })[];
  bars: number;
}
export interface CloseBetTestResult {
  at: number;
  today: string;
  rows: BetTestRow[];
}

/* ───────── 테마 추이 차트 (2026-12-15) — 서버 themeChart.ts 와 같은 모양 ───────── */
export interface ThemeChartTheme {
  key: string;
  name: string;
  imported?: boolean;
  members: number;
  measured: number;
  series: (number | null)[];
  ret: number | null;
  avgValue: number;
  lastValue: number;
  mdd: number | null;
  vol: number | null;
  upDays: number;
  days: number;
  best: number | null;
  worst: number | null;
  breadth: number | null;
  /** 구성종목 — 기간 등락률 순 (2026-12-19) */
  stocks?: { code: string; name: string; ret: number | null; today: number | null; avgValue: number }[];
}
export interface XrayEvent {
  at: string;
  code: string;
  broker: string;
  side: 1 | -1;
  qty: number;
  cum: number | null;
  price: number;
  fxNet: number | null;
}

export interface TapeGroup {
  qty: number;
  side: 1 | -1;
  count: number;
  shares: number;
  value: number;
  first: string;
  last: string;
  gapSec: number | null;
  regular: boolean;
  round: boolean;
  run: number;
  strong: boolean;
}

export interface TapeResult {
  code: string;
  live: boolean;
  seeded: boolean;
  /** 서버가 담은 틱 수(창과 무관) */
  collected: number;
  ticks: number;
  from: string | null;
  to: string | null;
  groups: TapeGroup[];
  buyPatterns: number;
  sellPatterns: number;
  buyValue: number;
  sellValue: number;
  totalValue: number;
  /** 큰 덩어리 체결 — 한 건이 창의 보통 체결 30배·5천만원 이상 */
  blocks: { t: string; p: number; q: number; value: number; times: number; fills: number; levels: number; pFrom: number }[];
  /** 몰아치기 — 10초 안에 한쪽 8할·보통의 60배·1억 이상 */
  bursts: { from: string; to: string; side: 1 | -1; value: number; count: number; pFrom: number; pTo: number }[];
  medianValue: number;
  recent: { t: string; p: number; q: number; x?: string; g?: number; big?: boolean }[];
}

export interface ThemeMemberRow {
  code: string;
  name: string;
  today: number | null;
  r5: number | null;
  r10: number | null;
  r20: number | null;
  r60: number | null;
  fgn1: number | null;
  fgn5: number | null;
  fgn20: number | null;
  smart1: number | null;
  smart5: number | null;
  smart20: number | null;
}
export interface ThemeChartResult {
  source: "mine" | "naver";
  days: number;
  dates: string[];
  live: boolean;
  themes: ThemeChartTheme[];
  at: string;
}

/** 시황보드 메모 한 장 (2026-12-17) */
export interface JournalBoardNote {
  id: string;
  side: "pos" | "neg";
  text: string;
  color: string;
  category: string;
  /** AI 가 붙였고 아직 글을 안 고쳤다 */
  ai?: boolean;
}
export interface JournalBoard {
  date: string;
  notes: JournalBoardNote[];
  summary: string;
  summaryAi?: boolean;
  aiAt?: string | null;
  updatedAt: string | null;
}

/** 당일 수급 우위 (2026-12-17) — server rankSpec `/flow-today`. 금액은 억원, `day` 는 YYYYMMDD */
export interface FlowTodayRow {
  code: string;
  name: string;
  rate: number | null;
  fgn: number;
  org: number;
}
export interface FlowToday {
  day: string;
  fgn: FlowTodayRow[];
  org: FlowTodayRow[];
  both: FlowTodayRow[];
}

/* ───────── J레이더 (server/src/jRadarEngine.ts · jRadar.ts) ───────── */
export interface JRadarConfig {
  capMin: number;
  capMax: number | null;
  tvMin: number;
  themeOn: boolean;
  themeDays: 5 | 10 | 20;
  themeExcess: number;
  themeBreadth: number;
  themeTop: number;
  themeMinMembers: number;
  flowDays: 5 | 10 | 20;
  needFgn: boolean;
  needFgn5: boolean;
  needSmart: boolean;
  needPen: boolean;
  needSamo: boolean;
  needTrust: boolean;
  minMajor: number;
  fgnBpMin: number | null;
  aboveMa20: boolean;
  ma20Up: boolean;
  maAlign: boolean;
  maxGap20: number | null;
  nearHighPct: number | null;
  volRatioMin: number | null;
  stockExcess: number | null;
  maxVol20: number | null;
  strengthMin: number | null;
  tapeBuy: boolean;
  stopPct: number;
  targetPct: number | null;
  trailPct: number | null;
  exitMa20: boolean;
  exitFlow: boolean;
  maxHold: number;
}
export interface JRadarCond {
  key: string;
  group: "수급" | "차트" | "장중";
  label: string;
  pass: boolean | null;
  value: string;
}
export interface JRadarMetrics {
  close: number;
  cap: number;
  tv20: number | null;
  gap20: number | null;
  fromHi60: number | null;
  ret: number | null;
  r5: number | null;
  r20: number | null;
  r60: number | null;
  vol20: number | null;
  fgnBp: number | null;
  flow: { fgn: number | null; pen: number | null; samo: number | null; trust: number | null; smart: number | null; days: number };
  flow5: { fgn: number | null; smart: number | null };
}
export type JRadarTier = "A" | "B" | "C";
export interface JRadarRow {
  code: string;
  name: string;
  tier: JRadarTier;
  fails: number;
  themes: string[];
  conds: JRadarCond[];
  metrics: JRadarMetrics;
  now: { price: number; changeRate: number; tradeValue: number | null } | null;
  plan: { base: number; stop: number; target: number | null };
  score: number;
}
export interface JRadarHotTheme {
  no: number;
  name: string;
  ret: number;
  excess: number;
  breadth: number;
  measured: number;
  members: number;
  passed: number;
}
export interface JRadarScan {
  asOf: string;
  at: string;
  live: boolean;
  cfg: JRadarConfig;
  mkt: number | null;
  hot: JRadarHotTheme[];
  counts: { universe: number; gated: number; A: number; B: number; C: number };
  A: JRadarRow[];
  B: JRadarRow[];
  C: JRadarRow[];
  tapeWatched: number;
  notes: string[];
}
export interface JRadarBtTrade {
  code: string;
  name: string;
  signal: string;
  entryDate: string;
  entry: number;
  exitDate: string;
  exit: number;
  ret: number;
  excess: number | null;
  days: number;
  reason: string;
  themes: string[];
}
export interface JRadarBtSummary {
  trades: number;
  perDay: number;
  winRate: number | null;
  avg: number | null;
  median: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  pf: number | null;
  avgExcess: number | null;
  avgDays: number | null;
  worst: number | null;
  best: number | null;
  byReason: Record<string, { n: number; avg: number }>;
  byMonth: { month: string; n: number; avg: number; win: number }[];
}
export interface JRadarBtState {
  state: "idle" | "running" | "done" | "error";
  progress: { done: number; total: number };
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  cfg: JRadarConfig | null;
  days: number;
  result: {
    from: string;
    to: string;
    signalDays: number;
    universe: number;
    variants: { key: "main" | "flip"; label: string; summary: JRadarBtSummary; openCount: number; trades: JRadarBtTrade[] }[];
    notes: string[];
  } | null;
}
export interface JRadarHold {
  code: string;
  name: string;
  entryDate: string;
  entryPrice: number;
  addedAt: string;
  memo?: string;
  last: number | null;
  ret: number | null;
  days: number;
  peak: number;
  stop: number;
  target: number | null;
  trailLine: number | null;
  signal: "손절" | "익절" | "트레일링" | "20일선 이탈" | "수급 이탈" | "보유 기간" | "보유 중" | "보유";
  signalAt: string | null;
  dist: { stop: number | null; target: number | null; trail: number | null };
  checks: { label: string; ok: boolean | null; value: string }[];
}

/** 옛 신호등(세대 6) vs J 신호등 — 같은 날짜로 나란히 (2026-12-21) */
export interface JRadarDuelSide {
  n: number;
  perDay: number;
  d1: number | null;
  d5: number | null;
  d20: number | null;
  ex5: number | null;
  ex20: number | null;
  win5: number | null;
  win20: number | null;
  n5: number;
  n20: number;
}
export interface JRadarDuel {
  days: number;
  first: string | null;
  last: string | null;
  sides: { gen6: JRadarDuelSide; j: JRadarDuelSide; jB: JRadarDuelSide };
  recent: { date: string; gen6: number; j: number; jB: number }[];
  note: string;
}

/** 클로드 연결 (2026-12-28) — 열쇠 원문은 만들 때 한 번만 온다 */
export interface McpKeyState {
  exists: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
  calls: number;
  tools: string[];
  writeTools?: string[];
}
/** 리버 쓰기 (2026-12-30) — 스위치·이력·계획표 */
export interface RiverPlan {
  id: string;
  at: string;
  by: string;
  code: string;
  name: string;
  side: "매수" | "매도";
  qty: number;
  price: number;
  stop: number;
  reason: string;
}
/** 리버가 따로 쓴 그날 일지 — 매매는 종목·구분·시각·수익률뿐 */
export interface RiverDay {
  date: string;
  at: string;
  fields: Record<string, string | undefined>;
  trades: { 종목: string; 코드: string; 구분: "매수" | "매도"; 시각: string; 수익률퍼센트?: number }[];
}
export interface RiverRow {
  id: string;
  at: string;
  by: string;
  area: string;
  what: string;
  undoneAt: string | null;
  cells: { label: string; before: unknown; after: unknown }[];
}
export interface RiverState {
  areas: { key: string; label: string; hint?: string | null; on: boolean }[];
  rows: RiverRow[];
  plans: RiverPlan[];
  /** 되돌리기 답 — 그새 또 바뀐 것이 있으면 ok:false 와 그 이름 */
  undo?: { ok: boolean; changed?: string[] };
}
