import { attachPrevTv, initPrevTradeValue } from "../prevTradeValue.js";
import { attachAfterPct } from "../afterPct.js";
import { Router } from "express";
import { cumulativeRank } from "../cumulativeRank.js";
import type { KiwoomClient } from "../kiwoomClient.js";
import { COMMON_PARAMS, findSpec, specGroups, type RankSpec } from "../rankSpecs.js";
import { getMarketSnapshot } from "../marketSnapshot.js";
import { latestRegularCloses } from "../dailyCloses.js";
import { bare, extras, toNum } from "../rankExtras.js";
import { alCode } from "../alCode.js";
import { etfAll } from "./etf.js";
import { getStockIndex } from "../stockListCache.js";
import { flowRank, flowSums, flowToday, SUBJECT_LABEL, type FlowSubject, twinFromSpans } from "../dailyStore.js";
import { buzzDetail, buzzMany, markEntered, clampDays } from "../inquiryBuzz.js";
import { cumulative, noteLiveSample, samplerStatus } from "../inquirySampler.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSignboard, saveSignboard, type Signboard } from "../signboard.js";
import { isIndexLikeTheme, loadThemes, themesOfStock } from "../naverThemes.js";
import { closeBetPick } from "../closeBetPick.js";
import { closeBetTest } from "../closeBetTest.js";

/**
 * **새벽에 0 으로 초기화된 순위 대신 어제 마감 값** (2026-09-10 — 벤티지 "어제 그 전날
 * 데이터들 … 오늘 오전 일곱 시까지는 들고 있어줘라 … 지금 여섯 시 사십육 분인데 모든
 * 데이터가 초기화돼 있는 것 같네").
 *
 * 키움 순위 TR 은 날이 바뀌면(대략 06시) 거래대금·거래량·등락률을 **0 으로** 준다 —
 * 종목 순서만 어제 것이고 값은 빈 껍데기다. 그 화면은 아무 말도 안 한다.
 *
 * 마지막으로 **값이 있던 응답**을 조회 키(명세·시장·거래소·선택·건수)마다 파일에 남겨 두고,
 * 응답이 빈 껍데기(줄의 대부분이 거래대금 0·등락률 0)면 그것을 대신 준다. 언제까지가
 * 아니라 **값이 다시 생길 때까지** — 08시 NXT 프리마켓이 열리면 거래대금이 붙기 시작하고
 * 그때부터 다시 새 값이다. 파일이라 배포·재시작에도 남는다.
 */
const here = dirname(fileURLToPath(import.meta.url));
const LAST_DIR = join(here, "..", "..", "data", "rankLast");

