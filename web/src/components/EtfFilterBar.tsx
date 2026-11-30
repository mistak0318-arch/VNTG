import { AMT_STEPS, type EtfFilterState } from "../etfFilter";

/**
 * ETF 판 필터 막대 (2026-12-01).
 *
 * 네 탭이 **같은 막대**를 쓴다 — 탭마다 모양이 다르면 옮길 때마다 어디를 눌러야 하는지
 * 다시 찾아야 한다. 고른 값만 탭마다 따로 남는다(`useEtfFilter`).
 *
 * `hasAmt` 가 꺼져 있으면 거래대금 칸을 **아예 안 그린다** — 그 탭의 응답에 거래대금이
 * 없는데 칸만 띄우면 눌러도 아무 일이 안 일어나고, 그건 고장으로 보인다.
 */
export function EtfFilterBar({
  f,
  set,
  hasAmt = true,
  shown,
  total,
}: {
  f: EtfFilterState;
  set: (next: Partial<EtfFilterState>) => void;
  hasAmt?: boolean;
  /** 거르고 남은 수 / 원래 수 — 몇 줄이 빠졌는지 숨기지 않는다 */
  shown?: number;
  total?: number;
}) {
  const on = f.noLev || f.noStruct || f.where !== "all" || f.minAmt > 0;
  return (
    <div className="filter-row etf-f">
      <span className="etf-f-g">
        {([
          { k: "all", label: "전체" },
          { k: "kr", label: "국내" },
          { k: "ov", label: "해외" },
        ] as const).map((w) => (
          <button
            key={w.k}
            className={`filter-btn ${f.where === w.k ? "active" : ""}`}
            onClick={() => set({ where: w.k })}
            title={w.k === "all" ? undefined : "ETF 이름으로 가릅니다 (원자재·금리는 어느 쪽에도 안 듭니다)"}
          >
            {w.label}
          </button>
        ))}
      </span>

      <button
        className={`filter-btn ${f.noLev ? "active" : ""}`}
        onClick={() => set({ noLev: !f.noLev })}
        title="레버리지·인버스·곱버스를 뺍니다 — 2배로 움직이니 등락률 순으로 줄 세우면 위를 다 차지합니다"
      >
        레버리지 빼기
      </button>
      <button
        className={`filter-btn ${f.noStruct ? "active" : ""}`}
        onClick={() => set({ noStruct: !f.noStruct })}
        title="커버드콜·혼합형처럼 구조가 다른 상품을 뺍니다"
      >
        커버드콜 빼기
      </button>

      {hasAmt && (
        <span className="etf-f-g">
          <span className="etf-f-lab">거래대금</span>
          {AMT_STEPS.map((a) => (
            <button
              key={a}
              className={`filter-btn ${f.minAmt === a ? "active" : ""}`}
              onClick={() => set({ minAmt: a })}
              title={a === 0 ? "거래대금으로 안 거릅니다" : `하루 거래대금 ${a}억 이상만`}
            >
              {a === 0 ? "전체" : `${a}억+`}
            </button>
          ))}
        </span>
      )}

      {on && (
        <>
          <button className="filter-btn etf-f-off" onClick={() => set({ minAmt: 0, noLev: false, noStruct: false, where: "all" })}>
            ↺ 해제
          </button>
          {/* 몇 줄이 빠졌는지 적는다 — 「원래 이것뿐」과 「걸러서 이것뿐」은 전혀 다른 소식이다 */}
          {shown !== undefined && total !== undefined && (
            <span className="pt-n">
              {shown}개 보임 <i className="etf-f-cut">({total - shown}개 걸러짐)</i>
            </span>
          )}
        </>
      )}
    </div>
  );
}
