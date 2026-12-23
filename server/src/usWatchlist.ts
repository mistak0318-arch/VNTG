import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordApiCall } from "./apiUsage.js";
import { hantooUsDayQuotes, hantooUsQuotes } from "./usQuotesHantoo.js";
import { usFastQuotes } from "./usFastQuotes.js";

/**
 * 미국 관심종목.
 *
 * 국내 테마는 키움이 시세를 주지만 미국은 안 준다. 그런데 **밤사이 미국이 오늘 국내를
 * 정한다** — 이미 미국↔국내 테마 연동에서 확인한 것이고, 그래서 미국 쪽도 내가 짠
 * 그룹으로 들고 있어야 한다.
 *
 * 시세는 Yahoo Finance 차트 API 를 쓴다(globalMarket 과 같은 경로). 종목 검색도 Yahoo 가
 * 열려 있어서, **티커를 외우지 않고 이름으로 찾아 담을 수 있다.**
 *
 * 그룹·종목은 전부 사용자가 편집한다. 처음 쓸 때만 비어 있지 않도록 씨앗을 넣어 두되,
 * 지우고 새로 짜는 걸 막지 않는다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, "..", "data");
const FILE = join(DATA_DIR, "usWatchlist.json");

const SEARCH = "https://query1.finance.yahoo.com/v1/finance/search";
const CHART = "https://query1.finance.yahoo.com/v8/finance/chart";

export interface UsStock {
  symbol: string;
  /** 화면에 쓸 이름. 사용자가 한글로 바꿔 적을 수 있다 */
  name: string;
  /** 담은 시점 가격 — 그때 대비 얼마나 움직였나 */
  addedPrice: number | null;
  addedAt: string;
  memo: string;
}

export interface UsGroup {
  id: string;
  name: string;
  memo: string;
  stocks: UsStock[];
}

async function readAll(): Promise<UsGroup[]> {
  try {
    const parsed = JSON.parse(await readFile(FILE, "utf-8")) as UsGroup[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAll(rows: UsGroup[]): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(rows, null, 2), "utf-8");
  /*
   * 원장을 바꿨으면 **시세 캐시를 낡은 것으로 표시한다** (2026-08-27).
   *
   * 「종목을 담았는데 다음 갱신 때 사라진다」의 원인이 여기였다. 캐시는 원본 파일의
   * mtime 으로 낡음을 판정하는데, 그 mtime 을 **빌드가 끝난 뒤에** 읽고 있었다.
   * 한 바퀴가 6~8초라(163종목), 그 사이에 종목을 담으면:
   *   ① 진행 중인 빌드는 담기 **전** 원장을 들고 있고
   *   ② 끝날 때 mtime 은 담기 **후** 값을 읽어 캐시에 박는다
   *   ③ 그래서 「최신 캐시」로 보이는데 방금 담은 종목만 없다 — 그대로 굳는다
   *
   * 여기서 한 줄 지우면 어떤 경로로 원장이 바뀌든(담기·빼기·순서·그룹) 다음 조회가
   * 반드시 다시 받는다. 아래 rebuild 도 mtime 을 **시작 전에** 읽도록 고쳤다.
   */
  shot = null;
}

export async function listGroups(): Promise<UsGroup[]> {
  return readAll();
}

// ---------------------------------------------------------------- 편집

function newId(): string {
  return `ug_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export async function addGroup(name: string, memo = ""): Promise<UsGroup[]> {
  const rows = await readAll();
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new Error("그룹 이름을 적으세요.");
  /*
   * **같은 이름은 안 받는다** (2026-09-15). 「글로벌_반도체」가 두 개 생겼다 — 하나엔 종목이 있고 하나는 비었다.
   * 칩에 이름만 보이니 어느 쪽에 담기는지 알 수 없고, 비어 있는 쪽을 누르면 담았던 종목이 사라진 것처럼 보인다.
   * 앞뒤 공백·대소문자는 같은 이름으로 친다.
   */
  const key = clean.toLowerCase();
  if (rows.some((g) => g.name.trim().toLowerCase() === key)) throw new Error(`「${clean}」 그룹이 이미 있습니다.`);
  rows.push({ id: newId(), name: clean, memo: memo.slice(0, 200), stocks: [] });
  await writeAll(rows);
  return rows;
}

export async function updateGroup(id: string, patch: { name?: string; memo?: string }): Promise<UsGroup[]> {
  const rows = await readAll();
  const g = rows.find((x) => x.id === id);
  if (g) {
    if (patch.name !== undefined) g.name = patch.name.slice(0, 60);
    if (patch.memo !== undefined) g.memo = patch.memo.slice(0, 200);
  }
  await writeAll(rows);
  return rows;
}

export async function removeGroup(id: string): Promise<UsGroup[]> {
  const rows = (await readAll()).filter((x) => x.id !== id);
  await writeAll(rows);
  return rows;
}

/** 그룹 순서 바꾸기 — 자주 보는 걸 위로 */
export async function reorderGroups(ids: string[]): Promise<UsGroup[]> {
  const rows = await readAll();
  const rank = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  await writeAll(rows);
  return rows;
}

/**
 * 그룹 안 종목 순서 바꾸기.
 *
 * 화면이 등락률로 자동 정렬하던 걸 걷어 냈다 — **매 갱신마다 줄이 뒤바뀌어서** 방금 보던
 * 종목이 어디로 갔는지 알 수 없었다. 이제 여기 적힌 순서가 화면 순서다.
 */
export async function reorderStocks(groupId: string, symbols: string[]): Promise<UsGroup[]> {
  const rows = await readAll();
  const g = rows.find((x) => x.id === groupId);
  if (g) {
    const rank = new Map(symbols.map((sym, i) => [sym, i]));
    // 목록에 없는 종목은 뒤로 밀되 서로의 순서는 지킨다
    g.stocks.sort((a, b) => (rank.get(a.symbol) ?? 999) - (rank.get(b.symbol) ?? 999));
  }
  await writeAll(rows);
  return rows;
}

export async function addStock(
  groupId: string,
  s: { symbol: string; name: string; addedPrice?: number | null; memo?: string },
): Promise<UsGroup[]> {
  const rows = await readAll();
  const g = rows.find((x) => x.id === groupId);
  const symbol = s.symbol.trim().toUpperCase();
  if (g && symbol && !g.stocks.some((x) => x.symbol === symbol)) {
    g.stocks.push({
      symbol,
      name: (s.name || symbol).slice(0, 60),
      addedPrice: s.addedPrice ?? null,
      addedAt: new Date().toISOString(),
      memo: (s.memo ?? "").slice(0, 200),
    });
  }
  await writeAll(rows);
  return rows;
}

export async function updateStock(
  groupId: string,
  symbol: string,
  patch: { name?: string; memo?: string; addedPrice?: number | null },
): Promise<UsGroup[]> {
  const rows = await readAll();
  const st = rows.find((x) => x.id === groupId)?.stocks.find((x) => x.symbol === symbol);
  if (st) {
    if (patch.name !== undefined) st.name = patch.name.slice(0, 60);
    if (patch.memo !== undefined) st.memo = patch.memo.slice(0, 200);
    if (patch.addedPrice !== undefined) st.addedPrice = patch.addedPrice;
  }
  await writeAll(rows);
  return rows;
}

export async function removeStock(groupId: string, symbol: string): Promise<UsGroup[]> {
  const rows = await readAll();
  const g = rows.find((x) => x.id === groupId);
  if (g) g.stocks = g.stocks.filter((x) => x.symbol !== symbol);
  await writeAll(rows);
  return rows;
}

// ---------------------------------------------------------------- 검색·시세

export interface UsSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  /** 국가 (USA/JPN/HKG/CHN…) — 네이버 검색이 준다. 야후 결과는 빈 값 */
  nation?: string;
}

/**
 * 이름으로 종목 찾기.
 *
 * 티커를 외우고 있는 사람은 없다. "로켓랩"을 치면 RKLB 가 나와야 담을 수 있다.
 * 다만 Yahoo 는 같은 회사의 **해외 상장분**(프랑크푸르트·부에노스아이레스 등)까지
 * 섞어 주므로, 미국 거래소 것만 남긴다 — 우리가 보려는 건 미국 시장 시세다.
 */
/*
 * 검색에 걸러 낼 거래소.
 *
 * 처음엔 미국만 뒀는데 **유럽 방산·일본 반도체를 같이 보고 싶다**는 요구가 나왔다.
 * 한투는 미국·일본·홍콩·중국·베트남만 주고 **유럽이 없다** — 유럽은 야후로 받는다.
 * 그래서 검색은 넓게 열고, 시세는 한투가 아는 것만 한투로 간다.
 */
const OK_EXCHANGES = new Set([
  // 미국
  "NMS", "NYQ", "NGM", "NCM", "PCX", "ASE", "BTS", "NYS",
  // 유럽 — 독일(라인메탈)·영국(BAE)·프랑스(탈레스)·이탈리아(레오나르도)·스웨덴(사브)
  "GER", "FRA", "LSE", "PAR", "MIL", "STO", "AMS", "SWX", "EBS", "CPH", "OSL", "MCE",
  // 아시아
  "JPX", "TYO", "HKG", "SHH", "SHZ", "TAI", "KSC", "KOE",
]);

/**
 * 네이버 자동완성 — **한국어 검색**이 여기서 나온다 (2026-08-27).
 *
 * "테슬라"를 야후에 치면 아무것도 안 나온다 — 한글 회사명을 야후가 모른다.
 * 네이버 front-api 자동완성은 한글 이름으로 미국·일본·홍콩·중국 종목을 찾아 주고
 * 인증도 필요 없다. 실측(2026-08-27):
 *   GET m.stock.naver.com/front-api/search/autoComplete?query=…&target=stock
 *   → items[{code, name(한글), typeCode(NASDAQ/TOKYO/HONG_KONG/SHANGHAI…),
 *            reutersCode(TSLA.O·7203.T·0700.HK·600519.SS), nationCode(USA/JPN/HKG/CHN/KOR), isEtf}]
 *
 * **야후 심볼 매핑도 실측으로 확정**: 미국은 code 가 이미 야후 심볼(TSLA·TM·NVDA)이고,
 * 일본(.T)·홍콩(.HK)·상해(.SS)·심천(.SZ)은 reutersCode 가 야후와 같은 접미를 쓴다.
 * 국내(KOR)는 뺀다 — 이 메뉴는 해외다.
 */
async function searchNaver(q: string): Promise<UsSearchResult[]> {
  try {
    const res = await fetch(
      `https://m.stock.naver.com/front-api/search/autoComplete?query=${encodeURIComponent(q)}&target=stock`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) },
    );
    void recordApiCall("naver", "usSearch", res.ok ? "ok" : "failed");
    if (!res.ok) return [];
    const j = (await res.json()) as {
      result?: {
        items?: {
          code?: string;
          name?: string;
          typeCode?: string;
          reutersCode?: string;
          nationCode?: string;
          isEtf?: boolean;
        }[];
      };
    };
    return (j.result?.items ?? [])
      .filter((x) => x.code && x.nationCode && x.nationCode !== "KOR")
      .map((x) => ({
        symbol: x.nationCode === "USA" ? String(x.code) : String(x.reutersCode ?? x.code),
        name: String(x.name ?? x.code),
        exchange: String(x.typeCode ?? ""),
        type: x.isEtf ? "ETF" : "EQUITY",
        nation: String(x.nationCode),
      }))
      .slice(0, 8);
  } catch {
    void recordApiCall("naver", "usSearch", "failed");
    return [];
  }
}

