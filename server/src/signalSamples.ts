import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import path, { dirname, join } from "node:path";
import { gradeValue, lowVolGrade, type CheckConfig, type SignalConfig } from "./signalLight.js";
import { isHardKill } from "./hotAlerts.js";

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, "..", "data");

/**
 * 신호등 시뮬레이터의 **표본 창고**.
 *
 * ## 왜 필요했나 (2026-08-31 — "신호등이 적절한지는 어떻게 봐야해")
 *
 * 백테스트는 설정 하나를 채점하는 데 **500 종목의 일봉을 새로 받아** 7분이 걸렸다.
 * 그래서 조합을 볼 수가 없었다 — 문턱 하나 옮겨 보려고 7분을 기다리면 아무도
 * 두 번은 안 한다. 결국 「이 설정이 맞나」에 답할 방법이 없었다.
 *
 * 그런데 **비싼 것은 일봉이지 채점이 아니다.** 일봉에서 뽑아낸 원시값
 * (신고가 대비 몇 %, 이격 몇 %, 매물 몇 %…)은 설정과 무관하다. 설정이 정하는 건
 * 그 값을 어디서 자르고 얼마로 곱하느냐뿐이다.
 *
 * 그래서 **원시값만 한 번 받아 파일로 두고**, 설정이 바뀌면 그 파일을 다시 채점한다.
 * 6만 관측을 다시 채점하는 데 수십 밀리초면 된다 — 슬라이더를 움직이는 대로
 * 성적이 따라 나온다.
 *
 * ## ⚠️ 표본이 답하지 못하는 것
 *
 * 여기 담긴 것은 **되짚을 수 있는 기준뿐**이다 — 일봉에서 나오는 것들과,
 * 2026-08-31 부터는 **수급 3종**(`ka10060` 이 하루하루를 준다).
 *
 * 아직 없는 것은 **ETF 뒷배·영업이익·시가총액**이다. 그때의 편입 비중·공시·
 * 상장주식수를 우리가 갖고 있지 않다. 따라서 **그 셋의 문턱은 시뮬레이터로 정할 수
 * 없다** — 없는 것을 지어내느니 없다고 적는다.
 *
 * 그리고 `theme`(테마 강세)은 **오늘의 테마 구성으로 과거를 채점한 값**이다.
 * 지금 잘나가는 테마에 속한 종목이 과거에도 좋았던 것처럼 부풀려진다
 * (look-ahead). 시뮬레이터에서 이 기준만 꺼 보면 그 영향이 바로 보인다.
 */

const FILE = path.join(DATA_DIR, "signalSamples.json");

/**
 * 이동평균은 **설정이 바꿀 수 있는 것**이라 값을 통째로 들고 있는다.
 * `maLines` 가 이 안의 조합이면 다시 받지 않고 정배열을 다시 판정할 수 있다.
 */
export const MA_PERIODS = [5, 10, 20, 60, 120] as const;

/** 어느 하루, 어느 종목의 **설정과 무관한** 원시값 */
export interface Feat {
  /** 종가 */
  cur: number;
  /** MA_PERIODS 와 같은 순서. 못 낸 것은 null */
  ma: (number | null)[];
  /** 직전 60일 최고 종가 대비 몇 % — 신고가·고점 근접이 쓴다 */
  hiPct: number | null;
  /** 20일선 이격 % (음수는 0으로 눌러 둔다 — 신호등과 같은 규칙) */
  disp: number | null;
  /** 5일선 이격 % */
  ma5Gap: number | null;
  /** 위쪽 매물 비중 % (120일 중 현재가보다 위에서 거래된 몫) */
  over: number | null;
  /** 그날 거래대금(억) */
  volEok: number | null;
  /**
   * 그날 이 종목의 가장 강한 테마 **가중 등락률**(%) — 되짚지 못한 날은 null.
   *
   * ⚠️ **정의가 바뀌었다** (2026-09-01). 예전에는 「그날 하루 등락률」이었고
   * 그것으로 재서 -5.76%p 가 나왔다. 이제 신호등과 같은 공식을 쓴다 —
   * 0.5×오늘 + 0.3×(5일 평균) + 0.2×(20일 평균).
   *
   * 그 전에는 잴 수가 없었다. 일봉 캐시가 70일뿐이라 400일 표본에서 5일·20일
   * 누적을 되짚을 방법이 없었기 때문이다. 캐시를 400일로 늘려서 풀렸다.
   */
  theme: number | null;
  /**
   * **ETF 뒷배** — 이 종목을 가장 많이 담은 ETF 셋의 그날 등락률 평균(%).
   *
   * 무게 2 로 켜져 있었는데 **표본에 칸이 없어 한 번도 검증하지 못했다.**
   * 일봉 캐시에 ETF 가 아예 없었던 것이 원인이고(코드가 `0091P0` 처럼 영문이
   * 섞여 필터에 걸렸다) 그것을 고쳐 이제 담는다.
   *
   * ⚠️ **look-ahead 가 남아 있다.** 「이 종목을 담은 ETF」 구성이 **오늘 것**이라,
   * 그 이름표로 과거를 채점하면 테마 강세가 -5.76%p 로 실패한 그 병이 그대로다.
   * 숫자를 그 한계와 함께 읽어야 한다 — 좋게 나와도 곧바로 켜면 안 된다.
   */
  etfBack: number | null;