function lastFile(key: string): string {
  return join(LAST_DIR, `${key.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
}

/* ── 당일 봉 (2026-09-22) ─────────────────────────────────────────────── */

/** 한 종목의 오늘 봉 — 시·고·저·현재가·전일종가 */
export interface DayCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  /** 전일 종가 — 봉을 어디에 놓을지(위/아래)와 색을 정한다. **없으면 시가로 메운다** */
  pc: number;
  /**
   * 키움이 준 **진짜 기준가**(`base_pric`). 메운 적이 없을 때만 있다.
   *
   * ⚠️ 위 `pc` 로 등락률을 세면 안 된다 — 기준가가 0 으로 오는 줄은 시가로 메우므로
   * 그런 줄은 「시가 대비」가 되어 **조용히 틀린다.** 봉을 그리는 데는 메운 값도 쓸모가
   * 있지만(어디에 놓을지), 등락률은 기준가가 진짜일 때만 셀 수 있다.
   *
   * 권리락 날에는 이 값이 어제 종가와 다르다는 점도 그대로다(2026-09-17 퓨쳐켐).
   */
  pcReal?: number;
}

/**
 * **`ka10095` 로 시·고·저를 받는다** — 한 번에 여러 종목(`|`).
 *
 * 순위 TR 은 이 값을 안 준다(ka10032 실측: 칸 13개뿐). 50종목씩 끊어 부르고 10초 캐시를 둔다 —
 * 화면이 자동 새로고침으로 자주 물어도 조회가 그만큼 늘지 않게. 100줄이면 조회 두 번이다.
 */
/**
 * **종목별로** 캐시한다 (2026-09-22 09:17 고침).
 *
 * 처음엔 「종목 묶음 전체」를 열쇠로 썼는데, 장중엔 거래대금 순위가 끊임없이 바뀌어 **한 종목만
 * 갈려도 100종목을 통째로 다시 받았다.** 종목별로 두면 바뀐 것만 받는다 — 대개 0~2종목이다.
 *
 * 수명 20초 — 봉의 시·고·저는 그보다 빨리 안 바뀐다(고가·저가는 하루에 몇 번 갱신될 뿐이고,
 * 현재가는 어차피 화면이 실시간으로 덧씌운다). 10초 새로고침이면 **두 번에 한 번은 조회 0건**이다.
 */
const candleOf = new Map<string, { at: number; v: DayCandle }>();
const CANDLE_TTL_MS = 20_000;

/**
 * **거래소 단추가 봉도 바꾼다** (2026-09-22 — 벤티지: "저거 옵션 선택하면 봉 모양 바뀌게도
 * 구현가능한가? 통합 krx nxt 따로 말야").
 *
 * 처음엔 통합(`_AL`)으로 박아 뒀는데, 그러면 KRX 를 콕 집어 보는 화면에서 **봉만 통합**이라
 * 옆 칸의 KRX 등락률과 다른 얘기를 한다 — 상세 화면에서 이미 한 번 겪은 어긋남이다.
 * `ScreenerPage.tsx:751` 에 적어 둔 원칙(「그 거래소의 값을 보겠다는 뜻이다」)을 봉도 따른다.
 *
 * `ka10095` 는 코드 접미로 거래소를 고른다(`alCode.ts` 참고) — **조회 수는 그대로다.**
 */
function venueSuffix(exchange: string): string {
  return exchange === "1" ? "" : exchange === "2" ? "_NX" : "_AL";
}

async function candles(
  client: KiwoomClient,
  codes: string[],
  /** 1 KRX / 2 NXT / 3 통합 — 화면의 거래소 단추 그대로 */
  exchange = "3",
): Promise<Map<string, DayCandle>> {
  const sfx = venueSuffix(exchange);
  /* 캐시 열쇠에 거래소를 넣는다 — 안 넣으면 단추를 눌러도 앞서 받은 통합 봉이 그대로 나온다 */
  const ck = (code: string): string => `${code}${sfx}`;
  const want = [...new Set(codes.filter((c) => /^[0-9A-Z]{6}$/i.test(c)))];
  const now = Date.now();
  const stale = want.filter((c) => {
    const hit = candleOf.get(ck(c));
    return !hit || now - hit.at >= CANDLE_TTL_MS;
  });
  const abs = (v: unknown): number => Math.abs(Number(String(v ?? "").replace(/[+,\s]/g, "")) || 0);
  for (let i = 0; i < stale.length; i += 50) {
    const part = stale.slice(i, i + 50);
    const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
      stk_cd: part.map((c) => `${c}${sfx}`).join("|"),
    });
    for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
      const code = String(r.stk_cd ?? "").replace(/_(AL|NX)$/i, "");
      const o = abs(r.open_pric);
      const h = abs(r.high_pric);
      const l = abs(r.low_pric);
      const c = abs(r.cur_prc);
      const pc = abs(r.base_pric);
      /* 하나라도 0 이면 봉을 못 그린다 — 안 그리는 편이 거짓 그림보다 낫다.
         NXT 단독은 그날 거기서 안 돈 종목이 0 으로 오는데, 그 줄은 봉이 안 나오는 게 맞다 */
      if (code && o > 0 && h > 0 && l > 0 && c > 0)
        candleOf.set(ck(code), { at: Date.now(), v: { o, h, l, c, pc: pc > 0 ? pc : o, ...(pc > 0 ? { pcReal: pc } : {}) } });
    }
  }
  const out = new Map<string, DayCandle>();
  for (const c of want) {
    const hit = candleOf.get(ck(c));
    if (hit) out.set(c, hit.v);
  }
  /* 메모리라 무한정 두지 않는다 — 오래된 것부터 버린다.
     열쇠에 거래소가 붙어 한 종목이 최대 세 칸을 쓰므로 그만큼 여유를 뒀다 (2026-09-22) */
  if (candleOf.size > 4000) {
    const old = [...candleOf.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 1500);
    for (const [k] of old) candleOf.delete(k);
  }
  return out;
}

/*
 * 여기 있던 `looksReset(rows)` 를 걷어냈다 (2026-09-23).
 *
 * 「거래대금 0 **이면서** 등락률 0」인 줄을 세는 함수였는데, **완성된 줄을 받아서** 셌다.
 * 그런데 그 줄은 이미 등락률이 어제 값으로 메워진 뒤라 조건이 구조적으로 안 걸렸다 —
 * 함수 자체가 틀린 게 아니라 **보는 시점이 틀렸다.** 이제 메우기 직전에 `rawEmpty` 로
 * 세므로(아래 `fluWasZero`) 같은 함수를 다시 만들 이유가 없다.
 */

/**
 * **0짜리 줄로는 덮어쓰지 않는다** (2026-09-23).
 *
 * 이 파일은 새 날 아침에 표를 되살리는 **유일한 원본**이다. 그런데 2026-09-23 아침에 거래대금이
 * 전부 0 인 줄로 덮여 어제 것이 사라졌다 — 되살릴 원본 자체가 없어지니 다음 날에도 못 고친다.
 * 부르는 쪽 판정이 틀려도 여기서 한 번 더 막는다. 문지기가 둘이어야 하는 종류의 자리다.
 */
function worthSaving(rows: unknown[]): boolean {
  const live = rows.filter((r) => {
    const tv = (r as { tv?: unknown }).tv;
    return typeof tv === "number" && tv > 0;
  }).length;
  /* 다섯 줄 중 하나라도 거래대금이 살아 있으면 장이 돈 것이다 */
  return live >= Math.max(1, Math.floor(rows.length * 0.2));
}

async function saveLast(key: string, rows: unknown[]): Promise<void> {
  if (!worthSaving(rows)) return;
  try {
    await mkdir(LAST_DIR, { recursive: true });
    await writeFile(lastFile(key), JSON.stringify({ at: new Date().toISOString(), rows }), "utf8");
  } catch {
    /* 못 남겨도 지금 응답은 그대로 나간다 */
  }
}

async function loadLast(key: string): Promise<{ at: string; rows: unknown[] } | null> {
  try {
    return JSON.parse(await readFile(lastFile(key), "utf8")) as { at: string; rows: unknown[] };
  } catch {
    return null;
  }
}

function kstStamp(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 9 * 3600_000);
  return `${d.toISOString().slice(5, 10).replace("-", "/")} ${d.toISOString().slice(11, 16)}`;
}

/**
 * 시세분석 — 레지스트리에 등록된 순위 조회를 하나의 라우트로 처리한다.
 *
 * 순위마다 라우트를 만들면 같은 코드를 계속 복사하게 된다.
 * 명세(rankSpecs.ts)만 늘리면 화면까지 자동으로 붙는 구조로 뒀다.
 */

/**
 * KRX 정규장이 이미 시작했나 (평일 09:00 KST 이후).
 *
 * 마감 뒤에도 참이다 — 「오늘 KRX 값이 만들어졌나」를 묻는 것이지 지금 열려 있는지를
 * 묻는 게 아니다. 09시 전이면 KRX 자리에 있는 건 **장전 시간외종가**뿐이다.
 */
function krxSessionStarted(at = Date.now()): boolean {
  const d = new Date(at);
  const kst = new Date(d.getTime() + (9 * 60 + d.getTimezoneOffset()) * 60_000);
  if (kst.getDay() === 0 || kst.getDay() === 6) return false;
  return kst.getHours() * 60 + kst.getMinutes() >= 9 * 60;
}

function mapRow(row: Record<string, unknown>, spec: RankSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {
    code: bare(row.stk_cd),
    name: String(row.stk_nm ?? "").trim(),
  };
  for (const c of spec.columns) {
    // 이름은 위에서 이미 넣었고, 나머지는 형에 맞춰 변환한다
    if (c.key === "stk_nm") continue;
    /* 응답 이름이 다르면(`src`) 거기서 읽어 우리 이름으로 낸다 */
    const raw = row[c.src ?? c.key];
    const n = toNum(raw);
    /*
     * ⚠️ **가격은 부호를 떼서 내보낸다.**
     *
     * 키움은 하락 종목의 현재가를 `-52500` 처럼 **음수로** 준다(하락 표시 관행이다).
     * 그걸 그대로 흘리고 있었다 — 거래대금 상위 100줄 중 **50줄이 음수 가격**이었다.
     * 시세분석 화면은 그리면서 `Math.abs` 를 해 눈에 안 띄었지만, 이 응답을 쓰는
     * 다른 코드는 −52,500원을 그대로 받는다. **화면에서 가려서 없는 척하면 안 된다.**
     *
     * 여기서 부호를 떼도 잃는 게 없다 — 오르내림은 `flu_rt` 가 말한다.
     */
    out[c.key] = c.type === "text" ? String(raw ?? "") : c.type === "price" && n !== null ? Math.abs(n) : n;
  }
  return out;
}

/**
 * **기간 선택지는 한 벌뿐이다** (2026-09-09).
 *
 * 벤티지: "5일 10일 20일 이렇게 표현해줘 다른 부분(주포 순매수, 외국인 순매수 등)도
 * 점검해서 동일한 기준으로 해주고."
 *
 * 점검해 보니 표기(「N일」)는 이미 같았는데 **목록이 갈려 있었다** — 누적등락률은
 * `3·5·10·20·60`, 순매수 계열은 `1·5·10·20·60`. 같은 화면에서 조회를 옮기면 첫 단추가
 * 3일이었다 1일이었다 했다. 곳마다 목록을 적어 두면 이렇게 갈린다.
 *
 * 합집합으로 세운다 — 쓰던 기간이 하나도 안 사라진다. 기본값은 둘 다 5일로 같았다.
 */
const SPAN_OPTIONS = [
  /* 「1일」보다 「당일」이 읽힌다 — 줄마다 붙는 수급 단추와 같은 말을 쓴다 (2026-11-29) */
  { value: "1", label: "당일" },
  { value: "3", label: "3일" },
  { value: "5", label: "5일" },
  { value: "10", label: "10일" },
  { value: "20", label: "20일" },
  { value: "60", label: "60일" },
];

/** 화면이 고르는 기간 — 그 밖의 값은 안 받는다 */
const SPAN_VALUES = SPAN_OPTIONS.map((o) => Number(o.value));

/**
 * **어느 순위에나 수급을 얹는다** (2026-09-09).
 *
 * 벤티지: "수급 5일, 10일, 20일 외국인 기관 주포 이런 애들 수급, 그리고 거래대금,
 * 시가총액 이런 것도 적용해서 넣어줘. 현재 시세 분석에 이거 안 붙어 있는 애들도 있잖아."
 *
 * 시가총액·거래대금은 `extras()` 가 이미 모든 줄에 붙이고 있었다. 수급은 없었다 —
 * 순위 TR 이 안 주니까. 원장에서 더한다(조회 0회).
 *
 * **세 기간을 한꺼번에 준다** (2026-09-09 저녁 — 벤티지 "외국인 주포 10일 20일도
 * 추가하자"). 처음엔 화면이 기간 하나를 골라 `flow=` 로 보냈는데, 5·10·20일을 나란히
 * 놓고 견주는 게 쓰는 방식이었다. 원장은 종목당 한 번 읽고(캐시) 창만 셋을 자르므로
 * 세 번이 한 번과 값이 같다. 줄마다 `flow: { "5": {...}, "10": {...}, "20": {...} }` —
 * 각각 `fgn·trust·pen·samo·smart`(억원)와 `days`(실제 더한 날). 원장이 없는 종목은
 * 값이 `null` — 「모른다」를 0 으로 적지 않는다.
 */
/**
 * 줄마다 얹는 수급의 기간들.
 *
 * **당일(1일)을 넣었다** (2026-11-29 — 벤티지: "순매수 상위 것들 … 봅니깐 5일부터 기준으로
 * 잡고 있네. 당일도 잡아줘. 당일 얼마나 많이 샀는지가 다음날 매수에 지표가 될 수 있으니깐").
 *
 * 조회는 안 는다 — `flowOf` 가 종목 원장을 10분 캐시해 두므로 기간 하나가 늘어도 **같은
 * 배열을 한 번 더 자르고 더할 뿐**이다. 파일을 다시 읽지 않는다.
 *
 * **여섯으로 맞췄다** (2026-11-29 — 벤티지: "당일 3일 5일 10일 20일 60일 동시선택
 * 안되나? 한개씩 밖에 못보는 걸로 바꿔놨네"). 위의 **기간** 줄(순위를 매길 기간)은 하나만
 * 고르는 게 맞다 — 무엇으로 줄 세울지는 하나여야 한다. 여러 기간을 **나란히 보는** 자리는
 * 이 줄이라, 기간 줄과 같은 여섯 칸을 준다. 기본은 넷(당일·5·10·20) 그대로 — 여섯을 다
 * 켜면 주체당 여섯 칸이라 표가 넓어진다. 켜고 끄는 것은 사람이 한다.
 *
 * ⚠️ 원장의 오늘 수급은 **마감 뒤 정리(15:55~16:10)** 에 들어온다. 그 전에 「당일」을 보면
 * 가장 최근 거래일(=어제)이 잡힌다. 「없는 날」이 아니라 「아직 안 들어온 날」이라 0 으로
 * 굳히지 않는다 — 화면이 `days` 로 실제 더한 날 수를 같이 받는다.
 */
const FLOW_SPANS = [1, 3, 5, 10, 20, 60] as const;
/**
 * 🧲 **쌍끌이 판정은 5·10·20일 그대로** — 당일을 끼워 넣지 않는다.
 *
 * `twinFromSpans` 는 `rows.length === 3` 을 본다. `FLOW_SPANS` 를 그대로 넘기면 넷이 되어
 * **판정이 조용히 전부 false 가 된다**(표식이 소리 없이 사라진다). 그리고 쌍끌이는 실측으로
 * 세 기간을 놓고 고른 기준이라([[signal-recheck-260911]]) 당일을 넣는 것은 기준 변경이다 —
 * 문턱·무게는 12월 말까지 동결이다.
 */
const TWIN_SPANS = [5, 10, 20] as const;

async function withFlow<T extends { code: string }>(rows: T[]): Promise<T[]> {
  const codes = rows.map((r) => r.code);
  const sums = await Promise.all(FLOW_SPANS.map((span) => flowSums(codes, span).catch(() => new Map())));
  const withF = rows.map((r) => {
    const flow: Record<string, unknown> = {};
    FLOW_SPANS.forEach((span, i) => {
      const f = sums[i].get(r.code);
      flow[String(span)] = {
        fgn: f?.fgn ?? null,
        trust: f?.trust ?? null,
        pen: f?.pen ?? null,
        samo: f?.samo ?? null,
        smart: f?.smart ?? null,
        days: f?.days ?? 0,
      };
    });
    /* 🧲 판정을 서버에서 붙인다 — 웹이 따로 셀 필요가 없다(정의 두 곳 문제, 2026-09-16) */
    /* ⚠️ `TWIN_SPANS` 로만 — 당일을 끼우면 `twinFromSpans` 의 「셋」 조건이 깨져 표식이 사라진다 */
    const spans = TWIN_SPANS.map((span) => {
      const i = FLOW_SPANS.indexOf(span);
      return { fgn: sums[i].get(r.code)?.fgn ?? null, smart: sums[i].get(r.code)?.smart ?? null };
    });
    /* 수급이 며칠까지인가 — 장중엔 어제까지다. 화면 머리글에 날짜로 적는다 (2026-12-28) */
    return { ...r, flow, flowAsOf: sums[0].get(r.code)?.last ?? null, ...twinFromSpans(spans) };
  });
  /* 「전일 ±%」 — 모든 표가 이 깔때기를 지나므로 여기 한 곳에서 (2026-12-04, prevTradeValue.ts) */
  /* 「시간외 ±%」 — 정규장 종가 대비 (2026-12-04, afterPct.ts) */
  return attachAfterPct(attachPrevTv(withF));
}

export function createRankSpecRouter(client: KiwoomClient): Router {
  const router = Router();
  initPrevTradeValue(client);

  /** 트리에 그릴 목록 */
  router.get("/specs", (_req, res) => {
    res.json({ groups: specGroups() });
  });

  /**
   * 순위 조회.
   * `market` 은 000 전체 / 001 코스피 / 101 코스닥,
   * `exchange` 는 1 KRX / 2 NXT / 3 통합 (명세가 허용한 조회에서만).
   */
  /**
   * 누적등락률 상위 — **키움에 없어서 우리가 계산한다.**
   *
   * 100종목 일봉을 받아야 해서 처음 한 번은 30초쯤 걸린다. 그 뒤 10분은 캐시다.
   */
  router.get("/cumulative", async (req, res, next) => {
    try {
      const market = typeof req.query.market === "string" ? req.query.market : "000";
      /*
       * ⚠️ 바닥이 2 였다 (2026-09-09). 기간 선택지를 한 벌로 합치면서 1일이 생겼는데,
       * 그대로 두면 **단추는 「1일」이라 적고 속으로는 2일을 재는** 꼴이 된다. 화면이
       * 말하는 것과 서버가 세는 것이 다르면 그건 조용한 거짓말이다.
       * 하루 누적은 곧 전일 대비라 계산도 멀쩡하다(`cs[len-1-days]`, 봉 두 개면 된다).
       */
      const days = Math.min(Math.max(Number(req.query.days) || 5, 1), 60);
      /*
       * **모집단을 500까지 연다** (2026-09-02). 예전 상한이 200 이었던 것은
       * 종목마다 일봉을 받아 260ms 씩 쉬어야 했기 때문이다 — 200종목이면 52초.
       * 이제 저장해 둔 전종목 일봉을 읽으므로 500도 1초대다.
       */
      const universe = Math.min(Math.max(Number(req.query.universe) || 100, 20), 500);
      const r = await cumulativeRank(client, market, days, universe);

      /*
       * ## **시세분석의 다른 순위와 같은 모양으로 준다** (2026-09-02)
       *
       * 벤티지: "이 버튼에만 신호등 켜기 메뉴가 안보이네" / "그리고 필터 메뉴도
       * 넣어줘"
       *
       * 이 조회만 화면에서 **다른 컴포넌트**로 그려지고 있었다. 그래서 신호등
       * 켜기·필터·열 순서·쪽 넘김이 전부 없었다 — 없는 게 아니라 **그 자리에
       * 안 붙은** 것이다.
       *
       * `spec` 을 같이 주면 화면이 다른 순위와 똑같이 그린다. 화면을 한 벌로
       * 만드는 편이 낫다 — 두 벌이면 한쪽만 고쳐지는 일이 반드시 생긴다.
       *
       * ⚠️ 행의 키 이름을 `spec.columns` 에 맞춘다. 서버가 `cumRate`·`todayRate`
       * 처럼 부르던 것을 그대로 두고 열 정의만 그 이름으로 적는다.
       */
      res.json({
        ...r,
        spec: {
          key: "cumulative",
          label: `누적등락률 상위 (${days}일)`,
          /*
           * ⚠️ 등락률 칸은 **`pct`** 다 (2026-09-22 — 벤티지: "누적 등락률 표기 방식이 좀 이상하네.
           * 글자마다 색깔도 없고 옳은 건지 아닌 건지 구분이 잘 안 가는데").
           *
           * 여태 전부 `num` 이라 `11.178` 처럼 **부호도 % 도 색도 없이** 소수 셋째 자리까지 나왔다.
           * 오른 것과 내린 것이 같은 흰 글자라 표를 읽을 수가 없었다. `pct` 는 `+11.18%` 로 줄이고
           * 빨강/파랑을 칠하며 굵게 쓴다(`web/src/pages/ScreenerPage.tsx` 의 `cell()`).
           * 현재가는 `price` — 부호로 색을 칠하지 않는다(키움의 음수 표기 관행과 헷갈리지 않게).
           */
          columns: [
            { key: "cur_prc", label: "현재가", type: "price" },
            { key: "todayRate", label: "오늘", type: "pct" },
            { key: "r3", label: "3일", type: "pct" },
            { key: "cumRate", label: `${days}일 누적`, type: "pct" },
            { key: "r10", label: "10일", type: "pct" },
            { key: "r20", label: "20일", type: "pct" },
            { key: "r60", label: "60일", type: "pct" },
            { key: "trde_prica", label: "거래대금", type: "num" },
          ],
          exchange: false,
          choices: [
            {
              param: "days",
              label: "기간",
              def: "5",
              options: SPAN_OPTIONS,
            },
          ],
          note: r.note,
        },
        exchange: "3",
        /*
         * 화면이 읽는 키로 맞춰 다시 낸다 — 값 자체는 그대로다.
         *
         * ⚠️ **`extras` 를 빼먹으면 화면이 터진다** (2026-09-02 실측:
         * `Cannot read properties of undefined (reading 'toFixed')`). 시세분석
         * 표는 시가총액·회전율 칸을 늘 그리는데 그건 순위 응답이 실어 주는
         * 값이다. 다른 순위 경로는 전부 `extras()` 를 붙이고 있었고 여기만
         * 안 붙어 있었다 — 이 조회가 원래 다른 화면으로 그려졌기 때문이다.
         */
        rows: await (async () => {
          const index = await getStockIndex(client).catch(() => new Map());
          return withFlow(r.rows.map((x, i) => {
            const ex = extras(
              { cur_prc: String(x.price), now_trde_qty: "0", stk_cd: x.code },
              index.get(x.code),
            );
            return {
              ...x,
              ...ex,
              rank: i + 1,
              cur_prc: x.price,
              flu_rt: x.todayRate,
              trde_prica: x.tradeValue,
              /*
               * **거래대금은 억원으로** (2026-09-22). `extras` 를 `now_trde_qty:"0"` 으로 부르니 `tv` 가
               * null 이 되고, 화면은 `tv` 가 있을 때만 억/조로 줄인다 — 그래서 이 탭만 백만원 원값
               * (`13,702,300`)으로 찍혔다. 거래대금 상위는 같은 값을 「13.7조」로 보여 준다.
               * 우리가 이미 들고 있는 값(백만원)을 억원으로 바꿔 얹으면 같은 눈이 된다.
               */
              tv: x.tradeValue > 0 ? Math.round(x.tradeValue / 100) : null,
            };
          }));
        })(),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **시가총액 상위** — 키움에 없어서 우리가 세운다.
   *
   * 순위 TR 에는 시가총액 순위가 없다. 그런데 「그 종목이 얼마짜리 회사인가」로 줄을 세워
   * 보는 일은 실제로 잦다 — 같은 +5% 라도 3천억과 30조는 다른 사건이다.
   *
   * 재료는 이미 있다. 시황 스냅샷이 업종 구성종목을 모아 두면서 **시가총액을 같이** 들고
   * 있다. 새로 조회하지 않고 그걸 세운다.
   *
   * ⚠️ **스냅샷에 없는 종목은 못 센다.** 스냅샷은 업종 구성종목으로 만드는데 키움이
   * 일부 업종의 구성종목을 안 주고 ETF·리츠는 업종에 안 잡힌다. 시총 상위는 대형주라
   * 거의 다 들어오지만, 「전 종목을 다 본 순위」는 아니라는 걸 화면에 적어 둔다.
   */
  /**
   * **정규장 종가 대비 장외 괴리율** (2026-09-14 — 벤티지: "이제 괴리율 계산을 KRX 나 NXT 기준에서
   * 정규장·애프터장으로 해야 되지 않니? 지금 저건 의미가 없어 보이는데").
   *
   * ## 왜 KRX 대 NXT 가 아닌가
   *
   * 처음엔 키움 MTS 「KRX/NXT 괴리율 순위」를 그대로 따라 두 거래소 가격을 맞댔다. 그런데 애프터마켓이
   * 생긴 오늘부터 16:00~20:00 은 **KRX 도 NXT 도 둘 다 살아 있다.** 16:09 에 재 보니 겹친 39종목의
   * 중앙값 0%, 최대 0.25% — 차익거래가 눌러서 **아무것도 안 보인다.** 벤티지 말이 맞다.
   *
   * 트레이더가 장외에서 보고 싶은 것은 **「정규장이 끝난 뒤 얼마나 움직였나」**다. 공시·뉴스가 장 뒤에
   * 나오면 그게 여기서 먼저 드러난다. 그래서 기준을 거래소가 아니라 **시간**으로 바꾼다.
   *
   * ## 기준선 하나로 아침과 저녁을 같이 본다
   *
   *   08:00~09:00  NXT 프리마켓   vs **앞 장의 정규장 종가**
   *   15:30~16:00  NXT (KRX 공백) vs **오늘 정규장 종가**
   *   16:00~20:00  KRX 애프터     vs **오늘 정규장 종가**
   *   20:00~ 다음날 08:00  장외 마감값 vs 오늘 정규장 종가 — 「오늘 장 뒤에 얼마나 갔나」 정리
   *   09:00~15:30  정규장 중 — 이 순위는 뜻이 없다. 등락률 순위를 보면 된다
   *
   * 기준선은 15:40 에 찍어 두는 **정규장 종가 파일**(`data/regularCloses`)이다. 키움 등락률은 전일 종가
   * 대비라 오늘 정규장 종가를 모른다 — 우리가 찍은 값이 유일한 기준이다. 파일이 없으면 지어내지 않고
   * 빈 목록과 이유를 돌려준다.
   *
   * ## 어느 거래소 가격을 쓰나
   *
   * 16:00~20:00 은 KRX 애프터가 본 시장이라 KRX 를 먼저 보고, KRX 에서 안 돈 종목(ETF·관리 등 애프터
   * 제외)은 NXT 로 채운다. 그 밖의 시간은 NXT 만 돈다. 줄마다 어느 쪽 값인지 `src` 로 적는다.
   * 줄에 붙어 오는 `nxtPrice` 는 **통합 가격**이라 16시 뒤엔 KRX 체결이 섞인다 — 안 쓴다.
   *
   * `/:key` 보다 **위에** 있어야 한다.
   */
  router.get("/after-gap", async (req, res, next) => {
    try {
      const market = ["000", "001", "101"].includes(String(req.query.market)) ? String(req.query.market) : "000";
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 300);
      const d = new Date(Date.now() + 9 * 3600_000);
      const today = d.toISOString().slice(0, 10);
      const min = d.getUTCHours() * 60 + d.getUTCMinutes();
      const wd = d.getUTCDay();
      const weekend = wd === 0 || wd === 6;

      type Phase = "pre" | "regular" | "gap" | "after" | "closed";
      const phase: Phase = weekend
        ? "closed"
        : min >= 480 && min < 540
          ? "pre"
          : min >= 540 && min < 930
            ? "regular"
            : min >= 930 && min < 960
              ? "gap"
              : min >= 960 && min < 1200
                ? "after"
                : "closed";
      const PHASE_LABEL: Record<Phase, string> = {
        pre: "NXT 프리마켓 — 앞 장 정규장 종가 대비",
        regular: "정규장 중",
        gap: "15:30~16:00 공백 — NXT 가 오늘 정규장 종가 대비",
        after: "애프터마켓 — 오늘 정규장 종가 대비",
        closed: "장 뒤 — 오늘 정규장 종가 대비 마감값",
      };

      const spec = {
        key: "after-gap",
        label: "정규장 대비 장외",
        columns: [
          { key: "rank", label: "순위", type: "num" },
          { key: "base", label: "정규장 종가", type: "price" },
          { key: "cur_prc", label: "지금", type: "price" },
          /* 부호가 뜻이다 — 양수면 장 뒤에 올랐다 */
          { key: "gap", label: "장외 괴리", type: "pct" },
        ],
        exchange: false,
        note:
          "정규장이 끝난 뒤(또는 장 전) 얼마나 움직였나입니다. 기준은 정규장 종가 — 저녁엔 오늘, 아침엔 앞 장. " +
          "16:00~20:00 은 KRX 애프터 값, 그 밖의 시간과 애프터 제외 종목(ETF·관리 등)은 NXT 값을 씁니다. " +
          "정규장 중(09:00~15:30)에는 뜻이 없어 비워 둡니다 — 등락률 순위를 보세요.",
      };

      if (phase === "regular") {
        res.json({ spec, market, exchange: "3", phase, phaseLabel: PHASE_LABEL[phase], rows: [], empty: "정규장 중에는 장외 괴리가 없습니다 — 15:30 뒤에 다시 여세요." });
        return;
      }
      /* 아침은 앞 장, 그 밖엔 오늘. 15:30~15:40 은 오늘 파일이 아직 없다 — 앞 장으로 떨어지면 틀린 기준이다 */
      const wantToday = phase !== "pre";
      const found = await latestRegularCloses(today);
      if (!found || (wantToday && found.date !== today)) {
        res.json({
          spec,
          market,
          exchange: "3",
          phase,
          phaseLabel: PHASE_LABEL[phase],
          rows: [],
          empty: wantToday ? "오늘 정규장 종가를 아직 못 찍었습니다 — 15:40 에 찍힙니다." : "기준이 될 정규장 종가 파일이 없습니다.",
        });
        return;
      }
      const base = found.closes;

      const LIST = "trde_prica_upper";
      const pull = async (stex: string, pages: number) => {
        const out: Record<string, unknown>[] = [];
        let contYn = "N";
        let nextKey = "";
        for (let page = 0; page < pages; page += 1) {
          const r = await client.request<Record<string, unknown>>(
            "/api/dostk/rkinfo",
            "ka10032",
            { ...COMMON_PARAMS, mrkt_tp: market, stex_tp: stex },
            page === 0 ? {} : { contYn, nextKey },
          );
          const got = Array.isArray(r.data[LIST]) ? (r.data[LIST] as Record<string, unknown>[]) : [];
          if (got.length === 0) break;
          out.push(...got);
          contYn = r.contYn;
          nextKey = r.nextKey;
          if (contYn !== "Y" || !nextKey) break;
        }
        return out;
      };
      const [nxtRows, krxRows] = await Promise.all([pull("2", 2), phase === "after" || phase === "closed" ? pull("1", 3) : Promise.resolve([])]);

      type Px = { price: number; row: Record<string, unknown> };
      const nxtOf = new Map<string, Px>();
      const krxOf = new Map<string, Px>();
      for (const r of nxtRows) {
        const px = toNum(r.cur_prc);
        if (px !== null && px !== 0) nxtOf.set(bare(r.stk_cd), { price: Math.abs(px), row: r });
      }
      for (const r of krxRows) {
        const px = toNum(r.cur_prc);
        if (px !== null && px !== 0) krxOf.set(bare(r.stk_cd), { price: Math.abs(px), row: r });
      }
      /*
       * **어느 값을 쓰나** — KRX 가 장 뒤에 **움직였으면** KRX(본 시장), 아니면 NXT.
       *
       * KRX 값이 정규장 종가와 같다는 건 애프터에서 안 돌았다는 뜻이다. 관리·투자경고처럼 KRX 애프터에
       * 안 들어가는 종목이 여기 걸리는데, 그 종목도 NXT 에선 움직일 수 있다. KRX 를 무조건 먼저 쓰면
       * 그 움직임이 **0 으로 가려진다.** 16:31 에 재 보니 KRX·NXT 가 둘 다 돈 종목은 차이가 0.25% 안쪽이라
       * 어느 쪽을 써도 뜻이 같다 — 갈리는 건 한쪽이 멈춘 종목뿐이고, 그땐 움직인 쪽이 사실이다.
       */
      const pick = new Map<string, { price: number; src: "KRX" | "NXT"; row: Record<string, unknown> }>();
      for (const code of new Set([...nxtOf.keys(), ...krxOf.keys()])) {
        const b = base.get(code);
        const k = krxOf.get(code);
        const n = nxtOf.get(code);
        if (k && (!n || (b !== undefined && k.price !== b))) pick.set(code, { price: k.price, src: "KRX", row: k.row });
        else if (n) pick.set(code, { price: n.price, src: "NXT", row: n.row });
      }

      const index = await getStockIndex(client).catch(() => new Map());
      const rows = [...pick.entries()]
        .map(([code, p]) => {
          const b = base.get(code);
          if (!b || b <= 0) return null;
          const gap = Math.round(((p.price - b) / b) * 10000) / 100;
          const ex = extras({ ...p.row, cur_prc: String(p.price) }, index.get(code));
          return {
            code,
            name: String(p.row.stk_nm ?? "").trim(),
            base: b,
            cur_prc: p.price,
            gap,
            absGap: Math.abs(gap),
            /*
             * 등락률은 **키움이 준 전일 대비 값 그대로**다. 괴리로 덮지 않는다 — 화면이 이 칸에 실시간
             * 등락률을 덧씌우므로 덮으면 한 칸에 두 뜻이 섞인다. 장외 괴리는 `gap` 칸 하나가 말한다.
             */
            flu_rt: toNum(p.row.flu_rt),
            src: p.src,
            ...ex,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.absGap - a.absGap)
        .slice(0, limit)
        .map((x, i) => ({ ...x, rank: i + 1 }));
      /*
       * **등락률 칸도 개장 전엔 0 이다** (2026-09-22). `gap`(장외 괴리)은 제 값이 나오는데 전일 대비
       * 등락률만 0 이라, 위쪽 「상승 N · 하락 N」 요약이 전부 보합으로 세어지고 등락률 필터도 헛돌았다.
       * 다른 탭과 같은 처방 — 정확히 0 일 때만 스냅샷의 어제 값으로.
       */
      const snapGap = await getMarketSnapshot(client).catch(() => null);
      if (snapGap) {
        for (const x of rows) {
          const s = snapGap.byCode.get(x.code);
          if (s && s.changeRate !== 0 && toNum(x.flu_rt) === 0) x.flu_rt = s.changeRate;
        }
      }

      res.json({
        spec: { ...spec, note: `${PHASE_LABEL[phase]} · 기준 ${found.date} 정규장 종가. ` + spec.note },
        market,
        exchange: "3",
        phase,
        phaseLabel: PHASE_LABEL[phase],
        baseDate: found.date,
        rows: await withFlow(rows),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **최근조회** (2026-09-22 — 벤티지: "시세분석 거래대금 상위 앞부분에 최근조회 넣어서 내가
   * 최근에 조회한 목록 보이게 해줄래? 표구성은 거래대금 상위랑 동일하게").
   *
   * 목록 자체는 **브라우저에 있다**(`useRecentStocks`, localStorage) — 기기마다 보는 종목이
   * 다르니 서버에 둘 이유가 없다. 그래서 화면이 코드를 들고 와야 하고, 이 라우트는 그 코드에
   * 표를 입히는 일만 한다. 순서도 화면이 준 순서 그대로다(가장 최근이 맨 위).
   *
   * 값은 **ka10095 한 번**으로 받는다(50종목까지 `|` 로 묶임). 시황 스냅샷을 쓰지 않는 이유:
   * 스냅샷은 업종 구성종목으로 만들어서 **ETF·리츠가 빠진다**(시가총액 상위 주석 참고).
   * 최근 본 종목에는 ETF 가 섞이는 게 당연해서, 빠지면 그 줄만 조용히 사라진다.
   *
   * 다른 순위 탭과 **같은 표**가 되도록 `extras`(거래대금·회전율·시총·보통주 여부)와
   * `withFlow`(수급 칩·🧲 판정), 봉(`candle=1`)을 똑같이 붙인다.
   */
  /** 세 입구가 나눠 쓰는 표 (2026-12-01) — 「최근조회」가 뚫어 둔 길이다. 아래 주석 참고 */
  const CODE_COLS = [
    { key: "rank", label: "순서", type: "num" as const },
    { key: "stk_nm", label: "종목명", type: "text" as const },
    { key: "cur_prc", label: "현재가", type: "price" as const },
    { key: "flu_rt", label: "등락률", type: "pct" as const },
    { key: "trde_prica", label: "거래대금", type: "num" as const },
    { key: "now_trde_qty", label: "거래량", type: "num" as const },
  ];

  /**
   * **코드 목록에 표를 입힌다** — 최근조회 · 관심종목 · ETF 가 같이 쓴다 (2026-12-01).
   *
   * 2026-09-22 에 「최근조회」가 이 길을 뚫었다: 목록은 다른 데 있고(브라우저 localStorage,
   * 관심종목 원장, ETF 전체시세) 이 함수는 **그 코드에 표를 입히는 일만** 한다.
   *
   * 벤티지가 "거래대금 상위 앞에 관심종목중에서 현미경하고, ETF 넣자" 고 했을 때, 새 조회를
   * 두 벌 더 짜는 대신 **이미 있는 길에 입구를 둘 더 낸** 까닭이 그것이다. 세 탭이 한 코드를
   * 쓰면 한 곳만 고쳐도 셋이 같이 낫는다 — `recent` 가 겪은 「ETF 코드는 숫자가 아니다」
   * 같은 일을 세 번 겪지 않는다.
   *
   * 값은 **ka10095** 로 받는다(50종목씩 묶음). 시황 스냅샷을 안 쓰는 까닭은 그게 업종
   * 구성종목으로 만들어져 **ETF·리츠가 빠지기** 때문이다 — 여기 셋 다 ETF 가 섞이는 자리다.
   */
  async function codeTable(
    req: Parameters<Parameters<Router["get"]>[1]>[0],
    res: Parameters<Parameters<Router["get"]>[1]>[1],
    kind: { key: string; label: string; rankLabel: string; note: string; empty: string },
    given?: string[],
  ) {
    const RANK_LABEL = kind.rankLabel;
    const COLS = CODE_COLS.map((c) => (c.key === "rank" ? { ...c, label: RANK_LABEL } : c));
      /*
       * ⚠️ **ETF 코드는 숫자가 아니다** (2026-10-07 — 벤티지: "etf 검색해서 넣어봣는데
       * 최근조회에 안떠"). `0091P0` 처럼 영문이 섞인다. 예전 필터 `^\d{6}$` 가 그런 줄을
       * 통째로 버려서, 목록에는 멀쩡히 쌓였는데 표에서만 조용히 사라졌다.
       *
       * `dailyCloses` 가 2026-09-01 에 같은 병을 같은 처방으로 고쳤다(「여섯 자리 영숫자」).
       * 이 라우트는 주석에 **「최근 본 종목에는 ETF 가 섞이는 게 당연하다」**고까지 적어
       * 놓고 정작 입구에서 거르고 있었다.
       */
      const codes = [
        ...new Set(
          (given ?? String(req.query.codes ?? "").split(","))
            .map((c) => bare(String(c).trim()))
            .filter((c) => /^[0-9A-Z]{6}$/i.test(c)),
        ),
      ].slice(0, 200); /* ka10095 는 50씩 묶어 부른다 — 200 이면 네 번 */

      const market = ["000", "001", "101"].includes(String(req.query.market)) ? String(req.query.market) : "000";
      const spec = { key: kind.key, label: kind.label, columns: COLS, exchange: false, choices: [], note: kind.note };

      if (codes.length === 0) {
        res.json({ spec, market, exchange: "3", rows: [], empty: kind.empty });
        return;
      }

      const index = await getStockIndex(client).catch(() => new Map());
      /** 코드 → ka10095 원줄 */
      const quoteOf = new Map<string, Record<string, unknown>>();
      for (let i = 0; i < codes.length; i += 50) {
        const part = codes.slice(i, i + 50);
        const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
          /*
           * `_AL`(KRX+NXT 통합)은 **숫자 6자리에만** 붙인다 — `alCode` 가 그 규칙을 들고 있다.
           * 여기서 모든 코드에 손으로 붙이고 있었는데, `0091P0_AL` 같은 건 조회가 깨진다.
           */
          stk_cd: part.map((c) => alCode(c)).join("|"),
        });
        for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
          const code = bare(r.stk_cd);
          if (code) quoteOf.set(code, r);
        }
      }

      /*
       * 시장 단추(전체·코스피·코스닥)는 이 화면에 늘 떠 있다. 여기서도 걸러 주지 않으면
       * **눌러도 아무 일이 없는 단추**가 된다 — 고장으로 보인다.
       * ETF 처럼 `mkt` 이 비는 줄은 「전체」에서만 보인다(코스피도 코스닥도 아니다).
       */
      const wantMkt = market === "001" ? "코스피" : market === "101" ? "코스닥" : null;
      const drawn = codes
        .map((code, i) => {
          const q = quoteOf.get(code);
          const e = index.get(code);
          /* 값을 못 받은 줄도 **버리지 않는다** — 이름이라도 남아야 「없어졌나」 헷갈리지 않는다 */
          const ex = extras(q ?? { cur_prc: "0", now_trde_qty: "0", stk_cd: code }, e);
          return {
            code,
            name: String(q?.stk_nm ?? e?.name ?? code).trim(),
            rank: i + 1,
            cur_prc: q ? Math.abs(toNum(q.cur_prc) ?? 0) : null,
            flu_rt: q ? toNum(q.flu_rt) : null,
            trde_prica: q ? toNum(q.trde_prica) : null,
            now_trde_qty: q ? toNum(q.trde_qty) : null,
            ...ex,
          };
        })
        .filter((r) => (wantMkt ? r.mkt === wantMkt : true));

      const outRows: Record<string, unknown>[] = await withFlow(drawn);
      /* 봉도 다른 탭과 똑같이 — 거래소 단추가 없는 화면이라 통합으로 그린다 */
      if (String(req.query.candle ?? "") === "1" && outRows.length > 0) {
        const cd = await candles(client, codes, "3").catch(() => null);
        if (cd) for (const r of outRows) r.cd = cd.get(String(r.code ?? "")) ?? null;
      }

      res.json({ spec, market, exchange: "3", rows: outRows });
  }

  /**
   * **최근조회** (2026-09-22 — 벤티지: "시세분석 거래대금 상위 앞부분에 최근조회 넣어서 내가
   * 최근에 조회한 목록 보이게 해줄래? 표구성은 거래대금 상위랑 동일하게").
   *
   * 목록 자체는 **브라우저에 있다**(`useRecentStocks`, localStorage) — 기기마다 보는 종목이
   * 다르니 서버에 둘 이유가 없다. 그래서 화면이 코드를 들고 와야 한다. 순서도 화면이 준
   * 순서 그대로다(가장 최근이 맨 위).
   */
  router.get("/recent", async (req, res, next) => {
    try {
      await codeTable(req, res, {
        key: "recent",
        label: "최근조회",
        rankLabel: "최근",
        note:
          "최근에 연 종목입니다 — 어느 기기에서 열었든 한 목록이고(2026-09-23), 최근에 본 것이 맨 위입니다. " +
          "표는 거래대금 상위와 같고, 거래대금은 억원입니다. 거르기 조건은 이 탭에 적용되지 않습니다.",
        empty: "아직 연 종목이 없습니다 — 종목을 한 번 열면 여기 쌓입니다.",
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **관심종목** (2026-12-01 — 벤티지: "거래대금 상위 앞에 관심종목중에서 현미경하고 …
   * 시세분석에 관심종목 그룹 중 선택해서 넣어서 볼 수 있게 설정할 수 있는 기능도").
   *
   * 「현미경」은 관심종목의 **한 그룹**이다. 그래서 현미경 전용 탭을 따로 두지 않고
   * **그룹을 고르는 탭 하나**를 둔다 — 기본이 현미경이고, 다른 그룹도 같은 표로 본다.
   * 어느 그룹을 보는지는 화면이 알고 있으므로 코드도 화면이 들고 온다(최근조회와 같다).
   */
  router.get("/watch", async (req, res, next) => {
    try {
      await codeTable(req, res, {
        key: "watch",
        label: "관심종목",
        rankLabel: "순서",
        note:
          "관심종목 그룹을 그대로 줄 세웠습니다 — 순서는 그 그룹에서 정해 둔 차례입니다. " +
          "표는 거래대금 상위와 같고, 거래대금은 억원입니다. 거르기 조건은 이 탭에 적용되지 않습니다.",
        empty: "이 그룹에 담긴 종목이 없습니다.",
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **전광판** (2026-12-10) — 판(쪽·레이블·종목)은 `signboard.ts` 파일에 있고, 시세는 화면이 보는
   * **쪽 하나의 코드**를 들고 와 같은 표 길로 받는다(관심종목 탭과 같다). 레이블별 평균·상승/하락 수는
   * 화면이 받은 줄로 센다 — 같은 종목이 두 레이블에 있어도 조회는 한 번.
   */
  router.get("/signboard", async (req, res, next) => {
    try {
      await codeTable(req, res, {
        key: "signboard",
        label: "전광판",
        rankLabel: "순서",
        note: "레이블 아래 종목을 그대로 줄 세웠습니다 — 레이블 옆 숫자는 그 종목들의 등락률 평균과 상승·하락 수입니다.",
        empty: "이 쪽에 담긴 종목이 없습니다 — 「편집」에서 레이블과 종목을 넣으세요.",
      });
    } catch (err) {
      next(err);
    }
  });
  /**
   * **등락률 상위 레이블** (2026-12-10 — 벤티지: "전광판 위쪽에 현재 가장 등락률이 높은 레이블 상위 3개").
   * 보는 쪽만이 아니라 **판 전체**에서 센다 — 그래서 모든 쪽의 종목을 한 번에 받는다(겹침 빼고 230 남짓,
   * ka10095 50개씩 다섯 번). 30초 묶어 두므로 분당 열 번 남짓 — 화면 여럿이 열어도 늘지 않는다.
   */
  /**
   * **종목 → 네이버 테마** (2026-12-10 — 벤티지: "묶는 기준을 네이버테마 기준으로 하자 그게 더 정확해").
   * 시세분석 탭의 「테마로 묶기」가 쓴다. 지수·제도 묶음(밸류업·MSCI…)은 빼고 준다 — 그건 섹터가 아니다.
   * 파일에서 읽기만 한다(네이버·키움 호출 0).
   */
  router.get("/themes-of", async (req, res, next) => {
    try {
      const codes = [...new Set(String(req.query.codes ?? "").split(",").map((c) => c.trim().toUpperCase()).filter((c) => /^[0-9A-Z]{6}$/.test(c)))].slice(0, 400);
      const out: Record<string, string[]> = {};
      for (const c of codes) {
        const ts = (await themesOfStock(c)).filter((t) => !isIndexLikeTheme(t.name)).map((t) => t.name);
        if (ts.length) out[c] = ts;
      }
      /* 테마 크기(전체 종목 수) — 화면이 「넓은 테마가 다 삼키지 않게」 점수에 쓴다 */
      const want = new Set(Object.values(out).flat());
      const sizes: Record<string, number> = {};
      for (const t of (await loadThemes()).themes) if (want.has(t.name)) sizes[t.name] = t.stocks.length;
      res.json({ themes: out, sizes });
    } catch (err) {
      next(err);
    }
  });
  let sbTopCache: { at: number; body: unknown } | null = null;
  router.get("/signboard/top", async (_req, res, next) => {
    try {
      if (sbTopCache && Date.now() - sbTopCache.at < 30_000) {
        res.json(sbTopCache.body);
        return;
      }
      const board = await loadSignboard(client);
      const codes = [...new Set(board.pages.flatMap((p) => p.sections.flatMap((s) => s.codes)))].slice(0, 400);
      const rate = new Map<string, number>();
      for (let i = 0; i < codes.length; i += 50) {
        const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
          stk_cd: codes.slice(i, i + 50).map((c) => alCode(c)).join("|"),
        });
        for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
          const n = toNum(r.flu_rt);
          if (n != null) rate.set(bare(r.stk_cd), n);
        }
      }
      /* 전광판(시장)의 팝업이 레이블 속 종목을 바로 그린다 (2026-12-17) — 이름은 전종목 캐시, 조회 0 */
      const index = await getStockIndex(client).catch(() => null);
      const labels = board.pages.flatMap((p, pi) =>
        p.sections.map((s) => {
          const rs = s.codes.map((c) => rate.get(c)).filter((x): x is number => x != null);
          return {
            stocks: s.codes.map((c) => ({ code: c, name: String(index?.get(c)?.name ?? c), rate: rate.get(c) ?? null })),
            id: s.id,
            label: s.label,
            page: pi,
            pageName: p.name,
            avg: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
            up: rs.filter((x) => x > 0).length,
            dn: rs.filter((x) => x < 0).length,
            n: rs.length,
          };
        }),
      );
      const body = { at: new Date().toISOString(), labels };
      sbTopCache = { at: Date.now(), body };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });
  router.get("/signboard/board", async (_req, res, next) => {
    try {
      res.json(await loadSignboard(client));
    } catch (err) {
      next(err);
    }
  });
  router.put("/signboard/board", async (req, res, next) => {
    try {
      /*
       * **옛 판으로 덮어쓰지 않는다** (2026-12-17 — 벤티지: "양자 레이블 지웠거든 … 또 살아났네").
       * 화면은 판을 한 번 받아 쥐고 있다가 저장할 때 **통째로** 보낸다. 폰에서 지운 뒤 지우기 전에 열어 둔
       * PC 화면(또는 그 반대)에서 무엇이든 고쳐 저장하면 지운 레이블이 그 옛 판과 함께 되살아난다.
       * 그래서 화면이 들고 있던 판의 `updatedAt` 이 지금 판과 다르면 받지 않는다(409) — 화면은 새 판을 받아 다시 고친다.
       */
      const body = req.body as Signboard;
      const cur = await loadSignboard(client);
      if (body?.updatedAt && cur.updatedAt && body.updatedAt !== cur.updatedAt) {
        res.status(409).json({ error: "다른 화면에서 판이 바뀌었습니다 — 새 판을 불러왔어요. 다시 고쳐 주세요", stale: true });
        return;
      }
      sbTopCache = null; /* 레이블이 바뀌었으니 상위 셋도 새로 */
      res.json(await saveSignboard(req.body as Signboard));
    } catch (err) {
      next(err);
    }
  });

  /**
   * **ETF** (2026-12-01, 같은 요청). 여기만 코드를 **서버가 고른다** — ETF 전체시세
   * (ka40004, 캐시)에서 거래대금 상위를 자른다. 화면이 ETF 목록을 따로 받아 코드를
   * 보내게 하면 같은 목록을 두 번 받게 된다.
   */
  router.get("/etf", async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 200);
      const all = await etfAll(client).catch(() => []);
      const codes = [...all]
        .sort((a, b) => b.tradeValue - a.tradeValue)
        .slice(0, limit)
        .map((r) => r.code);
      await codeTable(
        req,
        res,
        {
          key: "etf",
          label: "ETF",
          rankLabel: "순위",
          note:
            "ETF 전체시세(ka40004)에서 거래대금 상위를 자른 것입니다 — 레버리지·인버스도 그대로 듭니다. " +
            "거래대금은 억원입니다. 거르기 조건은 이 탭에 적용되지 않습니다.",
          empty: "ETF 목록을 받지 못했습니다.",
        },
        codes,
      );
    } catch (err) {
      next(err);
    }
  });

  router.get("/market-cap", async (req, res, next) => {
    try {
      const market = ["000", "001", "101"].includes(String(req.query.market))
        ? String(req.query.market)
        : "000";
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 500);
      const snap = await getMarketSnapshot(client);
      const index = await getStockIndex(client).catch(() => new Map());

      const want = market === "001" ? "kospi" : market === "101" ? "kosdaq" : null;
      const rows = [...snap.byCode.values()]
        .filter((s) => s.marketCap !== null && s.marketCap > 0)
        .filter((s) => (want ? s.market === want : true))
        .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
        .slice(0, limit)
        .map((s, i) => {
          const e = index.get(s.code);
          const ex = extras({ cur_prc: String(s.price), now_trde_qty: "0", stk_cd: s.code }, e);
          return {
            code: s.code,
            name: s.name,
            rank: i + 1,
            cur_prc: s.price,
            flu_rt: s.changeRate,
            ...ex,
            /* 스냅샷 쪽 시총이 더 믿을 만하다 — 키움이 직접 준 값이다 */
            cap: s.marketCap,
            /* 거래대금도 스냅샷의 어림값으로 — 이 순위엔 거래량이 없어 `extras` 가 못 낸다 (2026-09-09) */
            tv: s.tradeValue ?? null,
            tvEst: true,
            /* 아래에서 채운다 — 미리 자리를 둬야 타입이 선다 */
            cd: null as DayCandle | null,
          };
        });

      /*
       * **봉 + 애프터** (2026-11-07 — 벤티지: "시세분석 메뉴에서 시가총액으로 가면 봉이
       * 안보이더라 옵션 켜도 확인해주고 … 거래대금 상위에서는 시간외랑 이런거 잘 유지
       * 되는데 시가총액이나 다른 메뉴에서는 정규장 종가 기준으로밖에 표현이 안되네").
       *
       * 둘 다 **같은 구멍**이었다. 키움 순위 조회(`/:key`)에는 봉 붙이기가 있는데, 이
       * 순위는 키움에 없어서 **우리가 스냅샷으로 세운 것**이라 그 장치가 안 붙어 있었다.
       *
       * 그리고 스냅샷의 `price`·`changeRate` 는 **정규장 기준**이다(업종 구성종목 TR 로
       * 만든다). 그래서 20:00 애프터가 끝나도 이 표만 15:30 값에 멈춰 있었다.
       *
       * `ka10095` 가 주는 봉의 종가(`c`)가 **통합 최신가**다 — 봉을 받아 오는 김에 그
       * 값으로 현재가·등락률까지 맞춘다. **조회는 안 는다.**
       *
       * ⚠️ `/:key` 는 반대로 한다(봉의 종가를 칸에 맞춘다). 거기서는 칸이 거래소 단추를
       * 따라 KRX 로 덮이므로 칸이 기준이고, 여기서는 칸이 스냅샷(정규장)이라 **봉이 더
       * 최신**이다. 한 줄에 한 기준이라는 규칙은 같고, 어느 쪽이 기준이냐만 다르다.
       */
      if (String(req.query.candle ?? "") === "1" && rows.length > 0) {
        /* 봉이 표를 붙잡지 않게 1.2초만 기다린다 — `/:key` 와 같은 처리 */
        const codes = rows.slice(0, 100).map((r) => r.code);
        const job = candles(client, codes, "3").catch(() => null);
        const cd = await Promise.race([job, new Promise<null>((r) => setTimeout(() => r(null), 1200))]);
        if (cd) {
          for (const r of rows) {
            const c = cd.get(r.code);
            if (!c) continue;
            r.cd = c;
            if (c.c > 0) {
              r.cur_prc = Math.abs(c.c);
              /*
               * **진짜 기준가일 때만** 다시 센다(`pcReal`). `pc` 는 기준가가 0 으로 온 줄을
               * 시가로 메운 값이라, 그걸로 세면 「시가 대비」가 되어 조용히 틀린다.
               * 없으면 스냅샷 등락률을 그대로 둔다 — 가격만 최신이고 등락률은 정규장이라
               * 둘이 한 박자 어긋나지만, **틀린 숫자를 지어내는 것보다 낫다.**
               */
              if (c.pcReal && c.pcReal > 0) r.flu_rt = ((Math.abs(c.c) - c.pcReal) / c.pcReal) * 100;
            }
          }
        }
      }

      res.json({
        spec: {
          key: "market-cap",
          label: "시가총액 상위",
          columns: [
            { key: "rank", label: "순위", type: "num" },
            { key: "cur_prc", label: "현재가", type: "num" },
            { key: "flu_rt", label: "등락률", type: "num" },
          ],
          exchange: false,
          note:
            "시황 스냅샷에서 세운 순위입니다 — 키움 순위 조회에는 시가총액 순위가 없습니다. " +
            "스냅샷은 업종 구성종목으로 만들어서 ETF·리츠와 일부 업종 종목이 빠집니다. " +
            "⚠️ 현재가·등락률은 스냅샷 기준이라 **정규장 값**인데, 봉을 켜면 그때 받는 통합 시세로 " +
            "애프터까지 반영됩니다 — 봉을 끄면 다시 정규장 값입니다(조회를 안 늘리려고 봉에 얹었습니다).",
        },
        market,
        exchange: "3",
        rows: await withFlow(rows),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **주체별 순매수 상위** (2026-09-02) — 원장에서 세운다. **조회 0회.**
   *
   * 벤티지: "외국인순매수 상위 (기간 : 1일, 5일, 10일, 20일, 60일), 주포 순매수
   * 상위 (투신+연기금+사모) (기간 : 1일, 5일, 10일, 20일, 60일)"
   *
   * ## 왜 원장인가
   *
   * 키움 순위 TR 에도 투자자별 매매상위가 있지만 **그날 하루치**다. 「닷새 동안
   * 누가 얼마나 샀나」는 못 묻는다. 그런데 실측에서 성적을 가른 것은 연속성이
   * 아니라 **기간 합계**였다 — 닷새 내리 1억씩 산 종목보다 사흘 사고 하루 쉬고
   * 이틀 산 500억이 미는 쪽이다.
   *
   * 전종목 일별 원장이 매일 쌓이므로 그걸 더하면 된다. 조회가 0회이고 기간도
   * 마음대로 잡을 수 있다 — 그게 이 경로의 존재 이유다.
   *
   * ⚠️ **원장이 얕으면 기간이 짧아진다.** 60일을 물어도 원장이 40일뿐이면 40일치
   * 합이다. `days` 로 실제 더한 날 수를 같이 주고 화면이 그걸 적는다 — 「60일」이라
   * 적어 놓고 40일을 재면 그건 조용한 거짓말이다.
   *
   * `/:key` 보다 **위에** 있어야 한다(아래 주석 참고).
   */
  /**
   * **당일 수급 우위** — 데일리 리포트 칸 (2026-12-17). 외국인·기관계·쌍끌이(둘 다 순매수) 상위 열 개씩.
   * 원장(`flowToday`)과 시세 스냅샷만 — 키움 조회 0. 금액은 억.
   */
  router.get("/flow-today", async (_req, res, next) => {
    try {
      const { day, rows } = await flowToday();
      const snap = await getMarketSnapshot(client).catch(() => null);
      const pick = (list: typeof rows, val: (r: (typeof rows)[number]) => number) =>
        list
          .filter((r) => snap?.byCode.has(r.code) ?? true)
          .sort((a, b) => val(b) - val(a))
          .slice(0, 10)
          .map((r) => {
            const s = snap?.byCode.get(r.code);
            return {
              code: r.code,
              name: s?.name ?? r.code,
              rate: s ? s.changeRate : null,
              fgn: Math.round(r.fgn / 100),
              org: Math.round(r.org / 100),
            };
          });
      res.json({
        day,
        fgn: pick(rows.filter((r) => r.fgn > 0), (r) => r.fgn),
        org: pick(rows.filter((r) => r.org > 0), (r) => r.org),
        both: pick(rows.filter((r) => r.fgn > 0 && r.org > 0), (r) => r.fgn + r.org),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/flow/:subject", async (req, res, next) => {
    try {
      const subject = String(req.params.subject) as FlowSubject;
      if (!(subject in SUBJECT_LABEL)) {
        res.status(404).json({ error: "없는 투자자 주체입니다." });
        return;
      }
      /* 화면이 고르는 기간 — 그 밖의 값은 안 받는다 */
      const span = SPAN_VALUES.includes(Number(req.query.span)) ? Number(req.query.span) : 5;
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 500);
      const market = ["000", "001", "101"].includes(String(req.query.market))
        ? String(req.query.market)
        : "000";

      const { rows: ranked, covered } = await flowRank(subject, span, limit * 3);
      const snap = await getMarketSnapshot(client);
      const index = await getStockIndex(client).catch(() => new Map());
      const want = market === "001" ? "kospi" : market === "101" ? "kosdaq" : null;

      const rows: Record<string, unknown>[] = [];
      for (const r of ranked) {
        if (rows.length >= limit) break;
        /* 순매도는 「순매수 상위」가 아니다 */
        if (r.net <= 0) continue;
        const s = snap.byCode.get(r.code);
        if (!s) continue;
        if (want && s.market !== want) continue;
        const e = index.get(r.code);
        const ex = extras({ cur_prc: String(s.price), now_trde_qty: "0", stk_cd: r.code }, e);
        rows.push({
          code: r.code,
          name: s.name,
          rank: rows.length + 1,
          cur_prc: s.price,
          flu_rt: s.changeRate,
          ...ex,
          /* 백만원 → 억. 원장이 키움과 같은 단위(백만원)로 쌓인다 */
          netEok: Math.round(r.net / 100),
          /* 실제로 더한 날 수 — 요청한 기간보다 적을 수 있다 */
          spanDays: r.days,
        });
      }

      res.json({
        spec: {
          key: `flow-${subject}`,
          label: `${SUBJECT_LABEL[subject]} 순매수 상위`,
          columns: [
            { key: "rank", label: "순위", type: "num" },
            { key: "cur_prc", label: "현재가", type: "num" },
            { key: "flu_rt", label: "등락률", type: "num" },
            { key: "netEok", label: `${span === 1 ? "당일" : `${span}일`} 순매수(억)`, type: "signed" },
          ],
          exchange: false,
          /*
           * 기간을 **명세가 들고 있는다** — 화면이 이걸 읽어 단추를 그리므로
           * 여기만 고치면 화면이 따라온다. 곳마다 목록을 적으면 갈라진다.
           */
          choices: [
            {
              param: "span",
              label: "기간",
              def: "5",
              options: SPAN_OPTIONS,
            },
          ],
          note:
            `전종목 일별 원장에서 세운 순위입니다 — **조회를 하지 않습니다.** ` +
            `키움 순위 조회에는 그날 하루치밖에 없어서 「며칠 동안 누가 얼마나 샀나」를 ` +
            `물을 수가 없습니다. 원장이 ${covered}일치 쌓여 있고, 종목마다 실제로 더한 ` +
            `날 수가 다를 수 있습니다(원장이 얕으면 그만큼만 더합니다).`,
        },
        market,
        exchange: "3",
        span,
        covered,
        rows: await withFlow(rows as (Record<string, unknown> & { code: string })[]),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **조회순위 누적** (2026-09-09 밤) — 키움이 20줄만 주므로 시간을 쌓는다 (inquirySampler).
   * `win` 30·60·180 분. 등장 횟수 → 최고 순위 순. 시세분석 표의 다른 순위와 같은 모양.
   */
  router.get("/inquiry-cum", async (req, res, next) => {
    try {
      const WINS = [30, 60, 180];
      const win = WINS.includes(Number(req.query.win)) ? Number(req.query.win) : 30;
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 500);
      const market = ["000", "001", "101"].includes(String(req.query.market)) ? String(req.query.market) : "000";
      const { rows: cum, samples, oldestAt } = cumulative(win);
      const index = await getStockIndex(client).catch(() => new Map());
      const snap = await getMarketSnapshot(client).catch(() => null);
      const want = market === "001" ? "코스피" : market === "101" ? "코스닥" : null;
      const drawn = cum
        .map((r, i) => {
          const ex = extras({ cur_prc: String(r.price ?? 0), now_trde_qty: "0", stk_cd: r.code }, index.get(r.code));
          if (ex.tv === null && snap) ex.tv = snap.byCode.get(r.code)?.tradeValue ?? null;
          /*
           * **개장 전엔 표본의 등락률이 전부 0 이다** (2026-09-22). 표본은 07시부터 쌓이는데 그 값이
           * 조회순위 TR 의 `base_comp_chgr` 원값이라, 새 날이 시작되기 전에는 전 줄이 `0.00%` 였다.
           * 다른 탭과 같은 처방 — 정확히 0 일 때만 스냅샷의 어제 값으로.
           */
          const s = snap?.byCode.get(r.code);
          const fill = s && s.changeRate !== 0 && (r.rate ?? 0) === 0;
          return {
            code: r.code,
            name: r.name,
            rank: i + 1,
            cur_prc: fill ? Math.abs(s.price) : r.price,
            flu_rt: fill ? s.changeRate : r.rate,
            hits: r.hits,
            share: samples > 0 ? Math.round((r.hits / samples) * 100) : null,
            bestRank: r.bestRank,
            lastRank: r.lastRank,
            firstAt: new Date(r.firstAt).toISOString(),
            ...ex,
          };
        })
        .filter((x) => !want || x.mkt === want)
        .slice(0, limit);
      const st = samplerStatus();
      res.json({
        spec: {
          key: "inquiry-cum",
          label: `조회순위 누적 (${win}분)`,
          columns: [
            { key: "rank", label: "순위", type: "num" },
            { key: "cur_prc", label: "현재가", type: "price" },
            { key: "flu_rt", label: "등락률", type: "pct" },
            { key: "hits", label: "등장", type: "num" },
            { key: "share", label: "점유", type: "ratio" },
            { key: "bestRank", label: "최고", type: "num" },
            { key: "lastRank", label: "지금", type: "num" },
          ],
          exchange: false,
          choices: [
            {
              param: "win",
              label: "기간",
              def: "30",
              options: WINS.map((m) => ({ value: String(m), label: m >= 60 ? `${m / 60}시간` : `${m}분` })),
            },
          ],
          note:
            `1분마다 받아 둔 조회순위(1분 기준) ${samples}장을 겹친 것입니다 — 키움은 한 번에 20종목만 주므로 ` +
            `시간을 쌓아야 그 밖이 보입니다. 「등장」은 창 안에서 목록에 오른 횟수, 「점유」는 표본 대비 %, ` +
            `「최고」는 그동안의 최고 순위, 「지금」은 마지막 장의 순위(없으면 지금은 빠진 것).` +
            (oldestAt ? ` 표본 시작 ${new Date(oldestAt + 9 * 3600_000).toISOString().slice(11, 16)} KST.` : "") +
            (st.lastError ? ` ⚠️ 마지막 수집 실패: ${st.lastError}` : "") +
            (samples === 0 ? " 아직 표본이 없습니다 — 서버가 켜진 뒤 1분마다 쌓입니다." : ""),
        },
        market,
        exchange: "3",
        chosen: { win: String(win) },
        rows: await withFlow(drawn),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **조회순위 버즈** (2026-09-09) — 줄마다 뉴스 N회 · 텔레그램 N회. `codes` 는 쉼표로,
   * 이름은 종목 목록에서 찾는다(화면이 보내는 이름을 믿지 않는다 — 검색어가 된다).
   */
  router.get("/buzz", async (req, res, next) => {
    try {
      const codes = String(req.query.codes ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter((c) => /^\d{6}$/.test(c))
        .slice(0, 100);
      const index = await getStockIndex(client).catch(() => new Map());
      const stocks = codes
        .map((code) => ({ code, name: String(index.get(code)?.name ?? "").trim() }))
        .filter((s) => s.name);
      const days = clampDays(req.query.days ?? 1);
      res.json({ items: await buzzMany(stocks, days), windowMin: Math.round(days * 24 * 60), days });
    } catch (err) {
      next(err);
    }
  });

  /** 눌렀을 때 — 그 종목의 24시간 뉴스·텔레그램 목록 */
  router.get("/buzz/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code);
      if (!/^\d{6}$/.test(code)) {
        res.status(400).json({ error: "종목코드가 아닙니다." });
        return;
      }
      const index = await getStockIndex(client).catch(() => new Map());
      const name = String(index.get(code)?.name ?? "").trim();
      if (!name) {
        res.status(404).json({ error: "없는 종목입니다." });
        return;
      }
      res.json(await buzzDetail(code, name, clampDays(req.query.days ?? 1)));
    } catch (err) {
      next(err);
    }
  });

  /**
   * **종가 베팅 후보** (2026-12-10) — 체결강도·회전율·거래량 갱신·조회 상위 50씩, 신고가 20.
   * 재료는 90초 캐시(closeBetPick.ts), 거르기는 그 위에서 — 조건을 바꿔도 조회가 안 는다.
   */
  /*
   * 종배 테스트 (2026-12-11) — 고른 종목들의 「종가에 샀다면 다음날」. 일봉 원장만 읽는다(키움 조회 0).
   * picks = `005930:삼성전자:20261211,000660::20261210` (이름·날짜는 비어도 된다)
   */
  router.get("/closebet-test", async (req, res, next) => {
    try {
      const picks = String(req.query.picks ?? "")
        .split(",")
        .map((x) => x.split(":"))
        .map(([code, name, date]) => ({ code: (code ?? "").trim(), name: (name ?? "").trim(), date: (date ?? "").trim() }))
        .filter((p) => /^[0-9A-Z]{6}$/.test(p.code))
        .slice(0, 40);
      const days = Math.min(Math.max(Number(req.query.days) || 60, 10), 250);
      res.json(await closeBetTest(client, picks, days));
    } catch (err) {
      next(err);
    }
  });

  router.get("/closebet-pick", async (req, res, next) => {
    try {
      const num = (v: unknown, d: number) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : d;
      };
      const rateQ = String(req.query.minRate ?? "");
      res.json(
        await closeBetPick(client, {
          minCap: num(req.query.minCap, 500),
          minTv: num(req.query.minTv, 0),
          minVol: num(req.query.minVol, 0),
          minRate: rateQ === "" || !Number.isFinite(Number(rateQ)) ? null : Number(rateQ),
          commonOnly: String(req.query.commonOnly ?? "1") !== "0",
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  /*
   * ⚠️ **`/:key` 는 반드시 맨 아래.**
   * 무엇이든 받으므로 위에 두면 `/cumulative` 같은 이름난 경로를 **스펙 이름으로 먹는다** —
   * 실제로 그래서 「없는 조회입니다」가 나왔다. 새 경로를 더할 때도 이 위에 둘 것.
   */
  router.get("/:key", async (req, res, next) => {
    try {
      const spec = findSpec(req.params.key);
      if (!spec) {
        res.status(404).json({ error: "없는 조회입니다." });
        return;
      }

      const market = ["000", "001", "101"].includes(String(req.query.market))
        ? String(req.query.market)
        : "000";
      const exchange = spec.exchange && ["1", "2", "3"].includes(String(req.query.exchange))
        ? String(req.query.exchange)
        : "3"; // 기본 통합 — 거래대금이 하루 전체(KRX+NXT)라 순위가 맞다. 가격만 아래에서 KRX 로 덮는다

      /**
       * 몇 건까지 받을까 — 화면이 정한다(기본 100, 최대 300).
       *
       * 키움 순위는 한 번에 백 건쯤 주고 그다음은 **연속조회**다. 예전엔 첫 장만 받아
       * 백 건에서 잘렸는데, 「거래대금 150위가 궁금하다」에 답할 수가 없었다.
       */
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 20), 500);

      /**
       * **고를 수 있는 파라미터** (2026-09-01) — `spec.choices` 가 있는 조회만.
       *
       * ⚠️ 명세에 적힌 값만 받는다. 쿼리를 그대로 흘리면 화면에서 아무 코드나
       * 넣을 수 있고, 그러면 **뜻을 모르는 응답이 「투신」이라는 이름으로 그려진다.**
       * 실측으로 확정한 것만 목록에 있으므로, 목록 밖은 기본값으로 돌린다.
       */
      const chosen: Record<string, string> = {};
      for (const ch of spec.choices ?? []) {
        const want = String(req.query[ch.param] ?? "");
        chosen[ch.param] = ch.options.some((o) => o.value === want) ? want : ch.def;
      }

      /**
       * 한 거래소에서 `limit` 만큼 모은다.
       *
       * 다음 장이 없으면 그 자리에서 멈춘다 — 코스닥 소형주처럼 목록이 짧은 조회에서
       * 빈 장을 세 번 더 부를 이유가 없다.
       */
      const ask = async (stex: string) => {
        const rows: Record<string, unknown>[] = [];
        let contYn = "N";
        let nextKey = "";
        let last: Awaited<ReturnType<typeof client.request<Record<string, unknown>>>> | null = null;
        for (let page = 0; page < 6 && rows.length < limit; page += 1) {
          const res = await client.request<Record<string, unknown>>(
            `/api/dostk/${spec.uri}`,
            spec.apiId,
            /* 시장을 안 받는 조회(조회순위)에는 제 파라미터만 보낸다 — 실측한 그대로 */
            spec.noMarket
              ? { ...(spec.params ?? {}), ...chosen }
              : {
                  ...COMMON_PARAMS,
                  ...(spec.params ?? {}),
                  ...chosen,
                  mrkt_tp: spec.marketMap ? (spec.marketMap[market] ?? spec.marketMap["000"] ?? market) : market,
                  stex_tp: stex,
                },
            page === 0 ? {} : { contYn, nextKey },
          );
          last = res;
          const got = Array.isArray(res.data[spec.listKey])
            ? (res.data[spec.listKey] as Record<string, unknown>[])
            : [];
          if (got.length === 0) break;
          rows.push(...got);
          contYn = res.contYn;
          nextKey = res.nextKey;
          if (contYn !== "Y" || !nextKey) break;
        }
        /* 모은 줄을 첫 응답 모양에 담아 돌려준다 — 아래 코드가 그대로 쓴다 */
        return {
          ...(last ?? { data: {}, contYn: "N", nextKey: "" }),
          data: { ...(last?.data ?? {}), [spec.listKey]: rows },
        };
      };

      /*
       * **KRX 를 한 번 더 받아 가격만 덮는다.**
       *
       * 순위와 거래대금은 **통합**이 맞다 — 하루 거래는 NXT 프리·KRX 정규·NXT 애프터
       * 셋의 합이고, 통합의 거래대금이 정확히 그 합이다(2026-08-24 실측).
       * KRX 만 보면 삼성전자 137,023억이 84,561억으로 줄어 순위 자체가 틀어진다.
       *
       * 그런데 **가격은 통합이 NXT 최종가**를 준다. 종목 상세는 KRX 라 목록과 상세가 갈린다.
       * 그래서 KRX 를 한 번 더 받아 **현재가·등락률만** 그걸로 바꾼다.
       *
       * TR 이 한 번 더 나가지만 순위는 자주 부르는 조회가 아니고, 실패하면 통합 값을 그대로 쓴다.
       * 거래소를 직접 고른 경우에는 안 부른다 — 그 거래소를 보겠다는 뜻이다.
       *
       * ## ⚠️ 09시 전에는 KRX 를 아예 안 본다 (2026-08-25)
       *
       * 장전(07:30~08:30)의 KRX 는 **시간외종가**다 — 전일 종가로만 체결되므로 등락률이
       * 구조적으로 0 이고 거래대금도 몇십억뿐이다. 그런데 그걸 「가격 기준」으로 삼아
       * 덮고 있었다. 08:32 에 재 보니 통합 상위 100줄 중 **9줄**(삼성전자·SK하이닉스·
       * 현대차·삼성전기·신풍제약·NAVER·심텍·한화에어로스페이스·삼천당제약)이 장전
       * KRX 목록에 걸려 **등락률이 0.00% 로 죽었다.** 나머지 91줄은 KRX 목록에 없어
       * 통합(=오늘 NXT 프리마켓) 값을 그대로 들고 있었다 — **한 표에 두 시점**이 섞였다.
       *
       * 09시 전에 오늘 값을 말할 수 있는 건 NXT 프리마켓뿐이고, 그건 통합이 이미 준다.
       */
      const [main, krx] = await Promise.all([
        ask(exchange),
        spec.exchange && exchange === "3" && krxSessionStarted()
          ? ask("1").catch(() => null)
          : Promise.resolve(null),
      ]);
      const data = main.data;

      /** KRX 몫 — 종목코드로 맞춘다 */
      const krxOf = new Map<string, { tv: number | null; price: number | null; rate: number | null }>();
      const krxRows = krx && Array.isArray(krx.data[spec.listKey])
        ? (krx.data[spec.listKey] as Record<string, unknown>[])
        : [];
      for (const r of krxRows) {
        /*
         * **KRX 에서 실제로 안 돈 종목은 없는 셈 친다.**
         * 거래가 0 이면 등락률도 0 으로 오는데, 그 0 은 「안 움직였다」가 아니라
         * 「여기서는 안 팔렸다」는 뜻이다. 그걸 통합 값 위에 덮으면 거짓말이 된다.
         */
        const qty = toNum(r.now_trde_qty) ?? toNum(r.trde_qty) ?? 0;
        if (qty <= 0) continue;
        const prica = toNum(r.trde_prica);
        krxOf.set(bare(r.stk_cd), {
          tv: prica === null ? null : Math.round(prica / 100),
          price: toNum(r.cur_prc),
          rate: toNum(r.flu_rt),
        });
      }

      const rows = Array.isArray(data[spec.listKey]) ? (data[spec.listKey] as Record<string, unknown>[]) : [];
      /*
       * 시가총액·시장은 하루 캐싱된 종목 목록에서 붙인다.
       * 목록을 못 받아도 순위 자체는 나와야 하므로 실패하면 빈 맵으로 간다.
       */
      const index = await getStockIndex(client).catch(() => new Map());
      /*
       * **정규장 종가** (2026-10-16 — 벤티지: "SK스퀘어 봐봐, 애프터 표시가 뭐가 맞는 거여").
       *
       * 10/15 에 애프터 줄을 「정규장 종가 대비」로 바꾸면서 **분모를 `cur_prc` 로 썼다.**
       * 그게 틀렸다 — `cur_prc` 는 「KRX 의 지금 값」이고, **16:00 뒤에는 그것도 애프터
       * 체결가**다. 그래서 애프터에 실제로 움직인 종목조차 늘 **0.00%** 로 찍혔다
       * (SK스퀘어: 시세분석 0.00% · 종목상세 −0.51%. 종목상세가 맞다).
       *
       * 정규장 종가는 15:40 에 KRX 로 찍어 둔 파일에 있다. 맵 하나를 메모리에 들고
       * 있으므로 100줄에 붙여도 **조회가 0**이다 — 종목상세가 이미 쓰는 그 값이라
       * 두 화면이 같은 수를 보게 된다.
       */
      const regMap = await latestRegularCloses(new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10))
        .then((r) => r?.closes ?? null)
        .catch(() => null);
      /*
       * 거래량도 안 주는 조회(조회순위)는 거래대금을 못 낸다 — 시황 스냅샷의 어림값
       * (거래량 × 현재가, 40초 캐시)으로 메운다. 어림값이므로 `tvEst` 그대로 참이다.
       */
      /*
       * 스냅샷은 **모든 명세가** 받는다 (2026-09-22). 예전엔 조회순위(`noMarket`)만 거래대금을 메우려고
       * 받았는데, 아래 「새 날 0.00%」 메우기가 이 값을 쓴다. 40초 캐시라 조회가 안 는다.
       */
      const snap = await getMarketSnapshot(client).catch(() => null);
      /** 어제 값으로 메운 줄 수 — 절반이 넘으면 화면에 「어제 값」이라고 알린다 */
      let filledFromSnap = 0;
      /**
       * **메우기 전 기준**으로 센 빈 줄 수 — 거래대금 0 이면서 등락률도 0 이던 줄.
       *
       * 이걸 따로 세는 이유는 아래 `fluWasZero` 주석에 있다: 메운 뒤의 값으로 세면
       * 「빈 껍데기」 판정이 영영 안 걸려 어제 줄을 되살리지 못한다.
       */
      let rawEmpty = 0;
      const drawn = rows.slice(0, limit).map((r) => {
          const code = bare(r.stk_cd);
          const k = krxOf.get(code);
          const mapped = mapRow(r, spec);
          /*
           * 가격만 KRX 로 덮는다. 거래대금·순위는 통합 그대로다.
           * KRX 에 그 종목이 없으면(그날 KRX 에서 안 돌았으면) 통합 값을 남긴다.
           *
           * ## 덮기 전 값을 버리지 않는다 (2026-08-25)
           *
           * 통합의 가격은 NXT 최종가다 — 저녁에 보면 애프터장에서 +2.33% 간 종목이
           * KRX 마감 +0.42% 로만 보여서 「통합인데 왜 KRX 만 나오나」가 됐다.
           * 그래서 KRX 로 덮되, **KRX 와 다르면 원래(NXT) 값을 nxtPrice·nxtRate 로**
           * 같이 내린다. 화면이 괄호로 붙인다 — 해외 관심종목의 시간외 괄호와 같은 문법.
           */
          let nxtPrice: number | null = null;
          let nxtRate: number | null = null;
          if (k?.price != null) {
            const orig = toNum(mapped.cur_prc);
            /*
             * ⚠️ 「KRX 와 다를 때만」 병기했더니 깜빡였다 (2026-08-27) — NXT 체결가가
             * KRX 종가와 같아지는 순간 괄호가 사라지고 한 틱 벌어지면 다시 나타나서
             * 「나왔다 안 나왔다」가 됐다. 항상 내리고, 보여줄 시간대는 화면이 정한다.
             */
            if (orig !== null) {
              nxtPrice = Math.abs(orig);
              nxtRate = toNum(mapped.flu_rt);
            }
            // 부호는 여기서도 뗀다 — KRX 응답도 하락이면 음수로 온다
            mapped.cur_prc = Math.abs(k.price);
          }
          if (k?.rate != null) mapped.flu_rt = k.rate;
          /*
           * 등락률을 안 주는 조회(호가잔량 급증 ka10021 — 실측 2026-09-10)는 전일대비로 낸다:
           * 전일 종가 = 현재가 − 전일대비. 화면이 색을 칠하고 실시간을 덧씌우는 칸이라 비워 두면 안 된다.
           */
          if (toNum(mapped.flu_rt) === null) {
            /*
             * **스냅샷이 있으면 그 등락률을 먼저** (2026-09-23 전수검토 (가)-4).
             * 아래 되짚기(`pre / (cur − pre)`)의 분모는 **전일 종가**라, 권리락·배당락 날엔 거래소
             * 기준가(`base_pric`)와 어긋난다 — 종목 상세는 9/17 퓨쳐켐 때 기준가로 고쳤는데 이 폴백만
             * 옛 방식이었다. 스냅샷의 등락률은 키움이 기준가로 낸 값이다.
             */
            const s = snap?.byCode.get(code);
            if (s && Number.isFinite(s.changeRate)) {
              mapped.flu_rt = s.changeRate;
            } else {
              const cur = toNum(mapped.cur_prc);
              const pre = toNum(r.pred_pre);
              if (cur !== null && pre !== null && Math.abs(cur) - pre !== 0) {
                mapped.flu_rt = Math.round((pre / (Math.abs(cur) - pre)) * 10000) / 100;
              }
            }
          }
          /*
           * **새 날 아침엔 등락률이 0 으로 온다** (2026-09-22 — 벤티지: "실시간 조회순위가 들어가니까
           * 전부 다 다시 0.00 이렇게 뜨네 … 모든 곳에 전날 데이터 들고 있어야 내가 다른 데 데이터도
           * 계속 볼수 있겠지?").
           *
           * 키움 TR 은 장이 시작되기 전에는 **현재가 = 전일 종가 · 등락률 0** 으로 답한다. 거래대금
           * 상위 같은 탭은 「어제 마지막 응답 파일」(`rankLast`)이 살려 주는데, 그 보정은 `looksReset`
           * (거래대금 0 **이면서** 등락률 0)에 걸려야 하고 `noMarket` 명세는 아예 빠져 있었다.
           * 조회순위는 거래대금을 스냅샷으로 메우니 0 이 아니라 **구조적으로 그 판정에 안 걸린다.**
           *
           * 그래서 줄 단위로 메운다 — **등락률이 0 인데 스냅샷은 0 이 아니면** 스냅샷의 어제 종가·
           * 등락률로 바꾼다. 스냅샷은 다음 개장까지 어제 값을 들고 있고(`marketSnapshot` 의 `traded`),
           * 장중에는 같은 값이라 바뀌는 것이 없다. 진짜 보합(0.00%)은 스냅샷도 0 이라 안 건드린다.
           */
          /**
           * 메우기 **전**의 등락률이 0 이었나 — 아래 「빈 껍데기」 판정이 이 값을 본다.
           *
           * ⚠️ 2026-09-23 아침에 드러난 함정(벤티지: "등락률은 나오는데 왜 거래대금이 다 0이냐?").
           * 바로 아래에서 등락률을 어제 값으로 메우는데, 「빈 껍데기」 판정은 **거래대금 0 이면서
           * 등락률 0** 인 줄을 센다. 즉 **메우는 행위가 그 판정을 스스로 깨뜨렸다** — 그래서
           * 어제 줄 전체(거래대금·거래량·순위)를 되살리는 길이 막히고, 화면엔 등락률만 어제 것이고
           * 거래대금은 0 인 반쪽이 떴다. 순위도 거래대금 순이 아니라 뒤죽박죽이 됐다.
           */
          const fluWasZero = toNum(mapped.flu_rt) === 0;
          if (snap) {
            const s = snap.byCode.get(code);
            /* **정확히 0 일 때만** — 위에서 전일대비로 되짚은 값(`null` 이던 것)은 그대로 둔다 */
            if (s && s.changeRate !== 0 && fluWasZero) {
              mapped.cur_prc = Math.abs(s.price);
              mapped.flu_rt = s.changeRate;
              filledFromSnap += 1;
            }
          }
          /*
           * `extras` 는 `cur_prc` 로 시가총액을 낸다 — 이름을 바꿔 읽는 조회(`src`)는
           * 원 응답에 `cur_prc` 가 없으므로 우리 이름으로 맞춘 값을 같이 넘긴다.
           */
          const ex = extras({ ...r, cur_prc: mapped.cur_prc ?? r.cur_prc }, index.get(code));
          if (ex.tv === null && snap) ex.tv = snap.byCode.get(code)?.tradeValue ?? null;
          /* 메우기 전 기준으로 「빈 줄」을 센다 — 메운 값으로 세면 영영 안 걸린다 (위 주석) */
          if (!(ex.tv && ex.tv > 0) && fluWasZero) rawEmpty += 1;
          return {
            ...mapped,
            code,
            ...ex,
            tvKrx: k?.tv ?? null,
            nxtPrice,
            nxtRate,
            /* 15:40 에 찍은 오늘 정규장 종가 — 애프터 줄의 **분모**. 없으면 화면이 그 줄을 안 그린다 */
            regClose: regMap?.get(code) ?? null,
          };
        })
        /* 시장을 안 받는 조회는 여기서 시장을 거른다 — 종목 목록이 말하는 시장으로 */
        .filter((x) =>
          !spec.noMarket || market === "000"
            ? true
            : x.mkt === (market === "001" ? "코스피" : "코스닥"),
        );
      /*
       * 조회순위 — **새로 진입**을 찍는다. 시장을 거르기 전의 스무 종목이 기준이다
       * (코스닥만 보다가 전체로 돌아왔을 때 코스피 종목이 전부 「새로」면 안 된다).
       */
      if (spec.key === "inquiry-rank") {
        const entered = markEntered(
          chosen.qry_tp ?? "1",
          rows.slice(0, limit).map((r) => bare(r.stk_cd)),
        );
        for (const x of drawn) (x as Record<string, unknown>).enteredAt = entered.get(x.code) ?? null;
        /* 1분 기준 응답은 누적 표본으로도 쓴다 — 사람이 보고 있으면 그만큼 촘촘해진다 */
        if ((chosen.qry_tp ?? "1") === "1") {
          noteLiveSample(
            rows.slice(0, limit).map((r, i) => ({
              code: bare(r.stk_cd),
              name: String(r.stk_nm ?? "").trim(),
              rank: toNum(r.bigd_rank) ?? i + 1,
              price: toNum(r.past_curr_prc) === null ? null : Math.abs(toNum(r.past_curr_prc) as number),
              rate: toNum(r.base_comp_chgr),
            })),
          );
        }
      }
      /* 빈 껍데기면 어제 마감 값으로 — 값이 있으면 그걸 다음을 위해 남긴다 */
      const lastKey = `${spec.key}.${market}.${exchange}.${limit}.${Object.entries(chosen).map(([k, v]) => `${k}=${v}`).join(",")}`;
      let outRows: Record<string, unknown>[] = await withFlow(drawn);
      let staleNote = "";
      /*
       * **빈 껍데기인가** — 메우기 전 기준으로 센 줄이 여덟 할이 넘으면.
       *
       * 2026-09-23 고침: 여기서 `looksReset(outRows)` 를 불렀는데, `outRows` 는 이미 등락률이
       * 어제 값으로 메워진 뒤라 **판정이 구조적으로 안 걸렸다.** 그 결과 두 가지가 났다 —
       *   ① 어제 줄 전체(거래대금·거래량·순위)를 되살리지 못해 반쪽짜리 표가 떴고,
       *   ② `else` 로 빠져 `saveLast` 가 돌아 **어제 좋은 파일을 0짜리 줄로 덮어썼다.**
       * ②가 더 아프다. 되살릴 원본 자체를 지우는 것이라 다음 날 아침에도 못 고친다.
       */
      const empty = drawn.length >= 5 && rawEmpty >= drawn.length * 0.8;
      if (!spec.noMarket && empty) {
        const last = await loadLast(lastKey);
        if (last && last.rows.length > 0) {
          outRows = last.rows as Record<string, unknown>[];
          staleNote = `⚠️ 키움이 새 날 값을 아직 안 줍니다(거래대금·등락률 0). ${kstStamp(last.at)} 기준 마지막 값을 보여 줍니다 — 08시 프리마켓이 열리면 새 값으로 바뀝니다. `;
        }
      } else if (!spec.noMarket && outRows.length >= 5) {
        void saveLast(lastKey, outRows);
      }
      /*
       * **당일 봉** (2026-09-22 — 벤티지: "등락률 옆에 봉 차트 보여줄 수 있어? 한눈에 당일 흐름 봉으로
       * 알수 있게끔"). 등락률 숫자만으로는 **어떻게 그 숫자가 됐는지**가 안 보인다 — 위로 갔다 내려온
       * +3% 와 쭉 오른 +3% 는 완전히 다른 종목이다.
       *
       * 순위 TR 은 시·고·저를 안 준다(ka10032 실측: 칸 13개, 현재가·전일대비·등락률·거래량·거래대금뿐).
       * `ka10095` 가 준다 — 한 번에 여러 종목(`|`)이라 100줄이면 조회 두 번이다.
       * **화면이 `candle=1` 로 물을 때만** 부른다 — 칸을 꺼 두면 조회가 안 나간다.
       */
      if (String(req.query.candle ?? "") === "1" && outRows.length > 0) {
        /*
         * ⚠️ **봉이 표를 붙잡으면 안 된다** (2026-09-22 09:17 — 벤티지: "오늘 새로고침 왜이렇게 느린거야?").
         *
         * 처음엔 그냥 `await` 했다. 그런데 개장 직후엔 조회 줄이 초당 4.2건으로 포화라(한도 4.5),
         * 이 두 건이 줄에서 몇 초씩 기다리는 동안 **표 전체가 안 나갔다.** 봉은 곁들이인데 본문을
         * 볼모로 잡은 셈이다.
         *
         * 이제 **1.2초만 기다리고 없으면 봉 없이 먼저 보낸다.** 받아 온 값은 캐시에 남으므로
         * 다음 새로고침(10초 캐시 안)에는 곧바로 붙는다 — 한 박자 늦을 뿐 사라지지 않는다.
         * 종목 수도 100 으로 끊는다(조회 두 건). 500줄을 받아도 봉 때문에 열 건이 나가지 않게.
         */
        const codes = outRows.slice(0, 100).map((r) => String(r.code ?? ""));
        /* 거래소 단추를 그대로 넘긴다 — KRX 를 보는 중이면 봉도 KRX 다 (2026-09-22) */
        const job = candles(client, codes, exchange).catch(() => null);
        const cd = await Promise.race([job, new Promise<null>((r) => setTimeout(() => r(null), 1200))]);
        if (cd) {
          for (const r of outRows) {
            const c = cd.get(String(r.code ?? ""));
            if (!c) {
              r.cd = null;
              continue;
            }
            /*
             * **봉의 종가는 그 줄의 현재가 칸과 같은 값이어야 한다** (2026-09-23 전수검토 (가)-2).
             *
             * 통합 탭에서 현재가 칸은 위에서 KRX 로 덮는데(「가격만 KRX 로 덮는다」), 봉은 `_AL` 통합이라
             * 15:30~20:00 이나 NXT 가 마지막으로 체결된 순간엔 **칸과 봉이 다른 현재가**를 말했다 —
             * 어제(9/22) 종목 상세에서 잡은 것과 같은 종류의 어긋남을, 봉을 통합으로 바꾸며 표에 새로
             * 심은 것이다. 한 줄에 한 기준: 봉의 종가는 칸이 보여 주는 값으로 맞춘다. 시·고·저는 하루
             * 범위라 그대로 둔다(통합 범위가 KRX 범위를 품으므로 종가가 범위 밖으로 나가지 않는다).
             */
            const shown = toNum(r.cur_prc);
            r.cd = shown !== null && shown > 0 ? { ...c, c: Math.abs(shown) } : c;
          }
        }
      }
      /*
       * 줄 단위로 메웠으면 그것도 「어제 값」이다 — 절반이 넘을 때만 알린다 (2026-09-22).
       * 파일 되살리기(`rankLast`)가 이미 말을 걸었으면 덧붙이지 않는다.
       */
      if (!staleNote && outRows.length > 0 && filledFromSnap > outRows.length / 2) {
        staleNote = `⚠️ 키움이 아직 새 날 등락률을 안 줍니다(전부 0.00%). 현재가·등락률은 **어제 마감 값**입니다 — 09시 개장하면 오늘 값으로 바뀝니다. `;
      }
      res.json({
        spec: {
          key: spec.key,
          label: spec.label,
          columns: spec.columns,
          exchange: Boolean(spec.exchange),
          /* 화면이 버튼을 그리려면 무엇을 고를 수 있는지 알아야 한다 */
          choices: spec.choices ?? [],
          note: staleNote + (spec.note ?? ""),
        },
        market,
        exchange,
        /* 지금 무엇으로 골라 부른 것인가 — 화면이 눌린 버튼을 표시한다 */
        chosen,
        stale: staleNote ? true : false,
        rows: outRows,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
