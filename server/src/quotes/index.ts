import { PART1 } from "./part1.js";
import { PART2 } from "./part2.js";
import { PART3 } from "./part3.js";
import { PART4 } from "./part4.js";
import { PART5 } from "./part5.js";
import type { Quote, QuoteCategory } from "./types.js";

export type { Quote, QuoteCategory } from "./types.js";
export { CATEGORIES } from "./types.js";

/**
 * 명언 모음 (2026-11-30 — 벤티지: "명언도 캘린더 위에 하루하루 다르게 나 자신을
 * 다독이고 화이팅 할 수 있는 걸로 나오게 해줘").
 *
 * **소스에 둔다, `server/data` 가 아니라.** data 폴더는 통째로 `.gitignore` 라
 * 거기 두면 미니PC 에 안 따라간다(씨앗 파일만 `!` 로 되살리는 구조다). 명언은
 * 서버가 고치지 않는 **읽기 전용 고정 데이터**라 씨앗일 이유도 없다.
 *
 * 다섯 묶음으로 나눈 것은 파일 하나가 천 줄이 되면 고치기 어려워서다.
 */

/** 같은 문장이 두 번 들어가면 그날이 겹친다 — 본문 기준으로 한 번 거른다 */
function dedupe(rows: Quote[]): Quote[] {
  const seen = new Set<string>();
  const out: Quote[] = [];
  for (const q of rows) {
    const key = q.t.replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  return out;
}

export const QUOTES: Quote[] = dedupe([...PART1, ...PART2, ...PART3, ...PART4, ...PART5]);

/**
 * **그날의 명언.**
 *
 * 무작위로 뽑으면 새로고침할 때마다 바뀌고(벤티지가 원한 건 "하루하루 다르게"다),
 * 단순히 `일수 % 개수` 로 하면 **순서대로** 나와서 1묶음만 석 달 읽게 된다.
 *
 * 그래서 걸음수(`STEP`)를 두고 건너뛴다. 개수와 서로소인 수라서 **전체를 한 바퀴
 * 도는 동안 한 번도 겹치지 않는다** — 990개면 990일(2년 8개월) 동안 매일 다르다.
 * 갈래가 섞여 나오는 것은 덤이다.
 */
const STEP = 389; /* 소수. 990 과 서로소다 */

/** `YYYYMMDD` → 1970-01-01 부터의 일수 */
function dayNumber(date: string): number {
  const s = String(date).replace(/-/g, "");
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  if (!y || !m || !d) return Math.floor((Date.now() + 9 * 3600_000) / 86400_000);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400_000);
}

export interface DailyQuote extends Quote {
  /** 몇 번째 칸에서 나왔나 — 같은 날 같은 값인지 확인할 때만 쓴다 */
  index: number;
  total: number;
}

/**
 * 그날의 한 줄. `category` 를 주면 그 갈래 안에서만 고른다.
 *
 * 날짜가 같으면 **언제 물어도 같은 값**이다 — 새로고침으로 바뀌면 "오늘의 말"이
 * 아니게 된다.
 */
export function quoteOfDay(date: string, category?: QuoteCategory | null): DailyQuote {
  const pool = category ? QUOTES.filter((q) => q.c === category) : QUOTES;
  const rows = pool.length > 0 ? pool : QUOTES;
  const n = rows.length;
  /* 개수가 걸음수로 나누어떨어지면 한 바퀴를 못 돈다 — 그럴 땐 걸음을 1로 떨어뜨린다 */
  const step = n % STEP === 0 || STEP % n === 0 ? 1 : STEP;
  const i = ((dayNumber(date) * step) % n + n) % n;
  return { ...rows[i], index: i, total: n };
}

/** 갈래별 개수 — 화면이 고를 때 보여 준다 */
export function quoteCounts(): { c: QuoteCategory; n: number }[] {
  const m = new Map<QuoteCategory, number>();
  for (const q of QUOTES) m.set(q.c, (m.get(q.c) ?? 0) + 1);
  return [...m.entries()].map(([c, n]) => ({ c, n })).sort((a, b) => b.n - a.n);
}