  /*
   * 수급 (2026-08-31 추가) — `ka10060` 이 **날짜별로** 주므로 과거도 되짚힌다.
   *
   * 신호등은 `flowDays` 만큼 합산해서 문턱과 잰다. 그런데 그 날수는 설정값이라
   * 하루하루를 다 들고 있어야 시뮬레이션이 되는데, 19만 관측 × 20일치를 파일에
   * 담으면 수십 MB 가 된다. 그래서 **쓸 만한 몇 개만 미리 합쳐 둔다** —
   * `flowDays` 를 5·10·20 밖으로 옮기면 가장 가까운 것으로 재고, 화면이 그걸 적는다.
   *
   * 단위는 신호등과 **같아야 한다** — `amt_qty_tp:"1"`(금액·백만원), `unit_tp:"1000"`.
   * 다르면 저장된 문턱이 딴 값을 재게 된다.
   */
  /** 외국인 순매수 합 — 최근 5·10·20·60 거래일 */
  fgn5: number | null;
  fgn10: number | null;
  fgn20: number | null;
  /**
   * 60거래일 (2026-09-01 추가).
   *
   * 벤티지가 「5일간 10일간 20일간 60일간」 넷을 다 본다고 했는데 60 만 없었다.
   * **같은 응답 안에 있어 조회가 안 는다** — 안 담고 있었을 뿐이다.
   */
  fgn60: number | null;
  /** 기관 순매수 합 */
  inst5: number | null;
  inst10: number | null;
  inst20: number | null;
  inst60: number | null;
  /**
   * **주포** — 투신 + 연기금등 + 사모펀드 (2026-09-01 추가).
   *
   * 「기관계」는 열두 주체의 합이라 서로 상쇄된다. 금융투자(증권사 자기매매)는
   * 헤지·차익 물량이 섞여 방향이 아니고, 은행·보험은 잘 안 움직인다. 실제로
   * 방향을 만드는 셋만 따로 담는다 — `algoScan` 과 신호등의 `smartMoney` 가
   * 쓰는 것과 **같은 세 칸**이다.
   *
   * 이것도 같은 응답에 있어 조회가 안 는다.
   */
  smart5: number | null;
  smart20: number | null;
  smart60: number | null;
  /** 그날 기준 외국인 연속 순매수 일수 */
  fgnStreak: number | null;
  /**
   * **그날 알 수 있었던 영업이익 증가율(%)** (2026-09-01 추가).
   *
   * ## 왜 이제야
   *
   * 「영업이익 증가」는 실적 축에서 **무게 2**를 차지하는데 표본에 칸이 없어
   * **한 번도 검증하지 못했다.** 벤티지가 감점 요소로도 지목한 값이라
   * (「영업이익이 나아지지 않는 애들」) 재 볼 값이 있다.
   *
   * ## look-ahead 를 어떻게 막나
   *
   * DART 연간 재무는 **사업보고서가 나온 뒤에야** 알 수 있다. 3월 말 공시가
   * 원칙이므로, 어느 날짜 d 에서 알 수 있는 최신 실적은
   *
   *   d 가 4월 이후면  d.year - 1 년 실적
   *   d 가 1~3월이면   d.year - 2 년 실적
   *
   * 이다. 그 연도와 그 전년의 영업이익으로 증가율을 낸다. **그 시점에 실제로
   * 볼 수 있던 숫자만** 쓰는 것이라 되짚어도 거짓이 안 된다.
   *
   * ⚠️ 3월 말이 원칙이지 전부는 아니다(연장·지연 공시가 있다). 며칠 어긋나는
   * 종목이 있을 수 있지만, 20일 뒤 수익률을 보는 채점에서 그 정도는 방향을
   * 바꾸지 않는다. 정확한 공시일을 쓰려면 종목당 조회가 한 번 더 든다.
   */
  profitYoY: number | null;
  /**
   * **그날의 시가총액(억원)** (2026-09-01 추가).
   *
   * ## 왜 이게 필요한가
   *
   * 수급 문턱이 **절대 금액**이라 대형주 필터가 되는 문제가 계속 발목을 잡았다 —
   * 훑기 1위 조합의 90~100점 구간이 시장을 못 이긴 이유가 그것이었다(순매수
   * 100억을 넘기는 건 대형주뿐이고, 대형주는 20일에 덜 움직인다).
   *
   * 시총이 있으면 문턱을 **시총 대비 비율**로 바꿔 볼 수 있다 — 시총 1조 종목의
   * 100억과 5,000억 종목의 100억은 다른 사건이다.
   *
   * ## 조회가 안 는다
   *
   * 상장주식수는 `stockListCache` 에 이미 있고(하루 캐시), 그날 종가는 일봉에
   * 있다. **곱하면 그날의 시총**이다. 과거 시총을 주는 조회를 따로 부를 필요가
   * 없었다 — 재료가 양쪽에 흩어져 있었을 뿐이다.
   *
   * ⚠️ 상장주식수는 **오늘 것**이다. 증자·감자·액면분할이 있었으면 그 전 구간의
   * 시총이 어긋난다. 400거래일이면 드물지만 없지는 않다 — 정밀한 값이 아니라
   * 「대형주냐 중소형주냐」를 가르는 자로 쓴다.
   */
  /**
   * ## **분기 실적** (2026-09-01) — 연간이 거꾸로였으니 분기는 다를 수 있다
   *
   * 신호등의 `profitGrowth` 는 **연간 DART** 다. 사업보고서 기준이라 8월에도
   * 마지막 줄이 작년이고, 실측에서 **반토막(-50%↓)이 +1.68%p 로 최고**였다 —
   * 증가 구간이 전부 마이너스인 이상한 모양이었다. 「이미 다 오른 회사」를
   * 걸러 낸 것이지 실적을 본 게 아닐 수 있다.
   *
   * 분기는 더 신선하다(한투 `quarterFinance`, 8분기). 다른 답이 나올 수 있다.
   *
   * ## ⚠️ look-ahead 를 막는다
   *
   * 오늘 받은 8분기를 400일 표본 전체에 붙이면 **미래를 보는 것**이다. 2026년
   * 1분기 실적으로 2025년 12월을 채점하면 당연히 잘 맞는다 — 테마 강세가
   * -5.76%p 로 실패한 그 병이다.
   *
   * 그래서 각 표본 날짜에 **그때 이미 공시된 분기**만 쓴다. 분기보고서는 분기말
   * 45일, 사업보고서(4분기)는 90일이 법정 기한이라 그걸 문턱으로 잡는다.
   * (실제 공시일을 안 주므로 기한으로 갈음한다 — 빠른 회사는 그만큼 늦게
   * 반영되지만, **늦게 잡는 쪽이 안전하다.**)
   */
  /** 그 시점 기준 영업이익 **연속 증가 분기 수** (0~7) */
  qStreak: number | null;
  /** 최근 분기 영업이익 전년 동기 대비(%) */
  qYoY: number | null;
  /** 최근 분기 영업이익 직전 분기 대비(%) */
  qQoQ: number | null;
  /** 최근 분기 영업이익률(%) */
  qMargin: number | null;
  mktCap: number | null;

