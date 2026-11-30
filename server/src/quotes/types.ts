/**
 * 명언 한 줄.
 *
 * 칸 이름을 한 글자로 줄인 이유는 **파일이 천 줄이기 때문**이다. `text`·`author`로
 * 적으면 같은 내용에 파일이 1.5배가 되고, 이건 서버가 뜰 때마다 읽는 것이라
 * 그만큼이 고스란히 메모리다.
 */
export interface Quote {
  /** 본문 */
  t: string;
  /** 지은이. 출처가 분명하지 않으면 「증시 격언」·「서양 격언」처럼 뭉뚱그린다 */
  a: string;
  /** 갈래 — 화면에서 고를 수 있게 */
  c: QuoteCategory;
}

export type QuoteCategory =
  | "매매"
  | "규율"
  | "인내"
  | "꾸준함"
  | "마음"
  | "배움"
  | "겸손"
  | "시간"
  | "돈"
  | "행동"
  | "용기"
  | "회복";

export const CATEGORIES: readonly QuoteCategory[] = [
  "매매",
  "규율",
  "인내",
  "꾸준함",
  "마음",
  "배움",
  "겸손",
  "시간",
  "돈",
  "행동",
  "용기",
  "회복",
] as const;