async function searchYahoo(q: string): Promise<UsSearchResult[]> {
  try {
    const res = await fetch(
      `${SEARCH}?q=${encodeURIComponent(q)}&quotesCount=15&newsCount=0`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) },
    );
    void recordApiCall("yahoo", "search", res.ok ? "ok" : "failed");
    const j = (await res.json()) as {
      quotes?: { symbol?: string; shortname?: string; longname?: string; exchange?: string; quoteType?: string }[];
    };
    return (j.quotes ?? [])
      .filter((x) => x.symbol && OK_EXCHANGES.has(String(x.exchange)))
      .map((x) => ({
        symbol: String(x.symbol),
        name: String(x.shortname ?? x.longname ?? x.symbol),
        exchange: String(x.exchange),
        type: String(x.quoteType ?? ""),
      }))
      .slice(0, 10);
  } catch {
    void recordApiCall("yahoo", "search", "failed");
    return [];
  }
}

export async function searchUs(query: string): Promise<UsSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  /*
   * 둘 다 물어서 합친다 — 네이버(한글 이름·아시아)가 앞, 야후(영문·유럽)가 뒤.
   * 같은 심볼이 양쪽에서 오면 네이버 것(한글 이름)을 남긴다 — 담을 때 그 이름이
   * 그대로 표시 이름이 된다.
   */
  const [naver, yahoo] = await Promise.all([searchNaver(q), searchYahoo(q)]);
  const seen = new Set<string>();
  const out: UsSearchResult[] = [];
  for (const r of [...naver, ...yahoo]) {
    if (seen.has(r.symbol)) continue;
    seen.add(r.symbol);
    out.push(r);
  }
  return out.slice(0, 12);
}

export interface UsQuoteRow {
  symbol: string;
  name: string;
  price: number | null;
  changeRate: number | null;
  /** 담은 가격 대비 */
  returnRate: number | null;
  addedPrice: number | null;
  memo: string;
  /** 정규장 전/중/후 — Yahoo 가 알려주는 시장 상태 */
  marketState: string | null;
  /** Yahoo 가 알려준 체결 시각(ms) */
  quotedAt: number | null;
  error: string | null;
  // ---- 아래는 한국투자증권만 주는 값이다 (야후엔 없다) ----
  /** 원화 환산가 */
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
  /** 시가·고가·저가 */
  open: number | null;
  high: number | null;
  low: number | null;
  /** 한투가 알려준 장 상태 ("장중(실시간)" 등) */
  state: string | null;
  /*
   * 미국 주간거래(오버나이트).
   *
   * **프리마켓이 아니다.** 미 동부 프리마켓(04:00~09:30 ET)은 한국 밤이라 우리가 볼 때는
   * 이미 끝나 있다. 이건 **한국 낮에 열리는 세션**이고, 국내장이 돌아가는 동안 움직이는
   * 미국 가격은 이것뿐이다 — 그래서 "지금 미국이 어디로 가나"를 보려면 이걸 봐야 한다.
   * 미국 종목만 있다(일본·홍콩·유럽은 이런 세션이 없다).
   */
  /**
   * 애프터장(미 동부 16:00~20:00) 체결가.
   *
   * 한투가 정규장 마감 뒤에도 갱신해 주는 그 값이다. 예전엔 이걸 **주 등락률 자리**에
   * 그냥 써서, 화면 숫자가 그날의 정규장 등락률이 아니었다. 이제 자리를 옮겨
   * 괄호에 따로 보여 준다 — 괄호는 **지금 도는 다른 세션**을 뜻한다.
   */
  afterPrice: number | null;
  afterChangeRate: number | null;
  dayPrice: number | null;
  dayChangeRate: number | null;
  /** 주간거래 거래량. 0이면 아직 아무도 안 샀다는 뜻이라 값을 믿으면 안 된다 */
  dayVolume: number | null;
  /** 통화 — 나라가 섞이면 78.89 가 달러인지 엔인지 알 수 없다 */
  currency: string | null;
  country: string | null;
  flag: string | null;
  /** 어디서 받은 값인가 */
  source: "hantoo" | "yahoo";
}

/**
 * 시세를 한 번에 받아 온다.
 *
 * 종목마다 따로 부르면 40종목에 40회다. Yahoo 차트 API 는 종목당 한 번이지만,
 * **동시에 6개씩** 묶어 돌려서 전체 대기 시간을 줄인다. 하나 실패해도 나머지는 나온다 —
 * 미국 시세는 없는 종목·상장폐지가 섞이기 쉬워서 전부 아니면 무로 두면 화면이 자주 빈다.
 */
interface Quote {
  price: number | null;
  changeRate: number | null;
  state: string | null;
  /** Yahoo 가 알려주는 **체결 시각**(ms). "이 값이 언제 것인가"의 답 */
  quotedAt: number | null;
  error: string | null;
  /**
   * **야후가 이미 주던 값들** (2026-11-30).
   *
   * 한투가 못 주는 종목(일본·유럽)은 여기로 떨어지는데, 그 줄은 **원화·52주·거래량·강도·봉이
   * 통째로 비었다.** 「한국투자증권만 주는 값이라」라고 화면에 적어 뒀는데 — 절반만 맞았다.
   * 원화(환율이 필요하다)와 체결강도는 정말 한투 것이지만, **시·고·저·52주·통화는 이
   * 응답(`chart?range=1d&interval=1d`)의 `meta` 에 처음부터 들어 있었다.** 안 읽었을 뿐이다.
   *
   * 조회가 **하나도 안 는다** — 같은 응답에서 몇 칸 더 꺼내는 것이다.
   */
  open: number | null;
  high: number | null;
  low: number | null;
  base: number | null;
  volume: number | null;
  high52: number | null;
  low52: number | null;
  currency: string | null;
}