  /*
   * 공매도 · 대차잔고 · 외국인 지분율 (2026-09-01 추가).
   *
   * ## 왜 이제야 담나
   *
   * 셋 다 **화면에도 있고 신호등 계산에도 있었는데 표본에만 없었다.** 그래서
   * 「공매도 비중이 높으면 위험」 같은 판정을 **한 번도 검증하지 못한 채** 켜 두고
   * 있었다. 벤티지가 "공매도 대차잔고도 의미있게 바꿔주고" 라고 해서 방향 중심으로
   * 고쳤는데, 그 개편이 맞는지도 잴 수가 없었다.
   *
   * 셋 다 **기간 조회라 과거 시계열이 온다** — 되짚을 수 있다. 종목당 3콜이 더
   * 나가지만(500종목이면 1,500콜), 검증 못 하는 기준 셋을 안으로 들이는 값이다.
   *
   * ⚠️ 못 받으면 null 이다. 코스닥 소형주는 공매도·대차 기록이 아예 없는 날이 많다.
   */
  /** 그날까지 5거래일 평균 공매도 거래비중(%) */
  short5: number | null;
  /** 그 이전 15거래일 평균(%) — 신호등의 「방향」이 이 둘의 차다 */
  short20: number | null;
  /** 대차잔고(주) — 그날 값 */
  loan: number | null;
  /** 20거래일 전 대비 증감률(%). 음수면 갚는 중(숏커버) */
  loanUp20: number | null;
  /** 외국인 지분율(%) — 그날 값 */
  fgnRatio: number | null;
  /** 20거래일 전 대비 %p 변화 */
  fgnRatioUp20: number | null;

  /**
   * **금리 민감도(베타)** (2026-08-31 — "금리인하 기대주인지, 인상 시 방어주인지").
   *
   * ## 왜 이름표가 아니라 가격으로 재나
   *
   * 「금리인하 수혜주」 목록으로 과거를 채점하면 **테마 강세가 -5.76%p 로 실패한
   * 것과 똑같은 look-ahead** 가 된다 — 지금 그렇게 불리는 종목으로 과거를 매기는
   * 것이라, 이미 오른 것이 좋아 보이게 된다. 뉴스·텔레그램에서 뽑으면 더 나쁘다.
   * 기사는 **오른 다음에** 나온다.
   *
   * 그래서 **실제 움직임으로** 정의한다: 그 시점 직전 60거래일 동안
   * **미 10년물 금리가 1%p 움직일 때 이 종목이 몇 % 움직였나**(회귀계수).
   *
   *   음수  금리가 오르면 내린다 — 「금리인하 기대주」(성장·고밸류)
   *   양수  금리가 오르면 오른다 — 「금리인상 수혜」(은행·보험)
   *   0 근처 금리와 상관없이 움직인다
   *
   * 매수 시점(그날 종가)까지의 자료만 쓰므로 **look-ahead 가 없다.**
   *
   * ⚠️ 한국 국고채가 아니라 **미 10년물(^TNX)** 이다. 야후가 일별로 주고, 국내 증시가
   * 거기 크게 반응한다. 한국 국고채 일별 시계열은 확인된 출처가 없다.
   *
   * ⚠️ 회귀는 **상관이지 인과가 아니다.** 같은 기간에 같이 움직였다는 뜻일 뿐이다.
   */
  rateBeta: number | null;

  /*
   * **탈락 승격 넷의 재료** (2026-09-02 밤, 세대 4) — `hotAlerts.isHardKill` 이 본다.
   * 옛 표본 파일에는 없다(undefined) → 못 재는 것으로 두고 탈락시키지 않는다.
   */
  /** 직전 20일 일수익률 표준편차(%) */
  /*
   * ## 세대 5 칸 (2026-09-03) — 실전(`signalLight`)과 같은 정의. 없으면(옛 표본) 그 기준은 못 잰다
   */
  /** 60일 최고 종가(당일 포함) 대비 % — 눌림목(기간 60) */
  dd60?: number | null;
  /** 그 고점이 60일 전 종가보다 몇 % 위였나 — 「먼저 올랐나」 */
  rise60?: number | null;
  /** 20일 창 — 세대 5 기본 (2026-09-03, "너무 한달단위") */
  dd20?: number | null;
  rise20?: number | null;
  /** 종목 10일 − 섹터 회원 중앙 10일 (%p) — 세대 5 기본. `secRel` 은 20일 */
  secRel10?: number | null;
  /** 20일선 이격 % (부호 있음 — `disp` 는 음수를 0 으로 눌렀다) */
  gap20?: number | null;
  /** 최근 5일 평균 거래량 ÷ 20일 평균 */
  vGrow?: number | null;
  /** 20일 동안 하락일 평균 거래량 ÷ 상승일 평균 거래량 — 내려오며 터졌나 */
  vDist?: number | null;
  /** 분기 이익률 개선 추세 (%p, `financeCache.marginTrendAt`) — 그날 알 수 있던 분기만 */
  mTrend?: number | null;
  /** 섹터(테마 회원사) 이익률 개선 중앙값 (%p) */
  secMT?: number | null;
  /** 종목 20일 − 섹터 회원 중앙 20일 (%p) */
  secRel?: number | null;
  volat20?: number | null;
  /** 그날 진폭 (고가−저가)÷저가 (%) */
  range?: number | null;
  /** 60일 수익률 − 그날 전종목 60일 수익률 중앙값 (%p) */
  rs60?: number | null;
  /** 현재가 ÷ 직전 60일 최저가 (%) */
  lo60Pct?: number | null;
}

export interface Sample extends Feat {
  code: string;
  name: string;
  date: string;
  /** 다음 날 시가에 사서 k 거래일 뒤 종가에 판 수익률 % */
  d1: number | null;
  d5: number | null;
  d20: number | null;
  /*
   * ── 아래는 2026-10-19 에 넓힌 칸 ───────────────────────────────────
   *
   * 벤티지: "지금 장세에서는 어떤 패턴을 찾기란 무의미해 보여. 일단 기록을 좀 더
   * 세분하게 쌓는 구조로 바꿔보는 건 어때."
   *
   * 맞는 판단이다. 한 계절 표본으로 문턱을 고르면 그 계절에만 맞는 값이 나온다.
   * 그런데 **지금 구조로는 두 달을 더 쌓아도 답할 수 없는 물음**이 있었다.
   *
   * 여태 결과 칸은 「k일 뒤 **종가**」 셋뿐이었다. 그러면 알 수 있는 것이
   * 「얼마나 버는가」 하나뿐이다 — **「얼마나 아픈가」를 모른다.**
   * d20 이 +5% 인 종목이 그 사이 −15% 까지 빠졌는지 알 길이 없고, 실전에서는
   * 그 종목을 **손절로 이미 버렸을** 것이다. 즉 지금 표본으로 잰 성적은
   * **손절이 없는 사람**의 성적이다.
   *
   * 고가·저가는 일봉에 이미 있다 — **조회를 한 번도 더 안 하고** 채울 수 있다.
   */
  /** 10·60 거래일 — 20일 하나만 보면 그 지평에 맞춘 값이 나온다. 60은 봉이 모자라면 null */
  d10: number | null;
  d60: number | null;
  /** 보유 중 **최대 상승**(고가 기준) % — 익절을 어디에 둘지의 재료 */
  mfe20: number | null;
  /** 보유 중 **최대 하락**(저가 기준) % — 손절을 어디에 둘지의 재료. 늘 ≤ 0 이다 */
  mae20: number | null;
  /** 그 최고·최저를 **며칠째**에 찍었나 (1 = 산 날). 「며칠 들고 있어야 하나」의 답 */
  mfeDay: number | null;
  maeDay: number | null;
}

