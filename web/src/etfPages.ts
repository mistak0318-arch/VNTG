/**
 * **ETF 펼치기를 쪽으로 나눈다** (2026-12-04 — 벤티지: "너무 많은 경우 1페이지, 2페이지, 3페이지 나눠서").
 *
 * 시세는 한 번에 **200종목까지**(서버 /rank 천장 · ka10095 50개씩 네 번). ETF 를 차례대로 담다가
 * ETF 자신 + 구성종목(겹치는 건 한 칸)이 200 을 넘기 직전에 쪽을 끊는다 — 구성종목 열 개씩 온전히 보인다.
 * 시세분석 펼치기와 관심종목 화면 펼치기가 **같은 쪽**을 쓰게 여기 하나에 둔다.
 */
export const ETF_PAGE_CAP = 200;

export function splitEtfPages<T extends { code: string; items: { code: string }[] }>(
  etfs: T[],
  cap = ETF_PAGE_CAP,
): T[][] {
  const pages: T[][] = [];
  let cur: T[] = [];
  let used = new Set<string>();
  for (const b of etfs) {
    const codes = [b.code, ...b.items.map((it) => it.code)];
    const add = new Set(codes.filter((c) => !used.has(c)));
    if (cur.length > 0 && used.size + add.size > cap) {
      pages.push(cur);
      cur = [];
      used = new Set<string>();
    }
    cur.push(b);
    for (const c of codes) used.add(c);
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}