/** 값이 하나도 없는 시세 — 실패 줄을 만들 때 쓴다 */
const EMPTY_QUOTE: Quote = {
  price: null,
  changeRate: null,
  state: null,
  quotedAt: null,
  error: null,
  open: null,
  high: null,
  low: null,
  base: null,
  volume: null,
  high52: null,
  low52: null,
  currency: null,
};

async function quoteOne(symbol: string): Promise<Quote> {
  try {
    const res = await fetch(`${CHART}/${encodeURIComponent(symbol)}?range=1d&interval=1d`, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    void recordApiCall("yahoo", "chart", res.ok ? "ok" : "failed");
    const j = (await res.json()) as {
      chart?: {
        result?: {
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            marketState?: string;
            regularMarketTime?: number;
            regularMarketDayHigh?: number;
            regularMarketDayLow?: number;
            regularMarketVolume?: number;
            fiftyTwoWeekHigh?: number;
            fiftyTwoWeekLow?: number;
            currency?: string;
          };
          indicators?: { quote?: { open?: (number | null)[] }[] };
        }[];
      };
    };
    const r0 = j.chart?.result?.[0];
    const m = r0?.meta;
    if (!m?.regularMarketPrice) {
      return { ...EMPTY_QUOTE, error: "시세 없음" };
    }
    const prev = m.chartPreviousClose ?? m.previousClose ?? null;
    /*
     * 시가는 `meta` 에 없다 — 하루짜리 봉의 `indicators.quote[0].open` 첫 칸이 그것이다.
     * 없으면 null 로 둔다. 시가가 없으면 화면이 봉을 안 그린다(없는 값을 지어내지 않는다).
     */
    const open = r0?.indicators?.quote?.[0]?.open?.find((x) => typeof x === "number") ?? null;
    return {
      price: m.regularMarketPrice,
      changeRate: prev ? ((m.regularMarketPrice - prev) / prev) * 100 : null,
      // marketState 는 안 올 때가 많다. 없으면 없는 대로 두고 시각으로 판단하게 한다
      state: m.marketState ?? null,
      quotedAt: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
      error: null,
      open,
      high: m.regularMarketDayHigh ?? null,
      low: m.regularMarketDayLow ?? null,
      base: prev,
      volume: m.regularMarketVolume ?? null,
      high52: m.fiftyTwoWeekHigh ?? null,
      low52: m.fiftyTwoWeekLow ?? null,
      currency: m.currency ?? null,
    };
  } catch {
    void recordApiCall("yahoo", "chart", "failed");
    return { ...EMPTY_QUOTE, error: "조회 실패" };
  }
}

const cache = new Map<string, { at: number; data: Quote }>();
const TTL_MS = 60_000;
/**
 * **프리장·애프터장에는 캐시를 짧게** (2026-09-08 — 벤티지 "해외주식 갱신주기가 왜케 느리냐").
 *
 * 화면은 두 겹으로 돈다: 야후 spark 을 3초로 덮는 **빠른 겹**과, 한투 종목별 조회인 이 **본
 * 시세**. 그런데 spark 은 **프리·애프터 봉을 안 준다** — 실측(2026-09-08 09:37 ET):
 *
 *     spark ?range=1d&interval=1m  → 첫 점이 09:30:00 ET (정규장 개장)
 *     chart ?includePrePost=true   → 첫 점이 04:00:00 ET (프리장부터)
 *
 * 그래서 프리장 동안 빠른 겹은 **아무 일도 안 한다.** 화면에 남는 것은 이 60초 캐시뿐이라
 * 값이 최대 1분 묵는다. 그 시간대에는 캐시를 15초로 줄인다 — 한투는 그때도 「무료실시간」으로
 * 값을 주고 있으니 창구가 없는 게 아니라 **우리가 안 물어본 것**이었다.
 *
 * 정규장은 60초 그대로다(빠른 겹이 3초로 덮으니 더 줄일 이유가 없다). 마감 뒤도 60초.
 * spark 을 chart 로 갈아타는 길은 막혔다 — chart 는 **한 요청에 한 종목**이라 30종목이면
 * 3초마다 30콜이 되고, 배치+프리장을 같이 주는 v7/quote 는 **401**이다(둘 다 실측).
 */
const SIDE_TTL_MS = 15_000;

/** 프리장(04:00~09:30 ET)이나 애프터장(16:00~20:00 ET)인가 — 그때만 캐시를 짧게 */
function usSideSession(now = new Date()): boolean {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(parts.weekday));
  if (day === 0 || day === 6) return false;
  const mins = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  const pre = mins >= 4 * 60 && mins < 9 * 60 + 30;
  const post = mins >= 16 * 60 && mins < 20 * 60;
  return pre || post;
}
/**
 * **실패는 짧게만 기억한다** (2026-08-28).
 *
 * 종목을 잇달아 담으면 야후가 뒤쪽 몇 개를 막는다(429·빈 응답). 그때 돌아온
 * `price: null` 을 성공과 똑같이 60초 캐시했더니 — **화면에 빈 줄이 1분간 굳었다.**
 * 새로고침해도 캐시가 살아 있어 「칸은 생겼는데 아무것도 안 보이는」 상태가 됐다.
 * (누르면 상세는 떴다 — 그쪽은 다른 경로라 멀쩡했고, 그래서 더 헷갈렸다)
 *
 * 실패는 5초만 잡아 둔다: 다음 폴링(장중 15초)에서 곧바로 다시 물어보되,
 * 한 번의 실패로 같은 초에 몰려 재요청하는 일은 막는다.
 */
const FAIL_TTL_MS = 5_000;

/**
 * **도쿄가 열려 있나** (2026-12-02 — 벤티지: "일본은 지금 장중인데 왜케 업데이트가 느려").
 *
 * 캐시 길이를 정하는 자리가 `usSideSession()` **하나뿐**이었다. 그건 미국 프리·애프터만
 * 아는 함수라, **도쿄 장중에는 아무 데도 안 걸려 60초로 떨어졌다.** 미국 정규장이
 * 60초여도 괜찮은 까닭은 3초짜리 빠른 겹이 덮기 때문인데, **그 겹은 미국 전용**이다.
 * 그래서 일본 종목만 1분마다 움직이는 것처럼 보였다.
 *
 * TSE 는 09:00~11:30 · 12:30~15:30(2024-11-05 부터 30분 연장) 이고, JST 는 KST 와 같은 +9 라 한국 시각 그대로 쓴다.
 * 점심시간(11:30~12:30)은 체결이 없으므로 짧게 물을 까닭이 없다 — 빼 둔다.
 */
function jpSession(now = new Date()): boolean {
  const k = new Date(now.getTime() + 9 * 3600_000);
  const day = k.getUTCDay();
  if (day === 0 || day === 6) return false;
  const m = k.getUTCHours() * 60 + k.getUTCMinutes();
  return (m >= 9 * 60 && m < 11 * 60 + 30) || (m >= 12 * 60 + 30 && m < 15 * 60 + 30);
}

/** 일본·홍콩·중국처럼 **야후로 받는 아시아 종목**인가 — 접미로 가른다 */
function isJpSym(sym: string): boolean {
  return /\.(T|HK|SS|SZ)$/i.test(sym);
}

/**
 * 이 시세를 캐시에서 계속 쓸 수 있나 — 실패한 것은 훨씬 빨리 만료된다.
 *
 * ⚠️ **종목마다 다르다.** 전에는 미국 시간표 하나로 전부 정했는데, 그러면 도쿄 장중에
 * 일본 종목이 60초로 굳는다. 제 시장이 열려 있는 종목은 짧게 본다.
 */
function fresh(sym: string, hit: { at: number; data: Quote } | undefined): boolean {
  if (!hit) return false;
  const short = isJpSym(sym) ? jpSession() : usSideSession();
  const ttl = hit.data.price === null ? FAIL_TTL_MS : short ? SIDE_TTL_MS : TTL_MS;
  return Date.now() - hit.at < ttl;
}

/**
 * 미국 정규장이 열려 있나 (평일 09:30~16:00 ET).
 * 서머타임은 직접 세지 않는다 — 시간대 데이터가 대신 계산해 준다.
 */
function usRegularOpen(now = new Date()): boolean {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(parts.weekday));
  if (day === 0 || day === 6) return false;
  const mins = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

/*
 * 정규장 종가 캐시.
 *
 * **장이 닫힌 뒤엔 이 값이 안 변한다.** 그런데 일반 시세 캐시(60초)를 쓰면 111종목을
 * 1분마다 다시 받게 된다. 따로 두고 길게 잡는다.
 */