/** `outcomeOf` 가 돌려주는 것 — 표본 한 줄의 **결과** 쪽 전부 */
export type Outcome = Pick<Sample, "d1" | "d5" | "d10" | "d20" | "d60" | "mfe20" | "mae20" | "mfeDay" | "maeDay">;

/**
 * **결과 칸을 한 곳에서 만든다** (2026-10-19).
 *
 * 표본을 만드는 길이 둘이다 — 원장으로 만드는 `samplesFromLedger`(조회 0회, 평소 쓰는 것)와
 * 조회로 만드는 `signalBacktest`(화면의 백테스트). 둘이 **같은 이름의 숫자를 다른 규칙으로**
 * 내면 비교가 안 된다. 실제로 「다음 날 시가에 산다」를 한쪽만 고쳐 놨던 적이 있다.
 * 봉의 필드 이름만 다르므로(o/h/l/c vs open/high/low/close) 꺼내는 법을 받아서 쓴다.
 *
 * ⚠️ **산 날(k=1)부터 센다.** 다음 날 시가에 샀으니 그날 장중에도 이미 움직인다 —
 * 그날을 빼면 당일에 손절될 종목이 안 아픈 것으로 잡힌다.
 * ⚠️ 고가로 MFE, **저가로 MAE** 를 잰다. 종가로 재면 장중에 손절선을 스치고 돌아온 날이
 * 통째로 안 보인다 — 그게 실전에서 가장 자주 나는 일이다.
 */
export function outcomeOf<T>(
  bars: T[],
  /** 신호가 난 날의 자리. 매수는 그 **다음** 봉의 시가다 */
  at: number,
  get: (b: T) => { o: number; h: number; l: number; c: number },
): Outcome {
  const none: Outcome = {
    d1: null, d5: null, d10: null, d20: null, d60: null,
    mfe20: null, mae20: null, mfeDay: null, maeDay: null,
  };
  const e = bars[at + 1];
  if (!e) return none;
  const entry = get(e).o;
  if (!(entry > 0)) return none;

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const fwd = (k: number): number | null => {
    const x = bars[at + k];
    return x ? r2(((get(x).c - entry) / entry) * 100) : null;
  };

  let up = -Infinity;
  let dn = Infinity;
  let upDay = 0;
  let dnDay = 0;
  for (let k = 1; k <= 20; k += 1) {
    const b = bars[at + k];
    if (!b) break;
    const { h, l } = get(b);
    const hi = ((h - entry) / entry) * 100;
    const lo = ((l - entry) / entry) * 100;
    if (hi > up) { up = hi; upDay = k; }
    if (lo < dn) { dn = lo; dnDay = k; }
  }

  return {
    d1: fwd(1),
    d5: fwd(5),
    d10: fwd(10),
    d20: fwd(20),
    /* 60일은 봉이 모자라면 null — 최근 날은 아직 채점할 수 없다 */
    d60: fwd(60),
    mfe20: upDay ? r2(up) : null,
    mae20: upDay ? r2(dn) : null,
    mfeDay: upDay || null,
    maeDay: upDay ? dnDay : null,
  };
}

export interface SampleFile {
  builtAt: string;
  /** 몇 거래일을 되짚었나 */
  days: number;
  /** 몇 종목에서 뽑았나 */
  codeCount: number;
  samples: Sample[];
}

/**
 * **오늘치 재료** (2026-11-17) — 결과 칸이 없는 맨 끝 봉.
 *
 * 표본(`SampleFile`)은 20일 뒤가 있어야 만들어지므로 늘 한 달쯤 뒤쳐진다. 항해일지가
 * **오늘** 고르려면 오늘 재료가 필요한데, 그걸 다른 데서 다시 만들면 실측과 실전이 두
 * 벌이 된다. 그래서 `samplesFromLedger` 가 **같은 루프에서** 맨 끝 봉을 이리로 담는다.
 *
 * ⚠️ `rows` 의 `d1`~`d60`·`mfe20`·`mae20` 는 **전부 null** 이다. 성적을 재는 데 쓰면 안 된다 —
 * 여기 있는 건 「무엇을 고를까」의 재료뿐이다.
 */
export interface LiveFeatFile {
  builtAt: string;
  /** 어느 날 종가 기준인가 */
  date: string;
  rows: Sample[];
}

const LIVE_FILE = join(DATA_DIR, "signalSamplesLive.json");
let liveCache: LiveFeatFile | null = null;

