import { useCallback, useState } from "react";

/**
 * **ETF 판 공용 필터** (2026-12-01 — 벤티지: "ETF 판에도 필터 좀 넣자 거래대금이나
 * 레버리지 제외 이런거 말야. 국내 해외 이런것들 각 탭별로").
 *
 * ## 왜 필요했나
 *
 * 「기간 등락률」을 열면 **스물 몇 줄이 전부 레버리지**였다. 당연하다 — 2배로 움직이니
 * 등락률 순으로 줄 세우면 위를 다 차지한다. 그런데 그 표가 답하려는 물음은 「요즘 어느
 * 쪽이 오르나」이지 「무엇이 2배로 움직이나」가 아니다. **지수 하나가 열 줄을 먹으면
 * 표가 아니라 거울이다.**
 *
 * ## 이름으로 가린다 — 그렇다고 적는다
 *
 * 레버리지·인버스 판정은 **서버 `etfFlow.ts` 의 `NOT_PLAIN` 과 같은 규칙**이다. 거기
 * 대표 ETF 를 고를 때 이미 같은 기준으로 빼고 있었다 — 두 곳이 다른 기준을 쓰면
 * 「대표 ETF 표에는 없는데 여기엔 있는」 종목이 생긴다.
 *
 * 국내·해외도 이름으로 가른다. 기초지수(`index`)를 쓸 수 있는 탭도 있지만 **네 탭 중
 * 하나뿐**이라, 한 기준으로 네 탭을 똑같이 거르는 쪽을 택했다. 완벽하지 않다 — 화면이
 * 「이름으로 가릅니다」라고 적는다(`etfFlow.ts` 의 테마 자동 발견과 같은 태도다:
 * 틀려도 한 줄이 잘못 분류될 뿐, 값을 왜곡하지는 않는다).
 */

/** 2배·역방향 — 방향 베팅이지 「어느 쪽이 오르나」의 답이 아니다 */
const LEV = /레버리지|인버스|2X|3X|곱버스|곱|선물\s?2배/i;
/** 구조가 다른 상품 — 등락률로 줄 세우면 다른 게임을 하는 것들 */
const STRUCT = /커버드콜|혼합|타겟커버드|프리미엄|배당프리미엄/;
/**
 * 해외에 투자하는 것 — 국내 상장이라도 기초자산이 밖에 있다.
 * 원자재(금·은·원유)는 **어느 쪽도 아니라서** 어디에도 안 넣는다(「전체」에서만 보인다).
 */
const OVERSEAS =
  /미국|나스닥|S&P|SP500|필라델피아|다우|러셀|차이나|중국|항셍|홍콩|대만|일본|닛케이|인도|베트남|인니|유로|유럽|독일|글로벌|선진국|신흥국|MSCI|해외|달러|엔화|빅테크|테슬라|엔비디아|애플|구글|아마존|메타|마이크로소프트|TSMC|브라질|멕시코|아시아/i;
/** 어느 쪽도 아닌 것 — 원자재·환율·금리처럼 나라로 가를 수 없는 것 */
const NEUTRAL = /금현물|은현물|원유|구리|천연가스|농산물|KOFR|머니마켓|MMF|CD금리|양도성/;

export type EtfWhere = "all" | "kr" | "ov";

export interface EtfFilterState {
  /** 거래대금 하한(억원). 0 이면 안 거른다 */
  minAmt: number;
  /** 레버리지·인버스 빼기 */
  noLev: boolean;
  /** 커버드콜·혼합 빼기 */
  noStruct: boolean;
  where: EtfWhere;
}

export const ETF_FILTER_OFF: EtfFilterState = { minAmt: 0, noLev: false, noStruct: false, where: "all" };

/** 거래대금 칸 — 억원 */
export const AMT_STEPS = [0, 10, 50, 100, 500] as const;

export function isLeveraged(name: string): boolean {
  return LEV.test(name);
}

/** 한 줄이 살아남나. `amt` 가 없으면(그 탭에 거래대금이 없으면) 금액 조건은 건너뛴다 */
export function etfRowPasses(f: EtfFilterState, name: string, amt?: number | null): boolean {
  if (f.noLev && LEV.test(name)) return false;
  if (f.noStruct && STRUCT.test(name)) return false;
  if (f.where !== "all") {
    /* 원자재·금리는 나라로 가를 수 없다 — 「국내」에도 「해외」에도 안 넣는다 */
    if (NEUTRAL.test(name)) return false;
    const ov = OVERSEAS.test(name);
    if (f.where === "ov" && !ov) return false;
    if (f.where === "kr" && ov) return false;
  }
  if (f.minAmt > 0 && amt !== undefined && amt !== null && amt < f.minAmt) return false;
  return true;
}

/**
 * **고른 값은 탭마다 따로 남는다** (벤티지: "각 탭별로").
 *
 * 탭마다 묻는 것이 다르다 — 「기간 등락률」에서는 레버리지를 빼고 싶지만 「수급 우위」는
 * 기관이 무엇을 샀나를 보는 자리라 레버리지도 사실이다. 한 벌로 묶으면 탭을 옮길 때마다
 * 다시 손봐야 한다.
 *
 * 저장은 `localStorage`(기기별). 보드처럼 창을 여럿 띄우는 화면이 아니라 창별로 가를
 * 까닭이 없고, 다음에 열었을 때도 그대로여야 한다.
 */
export function useEtfFilter(tabKey: string): [EtfFilterState, (next: Partial<EtfFilterState>) => void] {
  const storeKey = `vntg.etf.filter.${tabKey}`;
  const [state, setState] = useState<EtfFilterState>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(storeKey) ?? "null") as Partial<EtfFilterState> | null;
      if (!raw) return ETF_FILTER_OFF;
      return {
        minAmt: typeof raw.minAmt === "number" ? raw.minAmt : 0,
        noLev: raw.noLev === true,
        noStruct: raw.noStruct === true,
        where: raw.where === "kr" || raw.where === "ov" ? raw.where : "all",
      };
    } catch {
      return ETF_FILTER_OFF;
    }
  });

  const update = useCallback(
    (next: Partial<EtfFilterState>) => {
      setState((prev) => {
        const merged = { ...prev, ...next };
        try {
          localStorage.setItem(storeKey, JSON.stringify(merged));
        } catch {
          /* 못 적어도 이번 화면에서는 그대로 쓴다 */
        }
        return merged;
      });
    },
    [storeKey],
  );

  return [state, update];
}
