import { recordApiCall } from "./apiUsage.js";
import { usEtfHoldings, yahooAuth, type UsEtfHoldings } from "./usEtfHoldings.js";

/**
 * **섹터 ETF 한 장** — 무엇이 들었고, 지금 무슨 말이 도나 (2026-11-30).
 *
 * 벤티지: "각 섹터의 의미와 각 섹터를 구성하는 종목을 볼 수 있게 해주고, 현재 주도섹터
 * 상위 3개에 대해서는 위에다가 표시해주고 관련 뉴스고 같이 해주면 좋을거 같기는 한데"
 *
 * ## 왜 두 갈래인가
 *
 * 화면이 묻는 것이 둘이고 **무게가 다르다**:
 *
 *   주도 3칸  — 뉴스 몇 줄이면 된다. 카드가 열릴 때마다 세 번 부른다
 *   시트 한 장 — 설명·구성종목·섹터비중·뉴스 전부. 타일을 눌렀을 때만
 *
 * 한 함수로 묶으면 **띠를 그리려고 구성종목까지 받는다.** 그래서 `etfNews` 를 따로 뒀다.
 *
 * ## 캐시
 *
 * 설명과 구성종목은 **하루**(상품 설명이 장중에 바뀌지 않는다), 뉴스는 **10분**.
 * 뉴스를 하루 캐시하면 「지금의 화제」인데 아침 것이 뜬다.
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

export interface UsEtfNews {
  title: string;
  publisher: string;
  link: string;
  /** ISO. 야후는 초 단위 epoch 를 준다 */
  at: string | null;
  /** 이 기사가 같이 달고 온 종목들 — 「누가 끌었나」의 실마리 */
  tickers: string[];
}

export interface UsEtfBrief {
  symbol: string;
  /** 야후 정식명 — 우리 사전에 없는 ETF 의 마지막 보루 */
  longName: string;
  /** 야후 분류 (Equity Energy 같은) */
  category: string;
  /** 운용사 */
  family: string;
  /** 연보수(%) */
  fee: number | null;
  /** 운용사 설명문 **원문**. 화면이 「원문」으로 펼친다 — 우리 한 줄과 대조하라고 */
  summary: string;
  holdings: UsEtfHoldings["holdings"];
  sectors: UsEtfHoldings["sectors"];
  news: UsEtfNews[];
  /** 못 받은 조각을 조용히 비우지 않는다 */
  error: string | null;
}

/* ── 뉴스 ─────────────────────────────────────────────────────────────── */

const NEWS_TTL = 10 * 60_000;
const newsCache = new Map<string, { at: number; rows: UsEtfNews[] }>();

/**
 * 야후 `search` 의 뉴스 칸. **크럼이 필요 없다** — quoteSummary 와 달리 그냥 열린다
 * (2026-11-30 실측: `XLE` → "Sector Update: Energy Stocks Edge Higher Pre-Bell Monday").
 */
