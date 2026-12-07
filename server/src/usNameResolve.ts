import { searchUs } from "./usWatchlist.js";

/**
 * **영문 회사 이름 → 미국 티커** (2026-12-07 — 벤티지: "해외 etf 종목군을 가져올 수는 없어?").
 *
 * 국내 상장 해외 ETF(PLUS 미국AI에이전트 같은)의 구성종목은 네이버가 **영문 이름만** 주고 종목코드를
 * 비워 둔다(`etfHolders.ts` 의 byUsName 이 같은 사정). 그래서 ETF 펼치기가 「10개는 국내 시세 없음」으로
 * 끝났다. 이름으로 검색(네이버+야후, `searchUs`)해 첫 미국 종목을 고른다.
 *
 * - 맞힌 것은 7일, 못 맞힌 것은 6시간 기억한다. 회사 이름과 티커는 거의 안 바뀐다.
 * - 한꺼번에 네 개씩만 묻는다 — ETF 수십 개를 펼쳐도 검색 서버를 몰아치지 않게.
 */
const HIT_TTL = 7 * 86_400_000;
const MISS_TTL = 6 * 3_600_000;
const cache = new Map<string, { at: number; symbol: string | null }>();

function norm(name: string): string {
  return name.trim().replace(/\s+/g, " ").toUpperCase();
}

async function resolveOne(name: string): Promise<string | null> {
  const key = norm(name);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.symbol ? HIT_TTL : MISS_TTL)) return hit.symbol;
  let symbol: string | null = null;
  /*
   * 그대로 한 번, 안 되면 꼬리를 떼고 한 번 — 「PALANTIR TECHNOLOGIES INC-A」는 그대로는 안 잡히고
   * 「PALANTIR TECHNOLOGIES」로는 잡힌다(실측). 주식 종류(-A, -CL A)와 법인 꼬리(INC·CORP…)를 뗀다.
   */
  const short = name
    .replace(/\s*-\s*(CL(ASS)?\s*)?[A-Z]$/i, "")
    .replace(/[\s,]+(INC|CORP|CORPORATION|CO|LTD|PLC|HOLDINGS?|GROUP|SA|NV|AG)\.?$/i, "")
    .trim();
  for (const q of short && short !== name.trim() ? [name, short] : [name]) {
    try {
      const found = await searchUs(q);
      /* 미국 종목만 — 네이버는 nation 을, 야후는 거래소만 준다(야후 쪽은 이미 미국 거래소로 걸러져 온다) */
      const us = found.find((r) => (r.nation ? r.nation === "USA" : true) && /^[A-Z][A-Z0-9\-]{0,6}$/.test(r.symbol));
      symbol = us?.symbol ?? null;
    } catch {
      symbol = null;
    }
    if (symbol) break;
  }
  cache.set(key, { at: Date.now(), symbol });
  if (cache.size > 3000) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  return symbol;
}

export async function resolveUsSymbols(names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const todo = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  for (let i = 0; i < todo.length; i += 4) {
    const part = todo.slice(i, i + 4);
    const got = await Promise.all(part.map((n) => resolveOne(n)));
    part.forEach((n, k) => {
      const s = got[k];
      if (s) out.set(n, s);
    });
  }
  return out;
}