interface CloseRow {
  /** 마지막 정규장 종가 */
  price: number;
  /** 그 종가의 전일 대비 */
  rate: number | null;
  /** 프리·애프터 마지막 체결 — 없으면 null */
  side: { price: number; at: number } | null;
}
const closeCache = new Map<string, CloseRow & { at: number }>();
const CLOSE_TTL_MS = 15 * 60_000;
/*
 * 프리·애프터가 도는 동안에는 짧게 — 그 값은 계속 움직인다.
 *
 * ⚠️ 위의 `SIDE_TTL_MS`(15초)와 **다른 값이다.** 그쪽은 빠른 시세(가벼운 spark)용이고,
 * 이건 **분봉 한 벌**이라 15초마다 전 종목을 다시 받으면 감당이 안 된다. 괄호에 뜨는
 * 시간외 값이 1분 늦는 건 견딜 만하다.
 *
 * 프리·애프터인지 가리는 건 바로 위 `usSideSession()` 을 그대로 쓴다 — 같은 시간표를
 * 두 벌로 만들면 언젠가 어긋난다.
 */
const CLOSE_SIDE_TTL_MS = 60_000;

/**
 * **정규장 종가 + 프리·애프터 마지막 체결을 한 번에** (2026-11-12).
 *
 * 벤티지: "증권 플러스는 엔비디아 애프터장 계속나오는데 내껀 왜이러는데"
 *
 * ## 한투가 애프터를 안 준다
 *
 * 2026-08-20 실측 주석은 「한투는 정규장이 끝난 뒤에도 `last` 를 애프터장 체결가로
 * 계속 갱신한다」였다. **지금은 아니다.** 11/12 ET 19:23 실측:
 *
 *     NVDA  한투 = 야후 정규장 종가 173.73  (애프터 158.78, −8.6% 인데)
 *     증권플러스 159.33 / −8.29%  ← 애프터를 제대로 보여 준다
 *
 * 한투 값이 종가와 같으니 「시간외 체결 없음」으로 눌렸고, 표 머리에는 폴백 문자열
 * 「(시간외)」만 남아 **정규장 종가에 시간외 딱지를 붙인 꼴**이 됐다. 빈칸보다 나쁘다 —
 * 애프터에 −8% 인 종목이 +2.9% 로 보였다.
 *
 * 한투의 「주간거래」(BAQ·BAY·BAA)는 **미국 오버나이트**(한국 낮)지 애프터장이 아니다.
 * 그 칸으로는 못 메운다.
 *
 * ## 야후 분봉이 준다 — 조회는 안 늘어난다
 *
 * `includePrePost=true` 로 1분봉을 받으면 **meta 에 정규장 종가**가 있고 **16:00 뒤
 * 봉에 애프터**가 있다. 정규장 종가를 받으려고 어차피 종목당 한 번 부르고 있었으므로
 * 그 호출을 이걸로 바꾸면 끝이다.
 *
 * ⚠️ 분봉은 하루치 ~960봉이라 일봉보다 무겁다(이 서버는 OOM 이력이 있다). 그래서
 * **프리·애프터가 도는 동안만** 분봉을 받고, 그 밖에는 예전처럼 일봉 한 줄을 받는다.
 */
async function extendedOne(symbol: string): Promise<{ price: number | null; rate: number | null; side: { price: number; at: number } | null }> {
  const res = await fetch(`${CHART}/${encodeURIComponent(symbol)}?range=1d&interval=1m&includePrePost=true`, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  void recordApiCall("yahoo", "chart:prepost", res.ok ? "ok" : "failed");
  const j = (await res.json()) as {
    chart?: {
      result?: {
        meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
        timestamp?: number[];
        indicators?: { quote?: { close?: (number | null)[] }[] };
      }[];
    };
  };
  const r = j.chart?.result?.[0];
  const m = r?.meta;
  if (!m?.regularMarketPrice) return { price: null, rate: null, side: null };
  const prev = m.chartPreviousClose ?? m.previousClose ?? null;
  const rate = prev && prev > 0 ? (m.regularMarketPrice / prev - 1) * 100 : null;

  /*
   * **정규장 밖의 마지막 봉**을 고른다. 프리장이면 09:30 앞쪽, 애프터장이면 16:00 뒤쪽이
   * 그 자리다 — 지금이 어느 쪽인지 따로 묻지 않고 **정규장 시간대만 건너뛴다.**
   * 그러면 한 가지 규칙으로 둘 다 잡힌다.
   */
  const ts = r?.timestamp ?? [];
  const close = r?.indicators?.quote?.[0]?.close ?? [];
  let side: { price: number; at: number } | null = null;
  for (let i = 0; i < ts.length; i += 1) {
    const c = close[i];
    if (c == null || !Number.isFinite(c)) continue;
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false })
        .formatToParts(new Date(ts[i] * 1000))
        .map((x) => [x.type, x.value]),
    );
    const mins = (Number(p.hour) % 24) * 60 + Number(p.minute);
    const regular = mins >= 9 * 60 + 30 && mins < 16 * 60;
    if (!regular) side = { price: c, at: ts[i] * 1000 };
  }
  /* 종가와 같으면 시간외 체결이 없었던 것이다 — 같은 값을 두 번 보여 주지 않는다 */
  if (side && Math.abs(side.price - m.regularMarketPrice) < 1e-9) side = null;
  return { price: m.regularMarketPrice, rate, side };
}

/**
 * 마지막 **정규장 종가**를 야후에서 받는다.
 *
 * ## 왜 필요한가 (2026-08-20 실측)
 *
 * 한투는 정규장이 끝난 뒤에도 `last` 를 **애프터장 체결가**로 계속 갱신한다.
 * 그 값을 전일 종가와 견주면 화면에 뜨는 등락률이 **그날의 정규장 등락률이 아니다.**
 *
 *   NVDA  전일 219.74 · 정규장 종가 217.56 · 한투 218.70
 *         정규장 등락 −0.99% 인데 화면엔 −0.47% 로 떴다
 *   AMZN  정규장 +2.46% 인데 화면엔 +2.98%
 *
 * 야후 `regularMarketPrice` 는 이름 그대로 정규장 값이라 여기서만 쓴다.
 * **장 중에는 부르지 않는다** — 그때는 한투 값이 곧 정규장 값이다.
 */
async function regularCloses(symbols: string[]): Promise<Map<string, CloseRow>> {
  const out = new Map<string, CloseRow>();
  const need: string[] = [];
  /* 프리·애프터가 도는 동안에는 짧게 — 옆값이 계속 움직인다. 그 밖엔 종가라 안 변한다 */
  const ttl = usSideSession() ? CLOSE_SIDE_TTL_MS : CLOSE_TTL_MS;
  for (const sym of symbols) {
    const hit = closeCache.get(sym);
    if (hit && Date.now() - hit.at < ttl) out.set(sym, { price: hit.price, rate: hit.rate, side: hit.side });
    else need.push(sym);
  }
  /*
   * **종가는 묶음으로 받는다** (2026-12-23 — 벤티지: "해외 시세 갱신 … 처음에 들어갔을 때 … 너무 느려").
   * 종목마다 1분봉(하루 960개)을 한 번씩 부르던 것이 한 바퀴를 20~30초로 만들었다. spark 는 20종목씩 묶여 162종목이
   * 1초고, 마지막 값·전일 종가가 여태 쓰던 값과 161/162 같았다(프리장 실측). 못 준 종목만 예전 길로 간다.
   */
  const batch = await usFastQuotes(need).catch(() => new Map<string, { price: number; changeRate: number | null }>());
  const left: string[] = [];
  for (const sym of need) {
    const q = batch.get(sym);
    if (!q || q.changeRate === null) {
      left.push(sym);
      continue;
    }
    /* spark 값에는 부동소수 찌꺼기(134.92999…)가 붙을 수 있다 — 한투 값과 견주므로 털어 낸다 */
    const row = { price: Math.round(q.price * 1e4) / 1e4, rate: q.changeRate, side: null };
    closeCache.set(sym, { at: Date.now(), ...row });
    out.set(sym, row);
  }
  for (let i = 0; i < left.length; i += 6) {
    await Promise.all(
      left.slice(i, i + 6).map(async (sym) => {
        const q = await quoteOne(sym).catch(() => null);
        if (!q || q.price === null) return;
        const row = { price: q.price, rate: q.changeRate, side: null };
        closeCache.set(sym, { at: Date.now(), ...row });
        out.set(sym, row);
      }),
    );
  }
  return out;
}

/** 한투 값이 정규장 종가와 같은가 — 같으면 시간외 체결을 안 준 것이다 */
function sameAsClose(price: number, close: number): boolean {
  return Math.abs(price - close) < Math.min(0.004, close * 5e-5);
}

