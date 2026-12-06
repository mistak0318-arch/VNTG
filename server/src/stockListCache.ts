import { fixSector } from "./sectorFix.js";
import type { KiwoomClient } from "./kiwoomClient.js";

export interface StockEntry {
  code: string;
  name: string;
  marketName: string;
  /** 업종명 (ka10099 upName) — 예: "전기/전자" */
  sectorName: string;
  /** 대형주/중형주/소형주 */
  sizeName: string;
  /** 0:코스피 10:코스닥 */
  marketCode: string;
  /** 상장주식수 (ka10099 listCount) — 시가총액 계산용 */
  shares: number;
}

interface StkInfoListResponse {
  list?: Array<Record<string, unknown>>;
}

let cache: StockEntry[] | null = null;
let cacheAt = 0;
const TTL_MS = 24 * 3600 * 1000;

// 0:코스피, 10:코스닥 (ka10099 mrkt_tp)
const MARKET_CODES = ["0", "10"];

async function fetchMarket(client: KiwoomClient, mrktTp: string): Promise<StockEntry[]> {
  const { data } = await client.request<StkInfoListResponse>("/api/dostk/stkinfo", "ka10099", {
    mrkt_tp: mrktTp,
  });
  const list = Array.isArray(data.list) ? data.list : [];
  return list.map((item) => ({
    code: String(item.code ?? ""),
    name: String(item.name ?? ""),
    marketName: String(item.marketName ?? ""),
    /*
      거래소 분류는 **지주회사를 금융업에 넣는다.** 그대로 두면 「금융」이 지주사
      바구니가 되어 업종 수급이 뜻을 잃는다 — `sectorFix` 에 그 사연이 적혀 있다.
    */
    sectorName: fixSector(String(item.code ?? ""), String(item.upName ?? "")),
    sizeName: String(item.upSizeName ?? ""),
    marketCode: mrktTp,
    // "0000000730492365" 처럼 0으로 패딩되어 온다
    shares: Number(String(item.listCount ?? "").replace(/^0+/, "")) || 0,
  }));
}

/**
 * 이만큼도 안 오면 **반쪽 응답**으로 본다.
 *
 * 코스피 950 + 코스닥 1,700 = 2,600 안팎이 정상이다. 1,000 은 「한 시장이 통째로
 * 빠져도 이보다는 많다」는 뜻의 여유 있는 문턱이다.
 */
const MIN_SANE = 1000;

async function ensureCache(client: KiwoomClient): Promise<StockEntry[]> {
  const now = Date.now();
  if (cache && now - cacheAt < TTL_MS) {
    return cache;
  }
  const lists = await Promise.all(MARKET_CODES.map((mrktTp) => fetchMarket(client, mrktTp)));
  const merged = new Map<string, StockEntry>();
  for (const item of lists.flat()) {
    if (item.code) merged.set(item.code, item);
  }
  const next = [...merged.values()];

  /*
   * ⚠️ **반쪽 응답을 24시간 굳히지 않는다** (2026-09-01).
   *
   * 이 목록은 앱의 **보통주 필터**다 — 신호등 찾기·백테스트·슈퍼신호등·신호등 분석의
   * 모든 모집단이 여기 있는 코드만 남긴다. 그래서 이게 반쪽이면 **모든 모집단이
   * 같은 수로 잘린다.**
   *
   * 실제로 그 일이 났다. 8/31 자정 무렵 신호등 분석이 돌았는데 일곱 목록이 전부
   * 정확히 **60종목**이었다 — 「거래대금 상위 500」도 60, 「외국인 연속순매매 200」도
   * 60. 각 TR 이 우연히 같은 수를 줄 리 없다. 이 캐시가 60개만 들고 있었고 모두가
   * 거기 걸린 것이다. 화면에도 「200 중 보통주 60종목」으로 정직하게 찍혀 있었는데,
   * 그게 이상하다는 걸 아무도 못 알아봤다.
   *
   * TTL 이 24시간이라 **한 번 굳으면 하루가 망가진다.** 그날 돌린 분석·백테스트가
   * 전부 60종목짜리가 된다.
   *
   * `marketSnapshot` 은 이미 같은 방어를 하고 있다("절반도 못 받았으면 이전 것을
   * 유지"). 여기만 없었다.
   *
   * 반쪽이면 **굳히지 않고** 그때 받은 것만 돌려준다 — 다음 호출에서 다시 받는다.
   * 옛 캐시가 있으면 그쪽이 낫다. 하루 지난 상장 목록이 반쪽짜리보다 훨씬 정확하다.
   */
  if (next.length < MIN_SANE) {
    console.warn(
      `[stockList] 반쪽 응답 — ${next.length}종목만 왔습니다(정상 2,600 안팎). ` +
        `${cache ? "이전 목록을 계속 씁니다" : "굳히지 않고 다음에 다시 받습니다"}.`,
    );
    return cache ?? next;
  }

  cache = next;
  cacheAt = now;
  return cache;
}

