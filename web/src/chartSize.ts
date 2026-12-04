/**
 * **차트 기본 높이 — 화면의 절반 넘게** (2026-12-04 — 벤티지: "우리 거 차트는 지금 너무 작아서
 * 이게 내가 잘 파악하기가 힘들거든"). 키움 종목·지수 차트는 폰 화면의 절반 이상을 봉에 쓰고
 * 그 밑에 거래량을 붙인다. 우리는 320px 고정이었다 — 폰(높이 ~900)에선 1/3 남짓.
 *
 * 화면 높이의 58% · 아래 400 · 위 640. 크게 보기(전체 화면)는 따로 잰다 — 이건 평소 높이다.
 */
export function bigChartH(): number {
  const h = typeof window !== "undefined" ? window.innerHeight : 800;
  return Math.round(Math.min(640, Math.max(400, h * 0.58)));
}