/**
 * 한투가 시간외 값을 **안 준 종목만** 야후 분봉에서 뽑는다 (2026-12-23). 전엔 전 종목에 대고 불렀는데,
 * 지금은 한투가 대부분 준다(프리장 실측 162종목 중 안 준 것은 거래가 뜸한 ETF 스무 개 남짓).
 */
const sideCache = new Map<string, { at: number; side: CloseRow["side"] }>();
async function yahooSides(symbols: string[]): Promise<Map<string, CloseRow["side"]>> {
  const out = new Map<string, CloseRow["side"]>();
  if (!usSideSession()) return out;
  const need = symbols.filter((sym) => {
    const hit = sideCache.get(sym);
    if (!hit || Date.now() - hit.at >= CLOSE_SIDE_TTL_MS) return true;
    out.set(sym, hit.side);
    return false;
  });
  for (let i = 0; i < need.length; i += 6) {
    await Promise.all(
      need.slice(i, i + 6).map(async (sym) => {
        const q = await extendedOne(sym).catch(() => null);
        if (!q) return;
        sideCache.set(sym, { at: Date.now(), side: q.side });
        out.set(sym, q.side);
      }),
    );
  }
  return out;
}

export interface UsWatchResult {
  groups: {
    id: string;
    name: string;
    memo: string;
    changeRate: number | null;
    rising: number;
    falling: number;
    stocks: UsQuoteRow[];
  }[];
  /**
   * 이 화면 전체의 기준.
   *
   * "실시간인가"에 답하려면 두 시각이 다 있어야 한다 —
   *   quotedAt  = 거래소에서 마지막으로 체결된 시각 (Yahoo 가 알려준 것)
   *   fetchedAt = 우리가 그걸 받아온 시각
   * 둘이 벌어져 있으면 장이 닫혔거나 지연된 것이다.
   */
  quotedAt: number | null;
  fetchedAt: number;
  /**
   * **어느 출처로 채웠나** (2026-11-07 — 벤티지: "얜 왜 옆에 봉 이런거 또 안나오냐" +
   * "아무것도 안바꼈는데?").
   *
   * 원화·52주·거래량·강도·봉은 **한투만 준다.** 그 줄들이 비었다는 건 한투가 아니라
   * 야후로 채워졌다는 뜻인데, 아래 `hantooUsQuotes` 의 실패를 `catch(() => new Map())`
   * 로 **통째로 삼키고 있어서** 왜 그런지 알 길이 없었다. 로컬에서는 5/5 다 오는데
   * 미니PC 화면만 비어 있었고, 흔적이 없으니 추측밖에 할 수 없었다.
   *
   * 그래서 셈을 실어 보낸다 — 화면이 「한투 n · 야후 n」을 적는다. 다음 새로고침 한 번에
   * 「한투가 통째로 실패」인지 「몇 줄만 못 찾음」인지 갈린다.
   */
  source: { hantoo: number; yahoo: number; total: number; error: string | null };
}

/** 한투가 준 값 중 화면에 쓸 것만 골라 담는다 */
function toExtra(h: {
  wonPrice: number | null;
  volume: number | null;
  prevVolume: number | null;
  pos52: number | null;
  high52: number | null;
  low52: number | null;
  power: number | null;
  base: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  state: string | null;
  currency: string | null;
  country: string | null;
  flag: string | null;
}, source: "hantoo" | "yahoo" = "hantoo") {
  return {
    wonPrice: h.wonPrice,
    // 오늘이 평소보다 붐비는지. 100이면 어제와 같다
    volumeVsPrev:
      h.volume !== null && h.prevVolume !== null && h.prevVolume > 0
        ? (h.volume / h.prevVolume) * 100
        : null,
    pos52: h.pos52,
    high52: h.high52,
    low52: h.low52,
    power: h.power,
    /*
     * **전일 종가** (2026-11-07) — 봉을 그리려면 기준선이 있어야 한다. `changeRate` 로
     * 역산할 수도 있지만 등락률은 소수 둘째 자리라 되돌리면 값이 조금 어긋난다.
     * 한투가 `base` 로 그대로 주므로 지어내지 않고 실어 보낸다.
     */
    base: h.base,
    open: h.open,
    high: h.high,
    low: h.low,
    state: h.state,
    currency: h.currency,
    country: h.country,
    flag: h.flag,
    /*
     * ⚠️ **출처는 받아서 적는다** (2026-11-30). 예전엔 `"hantoo"` 가 박혀 있었다 —
     * 이 함수를 한투만 불렀기 때문이다. 이제 야후로 떨어진 줄도 여기를 지나므로,
     * 박아 두면 **화면이 「몇 종목이 야후로 채워졌나」를 0 이라고 말한다.**
     * 값이 왜 비는지 설명하던 그 문구가 통째로 거짓이 된다.
     */
    source,
  };
}

const EMPTY_EXTRA = {
  wonPrice: null,
  volumeVsPrev: null,
  pos52: null,
  high52: null,
  low52: null,
  power: null,
  base: null,
  open: null,
  high: null,
  low: null,
  state: null,
  currency: null,
  country: null,
  flag: null,
  source: "yahoo" as const,
};

let dayShot: { at: number; key: string; data: Awaited<ReturnType<typeof hantooUsDayQuotes>> } | null = null;