/**
 * 종목코드 → 상장주식수 맵.
 * 시가총액 = 상장주식수 × 현재가 로 계산할 때 쓴다. ka10099를 하루 캐싱해 두므로
 * 종목별로 ka10001을 부르지 않고도 시총을 낼 수 있다.
 */
export async function getSharesMap(client: KiwoomClient): Promise<Map<string, number>> {
  const list = await ensureCache(client);
  const map = new Map<string, number>();
  for (const item of list) {
    if (item.shares > 0) map.set(item.code.replace(/_(AL|NX)$/, ""), item.shares);
  }
  return map;
}

/**
 * 종목코드 → 목록 항목 전체.
 *
 * 순위 표에 **시가총액·시장·업종을 얹을 때** 쓴다. `findStock` 은 한 건씩 훑으므로
 * 100줄짜리 표에 쓰면 4,300건을 100번 훑는다 — 맵을 한 번 만들어 쓴다.
 * (접미사 `_AL`/`_NX` 는 떼고 담는다. 우리 기준은 6자리다)
 */
export async function getStockIndex(client: KiwoomClient): Promise<Map<string, StockEntry>> {
  const list = await ensureCache(client);
  const map = new Map<string, StockEntry>();
  for (const item of list) {
    const bare = item.code.replace(/_(AL|NX)$/, "");
    if (bare) map.set(bare, item);
  }
  return map;
}

/**
 * ETF·ETN·리츠·우선주를 뺀 **보통주 코드 집합**.
 *
 * 순위 TR(거래대금상위 등)은 ETF를 걸러 주지 않는다 — ka10032 는 다른 순위 TR이 쓰는
 * stk_cnd=16(ETF+ETN 제외)을 받아도 무시한다(실측). 그래서 여기서 직접 거른다.
 *
 * 판별 근거는 ka10099 의 두 필드다:
 *   - marketName 이 "거래소"/"코스닥" 인 것만 남긴다.
 *     (전체 4,296건 중 ETF 1,163 · ETN 370 · 리츠 23 · 뮤추얼펀드/인프라 3 이 여기서 빠진다)
 *   - 코드 끝자리가 0 이 아니면 우선주다. 거래소·코스닥 범위에서 끝자리≠0 인 446건은
 *     전부 우선주였다(끝자리≠0 인데 우선주가 아닌 8건은 모두 ETN이라 위 조건에서 이미 빠진다).
 *
 * 거래대금 상위에는 KODEX 200·TIGER 200·삼성전자우가 늘 올라오는데, 이들은
 * "정배열 + 수급"만으로 신호등 만점이 나온다. 종목을 찾으려고 만든 화면이 지수 ETF로
 * 채워지면 쓸모가 없다.
 */
export async function getCommonStockCodes(client: KiwoomClient): Promise<Set<string>> {
  const list = await ensureCache(client);
  const set = new Set<string>();
  for (const item of list) {
    if (item.marketName !== "거래소" && item.marketName !== "코스닥") continue;
    const bare = item.code.replace(/_(AL|NX)$/, "");
    if (!bare.endsWith("0")) continue;
    set.add(bare);
  }
  return set;
}

/**
 * **ETF + 우선주** 코드 (2026-12-06 — 벤티지 "ETF는 왜 외국인과 주포 수급이 빠져있지?").
 *
 * 밤 수집은 보통주만 돈다(`getCommonStockCodes`). 표의 외국인·주포 칸을 채우려고 이 둘의
 * **수급만** 따로 모은다 — 원장은 `data/dailyExtra` 에 따로 둔다(신호등 표본·순위가 섞이지 않게).
 * ETF 는 marketName === "ETF"(rankExtras 실측). ETN·리츠는 넣지 않는다.
 */
export async function getEtfAndPreferredCodes(client: KiwoomClient): Promise<string[]> {
  const list = await ensureCache(client);
  const set = new Set<string>();
  for (const item of list) {
    const bare = item.code.replace(/_(AL|NX)$/, "");
    if (!bare) continue;
    if (item.marketName === "ETF") set.add(bare);
    else if ((item.marketName === "거래소" || item.marketName === "코스닥") && !bare.endsWith("0")) set.add(bare);
  }
  return [...set];
}