export async function etfNews(symbol: string, count = 6): Promise<UsEtfNews[]> {
  const sym = symbol.trim().toUpperCase();
  const hit = newsCache.get(sym);
  if (hit && Date.now() - hit.at < NEWS_TTL) return hit.rows;

  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(sym)}` +
        `&quotesCount=0&newsCount=${Math.min(20, Math.max(1, count))}`,
      { headers: { "User-Agent": UA } },
    );
    if (!res.ok) {
      void recordApiCall("yahoo", `news:${sym}`, res.status === 429 ? "rateLimited" : "failed");
      return hit?.rows ?? [];
    }
    void recordApiCall("yahoo", `news:${sym}`, "ok");
    const body = (await res.json()) as {
      news?: Array<{
        title?: string;
        publisher?: string;
        link?: string;
        providerPublishTime?: number;
        relatedTickers?: string[];
      }>;
    };
    const rows: UsEtfNews[] = (body.news ?? [])
      .map((n) => ({
        title: String(n.title ?? "").trim(),
        publisher: String(n.publisher ?? "").trim(),
        link: String(n.link ?? ""),
        at:
          typeof n.providerPublishTime === "number" && n.providerPublishTime > 0
            ? new Date(n.providerPublishTime * 1000).toISOString()
            : null,
        tickers: (n.relatedTickers ?? []).map((t) => String(t).toUpperCase()).slice(0, 6),
      }))
      .filter((n) => n.title.length > 0 && n.link.length > 0);
    newsCache.set(sym, { at: Date.now(), rows });
    return rows;
  } catch {
    void recordApiCall("yahoo", `news:${sym}`, "failed");
    /* 옛 값이라도 준다 — 뉴스 칸이 통째로 비는 것보다 낫다 */
    return hit?.rows ?? [];
  }
}

/* ── 설명 ─────────────────────────────────────────────────────────────── */

interface Profile {
  longName: string;
  category: string;
  family: string;
  fee: number | null;
  summary: string;
}

const PROF_TTL = 24 * 3600_000;
const profCache = new Map<string, { at: number; p: Profile }>();

async function etfProfile(symbol: string): Promise<Profile | null> {
  const sym = symbol.trim().toUpperCase();
  const hit = profCache.get(sym);
  if (hit && Date.now() - hit.at < PROF_TTL) return hit.p;

  const call = async (a: { cookie: string; crumb: string }) =>
    fetch(
      `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}` +
        `?modules=assetProfile,fundProfile,quoteType&crumb=${encodeURIComponent(a.crumb)}`,
      { headers: { "User-Agent": UA, cookie: a.cookie } },
    );

  try {
    let a = await yahooAuth();
    if (!a) return hit?.p ?? null;
    let res = await call(a);
    /* 401 은 크럼이 늙은 것 — 한 번만 다시 받는다 (usEtfHoldings 와 같은 규칙) */
    if (res.status === 401) {
      a = await yahooAuth(true);
      if (!a) return hit?.p ?? null;
      res = await call(a);
    }
    if (!res.ok) {
      void recordApiCall("yahoo", `prof:${sym}`, res.status === 429 ? "rateLimited" : "failed");
      return hit?.p ?? null;
    }
    void recordApiCall("yahoo", `prof:${sym}`, "ok");
    const r = (
      (await res.json()) as {
        quoteSummary?: {
          result?: Array<{
            assetProfile?: { longBusinessSummary?: string };
            fundProfile?: {
              family?: string;
              categoryName?: string;
              feesExpensesInvestment?: { annualReportExpenseRatio?: number | { raw?: number } };
            };
            quoteType?: { longName?: string };
          }>;
        };
      }
    ).quoteSummary?.result?.[0];
    if (!r) return hit?.p ?? null;
    const raw = r.fundProfile?.feesExpensesInvestment?.annualReportExpenseRatio;
    const feeRaw = typeof raw === "number" ? raw : typeof raw?.raw === "number" ? raw.raw : null;
    const p: Profile = {
      longName: String(r.quoteType?.longName ?? "").trim(),
      category: String(r.fundProfile?.categoryName ?? "").trim(),
      family: String(r.fundProfile?.family ?? "").trim(),
      /* 야후는 0.0008 처럼 비율로 준다 — 화면이 또 곱하지 않게 여기서 %로 못 박는다 */
      fee: feeRaw === null ? null : feeRaw * 100,
      summary: String(r.assetProfile?.longBusinessSummary ?? "").trim(),
    };
    profCache.set(sym, { at: Date.now(), p });
    return p;
  } catch {
    void recordApiCall("yahoo", `prof:${sym}`, "failed");
    return hit?.p ?? null;
  }
}

/* ── 한 장 ────────────────────────────────────────────────────────────── */

/**
 * 셋을 **나란히** 부른다. 줄줄이 기다리면 느린 하나가 나머지를 붙잡는다.
 * 하나가 비어도 나머지는 그대로 간다 — 「설명이 없다」와 「아무것도 못 받았다」는 다르다.
 */
export async function usEtfBrief(symbol: string): Promise<UsEtfBrief> {
  const sym = symbol.trim().toUpperCase();
  const [prof, hold, news] = await Promise.all([
    etfProfile(sym),
    usEtfHoldings(sym),
    etfNews(sym, 8),
  ]);
  return {
    symbol: sym,
    longName: prof?.longName ?? "",
    category: prof?.category ?? "",
    family: prof?.family ?? "",
    fee: prof?.fee ?? null,
    summary: prof?.summary ?? "",
    holdings: hold.holdings,
    sectors: hold.sectors,
    news,
    error: prof === null && hold.holdings.length === 0 && news.length === 0 ? "야후에서 아무것도 받지 못했습니다" : hold.error,
  };
}