async function buildGroups(force: boolean): Promise<UsWatchResult> {
  const groups = await readAll();
  const symbols = [...new Set(groups.flatMap((g) => g.stocks.map((s) => s.symbol)))];

  /*
   * **한투를 먼저 쓰고, 안 되는 것만 야후로 메운다.**
   *
   * 한투는 한 번에 10종목이라 40종목이 4번이면 끝난다(야후는 40번이었다). 게다가
   * 원화환산가·52주·체결강도처럼 야후가 안 주던 값이 같이 온다.
   *
   * 그래도 야후를 지우진 않는다 — 한투에 없는 티커(신규 상장, ADR 일부)가 있고,
   * 키가 안 꽂힌 상태에서도 화면이 살아 있어야 한다.
   */
  /*
   * ⚠️ 실패를 **삼키지 않는다.** 예전엔 `catch(() => new Map())` 뿐이라, 한투가 통째로
   * 죽어도 화면엔 그냥 빈 칸만 남고 로그에 한 줄도 없었다. 야후로 살아남는 것은 그대로
   * 두되(그게 이 폴백의 뜻이다) **왜 넘어갔는지는 적는다.**
   */
  let hantooError: string | null = null;
  const hantoo = await hantooUsQuotes(symbols).catch((e: unknown) => {
    hantooError = e instanceof Error ? e.message : String(e);
    console.warn(`[usWatch] 한투 해외 시세 실패 — ${hantooError} (야후로 메웁니다, ${symbols.length}종목)`);
    return new Map();
  });
  const extra = new Map<string, ReturnType<typeof toExtra>>();
  const quotes = new Map<string, Awaited<ReturnType<typeof quoteOne>>>();

  /*
   * 미국 주간거래(오버나이트)를 같이 받는다.
   *
   * 정규장 조회 **뒤에** 부른다 — 티커가 어느 거래소 것인지 그때 채워지고,
   * 주간거래 거래소(BAQ·BAY·BAA)는 그 지도를 보고 정한다.
   * 실패해도 그냥 비워 둔다. 있으면 좋은 값이지 없으면 안 되는 값이 아니다.
   */
  /*
   * 주간거래가 **안 도는 시간**(프리·정규·애프터)엔 그 값이 안 변한다 — 10분에 한 번이면 된다 (2026-12-23).
   * 매번 같이 받느라 한투 조회가 두 배(17 → 34건, 초당 2.5건 줄에서 7초 더)였다.
   */
  const dayMoving = !usRegularOpen() && !usSideSession();
  if (!dayShot || dayShot.key !== symbols.join(",") || dayMoving || Date.now() - dayShot.at > 10 * 60_000) {
    const got = await hantooUsDayQuotes(symbols).catch(() => new Map());
    /* 빈손이면 10분 굳히지 않는다 — 다음 바퀴에 다시 묻는다 */
    dayShot = { at: got.size > 0 ? Date.now() : 0, key: symbols.join(","), data: got };
  }
  const dayQuotes = dayShot.data;

  /*
   * 정규장이 닫혀 있으면 **정규장 종가를 따로 받는다.**
   * 한투 `last` 는 그 시간엔 애프터장 체결가라 「오늘 등락률」 자리에 쓸 수 없다.
   */
  const closed = !usRegularOpen();
  /*
   * ⚠️ **미국 시간표는 미국 종목에만** (2026-12-21 — 벤티지: "일본은 지금 정규장인데 표시가 왜이래").
   * 도쿄 장중에도 「미국 정규장이 닫혔다」로 일본 종목까지 이 길을 탔다. 그러면 한투가 준 **도쿄
   * 실시간 값이 「직전 애프터장」 칸으로 밀려나고**, 앞자리엔 야후의 어제 종가가 앉았다. 일본·홍콩·
   * 중국에는 애프터장이 없다 — 한투 값이 곧 그 장의 값이다.
   */
  const closes = closed
    ? await regularCloses(symbols.filter((s) => !isJpSym(s))).catch(() => new Map())
    : new Map();

  const sides = await yahooSides(
    symbols.filter((sym) => {
      const p = hantoo.get(sym)?.price ?? null;
      const rc = closes.get(sym);
      return p !== null && rc?.price != null && sameAsClose(p, rc.price);
    }),
  );

  const after = new Map<string, { price: number; rate: number | null }>();
  const missing: string[] = [];
  for (const sym of symbols) {
    const h = hantoo.get(sym);
    if (h && h.price !== null) {
      const rc = isJpSym(sym) ? undefined : closes.get(sym);
      if (rc) {
        /*
         * 한투가 준 값은 정규장이 아니라 시간외다 — 자리를 옮겨 따로 보여 준다.
         *
         * ⚠️ 등락률은 **정규장 종가 대비로 다시 센다** (2026-08-26 — 「애프터에서
         * 얼마 빠졌는지가 핵심인데 정규장이랑 합친 값이 보인다」).
         * 한투 h.changeRate 는 **전일 종가 대비**라 정규장 등락과 애프터 등락이
         * 섞인 값이다. 괄호는 「이 세션에서 얼마 움직였나」를 말해야 하므로
         * 기준을 정규장 종가(rc.price)로 바꾼다. 프리장일 때도 rc 는 직전 정규장
         * 종가라 같은 식이 맞다.
         */
        /*
         * **한투가 주면 한투, 안 주면 야후** (2026-11-12).
         *
         * 2026-08-20 에는 한투 `last` 가 애프터 체결가였다(그 실측이 이 함수의 머리말에
         * 있다). **지금은 종가와 같은 값이 온다** — 그러면 아래 조건이 거짓이 되어 시간외
         * 칸이 통째로 비고, 표 머리에는 폴백 「(시간외)」만 남는다. 정규장 종가에 시간외
         * 딱지를 붙인 꼴이라 **빈칸보다 나쁘다**(애프터 −8.6% 가 +2.9% 로 보였다).
         *
         * 한투를 버리지는 않는다 — 다시 주기 시작하면 그쪽이 더 빠르다. 한투 값이 종가와
         * 같을 때만 야후 분봉에서 뽑은 값(`rc.side`)으로 메운다.
         */
        const hantooSide = sameAsClose(h.price, rc.price) ? null : h.price;
        const sidePrice = hantooSide ?? sides.get(sym)?.price ?? null;
        if (sidePrice !== null) {
          after.set(sym, {
            price: sidePrice,
            rate: rc.price > 0 ? (sidePrice / rc.price - 1) * 100 : null,
          });
        }
        quotes.set(sym, {
          ...EMPTY_QUOTE,
          price: rc.price,
          changeRate: rc.rate,
          state: h.state,
        });
      } else {
        quotes.set(sym, {
          ...EMPTY_QUOTE,
          price: h.price,
          changeRate: h.changeRate,
          state: h.state,
        });
      }
      extra.set(sym, toExtra(h));
    } else {
      missing.push(sym);
    }
  }

  for (let i = 0; i < missing.length; i += 6) {
    const chunk = missing.slice(i, i + 6);
    const got = await Promise.all(
      chunk.map(async (sym) => {
        const hit = cache.get(sym);
        if (!force && fresh(sym, hit)) return [sym, hit!.data] as const;
        const q = await quoteOne(sym);
        /*
         * 실패했는데 **직전에 성공한 값이 있으면 그걸 계속 쓴다.**
         * 잠깐 막힌 것 때문에 멀쩡히 보이던 시세가 빈칸이 되면 안 된다 —
         * 값이 조금 낡는 편이 사라지는 것보다 낫다.
         */
        if (q.price === null && hit?.data.price != null) {
          return [sym, hit.data] as const;
        }
        cache.set(sym, { at: Date.now(), data: q });
        return [sym, q] as const;
      }),
    );
    for (const [sym, q] of got) {
      quotes.set(sym, q);
      /*
       * **야후로 떨어진 줄도 봉을 그린다** (2026-11-30 — 벤티지: "일본종목들 아직도
       * 이러네? 봉도 없고").
       *
       * 여태 이 자리는 `quotes` 만 채우고 `extra` 는 비워 뒀다. 그래서 한투가 못 주는
       * 종목은 **시·고·저·52주·통화까지 통째로 빈칸**이었고, 화면은 그걸 「한국투자증권만
       * 주는 값」이라고 설명했다 — 절반만 맞는 말이었다. 원화(환율이 필요하다)와
       * 체결강도는 정말 한투 것이지만 나머지는 **야후 응답에 처음부터 있었다.**
       *
       * 한투가 이미 채운 줄은 건드리지 않는다(`extra.has`). 저쪽이 원화·강도까지 주므로
       * 더 두껍다 — 야후로 덮으면 있던 값이 사라진다.
       */
      if (!extra.has(sym) && q.price !== null) {
        extra.set(
          sym,
          toExtra({
            wonPrice: null,
            volume: q.volume,
            /* 전일 거래량은 이 응답에 없다 — 거래량비는 못 낸다. 0 으로 세면 거짓이 된다 */
            prevVolume: null,
            pos52:
              q.high52 !== null && q.low52 !== null && q.high52 > q.low52
                ? ((q.price - q.low52) / (q.high52 - q.low52)) * 100
                : null,
            high52: q.high52,
            low52: q.low52,
            power: null,
            base: q.base,
            open: q.open,
            high: q.high,
            low: q.low,
            state: q.state,
            currency: q.currency,
            country: null,
            flag: null,
          }, "yahoo"),
        );
      }
    }
  }

  const evaluated = groups.map((g) => {
    const stocks: UsQuoteRow[] = g.stocks.map((s) => {
      const q = quotes.get(s.symbol);
      return {
        symbol: s.symbol,
        name: s.name,
        price: q?.price ?? null,
        changeRate: q?.changeRate ?? null,
        returnRate:
          s.addedPrice && q?.price ? ((q.price - s.addedPrice) / s.addedPrice) * 100 : null,
        addedPrice: s.addedPrice,
        memo: s.memo,
        marketState: q?.state ?? null,
        quotedAt: q?.quotedAt ?? null,
        /*
         * **값이 없으면 이유를 반드시 남긴다** (2026-08-28).
         * 여기서 error 가 null 이면 화면은 「-」만 줄줄이 그려서 「칸은 생겼는데
         * 아무것도 안 보이는」 상태가 된다 — 고장인지 아직 못 받은 건지 구별이 안 된다.
         */
        error: q?.error ?? (q?.price == null ? "시세 못 받음 — 곧 다시 시도합니다" : null),
        ...(extra.get(s.symbol) ?? EMPTY_EXTRA),
        afterPrice: after.get(s.symbol)?.price ?? null,
        afterChangeRate: after.get(s.symbol)?.rate ?? null,
        dayPrice: dayQuotes.get(s.symbol)?.price ?? null,
        dayChangeRate: dayQuotes.get(s.symbol)?.changeRate ?? null,
        dayVolume: dayQuotes.get(s.symbol)?.volume ?? null,
      };
    });
    const rates = stocks.map((s) => s.changeRate).filter((x): x is number => x !== null);
    return {
      id: g.id,
      name: g.name,
      memo: g.memo,
      // 그룹 등락률은 단순평균 — 미국은 시총을 안 받아오므로 가중을 못 준다
      changeRate: rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : null,
      rising: rates.filter((r) => r > 0).length,
      falling: rates.filter((r) => r < 0).length,
      stocks,
    };
  });

  // 가장 최근 체결 시각을 화면 전체의 기준으로 삼는다
  const times = [...quotes.values()].map((q) => q.quotedAt).filter((x): x is number => x !== null);
  /*
   * 어느 출처로 채웠나 — `extra` 가 붙은 줄이 한투다(원화·52주·강도·봉이 거기서 온다).
   * 화면이 이 셈을 적는다. 자세한 사정은 `UsWatchResult.source`.
   */
  const hantooCount = evaluated.reduce(
    (n, g) => n + g.stocks.filter((s) => s.wonPrice !== null || s.power !== null || s.open !== null).length,
    0,
  );
  const totalCount = evaluated.reduce((n, g) => n + g.stocks.length, 0);
  return {
    groups: evaluated,
    quotedAt: times.length > 0 ? Math.max(...times) : null,
    fetchedAt: Date.now(),
    source: { hantoo: hantooCount, yahoo: totalCount - hantooCount, total: totalCount, error: hantooError },
  };
}