/** 종목코드로 목록 항목(업종명 포함)을 찾는다. 접미사(_AL/_NX)는 무시 */
export async function findStock(client: KiwoomClient, code: string): Promise<StockEntry | undefined> {
  const bare = code.replace(/_(AL|NX)$/, "");
  const list = await ensureCache(client);
  return list.find((item) => item.code.replace(/_(AL|NX)$/, "") === bare);
}

/**
 * 한글 초성 19자. 유니코드 한글 음절은 이 순서로 조합된다.
 * (음절 코드 − 0xAC00) ÷ 588 이 초성 번호다.
 */
const CHOSEONG = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";

/** "삼성전자" → "ㅅㅅㅈㅈ". 한글이 아닌 글자는 그대로 둔다 */
function toChoseong(text: string): string {
  let out = "";
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c >= 0xac00 && c <= 0xd7a3) out += CHOSEONG[Math.floor((c - 0xac00) / 588)];
    else out += ch;
  }
  return out;
}

/**
 * 입력이 **초성만**인가.
 *
 * 초성 검색은 입력이 초성뿐일 때만 켠다. "삼ㅅ" 처럼 섞이면 일반 검색이 맞고,
 * 무엇보다 "ㄱ" 한 글자로 초성 검색을 돌리면 수백 종목이 걸려 쓸모가 없다.
 */
function isChoseongQuery(q: string): boolean {
  return q.length > 0 && [...q].every((ch) => CHOSEONG.includes(ch));
}

/**
 * **ETF 는 검색에서만 쓴다** (2026-10-07).
 *
 * 벤티지: "최상단 돋보기로 etf 조회했을때에는 안들어가지더라."
 *
 * 까닭은 이 파일의 목록이 `ka10099` 를 **코스피(0)·코스닥(10)** 으로만 받기 때문이다.
 * ETF 는 거기 안 들어오므로 돋보기로 **찾아지지도 않았고**, 그러니 최근조회에 남을 일도
 * 없었다. (ETF 메뉴에서 눌러 연 것은 `onSelectStock` 을 타므로 잘 쌓인다 — 돋보기만 구멍이었다.)
 *
 * ⚠️ **`ensureCache` 에는 절대 넣지 않는다.** 그 목록은 앱의 **보통주 필터**다 —
 * 신호등 찾기·백테스트·슈퍼신호등·신호등 분석의 모집단이 전부 거기 있는 코드만 남긴다.
 * ETF 를 섞으면 모든 모집단이 조용히 오염된다. 그래서 검색할 때만 얹는다.
 *
 * 재료는 **이미 도는 ETF 전체시세(`ka40004`)** 라 조회가 안 는다. 이름·코드만 쓰므로
 * 하루 한 번이면 충분하다(상장 목록은 장중에 안 바뀐다) — 글자를 칠 때마다 3분 캐시를
 * 깨우지 않게 여기서 따로 하루를 들고 있는다.
 */
let etfCache: StockEntry[] | null = null;
let etfCacheAt = 0;
let etfWarming = false;

/**
 * ETF 이름표를 **데운다**. 서버가 뜰 때 한 번 부르고, 식었으면 검색이 뒤에서 다시 부른다.
 *
 * ⚠️ **검색이 이걸 기다리면 안 된다.** `etfAll` 은 `ka40004` 를 **15쪽**까지 넘기는 일이라
 * 조회 15건에 몇 초가 걸린다. 그걸 검색 길에 그대로 두면 글자 하나 칠 때마다 멈춘 듯
 * 느려지고 조회 예산도 크게 먹는다. 그래서 **데우기는 뒤에서 돌리고 검색은 지금 손에 든
 * 것으로 바로 답한다** — 처음 한 번은 ETF 없이 나올 수 있지만, 그 뒤로는 하루 종일 있다.
 */
export function warmEtfIndex(client: KiwoomClient): void {
  if (etfWarming) return;
  if (etfCache && Date.now() - etfCacheAt < TTL_MS) return;
  etfWarming = true;
  void (async () => {
    try {
      /* 동적 import — `routes/etf.ts` 가 이 파일을 돌아 부를 수 있어 순환을 피한다 */
      const { etfAll } = await import("./routes/etf.js");
      const rows = await etfAll(client);
      /* 빈 응답을 하루 굳히지 않는다 — 보통주 목록이 반쪽을 안 굳히는 것과 같은 이유 */
      if (rows.length === 0) return;
      etfCache = rows.map((r) => ({
        code: r.code,
        name: r.name,
        /* 드롭다운 오른쪽에 그대로 찍힌다 — 「ETF」라고 보이는 편이 고르기 쉽다 */
        marketName: "ETF",
        sectorName: "",
        sizeName: "",
        marketCode: "8",
        /* 상장좌수는 안 쓴다. 시총 계산에 끼면 안 되므로 0 으로 둔다 */
        shares: 0,
      }));
      etfCacheAt = Date.now();
      console.log(`[stockList] ETF 이름표 ${etfCache.length}개 — 돋보기에서 찾힙니다`);
    } catch {
      /* 못 받아도 보통주 검색은 그대로 된다 — 다음에 다시 데운다 */
    } finally {
      etfWarming = false;
    }
  })();
}