export async function saveLiveFeats(f: LiveFeatFile): Promise<void> {
  liveCache = f;
  await fs.mkdir(DATA_DIR, { recursive: true });
  /* 원자적으로 — 2MB 를 덮다 죽으면 반쪽 파일이 남고 다음 날 꾸러미가 통째로 빈다 */
  const tmp = `${LIVE_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(f), "utf-8");
  await fs.rename(tmp, LIVE_FILE);
}

export async function loadLiveFeats(): Promise<LiveFeatFile | null> {
  if (liveCache) return liveCache;
  try {
    liveCache = JSON.parse(await fs.readFile(LIVE_FILE, "utf-8")) as LiveFeatFile;
    return liveCache;
  } catch {
    return null;
  }
}

let cache: SampleFile | null = null;

export async function saveSamples(f: SampleFile): Promise<void> {
  cache = f;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(FILE, JSON.stringify(f), "utf-8");
}

/**
 * **읽는 중이면 같이 기다린다** (2026-10-07) — `dailyCloses.loadCloses` 와 같은 병이었다.
 * `if (cache) return cache` 와 캐시가 차는 순간 **사이**에 들어온 요청이 저마다 38MB 를 읽고 파싱했다.
 * 신호등을 여러 종목에 한꺼번에 걸면 그만큼 겹친다.
 */
let loading: Promise<SampleFile | null> | null = null;

/** 메모리가 빡빡할 때 놓는다 — 38MB 짜리다 (2026-10-07) */
export function dropSamplesCache(): boolean {
  const had = cache !== null;
  cache = null;
  return had;
}

/**
 * **마지막으로 쓴 때** (2026-10-29) — 안 쓰는 동안 미리 놓으려고 적어 둔다.
 *
 * 위 `dropSamplesCache` 는 **압박이 온 뒤**에만 불린다(`recovery.ts`, 힙 ≥ 복구 문턱).
 * 그런데 이 덩어리는 장이 끝나면 거의 안 쓰이면서 **힙을 밤새 붙잡고 있다.** 압박이
 * 오기를 기다릴 이유가 없다 — 안 쓰면 그냥 놓으면 된다.
 */
let lastUse = 0;

/**
 * 안 쓴 지 `idleMs` 를 넘었으면 놓는다. 압박과 무관하게 정상일 때 돈다.
 *
 * ⚠️ 다시 필요하면 **다시 읽는다**(수 초). 그래서 문턱을 짧게 잡으면 안 된다 —
 * 놓았다 읽었다를 되풀이하는 것이 들고 있는 것보다 나쁘다.
 */
export function dropSamplesIfIdle(idleMs: number): boolean {
  if (!cache || lastUse === 0) return false;
  if (Date.now() - lastUse < idleMs) return false;
  cache = null;
  return true;
}

export async function loadSamples(): Promise<SampleFile | null> {
  lastUse = Date.now();
  if (cache) return cache;
  if (loading) return loading;
  loading = (async () => {
    try {
      const raw = await fs.readFile(FILE, "utf-8");
      cache = JSON.parse(raw) as SampleFile;
      return cache;
    } catch {
      return null;
    }
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** 창고에 무엇이 있나 — 표본을 다시 받아야 하는지 화면이 판단할 때 쓴다 */
export async function samplesMeta(): Promise<{
  has: boolean;
  builtAt?: string;
  days?: number;
  codeCount?: number;
  obs?: number;
}> {
  const f = await loadSamples();
  if (!f) return { has: false };
  return { has: true, builtAt: f.builtAt, days: f.days, codeCount: f.codeCount, obs: f.samples.length };
}

/* ------------------------------------------------------------------ */
/* 채점 — 백테스트와 **같은 규칙**이어야 한다                            */
/* ------------------------------------------------------------------ */

/**
 * ⚠️ `hi`/`lo` 를 max/min 으로 정규화한다 — 문턱이 뒤집혀 저장돼도 동작은 맞다.
 * 대신 **화면이 거짓말할 수 있으므로** saveConfig 에서 순서를 바로잡아 저장한다.
 */
/* 2026-09-02 — 실전과 **같은 함수**를 쓴다(상한 `capAt`·작을수록 좋은 기준의 방향까지). 두 벌이면 또 갈린다 */
const grade = gradeValue;

/**
 * **잰 값 그대로** — 탈락(`vetoAt`) 판정용 (2026-09-02). 시뮬레이터가 탈락을 아예 안
 * 보고 있었다(감사 1-3: 표본 53.7% 가 실전에선 빨강인데 시뮬 초록엔 들어 있었다).
 * `gradeOf` 와 같은 값을 재되 점수로 눕히기 전 숫자를 돌려준다. 못 재면 null.
 */
export function rawOf(f: Feat, c: CheckConfig, cfg: GradeCtx): number | null {
  const { flowDays } = cfg;
  switch (c.key) {
    case "newHigh":
    case "nearHigh":
      return f.hiPct;
    case "disparity":
      return f.disp;
    case "ma5Gap":
      return f.ma5Gap;
    case "overhead":
      return f.over;
    case "volume":
      return f.volEok;
    case "naverTheme":
      return f.theme;
    case "foreignFlow":
      return pickFlow(f.fgn5, f.fgn10, f.fgn20, flowDays);
    case "instFlow":
      return pickFlow(f.inst5, f.inst10, f.inst20, flowDays);
    case "flowStreak":
      return f.fgnStreak;
    case "flowPersist": {
      const spans = [5, 10, 20, 60].filter((n) => n <= (c.span ?? 60));
      const byLen: Record<number, [number | null, number | null]> = {
        5: [f.fgn5, f.inst5],
        10: [f.fgn10, f.inst10],
        20: [f.fgn20, f.inst20],
        60: [f.fgn60, f.inst60],
      };
      const vals: (number | null)[] = [];
      for (const n of spans) vals.push(byLen[n][0], byLen[n][1]);
      const measured = vals.filter((v) => v !== null && Number.isFinite(v)) as number[];
      if (measured.length < Math.max(2, spans.length)) return null;
      return measured.filter((v) => v > 0).length;
    }
    case "smartMoney": {
      const long = c.span ?? 20;
      return long >= 60 ? f.smart60 : long >= 20 ? f.smart20 : f.smart5;
    }
    case "marketCap":
    case "largeCap":
      return f.mktCap;
    case "flowRatio": {
      const long = c.span ?? 20;
      const fg = long >= 60 ? f.fgn60 : long >= 20 ? f.fgn20 : f.fgn5;
      const it = long >= 60 ? f.inst60 : long >= 20 ? f.inst20 : f.inst5;
      if (fg === null || it === null || f.mktCap === null || f.mktCap <= 0) return null;
      return ((fg + it) / 100 / f.mktCap) * 100;
    }
    case "fgnRatio20": {
      const long = c.span ?? 20;
      const fg = long >= 60 ? f.fgn60 : long >= 20 ? f.fgn20 : f.fgn5;
      if (fg === null || f.mktCap === null || f.mktCap <= 0) return null;
      return (fg / 100 / f.mktCap) * 100;
    }
    case "shortLevel":
      return f.short5;
    case "lendingUp":
      return f.loanUp20;
    case "foreignRatioUp":
      return f.fgnRatioUp20;
    case "profitGrowth":
      return f.profitYoY;
    case "qStreak":
      return f.qStreak;
    case "qYoY":
      return f.qYoY;
    case "qMargin":
      return f.qMargin;
    case "etfBacking":
      return f.etfBack;
    /* 세대 5 (2026-09-03) */
    case "pullback":
      return ((c.span ?? 20) >= 60 ? f.dd60 : f.dd20) ?? null;
    case "maGap20":
      return f.gap20 ?? null;
    case "sectorRel":
      return ((c.span ?? 10) >= 20 ? f.secRel : f.secRel10) ?? null;
    case "volPattern":
      return f.vGrow ?? null;
    /* 세대 6 (2026-12-03) — 실전 `volat20Of` 와 같은 정의로 `samplesFromLedger` 가 담아 둔 값 */
    case "lowVol":
      return f.volat20 ?? null;
    case "qMarginTrend":
      return f.mTrend ?? null;
    case "sectorMargin":
      return f.secMT ?? null;
    case "fgnAccum5":
    case "fgnAccum10":
    case "fgnAccum":
    case "instAccum5":
    case "instAccum10":
    case "instAccum": {
      const { sN, n, s60 } = accumParts(f, c.key);
      if (sN === null) return null;
      if (sN <= 0) return 0;
      if (s60 === null) return 1;
      if (s60 <= 0) return 9;
      return sN / n / (s60 / 60);
    }
    default:
      return null;
  }
}

/** 모아감 n일(5·10·20, 키 끝 숫자)의 재료 — 실전 `evaluateSignal` 과 같은 자리를 본다 */
function accumParts(f: Feat, key: string): { sN: number | null; n: number; s60: number | null } {
  const fgn = key.startsWith("fgn");
  const n = key.endsWith("5") ? 5 : key.endsWith("10") ? 10 : 20;
  const sN = fgn ? (n === 5 ? f.fgn5 : n === 10 ? f.fgn10 : f.fgn20) : n === 5 ? f.inst5 : n === 10 ? f.inst10 : f.inst20;
  return { sN, n, s60: fgn ? f.fgn60 : f.inst60 };
}

/** 채점에 필요한 설정 조각 — 전체 설정을 넘기지 않아도 되게 */
export type GradeCtx = Pick<SignalConfig, "maLines" | "flowDays">;

/**
 * 이 기준이 이 표본에서 몇 점인가 — 낼 수 없으면 null.
 * `regime` 은 세대 5 눌림목이 쓴다(강세장이면 고점 근처가 만점) — 실전과 같은 띠.
 */
export function gradeOf(f: Feat, c: CheckConfig, cfg: GradeCtx, regime?: "bull" | "bear"): number | null {
  const { maLines, flowDays } = cfg;
  switch (c.key) {
    /* ---------------- 세대 5 (2026-09-03) — 실전 `evaluateSignal` 과 같은 띠 ---------------- */
    case "pullback": {
      /* 기간(span) 60 이면 60일 창, 아니면 20일 창 — 표본은 둘만 든다. 실전과 같은 문턱(+10 / +8) */
      const long = (c.span ?? 20) >= 60;
      const ddV = long ? f.dd60 : f.dd20;
      const riseV = long ? f.rise60 : f.rise20;
      if (ddV == null || riseV == null) return null;
      if (riseV < (long ? 10 : 8)) return 0;
      const lo = Math.min(c.threshold, c.strongAt);
      const hi = Math.max(c.threshold, c.strongAt);
      const dd = ddV;
      const inZone = dd >= lo && dd <= hi;
      const nearTop = dd > hi && dd <= 0;
      const deep = dd >= lo - 10 && dd < lo;
      return regime === "bull" ? (nearTop ? 100 : inZone ? 50 : 0) : inZone ? 100 : nearTop || deep ? 50 : 0;
    }
    case "maGap20": {
      if (f.gap20 == null) return null;
      const lo = Math.min(c.threshold, c.strongAt);
      const hi = Math.max(c.threshold, c.strongAt);
      const a = f.gap20;
      return a >= lo && a <= hi ? 100 : (a >= lo - 5 && a < lo) || (a > hi && a <= hi + 5) ? 50 : 0;
    }
    case "sectorRel": {
      const rv = (c.span ?? 10) >= 20 ? f.secRel : f.secRel10;
      if (rv == null) return null;
      const lo = Math.min(c.threshold, c.strongAt);
      const hi = Math.max(c.threshold, c.strongAt);
      const r = rv;
      return r >= lo && r <= hi ? 100 : r > hi && r <= hi + 10 ? 50 : 0;
    }
    case "fgnAccum5":
    case "fgnAccum10":
    case "fgnAccum":
    case "instAccum5":
    case "instAccum10":
    case "instAccum": {
      const { sN, n, s60 } = accumParts(f, c.key);
      if (sN === null) return null;
      if (sN <= 0) return 0;
      if (s60 === null) return 50;
      if (s60 <= 0) return 100;
      return sN / n / (s60 / 60) >= Math.max(c.threshold, c.strongAt) ? 100 : 50;
    }
    case "volPattern": {
      if (f.vGrow == null) return null;
      const dry = Math.min(c.threshold, c.strongAt);
      const grow = Math.max(c.threshold, c.strongAt);
      if (f.vGrow < dry) return 0;
      if (f.vGrow >= grow) return 100;
      return f.vDist != null && f.vDist > 1.2 ? 50 : 100;
    }
    /* 세대 6 — 실전과 **같은 함수**(직선). `grade` 의 세 칸이 아니다 */
    case "lowVol":
      return f.volat20 == null ? null : lowVolGrade(f.volat20, c);
    case "qMarginTrend":
      return f.mTrend == null ? null : grade(f.mTrend, c);
    case "sectorMargin":
      return f.secMT == null ? null : grade(f.secMT, c);
    case "trend": {
      const vs = [...maLines]
        .sort((a, b) => a - b)
        .map((p) => {
          const i = MA_PERIODS.indexOf(p as (typeof MA_PERIODS)[number]);
          return i < 0 ? null : f.ma[i];
        });
      if (vs.some((v) => v === null || v === undefined)) return null;
      const v = vs as number[];
      const full = f.cur >= v[0] && v.every((x, i) => i === 0 || v[i - 1] >= x);
      return full ? 100 : f.cur >= v[0] ? 50 : 0;
    }
    case "newHigh":
    case "nearHigh":
      return f.hiPct === null ? null : grade(f.hiPct, c);
    case "disparity":
      return f.disp === null ? null : grade(f.disp, c);
    case "ma5Gap":
      return f.ma5Gap === null ? null : grade(f.ma5Gap, c);
    case "overhead":
      return f.over === null ? null : grade(f.over, c);
    case "volume":
      return f.volEok === null ? null : grade(f.volEok, c);
    case "naverTheme":
      return f.theme === null ? null : grade(f.theme, c);
    case "foreignFlow": {
      const v = pickFlow(f.fgn5, f.fgn10, f.fgn20, flowDays);
      return v === null ? null : grade(v, c);
    }
    case "instFlow": {
      const v = pickFlow(f.inst5, f.inst10, f.inst20, flowDays);
      return v === null ? null : grade(v, c);
    }
    case "flowStreak":
      return f.fgnStreak === null ? null : grade(f.fgnStreak, c);

    /* ---------------- 수급 개편 (2026-09-01) ---------------- */
    case "flowPersist": {
      /*
       * 여덟 구간(외인 5·10·20·60 · 기관 5·10·20·60) 중 몇이 플러스인가.
       * 신호등(`signalLight`)의 계산과 **같은 규칙**이어야 한다 — 못 잰 구간은
       * 세지 않고, 절반도 못 재면 판정하지 않는다.
       */
      const spans = [5, 10, 20, 60].filter((n) => n <= (c.span ?? 60));
      const byLen: Record<number, [number | null, number | null]> = {
        5: [f.fgn5, f.inst5],
        10: [f.fgn10, f.inst10],
        20: [f.fgn20, f.inst20],
        60: [f.fgn60, f.inst60],
      };
      const vals: (number | null)[] = [];
      for (const n of spans) vals.push(byLen[n][0], byLen[n][1]);
      const measured = vals.filter((v) => v !== null && Number.isFinite(v)) as number[];
      if (measured.length < Math.max(2, spans.length)) return null;
      return grade(measured.filter((v) => v > 0).length, c);
    }
    case "flowAccel": {
      /*
       * 짧은 쪽 ÷ 긴 쪽(일평균). 표본에는 5·10·20·60 만 있으므로 **가장 가까운
       * 짝**으로 잰다 — span 20 이면 5÷20, span 60 이면 20÷60(=60/4 에 가장 가까움).
       */
      const long = c.span ?? 20;
      const pair: [number | null, number, number | null, number] =
        long >= 60 ? [f.fgn20, 20, f.fgn60, 60] : long >= 20 ? [f.fgn5, 5, f.fgn20, 20] : [f.fgn5, 5, f.fgn10, 10];
      const [sv, sn, lv, ln] = pair;
      if (sv === null || lv === null) return null;
      const dS = sv / sn;
      const dL = lv / ln;
      if (dL > 0) return grade(dS / dL, c);
      /* 긴 쪽이 순매도 — 짧은 쪽이 순매수(전환)여도 0 (2026-09-02: 전환은 -0.9%p 였다). 신호등과 같은 규칙 */
      return dS > 0 ? grade(-1, c) : grade(0, c);
    }
    /* 2026-09-02 재검토 신설 둘 */
    case "fgnRatio20": {
      const long = c.span ?? 20;
      const fg = long >= 60 ? f.fgn60 : long >= 20 ? f.fgn20 : f.fgn5;
      if (fg === null || f.mktCap === null || f.mktCap <= 0) return null;
      return grade((fg / 100 / f.mktCap) * 100, c);
    }
    case "shortLevel":
      return f.short5 === null ? null : grade(f.short5, c);
    case "smartMoney": {
      const long = c.span ?? 20;
      const v = long >= 60 ? f.smart60 : long >= 20 ? f.smart20 : f.smart5;
      return v === null ? null : grade(v, c);
    }
    case "marketCap":
    case "largeCap":
      /*
       * 시총은 **U자**라 기준이 둘이다 — `marketCap`(작을수록 좋음, 장세 무관)과
       * `largeCap`(클수록 좋음, 강세장 전용). 재는 값은 같고 눈금만 다르므로
       * 여기서는 한 줄로 받는다. 방향은 `threshold`/`strongAt` 의 자리가 정한다.
       */
      return f.mktCap === null ? null : grade(f.mktCap, c);
    case "flowRatio": {
      /* (외인 + 기관) ÷ 시총 × 100. 순매수는 백만원, 시총은 억원 */
      const long = c.span ?? 20;
      const fg = long >= 60 ? f.fgn60 : long >= 20 ? f.fgn20 : f.fgn5;
      const it = long >= 60 ? f.inst60 : long >= 20 ? f.inst20 : f.inst5;
      if (fg === null || it === null || f.mktCap === null || f.mktCap <= 0) return null;
      return grade((((fg + it) / 100) / f.mktCap) * 100, c);
    }
    case "shortSaleUp": {
      /*
       * 신호등과 **같은 규칙**이어야 한다 — 최근 5일 평균에서 그 이전 15일 평균을
       * 뺀 %p, 그리고 비중 20% 초과분만 수준으로 얹는다.
       */
      if (f.short5 === null) return null;
      const diff = f.short20 === null ? 0 : f.short5 - f.short20;
      const level = Math.max(0, (f.short5 - 20) / 20);
      return grade(diff + level, c);
    }
    case "lendingUp":
      return f.loanUp20 === null ? null : grade(f.loanUp20, c);
    case "foreignRatioUp":
      return f.fgnRatioUp20 === null ? null : grade(f.fgnRatioUp20, c);
    case "profitGrowth":
      return f.profitYoY === null ? null : grade(f.profitYoY, c);
    /* 분기 실적 (2026-09-01) — 그날 이미 공시된 분기만 담겨 있다 */
    case "qStreak":
      return f.qStreak === null ? null : grade(f.qStreak, c);
    case "qYoY":
      return f.qYoY === null ? null : grade(f.qYoY, c);
    case "qMargin":
      return f.qMargin === null ? null : grade(f.qMargin, c);
    case "etfBacking":
      return f.etfBack === null ? null : grade(f.etfBack, c);

    default:
      /* 표본에 없는 기준 — 재무·시가총액·ETF 뒷배. 채점에서 빠진다 */
      return null;
  }
}

/**
 * `flowDays` 에 가장 가까운 합을 고른다.
 *
 * 하루하루를 다 담으면 파일이 수십 MB 라 5·10·20 만 미리 합쳐 뒀다. 그 사이 값을
 * 고르면 **가장 가까운 것으로 재고**, 그 사실을 화면이 적는다 — 조용히 다른 값을
 * 재면 「7일로 바꿨는데 왜 성적이 그대로지」에서 막힌다.
 */
function pickFlow(
  d5: number | null,
  d10: number | null,
  d20: number | null,
  flowDays: number,
): number | null {
  const opts: [number, number | null][] = [
    [5, d5],
    [10, d10],
    [20, d20],
  ];
  let best: [number, number | null] = opts[0];
  for (const o of opts) {
    if (Math.abs(o[0] - flowDays) < Math.abs(best[0] - flowDays)) best = o;
  }
  return best[1];
}

/** 표본이 실제로 재는 수급 날수 — 화면이 「7일이라 했지만 5일로 쟀다」를 적는다 */
export function effectiveFlowDays(flowDays: number): number {
  const opts = [5, 10, 20];
  return opts.reduce((a, b) => (Math.abs(b - flowDays) < Math.abs(a - flowDays) ? b : a), 5);
}

export interface Scored {
  score: number;
  level: "green" | "yellow" | "red";
  /** 위험 축 점수 — 높을수록 위험. 낼 수 없으면 null */
  risk: number | null;
  /**
   * **몇 %나 재고 매긴 점수인가** (2026-09-01) — 무게 기준 0~1.
   *
   * 실제 신호등(`SignalResult.coverage`)과 **같은 정의**여야 한다. 다르면
   * 검증에서 통과한 설정이 실전에서 다른 것을 고른다.
   */
  coverage: number;
  /** 커버리지 미달이라 초록이 막혔나 */
  lowCoverage: boolean;
}

/**
 * 표본 하나를 지금 설정으로 채점한다.
 *
 * 위험 축은 **섞지 않는다** — 실제 신호등과 같은 규칙이다. 위험하면 초록을 막는다.
 */
export function scoreFeat(
  f: Feat,
  cfg: SignalConfig,
  /**
   * **그날의 장세** (2026-09-01) — 없으면 장세를 안 가린다(전부 쓴다).
   *
   * 실제 신호등은 장세에 따라 기준을 갈아 끼운다(신고가는 강세장 승률 +1.4%p,
   * 약세장 -3.9%p). 시뮬레이터가 그걸 안 하면 **실제와 다른 것을 재게 되고**,
   * 그 값을 화면에 「근거」로 띄우면 **틀린 근거**가 된다. 없는 것보다 나쁘다.
   */
  regime?: "bull" | "bear",
): Scored | null {
  const axes: Record<string, { sum: number; w: number }> = {};
  /*
   * **커버리지** — 켜진 기준의 무게 중 실제로 잰 몫. 실제 신호등과 같은 정의다.
   * 장세로 뺀 기준은 분모에 안 넣는다(못 잰 게 아니라 일부러 뺀 것).
   */
  let coverAll = 0;
  let coverGot = 0;
  /* 탈락 (2026-09-02) — 실전과 같은 규칙. 장세로 빠진 기준도 탈락만은 본다 */
  let vetoed = false;
  /* 탈락 승격 넷 (세대 4) — 실전 `killAlerts` 와 같은 문턱. 세대 5 는 끈다(`alertKill` false) */
  if (cfg.alertKill !== false && isHardKill(f, regime)) vetoed = true;
  for (const c of cfg.checks) {
    if (!c.enabled) continue;
    if (c.veto && c.vetoAt !== undefined) {
      const raw = rawOf(f, c, cfg);
      if (raw !== null && Number.isFinite(raw) && (c.axis === "risk" ? raw >= c.vetoAt : raw <= c.vetoAt)) {
        vetoed = true;
      }
    }
    /* 장세를 못 재면 전부 쓴다 — 실제 신호등과 같은 규칙 */
    if (cfg.regimeSwitch && c.regime && regime && c.regime !== regime) continue;
    const g = gradeOf(f, c, cfg, regime);
    /* `optional` 은 못 쟀을 때 결손으로 안 센다 — 실전(`coverPool`)과 같은 규칙 */
    if (g === null && c.optional) continue;
    coverAll += c.weight;
    if (g === null) continue;
    coverGot += c.weight;
    (axes[c.axis] ??= { sum: 0, w: 0 });
    axes[c.axis].sum += g * c.weight;
    axes[c.axis].w += c.weight;
  }
  const coverage = coverAll > 0 ? coverGot / coverAll : 0;
  const lowCoverage = coverAll > 0 && coverage < cfg.minCoverage;
  const risk = axes.risk && axes.risk.w > 0 ? axes.risk.sum / axes.risk.w : null;
  const good = (["trend", "flow", "value"] as const)
    .map((k) => ({ k, a: axes[k] }))
    .filter((x) => x.a && x.a.w > 0);
  if (good.length === 0) return null;
  const wSum = good.reduce((s, x) => s + cfg.axisWeights[x.k], 0);
  if (wSum <= 0) return null;
  const score = Math.round(
    good.reduce((s, x) => s + (x.a.sum / x.a.w) * cfg.axisWeights[x.k], 0) / wSum,
  );
  /*
   * ⚠️ 예전엔 70/45/75 를 **박아 두었다.** 설정을 바꿔도 시뮬레이터의 초록은
   * 안 움직였다는 뜻이다 — 「이 문턱이 좋다」를 재는 도구가 정작 그 문턱을
   * 안 쓰고 있었다. 설정값을 쓴다.
   */
  let level: Scored["level"] =
    risk !== null && risk >= cfg.riskRedAt && cfg.riskBlocksGreen
      ? "red"
      : score >= cfg.greenAt
        ? "green"
        : score >= cfg.yellowAt
          ? "yellow"
          : "red";
  /* 실제 신호등과 같은 규칙 — 덜 쟀으면 초록을 안 준다 */
  if (lowCoverage && level === "green") level = "yellow";
  if (cfg.greenTo < 100 && score > cfg.greenTo && level === "green") level = "yellow";
  /* 기본조건 시총 (세대 5) — 실전과 같이 초록만 막는다. 20일 평균 대금은 표본에 칸이 없어 못 본다 */
  if ((cfg.minMarketCap ?? 0) > 0 && f.mktCap !== null && f.mktCap < (cfg.minMarketCap ?? 0) && level === "green") level = "yellow";
  /* 탈락은 마지막 — 하나라도 걸리면 빨강 (실전 `vetoed` 와 같은 자리) */
  if (vetoed) level = "red";
  return { score, level, risk, coverage, lowCoverage };
}