/*
 * ─────────────────────────────────────────────────────────────────────────
 * 캐시 — 이게 없어서 화면이 17초·71초·37초씩 걸렸다.
 *
 * 원인이 둘 겹쳤다.
 *
 *   1) **캐시가 아예 없었다.** 메뉴에 들어갈 때마다 163종목을 처음부터 다 받았다.
 *      한투는 초당 2.5건이라 10종목씩 14묶음이면 그것만 6초, 야후 32종목이 더 붙는다.
 *   2) **그게 겹쳐서 쌓였다.** 5초마다 자동 갱신이 도는데 한 바퀴가 6초 넘게 걸리니,
 *      끝나기 전에 다음 것이 또 들어와 유량 대기줄에 줄줄이 밀렸다. 두 번째 요청이
 *      71초가 된 이유다 — 앞의 것들이 다 빠질 때까지 기다린 것이다.
 *
 * 그래서 관심종목 표(watchTracking)와 같은 방식으로 바꾼다.
 *
 *   · **낡은 값이라도 먼저 준다** — 화면은 기다리지 않는다
 *   · **한 번에 한 바퀴만 돈다** — 이미 돌고 있으면 새로 시작하지 않는다
 *   · **디스크에 남긴다** — 서버를 재시작해도 처음부터 다시 받지 않는다
 */

const CACHE_FILE = join(DATA_DIR, "usWatchCache.json");
/*
 * 이보다 오래되면 뒤에서 새로 받는다.
 *
 * 163종목이면 한 바퀴가 6~8초다(한투 초당 2.5건이 한계). 그보다 짧게 잡아 봐야
 * 한 번에 한 바퀴만 도니 의미가 없고, 길게 잡으면 장중에 값이 늙는다. 딱 그 언저리로 둔다.
 */
const FRESH_MS = 10_000;

/**
 * 캐시에 **원본 파일의 수정시각**을 같이 적어 둔다.
 *
 * 처음엔 화면에서 종목을 담고 뺄 때만 캐시를 버렸는데, 그게 모자랐다 —
 * **파일이 밖에서 바뀌는 경우**를 빠뜨렸다. 미니PC 에 새 목록을 파일로 깔았더니
 * 디스크에 남은 옛 캐시가 계속 나왔고, 서버를 재시작해도 그대로였다(디스크에 남으니까).
 *
 * 이제 파일의 mtime 이 캐시가 만들어질 때와 다르면 낡은 것으로 본다.
 */
let shot: { at: number; mtime: number; data: UsWatchResult } | null = null;

async function watchlistMtime(): Promise<number> {
  try {
    return (await stat(FILE)).mtimeMs;
  } catch {
    return 0;
  }
}
let building: Promise<UsWatchResult> | null = null;

async function loadCache(): Promise<void> {
  if (shot) return;
  try {
    const raw = JSON.parse(await readFile(CACHE_FILE, "utf-8")) as {
      at: number;
      mtime: number;
      data: UsWatchResult;
    };
    if (raw?.data?.groups) shot = raw;
  } catch {
    /* 없으면 처음부터 받는다 */
  }
}

function rebuild(force: boolean): Promise<UsWatchResult> {
  if (building) return building;
  /*
   * (2026-08-27) mtime 을 **시작 전에** 읽어 「끝난 뒤 mtime 을 옛 데이터에 박는」 굳음을 막았었다.
   * 그 방식은 안전했지만 한 번 더 받는 동안 화면에서 줄이 사라졌다 — 아래에서 원장과 구성을 맞추는
   * 것으로 바꿨다 (2026-09-23). 시작 시각 mtime 은 이제 안 쓴다.
   */
  building = buildGroups(force)
    .then(async (data) => {
      /*
       * **끝나기 전에 원장과 구성을 맞춘다** (2026-09-23 — 벤티지: "종목 검색하고 누르면 밑에 추가되고
       * 또 다른거 추가하려고 하면 안보이다가 나오고"). 빌드는 6~8초인데 `FRESH_MS` 가 8초라 화면이 폴링하는
       * 동안 재수집이 거의 늘 진행 중이다. 그 사이에 담으면: 담기는 캐시에 임시 줄을 꽂아 바로 보여 주는데,
       * 진행 중이던 빌드가 **담기 전 원장**으로 만든 결과를 여기서 통째로 덮어 — 방금 담은 줄이 **사라지고**,
       * 다음 폴링이 mtime 불일치를 보고 **막고 기다리는** 재수집(6~8초) 뒤에야 다시 나타났다.
       * 옛 주석의 「최악이라야 한 번 더 받는 것」은 그 한 번이 화면에선 「사라졌다 나타남」이었다.
       *
       * 이제 원장을 다시 읽어 빌드 결과에 없는 그룹·종목은 임시 줄로 끼우고, 원장에서 빠진 것은 뺀다.
       * 구성이 파일과 같아졌으니 mtime 도 **지금 것**을 새긴다. 끼운 줄이 있으면 시세를 채우러 한 번 더 돈다.
       */
      /* mtime 은 원장을 읽기 **전에** 잰다 — 그 사이 또 바뀌면 다음 조회가 불일치를 보고 다시 받는다(안전한 쪽) */
      const mtimeNow = await watchlistMtime();
      const patched = await reconcileWithLedger(data);
      shot = { at: Date.now(), mtime: mtimeNow, data };
      await mkdir(DATA_DIR, { recursive: true }).catch(() => undefined);
      await writeFile(CACHE_FILE, JSON.stringify(shot), "utf-8").catch(() => undefined);
      if (patched) setTimeout(() => void rebuild(false).catch(() => undefined), 500);
      return data;
    })
    .finally(() => {
      building = null;
    });
  return building;
}

/**
 * **기다리지 않는 조회** — 순서를 바꾼 직후에 쓴다 (2026-10-19).
 *
 * 벤티지: "순서 바꾸는 거는 바꾸고 나서 완료 누르면 바로 적용 안 되고 왜 페이지를
 * 새로고침해야 그때 적용되는지". 실측 — ▲ 한 번에 **PUT 응답이 12초**였다.
 *
 * 순서 라우트는 캐시를 그 자리에서 고쳐 「즉시 끝난다」고 적어 놓고, 마지막 줄에서
 * `evaluateGroups()` 를 불렀다. 그게 **진행 중인 재수집(164종목, 6~8초)에 붙잡힌다** —
 * 주석에도 적혀 있듯 재수집은 「거의 늘 진행 중」이다. 캐시를 안 버린 보람이 마지막
 * 한 줄에서 사라진 셈이다.
 *
 * 그 12초를 사람은 「안 먹었다」로 읽는다. 그래서 새로고침을 누르고, 그제서야 새 순서를
 * 본다 — 저장은 처음부터 돼 있었다.
 *
 * ⚠️ 여기서는 **mtime 을 안 본다.** 원장을 방금 고친 것이 우리 자신이고 그 결과를 이미
 * 캐시에 반영했으므로, 불일치를 이유로 기다릴 까닭이 없다. 캐시가 아예 없을 때만 받는다.
 */
export async function groupsNoWait(): Promise<UsWatchResult> {
  await loadCache();
  if (shot) {
    if (Date.now() - shot.at > FRESH_MS) void rebuild(false).catch(() => undefined);
    return shot.data;
  }
  return rebuild(false);
}

export async function evaluateGroups(force = false): Promise<UsWatchResult> {
  await loadCache();

  // 새로고침 버튼을 누른 건 기다려 줘야 한다 — 사용자가 방금 시킨 일이다
  if (force) return rebuild(true);

  if (shot) {
    // 파일이 밖에서 바뀌었으면 캐시를 믿을 수 없다 — 기다려서라도 새로 받는다
    if ((await watchlistMtime()) !== shot.mtime) return rebuild(false);
    /*
     * 묵은 값이라도 **바로 준다** (2026-12-16). 2분 넘으면 기다려 새로 받게 했더니 서버가 바쁜 시간엔
     * 빌드가 길어져 시황 대시보드가 빈 목록(「그룹이 없습니다」)으로 떴다 — 벤티지 "아무것도 안 보인다".
     * 묵었는지는 `fetchedAt` 으로 화면이 판단해 흐리게 그리고 곧 다시 묻는다.
     */
    const age = Date.now() - shot.at;
    // 조금 낡았으면 뒤에서 새로 받되, **기다리지 않고** 지금 있는 걸 준다
    if (age > FRESH_MS) void rebuild(false).catch(() => undefined);
    return shot.data;
  }
  // 처음 한 번은 어쩔 수 없이 기다린다
  return rebuild(false);
}