/** 지금 손에 든 ETF 이름표. 없거나 식었으면 **뒤에서 데우고 빈손으로 돌아온다**(안 기다린다) */
function etfEntriesNow(client: KiwoomClient): StockEntry[] {
  if (etfCache && Date.now() - etfCacheAt < TTL_MS) return etfCache;
  warmEtfIndex(client);
  return etfCache ?? [];
}

export async function searchStocks(
  client: KiwoomClient,
  query: string,
  /** ETF 도 찾을지 — 돋보기(검색 길)만 켠다. 플로팅 도우미 등 다른 쓰임은 예전 그대로 */
  opts: { etf?: boolean } = {},
): Promise<StockEntry[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const base = await ensureCache(client);
  /* 보통주를 앞에 둔다 — 같은 글자면 보통주가 먼저 뜨는 편이 자연스럽다 */
  let list = base;
  if (opts.etf) {
    const etfs = etfEntriesNow(client);
    if (etfs.length > 0) {
      const have = new Set(base.map((b) => b.code));
      list = [...base, ...etfs.filter((e) => !have.has(e.code))];
    }
  }

  /*
   * 초성 검색. "ㅅㅅㅈㅈ" 로 삼성전자를 찾는다.
   *
   * 종목명을 외우고 있어도 **타이핑이 길다** — 「한화에어로스페이스」를 다 치느니
   * ㅎㅎㅇㅇㄹㅅㅍㅇㅅ 가 빠르고, 무엇보다 모바일에서 오타가 안 난다.
   *
   * 앞에서부터 맞는 것을 먼저 올린다. "ㅅㅅㅈㅈ" 면 삼성전자가 삼성에스디에스보다 위다.
   */
  if (isChoseongQuery(q)) {
    const hit = list
      .map((item) => ({ item, cho: toChoseong(item.name) }))
      .filter((x) => x.cho.includes(q));
    hit.sort((a, b) => {
      const ai = a.cho.startsWith(q) ? 0 : 1;
      const bi = b.cho.startsWith(q) ? 0 : 1;
      if (ai !== bi) return ai - bi;
      // 같으면 이름이 짧은 쪽 — 「삼성전자」가 「삼성전자우」보다 위다
      return a.item.name.length - b.item.name.length;
    });
    return hit.slice(0, 20).map((x) => x.item);
  }

  /*
   * **맞는 순서대로 올린다** (2026-10-21 — 벤티지: "sk 검색이 안 되냐 왜").
   *
   * 여태 일반 검색은 **정렬이 아예 없었다.** 거른 뒤 앞 20개를 자를 뿐이라 목록 순서
   * (코드순)가 그대로 등수가 됐다. 그래서 `sk` 를 치면
   *
   *     000660 SK하이닉스 · 001510 SK증권 · 001515 SK증권우 · 001740 SK네트웍스 … 034730 **SK**
   *
   * 정작 이름이 **딱 그것**인 SK(034730)가 한참 뒤로 밀려 화면에서 사라졌다.
   * 바로 위 초성 검색에는 순위가 있는데 이쪽만 빠져 있었다.
   *
   * 등수: ①이름이 정확히 같다 ②이름이 그 글자로 시작 ③코드가 정확히 같다
   *       ④나머지(포함). 같은 급이면 **우선주를 뒤로** — 「SK증권」이 「SK증권우」보다 위다.
   *       그 다음은 이름이 짧은 쪽이 위다(더 정확히 맞은 것이므로).
   */
  const hit = list.filter(
    (item) => item.code.toLowerCase().includes(q) || item.name.toLowerCase().includes(q),
  );
  const rank = (item: StockEntry): number => {
    const name = item.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (item.code.toLowerCase() === q) return 2;
    return 3;
  };
  /* 우선주는 한 칸 뒤로 — 「우」·「우B」·「1우」 로 끝나는 이름 */
  const pref = (item: StockEntry): number => (/[0-9]?우[A-Z]?$/.test(item.name) ? 1 : 0);
  hit.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    const p = pref(a) - pref(b);
    if (p !== 0) return p;
    return a.name.length - b.name.length;
  });
  return hit.slice(0, 20);
}