/**
 * **아무도 안 봐도 데워 둔다** (2026-12-23 — 벤티지: 들어가면 「26분 전 값」이 먼저 떴다).
 *
 * 재수집은 누가 화면을 열어야 돌았다. 그래서 들어간 첫 화면은 늘 **마지막으로 본 때**의 값이었다.
 * 미국장이 도는 동안(프리~애프터 ET 04:00~20:00)은 45초, 주간거래(한국 낮)는 3분을 넘기지 않게 뒤에서 받는다.
 * 한투 조회는 한 바퀴 17건 — 초당 2.5건 줄의 1할 남짓이다. 주말엔 쉰다. 화면이 열려 있으면 그쪽이 이미
 * 새로 받고 있어 여기서는 아무 일도 안 한다.
 */
export function startUsWatchWarm(): void {
  setInterval(() => {
    if (building) return;
    const et = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", hour12: false });
    const p = Object.fromEntries(et.formatToParts(new Date()).map((x) => [x.type, x.value]));
    const h = Number(p.hour) % 24;
    if (p.weekday === "Sat" || (p.weekday === "Fri" && h >= 20) || (p.weekday === "Sun" && h < 20)) return;
    const limit = usRegularOpen() || usSideSession() ? 45_000 : 180_000;
    void loadCache().then(() => {
      if (shot && Date.now() - shot.at < limit) return;
      return rebuild(false).then(() => undefined);
    }).catch(() => undefined);
  }, 5_000).unref?.();
}

/**
 * 종목을 넣거나 뺀 뒤에는 캐시를 버려야 한다 —
 * 안 그러면 방금 담은 종목이 20초 동안 화면에 안 뜬다.
 */
export function invalidateUsCache(): void {
  shot = null;
}

/**
 * 순서만 바꿨을 때 — **시세를 다시 받지 않는다.**
 *
 * 예전엔 순서 변경도 캐시를 버렸다. 그러면 164종목 시세를 처음부터 다시 받느라
 * **▲ 한 번 누를 때마다 6~8초**를 기다려야 했다. 그런데 순서를 바꾼다고 가격이
 * 변하지는 않는다 — 손에 있는 값을 그대로 두고 **줄 순서만** 고쳐 주면 된다.
 *
 * 캐시가 없으면 아무것도 안 한다. 다음 조회가 어차피 새로 받는다.
 */
export async function reorderCachedGroup(groupId: string, symbols: string[]): Promise<void> {
  /*
   * **재시작 직후엔 메모리가 비어 있다** — 디스크 캐시부터 읽는다 (2026-10-19).
   *
   * 바로 아래 `patchCachedGroups`(그룹 순서)에는 이 줄이 있는데 여기(종목 순서)에만
   * 빠져 있었다. 그래서 서버가 막 뜬 뒤의 **첫 ▲▼ 는 캐시 수술이 통째로 불발**되고,
   * 곧바로 이어지는 조회가 디스크의 **옛 순서** 캐시를 올려 그대로 돌려줬다 — 저장은
   * 됐는데 화면만 안 바뀌는, 새로고침해야 보이는 그 증상이다 (실측으로 재현).
   */
  await loadCache();
  if (!shot) return;
  const g = shot.data.groups.find((x) => x.id === groupId);
  if (!g) return;
  const rank = new Map(symbols.map((sym, i) => [sym, i]));
  g.stocks = [...g.stocks].sort(
    (a, b) => (rank.get(a.symbol) ?? 999) - (rank.get(b.symbol) ?? 999),
  );

  /*
   * **파일 수정시각을 캐시에 다시 새긴다.**
   *
   * 이게 없으면 순서 변경이 여전히 느리다. 순서를 바꾸면 `usWatchlist.json` 을 쓰는데,
   * 「파일이 밖에서 바뀌면 캐시를 버린다」는 규칙이 그걸 **외부 변경으로 오해**해
   * 164종목을 다시 받는다 — 실측 18초였다.
   *
   * 방금 바꾼 건 우리 자신이고 그 결과를 이미 캐시에 반영했으므로, 새 mtime 을
   * 인정해 주면 된다. (그 규칙은 미니PC 에 새 목록을 파일로 깔았을 때를 위한 것이다)
   */
  shot.mtime = await watchlistMtime();
}

/**
 * 그룹·종목 **구성**만 바뀌었을 때의 캐시 수술 (2026-08-27 — "그룹 추가·삭제가
 * 왜 이렇게 딜레이?"). 이 라우트들이 캐시를 통째로 버리고 evaluateGroups 를
 * 기다렸다 — 그룹 하나 만드는데 **전 종목 시세 한 바퀴(6~8초)**를 다시 받은 것이다.
 * reorderCachedGroup 과 같은 원리: 그룹을 넣고 빼고 이름을 바꾼다고 다른 종목
 * 가격이 변하지 않는다. 캐시를 그 자리에서 고치고 mtime 만 다시 새긴다.
 * 캐시가 없으면 false — 다음 조회가 어차피 새로 받는다.
 */
export async function patchCachedGroups(
  mutate: (groups: UsWatchResult["groups"]) => void,
): Promise<boolean> {
  // 재시작 직후엔 메모리가 비어 있다 — 디스크 캐시부터 읽는다. 안 그러면 첫
  // 수술이 불발돼 전 종목 재수집(20초)으로 떨어진다 (실측 21.7초 → 이 줄로 해결)
  await loadCache();
  if (!shot) return false;
  mutate(shot.data.groups);
  shot.mtime = await watchlistMtime();
  /* 디스크 캐시도 맞춰 둔다 — 재시작 직후 옛 구성이 돌아오면 유령 그룹이 보인다 */
  await writeFile(CACHE_FILE, JSON.stringify(shot), "utf-8").catch(() => undefined);
  return true;
}

/**
 * 방금 담은 종목의 임시 줄 — 캐시 수술로 **즉시 보이게**. 시세 상세(52주·원화·강도)는
 * null 로 두고, 다음 배경 갱신(FRESH_MS 뒤 폴링)이 채운다. 가격은 편입가로 시작한다.
 */
export function stubQuoteRow(symbol: string, name: string, addedPrice: number | null): UsQuoteRow {
  return {
    symbol,
    name,
    price: addedPrice,
    changeRate: null,
    returnRate: addedPrice !== null ? 0 : null,
    addedPrice,
    memo: "",
    marketState: null,
    quotedAt: null,
    error: null,
    base: null,
    wonPrice: null,
    volumeVsPrev: null,
    pos52: null,
    high52: null,
    low52: null,
    power: null,
    open: null,
    high: null,
    low: null,
    state: null,
    afterPrice: null,
    afterChangeRate: null,
    dayPrice: null,
    dayChangeRate: null,
    dayVolume: null,
    currency: null,
    country: null,
    flag: null,
    source: "yahoo",
  };
}

/**
 * 빌드 결과를 **원장(파일)과 맞춘다** — 그룹·종목의 있고 없음·순서·이름·메모는 원장이 정답이다.
 * 빌드 결과에 없는 종목은 임시 줄(`stubQuoteRow`)로 끼운다. 끼운 줄이 하나라도 있으면 true
 * (시세를 채우러 한 번 더 돌아야 한다). 시세가 있는 줄은 그대로 둔다.
 */
async function reconcileWithLedger(data: UsWatchResult): Promise<boolean> {
  const ledger = await readAll();
  let stubbed = false;
  const byId = new Map(data.groups.map((g) => [g.id, g]));
  data.groups = ledger.map((lg) => {
    const g = byId.get(lg.id);
    const have = new Map((g?.stocks ?? []).map((s) => [s.symbol, s]));
    const stocks = lg.stocks.map((ls) => {
      const q = have.get(ls.symbol);
      if (q) return q;
      stubbed = true;
      return stubQuoteRow(ls.symbol, ls.name, ls.addedPrice);
    });
    return g
      ? { ...g, name: lg.name, memo: lg.memo, stocks }
      : { id: lg.id, name: lg.name, memo: lg.memo, changeRate: null, rising: 0, falling: 0, stocks };
  });
  return stubbed;
}

/** 지금 가격 하나만 — 담을 때 편입가를 채우려고 */
export async function quoteSymbol(symbol: string): Promise<number | null> {
  return (await quoteOne(symbol)).price;
}
