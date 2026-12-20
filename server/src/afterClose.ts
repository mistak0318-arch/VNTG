import type { KiwoomClient } from "./kiwoomClient.js";
import { isTradingDay } from "./tradingDay.js";
import { buildCloses } from "./dailyCloses.js";
import { collectProgress, startCollectDaily } from "./collectDaily.js";
import { ledgerStatus } from "./dailyStore.js";
/* 공매도·대차 확정값을 받은 직후에 시장 전체 합계를 센다 (2026-11-27) */
import { rebuildShortLoanMarket } from "./shortLoanMarket.js";
import { regimeCheck } from "./regimeWatch.js";
import { startEnroll } from "./signalTrack.js";
import { buildStockMarks, loadStockMarks, marksProgress } from "./stockMarks.js";
import { runAutoPresets } from "./condAuto.js";
import { getCondAutoConfig } from "./condAutoConfig.js";
import { doneToday, markToday } from "./dayMark.js";
import { recordAfterReaction } from "./afterReaction.js";
import { auditNote, runNaverAudit } from "./naverAudit.js";
import { runSuperSignal } from "./superSignal.js";
import { runListTrack } from "./listTrack.js";
import { marketPulse } from "./marketPulse.js";
import { getTradeStats } from "./tradeStats.js";
import { pushNotice } from "./notifyCenter.js";
import { buildSamplesFromLedger } from "./samplesFromLedger.js";
import { fillShadowOutcomes, runShadowPick } from "./cisShadow.js";
import { runAllRaces } from "./cisScenario.js";
import { getCommonStockCodes } from "./stockListCache.js";
import { refreshStockValuation, stockValuationStat } from "./stockValuation.js";
import { sendTelegram } from "./telegram.js";
import { ensureFinance } from "./financeCache.js";
import { closesProgress } from "./dailyCloses.js";
import { listTrackJob } from "./listTrack.js";
import { ledgerSamplesProgress } from "./samplesFromLedger.js";
import { cleanupStartMinute, pipelineStartMinute, pipelineWrapMinute } from "./marketHours.js";
import { readdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const DAILY_DIR = join(DATA_DIR, "daily");
const HISTORY_FILE = join(DATA_DIR, "afterCloseHistory.json");

/**
 * **마감 뒤 파이프라인** (2026-09-01) — 시각이 아니라 **차례**로 돈다.
 *
 * 벤티지: "근데 타이밍이 이게 맞나? 장 마감하고 일봉이랑 데이터 다 받아오고 나서
 * 트리거를 통해서 신호등 분석이랑 슈퍼신호등 한번 돌려야 하는 거 아냐?"
 *
 * 맞는 지적이었다. 여태 **시각으로만** 잡혀 있었고, 앞 작업이 안 끝나도 다음이
 * 시작했다:
 *
 *   15:45  슈퍼신호등    ← **일봉보다 먼저** 돌아 어제 종가로 테마·ETF 를 채점
 *   16:00  일봉 (30~40분)
 *   16:10  장세 점검     ← 일봉이 **아직 도는 중**. 반쯤 갱신된 캐시로 판정
 *   16:30  신호등 분석   ← **17:30 원장보다 먼저.** flow-* 목록이 영영 빈 채로 돈다
 *   17:30  원장 수집
 *   18:30  표본 재수집
 *
 * 마지막이 특히 나빴다. 신호등 분석의 「주포·투신·연기금·기관계 순매수 상위」는
 * **원장을 읽는데** 그 수집이 한 시간 뒤였다 — 순서가 거꾸로라 그 네 목록은
 * 내일도 모레도 어제 원장으로만 돌게 된다.
 *
 * ## 차례
 *
 *   ① 일봉 전종목        모두가 이걸 바탕으로 한다 (장세·테마·ETF·전종목 모집단)
 *   ② 원장 전종목        수급 13주체·공매도·대차·지분율·프로그램
 *   ③ 장세 점검          ①이 있어야 20일선 위 비율이 오늘 것이다
 *   ④ 신호등 추적기      문턱별 편입
 *   ⑤ 신호등 분석        **①②가 다 있어야** 열세 목록이 제 값으로 돈다
 *   ⑥ 슈퍼신호등         ⑤가 받아 둔 목록으로 교집합 + 점수대 그룹 동기화
 *   ⑦ 교차 신호          주도주 태그 ∩ 슈퍼신호등
 *   ⑧ 수출입 동향        관세청 발표
 *   ⑨ 검증 표본          ①②로 다시 만든다 (조회 0회)
 *
 * ## ⚠️ 하나가 실패해도 멈추지 않는다
 *
 * 일봉을 못 받았다고 슈퍼신호등을 안 돌리면 그날 원장이 통째로 빈다. 실패한
 * 단계는 **기록에 남기고 다음으로 간다** — 다만 「①이 실패했으니 뒤의 것들은
 * 낡은 일봉으로 돈 것」임을 알 수 있어야 하므로 요약에 적는다.
 *
 * ## 시작 시각 — **날짜로 갈린다** (2026-09-12, KRX 애프터마켓 개편)
 *
 *   09/13 까지   **15:40** — 장 마감(15:30) 10분 뒤. 종가가 확정됐고, 전체가 2시간
 *                남짓이라 18시 전후에 끝난다.
 *   09/14 부터   **20:10** — 애프터마켓(16:00~20:00)이 끝나고 10분 뒤.
 *
 * 벤티지 (2026-09-10): "마감정리를 차라리 8시 10분에 진행하는 건 어때?"
 *
 * 15:40 에 그대로 두면 **일봉 단계(위 표의 30~40분)의 꼬리가 16:00 을 넘는다.** 앞쪽
 * 종목은 정규장 종가만 있고 뒤쪽 종목은 애프터가 섞인 값이 된다 — 같은 날 일봉에
 * 기준이 둘인 것이 제일 나쁘다. 판정은 전부 `marketHours.cleanupStartMinute` 이 한다.
 *
 * ⚠️ 오늘(9/12) 배포해도 9/13 까지는 15:40 그대로다.
 */

const TICK_MS = 5 * 60_000;

/**
 * 단계의 차례와 이름 — **시작 알림이 「무엇을 돌릴 것인가」를 적을 때** 쓴다.
 * 아래 `runAfterClose` 의 실제 차례와 같아야 한다(거기서 `want(key)` 로 거른다).
 */
const STEPS: { key: string; label: string }[] = [
  { key: "bars", label: "일봉" },
  { key: "ledger", label: "원장" },
  { key: "regime", label: "장세" },
  { key: "track", label: "추적기" },
  { key: "listTrack", label: "신호등 분석" },
  { key: "super", label: "슈퍼신호등" },
  { key: "cross", label: "교차" },
  { key: "valuation", label: "종목 밸류" },
  { key: "marks", label: "전종목 마크" },
  { key: "condAuto", label: "조건식 자동" },
  { key: "trade", label: "수출입" },
  { key: "finance", label: "실적 캐시" },
  { key: "samples", label: "표본" },
  { key: "shadow", label: "항해일지 꾸러미 (나란히)" },
  { key: "duel", label: "옛 신호등 vs J (나란히)" },
  { key: "race", label: "시나리오 레이스" },
  /*
   * **마무리 회차** (2026-09-16) — 정규 회차(15:40)에는 안 돈다. 20:10 에 따로 돈다.
   *
   * 15:40 에 만드는 것은 **정규장 기준 판정**이고(애프터장에서 쓰라고), 이 둘은 **그날의 최종값**이다:
   *   · 일봉 — 애프터까지 포함한 시·고·저·거래량. 종가 `c` 는 `mergeBars` 가 정규장 값으로 지킨다
   *   · 공매도·대차 — 공표가 저녁이라 15:40 엔 미집계다. 그래서 정규 회차에서는 아예 안 받는다
   */
  { key: "barsFinal", label: "일봉 마무리" },
  { key: "ledgerFinal", label: "공매도·대차·수급 확정" },
  { key: "afterReaction", label: "애프터 반응 기록" },
  { key: "naverAudit", label: "네이버 대조" },
];

/** 마무리 회차에서만 도는 단계 — 정규 회차(`only` 없이 부를 때)에서는 빠진다 */
const WRAP_KEYS = new Set(["barsFinal", "ledgerFinal", "afterReaction", "naverAudit"]);

export interface StepResult {
  key: string;
  label: string;
  ok: boolean;
  ms: number;
  note?: string;
  error?: string;
  /** 이 단계가 **끝난 시각**(ISO) — 이력에서 「언제 했는지」를 말하려면 필요하다 (2026-09-08) */
  at?: string;
}

/** 지금 도는 단계의 진행 — 물어볼 때마다 그 작업의 창구에서 새로 받는다 */
export interface StepProgress {
  key: string;
  label: string;
  done: number;
  total: number;
  note?: string;
}

export interface AfterCloseRun {
  day: string;
  startedAt: string;
  finishedAt?: string;
  running: boolean;
  /** 지금 어느 단계인가 — 사람이 읽는 이름 */
  at?: string;
  /** 지금 어느 단계인가 — **열쇠**. 화면이 줄을 짚을 때는 이름이 아니라 이걸로 (2026-09-08) */
  atKey?: string;
  steps: StepResult[];
  /** 왜 돌았나 — 정규 회차 · 손으로 · 재시도 */
  reason?: string;
  /** 이번 회차가 돌기로 한 단계 수 / 몇 번째인가 — 전체 막대 (2026-09-08) */
  stepNo?: number;
  stepTotal?: number;
  /** 지금 단계의 진행 — 창구가 있는 단계(①②⑤⑨)만. 없으면 null */
  progress?: StepProgress | null;
}

let run: AfterCloseRun | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
/**
 * **지금 단계의 진행을 물어볼 창구** (2026-09-08 — 벤티지 "각 단계에서 프로그래스 바 돌아가는
 * 것도 표현해줘. 어느 부분이 어느 정도 돌아갔는지 알 수가 없어").
 *
 * 값을 밀어 넣지 않고 **물어본다**. 수집기들은 이미 자기 진행을 들고 있고(`closesProgress`
 * 같은 것), 그걸 5초마다 복사해 두면 두 곳이 어긋난다. 화면이 물을 때 그 자리에서 받는다.
 */
let probe: (() => StepProgress | null) | null = null;

/**
 * **오늘 이미 돌았나 — 파일에서 읽는다** (2026-09-01).
 *
 * ⚠️ 처음엔 `let doneDay = ""` 라는 **메모리 변수**였다. 그러면 서버가 재시작될
 * 때마다 초기화되고, 기동 직후의 `void tick()` 이 「오늘 아직 안 돌았다」로 판단해
 * **두 시간짜리를 처음부터 다시 시작한다.**
 *
 * 배포·코드 수정이 잦은 날에는 그게 하루에 몇 번씩 벌어진다. 실제로 그날
 * 로컬과 미니PC 가 같은 수집을 동시에 돌아 키움 한도를 나눠 먹고 둘 다 느려졌다.
 *
 * 이력 파일(`collectHistory`)에 오늘 회차가 `done` 으로 있으면 안 돈다.
 */
async function alreadyDone(day: string): Promise<boolean> {
  try {
    const { loadCollectHistory } = await import("./dailyStore.js");
    return (await loadCollectHistory()).some((r) => r.day === day && r.status === "done");
  } catch {
    return false;
  }
}

export function afterCloseStatus(): AfterCloseRun | null {
  if (!run) return null;
  return { ...run, steps: [...run.steps], progress: run.running ? (probe?.() ?? null) : null };
}

/* ── 이력 (2026-09-08) ──────────────────────────────────────────────────
 *
 * 벤티지: "설정의 마감 뒤 정리 부분 최근 진행한 히스토리 좀 각 메뉴별로 달아줘. 언제 했는지
 * 뭘 성공했는지 알 수가 없네."
 *
 * 여태 결과는 **메모리에만** 있었다(`run`). 서버가 다시 뜨면 사라지므로, 아침에 열어 보면
 * 어젯밤에 뭐가 돌았는지 알 길이 화면에 없었다 — 텔레그램을 뒤지는 수밖에. 파일로 남긴다.
 * 회차 스무 개면 한 달 치다. 단계마다 저장하므로 도는 중에 죽어도 거기까지는 남는다.
 */
const HISTORY_KEEP = 20;
let history: AfterCloseRun[] = [];
let historyLoaded = false;

async function loadHistory(): Promise<void> {
  if (historyLoaded) return;
  historyLoaded = true;
  try {
    const raw = await readFile(HISTORY_FILE, "utf8");
    const v = JSON.parse(raw) as { runs?: AfterCloseRun[] };
    history = Array.isArray(v.runs) ? v.runs : [];
  } catch {
    history = [];
  }
}

async function saveHistory(): Promise<void> {
  if (!run) return;
  await loadHistory();
  const snap: AfterCloseRun = { ...run, steps: [...run.steps], progress: null };
  const i = history.findIndex((r) => r.startedAt === snap.startedAt);
  if (i >= 0) history[i] = snap;
  else history.unshift(snap);
  history = history.slice(0, HISTORY_KEEP);
  /*
   * 임시 파일 → 이름 바꾸기. 쓰는 도중에 죽어도 반쪽 파일이 안 남는다.
   * ⚠️ **한 줄로 세운다** (2026-09-16 점검) — 단계마다 `void saveHistory()` 로 안 기다리고 부르는데 tmp 이름이
   * 하나라, 앞 쓰기가 덜 끝난 tmp 를 뒤 쓰기가 덮고 rename 이 남의 내용을 옮겼다(로컬 이력 파일이 그렇게
   * 깨져 있었다). 쓰기를 직렬 체인에 걸고 tmp 이름도 매번 다르게.
   */
  await serial(async () => {
    const tmp = `${HISTORY_FILE}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify({ runs: history }, null, 2), "utf8");
    await rename(tmp, HISTORY_FILE);
  });
}

/** 저장 직렬 체인 — 이력·상태 파일이 같은 자물쇠를 쓴다 */
let writeChain: Promise<void> = Promise.resolve();
function serial(fn: () => Promise<void>): Promise<void> {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => undefined);
  return next;
}

/* ── 실행 상태 (2026-09-10 전수 점검 F) ─────────────────────────────────
 *
 * `alreadyDone` 은 원장(collectHistory)의 `done` 만 본다 — 원장이 성공했으면 다른 단계가 깨졌어도
 * 「오늘 끝났다」였고, 재시도 시계(`retry`)는 메모리라 재시작하면 잊었다. 그래서 저녁에 배포하면
 * 실패 단계를 다시 돌리지 못했다. 회차의 요약을 작은 파일 하나로 남긴다:
 *   { day, startedAt, finishedAt, failedSteps, retryTried }
 * 켤 때: 오늘 끝났고 실패 없음 → 안 돈다 · 실패 단계 있음 → 그것만 · 「시작」 알림은 재시도엔 안 보낸다.
 */
const STATE_FILE = join(DATA_DIR, "afterCloseState.json");
interface AfterCloseState {
  day: string;
  startedAt: string;
  finishedAt: string | null;
  failedSteps: string[];
  retryTried: number;
}
let state: AfterCloseState | null = null;

async function loadState(): Promise<AfterCloseState | null> {
  if (state) return state;
  try {
    const v = JSON.parse(await readFile(STATE_FILE, "utf8")) as Partial<AfterCloseState>;
    if (typeof v.day === "string" && typeof v.startedAt === "string") {
      state = {
        day: v.day,
        startedAt: v.startedAt,
        finishedAt: typeof v.finishedAt === "string" ? v.finishedAt : null,
        failedSteps: Array.isArray(v.failedSteps) ? v.failedSteps.filter((s): s is string => typeof s === "string") : [],
        retryTried: typeof v.retryTried === "number" ? v.retryTried : 0,
      };
    }
  } catch {
    state = null;
  }
  return state;
}

async function saveState(next: AfterCloseState): Promise<void> {
  state = next;
  await serial(async () => {
    const tmp = `${STATE_FILE}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2), "utf8");
    await rename(tmp, STATE_FILE);
  });
}

/**
 * **오늘 마감 뒤 정리가 끝났나** (2026-09-15) — 뒤에 줄 선 작업(백테스트 밤 그리드)이 묻는다.
 * 실패 단계가 있어도 끝난 것은 끝난 것이다(재시도는 그 단계만 다시 돈다).
 */
export async function afterCloseDoneToday(): Promise<boolean> {
  if (run?.running) return false;
  const st = await loadState().catch(() => null);
  return st?.day === dayKey() && !!st.finishedAt;
}

/** 최근 회차들 — 새 것부터 */
/**
 * **밖에서 보는 요약** (2026-09-16) — health.json 에 싣는다. 도는 중이 아니면 `run` 이 비어 있어 「오늘 돌았나」를
 * 밖에서 알 길이 없었다(16:45 배포 뒤 health 가 null 이라 끝난 건지 안 돈 건지 못 가렸다). **날짜·시각·단계 이름·
 * 성공 여부뿐** — 종목·계좌·키는 없다.
 */
export async function afterCloseStateSummary(): Promise<{
  day: string;
  startedAt: string;
  finishedAt: string | null;
  실패: string[];
  마지막단계: Record<string, { day: string; ok: boolean; ms: number; note?: string }>;
} | null> {
  const st = await loadState().catch(() => null);
  if (!st) return null;
  const last = await afterCloseLastByStep().catch(() => ({}) as Record<string, StepResult & { day: string }>);
  const 마지막단계: Record<string, { day: string; ok: boolean; ms: number; note?: string }> = {};
  for (const [k, v] of Object.entries(last)) 마지막단계[k] = { day: v.day, ok: v.ok, ms: v.ms, note: v.note };
  return {
    day: st.day,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    실패: st.failedSteps.map((k) => STEPS.find((s) => s.key === k)?.label ?? k),
    마지막단계,
  };
}

export async function afterCloseHistory(): Promise<AfterCloseRun[]> {
  await loadHistory();
  return history.map((r) => ({ ...r, steps: [...r.steps] }));
}

/**
 * **단계별 마지막 성적** — 화면이 줄마다 「언제 · 성공 · 몇 건」을 다는 데 쓴다.
 * 회차를 새 것부터 훑어 각 단계의 **가장 최근 한 번**만 남긴다.
 */
export async function afterCloseLastByStep(): Promise<Record<string, StepResult & { day: string }>> {
  await loadHistory();
  const runs = run ? [{ ...run, steps: [...run.steps] }, ...history.filter((r) => r.startedAt !== run?.startedAt)] : history;
  const out: Record<string, StepResult & { day: string }> = {};
  for (const r of runs) {
    for (const s of r.steps) {
      if (!out[s.key]) out[s.key] = { ...s, day: r.day };
    }
  }
  return out;
}

function kst(at = Date.now()): Date {
  const d = new Date(at);
  return new Date(d.getTime() + (9 * 60 + d.getTimezoneOffset()) * 60_000);
}

function dayKey(at = Date.now()): string {
  /*
   * (2026-09-18 전수검증 A10) `kst()` 는 **로컬 getter** 용이다(TZ=Asia/Seoul 이면 0 을 더한다) — 거기에
   * `toISOString` 을 쓰면 UTC 날짜라 00:00~09:00 KST 에는 어제가 나왔다. 다른 모듈처럼 +9h 고정.
   */
  return new Date(at + 9 * 3600_000).toISOString().slice(0, 10);
}

function shouldStart(at = Date.now()): boolean {
  const k = kst(at);
  if (!isTradingDay(k)) return false; // (2026-09-10 전수 점검) 휴장일에 두 시간짜리를 헛돌리지 않는다
  /* 시각 판정은 `marketHours` 한 곳에서만. 09/16 부터 정규 회차는 15:55 (`pipelineStartMinute` 주석) */
  return k.getHours() * 60 + k.getMinutes() >= pipelineStartMinute(dayKey(at));
}

/** 마무리 회차(일봉·공매도·대차 확정값) 시각이 됐나 — 애프터마켓 시대에만 있다 */
function shouldWrap(at = Date.now()): boolean {
  const k = kst(at);
  if (!isTradingDay(k)) return false;
  const m = pipelineWrapMinute(dayKey(at));
  return m >= 0 && k.getHours() * 60 + k.getMinutes() >= m;
}

/**
 * 한 단계를 돌린다 — 실패해도 던지지 않는다.
 *
 * 걸린 시간을 재 둔다. 「일봉이 30분이라더니 실제로는 40분」 같은 것을 나중에
 * 사람이 볼 수 있어야 시각을 다시 잡을 수 있다.
 */
async function step(
  key: string,
  label: string,
  fn: () => Promise<string | void>,
  /** 도는 동안 진행을 물어볼 창구 — 있는 단계만 (①②⑤⑨) */
  watch?: () => { done: number; total: number; note?: string } | null,
): Promise<StepResult> {
  const t0 = Date.now();
  if (run) {
    run.at = label;
    run.atKey = key;
    run.stepNo = (run.stepNo ?? 0) + 1;
  }
  probe = watch
    ? () => {
        const p = watch();
        return p && p.total > 0 ? { key, label, done: p.done, total: p.total, note: p.note } : null;
      }
    : null;
  const end = (r: StepResult) => {
    r.at = new Date().toISOString();
    run?.steps.push(r);
    probe = null;
    /* 단계마다 남긴다 — 중간에 서버가 죽어도 여기까지는 남는다 */
    void saveHistory().catch(() => undefined);
    return r;
  };
  try {
    const note = await fn();
    return end({ key, label, ok: true, ms: Date.now() - t0, note: note ?? undefined });
  } catch (e) {
    return end({ key, label, ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
  }
}

/** 분·초로 — 「2712초」보다 「45분」이 읽힌다 */
function dur(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
}

/**
 * 마감 뒤 전체를 차례로 돌린다.
 *
 * @param force 이미 오늘 돌았어도 다시
 */
export async function runAfterClose(
  client: KiwoomClient,
  force = false,
  /**
   * **어느 단계만** 돌릴까 — 안 주면 전부.
   *
   * 벤티지: "1번과 2번을 내가 수동으로도 시작할 수 있지? 지금 한 번 돌리게."
   *
   * 일봉·원장만 먼저 채워 두고 싶을 때가 있다 — 그 둘이 나머지의 바탕이라,
   * 그것만 있으면 신호등 분석은 내일 자동으로 돌아도 제 값이 난다.
   */
  only?: string[],
  /** 왜 도는가 — 시작 알림에 적는다. 안 주면 정규 회차(09/13 까지 15:40 · 09/14~15 는 20:10 · 09/16 부터 15:55) */
  reason?: string,
): Promise<AfterCloseRun> {
  if (run?.running) return run;
  const day = dayKey();
  /* (2026-09-10 전수 점검 F) 상태 파일이 「오늘 끝났고 실패 없음」이면 force 아닌 정규 회차는 안 돈다 */
  const prevState = await loadState().catch(() => null);
  if (!force && prevState?.day === day && prevState.finishedAt && prevState.failedSteps.length === 0) {
    return run ?? { day, startedAt: prevState.startedAt, finishedAt: prevState.finishedAt, running: false, steps: [] };
  }
  /*
   * ⛔ **걷어냈다** (2026-09-21 — 오늘 15:55 정규 회차가 통째로 안 돌았다).
   *
   * 여기 있던 가드: `!force && prevState?.day !== day && alreadyDone(day)` → 원장 수집 이력에 오늘
   * 「done」이 있으면 회차를 건너뛴다. 9/16 에 「파이프라인 도중 재시작을 막으려고」 넣은 것이다.
   *
   * 그런데 **상태 파일은 회차를 시작할 때 오늘 날짜로 쓰인다**(아래 saveState). 그러니 도중에 재시작하면
   * `prevState.day === day` 라 이 가드는 **애초에 발동하지 않는다** — 막으려던 일을 못 막는다.
   * 반대로 `prevState.day !== day` 인 때는 **새 날의 첫 회차**뿐이고, 그건 반드시 돌아야 하는 자리다.
   * 즉 이 줄은 **돌아야 할 때만 막았다.**
   *
   * 실제로 오늘(9/21 월) 그 일이 났다: `putCollectRun({status:"done"})` 은 수집이 한 바퀴 끝나기만 하면
   * 찍히는데, 장중에 한 바퀴가 끝나 있었다. 그래서 15:55 회차가 조용히 건너뛰어져 18:40 까지
   * 원장·마크·신호등이 **9/18 것 그대로**였다. 조용히 건너뛰는 것이 이 도구에서 가장 비싼 실패다.
   *
   * 도중 재시작은 `run?.running`(메모리)과 위의 「오늘 끝났고 실패 없음」 판정이 맡는다.
   */
  const isRetry = /^재시도/.test(reason ?? "");
  /*
   * **마무리 회차인가** (2026-09-16 점검). 정규 회차의 상태(끝난 시각·실패 단계)를 **덮으면 안 된다**:
   * 처음 만든 판은 시작할 때 `finishedAt: null`·`failedSteps: []` 로 새로 써서, 20:10 뒤엔 ①일봉·②원장이
   * 실패했어도 `실패: []` 로 보이고 재시작 복구도 그냥 지나갔다. 그리고 마무리가 도는 동안·죽은 뒤엔
   * `afterCloseDoneToday()` 가 거짓이 돼 **밤 그리드와 21:30 표본 그물이 그날 안 돌았다.**
   * 마무리는 정규 회차의 finishedAt 을 그대로 두고, 실패 목록만 제 것을 덧댄다.
   */
  const isWrap = !!only && only.length > 0 && only.every((k) => WRAP_KEYS.has(k));
  /* `partial` 과 같은 뜻 — 아래에서 다시 쓰지만 `want` 보다 먼저 필요하다 */
  const partial0 = !!only && only.length > 0;
  const partial = !!only && only.length > 0;

  /*
   * **끊겼다 다시 뜬 회차는 오늘 이미 끝난 단계를 건너뛴다** (2026-10-14).
   *
   * 벤티지: "일별 원장 전종목 받는 중인데 이것도 영향이 있겠지?" — 있었다. 그런데 더 나쁜 건
   * **내 배포가 그 수집을 계속 처음부터 돌려세우고 있었다**는 것이다. 이 모듈은 「오늘 회차가
   * `done`」일 때만 안 도는데(:454), 도중에 끊긴 회차는 `done` 이 아니다. 그래서 서버가 다시 뜰
   * 때마다 ①일봉부터 새로 갔다. 10/14 에 열다섯 번 배포했으니 그만큼 되돌아간 셈이고,
   * 30분짜리 원장 수집이 하루 종일 안 끝나며 앱이 계속 느렸다.
   *
   * ⚠️ **회차를 통째로 건너뛰지는 않는다.** 그건 9/21 에 겪은 사고다 — 그때 넣은 가드가
   * 15:55 정규 회차를 조용히 삼켜 원장이 사흘 묵은 채였고, 주석에 「조용히 건너뛰는 것이 이
   * 도구에서 가장 비싼 실패」라고 적어 뒀다. 여기서 건너뛰는 것은 **단계 하나**이고, 조건이
   * 세 겹이다:
   *
   *   ① 전체 회차일 것(부분·재시도·손으로 고른 것은 그대로 다 돈다)
   *   ② 오늘 시작한 회차가 **안 끝난 채로** 남아 있을 것 = 도중에 끊겼다는 뜻
   *   ③ 그 단계의 마지막 결과가 **오늘 것이고 성공**일 것
   *
   * 셋이 다 맞으면 그 단계는 이미 오늘 치를 만들어 놨다. 다시 하는 것은 같은 값을 또 만드는
   * 일이고, 그 대가가 키움 조회 수만 건과 30분이다.
   */
  const interrupted = !partial0 && prevState?.day === day && !prevState.finishedAt;
  const doneToday = new Set<string>();
  if (interrupted) {
    const last = await afterCloseLastByStep().catch(() => ({}) as Record<string, StepResult & { day: string }>);
    for (const [k, v] of Object.entries(last)) if (v.day === day && v.ok) doneToday.add(k);
  }
  if (doneToday.size > 0) {
    console.log(`[afterClose] 끊긴 회차를 이어받는다 — 오늘 이미 끝난 ${doneToday.size}단계 건너뜀 (${[...doneToday].join(", ")})`);
  }

  /* `only` 를 안 주면 **마무리 단계를 뺀** 전부 — 그 둘은 20:10 에 따로 돈다 */
  const want = (k: string) =>
    (!only || only.length === 0 ? !WRAP_KEYS.has(k) : only.includes(k)) && !doneToday.has(k);
  run = {
    day,
    startedAt: new Date().toISOString(),
    running: true,
    steps: [],
    reason: reason ?? "정규 회차",
    stepNo: 0,
    stepTotal: STEPS.filter((s) => want(s.key)).length,
  };
  await saveHistory().catch(() => undefined);
  /* (2026-09-10 전수 점검 F) 재시도면 오늘 상태(실패 목록·횟수)를 이어 쓰고, 새 회차면 새로 시작한다 */
  const sameDay = prevState?.day === day;
  await saveState({
    day,
    /*
     * **부분 회차는 「그날」을 건드리지 않는다** (2026-09-21 회귀 점검 🔴).
     *
     * 예전엔 `isWrap` 만 봐서, 설정에서 **「①일봉만」·「②원장만」을 손으로 누르면**(routes/signal.ts 의
     * 「손으로 눌렀다」) 그 부분 회차가 `finishedAt` 을 지금 시각으로 찍고 `failedSteps` 를 비웠다.
     * 그러면 위 :452 가드(「오늘 끝났고 실패 없음」)가 **그날 15:55 정규 회차를 통째로 건너뛰었다** —
     * 9/21 에 겪은 「조용한 건너뜀」과 같은 종류다. 시작할 때 `finishedAt: null` 로 지우는 것도 반대로
     * 위험했다(정규 회차가 이미 끝난 날 ①을 누르면 그날이 「안 끝남」으로 되돌아간다).
     *
     * 규칙: **그날이 끝났는지는 정규 회차(only 없는 전체 회차)만 말한다.**
     */
    startedAt: partial && sameDay && prevState ? prevState.startedAt : run.startedAt,
    finishedAt: partial && sameDay && prevState ? prevState.finishedAt : null,
    /* 부분 회차(재시도·마무리·손으로 고른 것)는 오늘 실패 목록을 이어 쓴다 — 새 회차만 비운다 */
    failedSteps: partial && sameDay && prevState ? prevState.failedSteps : [],
    retryTried: partial && sameDay && prevState ? prevState.retryTried : 0,
  }).catch((e) => console.error("[afterClose] 상태 파일 못 씀 —", e instanceof Error ? e.message : e));

  /*
   * ## **시작할 때도 알린다** (2026-09-02)
   *
   * 벤티지: "마감 뒤 정리하고 돌아가는 거 시작하고 끝날 때 알람으로 알려줘야겠다.
   * 시스템 알람 쪽으로."
   *
   * 끝 알림만 있으면 두 시간 동안 「지금 도는 중인가, 오늘은 안 도는 건가」를 알
   * 길이 설정 화면뿐이다. 시작 줄이 있으면 그 사이 신호등 분석이 비어 보여도
   * 「아직 ⑤ 전」임을 안다. 무엇을 돌리는지(전부 / 실패 단계만 / 손으로 고른 것)와
   * 왜(정규 · 재시도 · 손으로)를 적는다.
   *
   * 열쇠에 날짜·범위를 넣어 한 시간 안에 같은 것이 또 시작해도(재시작 직후의
   * 재실행 같은) 줄이 하나다 — 시각과 횟수만 올라간다.
   */
  const planned = STEPS.filter((s) => want(s.key));
  /* 단계 수를 적을 때 **세어서** 적는다 — 「9단계」라고 박아 둬서 열 개가 된 뒤로 틀려 있었다 */
  const scope = !only || only.length === 0 ? `전체 ${STEPS.length - WRAP_KEYS.size}단계` : `${planned.length}단계만`;
  const why = reason ?? "정규 회차";
  /* (2026-09-10 전수 점검 F) 재시도는 「시작」이 아니라 「재시도」로 — 같은 날 시작 줄이 두 번 오지 않는다 */
  const startTitle = isRetry ? `마감 뒤 정리 재시도 — ${scope} (${why})` : `마감 뒤 정리 시작 — ${scope} (${why})`;
  const startBody =
    planned.map((s, i) => `${i + 1}. ${s.label}`).join(" → ") +
    (planned.length >= 8 ? "\n\n두 시간 남짓 걸립니다. 끝나면 다시 알립니다." : "\n\n끝나면 다시 알립니다.");
  /* 로그 방으로 — 끝 알림과 같은 방 (2026-09-10 벤티지: "이 알림 로그쪽 텔레그램 방으로 보내라니깐 계속 리포트 방에 보내") */
  await sendTelegram(`🌙 <b>${startTitle}</b>\n${planned.map((s) => s.label).join(" → ")}`, "log").catch(
    () => undefined,
  );
  await pushNotice({
    source: "afterClose",
    kind: "system",
    level: "info",
    title: startTitle,
    body: startBody,
    link: "#/settings",
    dedupeKey: `afterClose:start:${day}:${planned.map((s) => s.key).join(",")}`,
    dedupeHours: 1,
  }).catch(() => undefined);

  /* ① 일봉 — 모두가 이걸 바탕으로 한다 */
  const bars = !want("bars")
    ? { ok: true, key: "bars", label: "일봉", ms: 0 }
    : await step(
        "bars",
        "일봉 전종목",
        async () => {
          const s = await buildCloses(client);
          return `${Object.keys(s.bars ?? {}).length}종목`;
        },
        () => {
          const p = closesProgress();
          return p.running ? { done: p.done, total: p.total, note: "종목" } : null;
        },
      );

  /* ② 원장 — 신호등 분석의 flow-* 목록이 이걸 읽는다 */
  if (want("ledger"))
    await step(
      "ledger",
      "일별 원장 전종목",
      async () => {
        /*
         * 「이미 도는 중」은 **성공이 아니다** (2026-09-16 점검). 20:00~20:10 에 다른 경로가 먼저
         * 걸려 있으면 원장이 그날 통째로 빠지는데 ✅ 로 남아 아무도 모른다. 던져서 밤 재시도에 건다
         * — 그때는 앞의 수집이 끝나 있다.
         */
        if (collectProgress().running) throw new Error("다른 곳에서 이미 수집 중이라 건너뜀 — 재시도에 맡긴다");
        /*
         * **공매도·대차는 여기서 안 받는다** (2026-09-16). 공표가 저녁이라 15:40 엔 미집계로 온다 —
         * 받아 봐야 오늘 줄은 버려지므로 종목당 2콜 × 2,600 이 그냥 낭비다. 20:10 마무리가 받는다.
         */
        const p = await startCollectDaily(client, ["flow", "fgnRatio", "prog"]);
        const st = await ledgerStatus().catch(() => null);
        return `${p.done}/${p.total} · 실패 ${p.fails}${st ? ` · ${st.codes}종목` : ""}`;
      },
      () => {
        const p = collectProgress();
        return p.running ? { done: p.done, total: p.total, note: p.fails ? `실패 ${p.fails}` : "종목" } : null;
      },
    );

  /*
   * ③ 장세 — ①이 있어야 20일선 위 비율이 오늘 것이다.
   * ①이 실패했으면 낡은 캐시로 판정하게 되므로 그 사실을 적는다.
   */
  if (want("regime"))
    await step("regime", "장세 점검", async () => {
    await regimeCheck(client, { notify: true });
    return bars.ok ? undefined : "⚠️ 일봉이 실패해 낡은 캐시로 판정";
  });

  /* ④ 추적기 — 문턱별 편입 */
  if (want("track"))
    await step("track", "신호등 추적기", async () => {
    /*
     * **force 다.** 파이프라인이 명시적으로 부르는 자리라 lastRunDate 가드가
     * 걸리면 안 된다 — 실제로 그것 때문에 「6초 · 0건」으로 건너뛴 적이 있다.
     * 하루 한 번은 파이프라인 자체가 막는다.
     */
    const j = startEnroll(client, true);
    while (j.status === "running") await new Promise((r) => setTimeout(r, 2000));
    /*
     * ⚠️ **실패는 던져야 한다** (2026-09-16 점검).
     *
     * 여긴 ``실패: …`` 이라는 **문자열을 돌려주고** 있었다. `step()` 은 예외가 나야만
     * `ok:false` 로 적으므로, 실제로는 ✅ 로 기록되고 `failedSteps` 에도 안 들어갔다 —
     * 밤 재시도(RETRY_MAX)가 **걸릴 수가 없었다.** 「편입 원장은 소급이 안 된다」는 경고가
     * 바로 이 단계 얘기인데, 실패한 날은 조용히 지나가고 있었다.
     */
    if (j.status === "error") throw new Error(j.error || "추적기 편입 실패");
    return `${j.added ?? 0}건 담음`;
  });

  /*
   * ⑤ **신호등 분석** — 열세 목록을 각각 받아 초록을 담는다.
   *
   * ⚠️ **슈퍼신호등보다 먼저다** (2026-09-01, 벤티지 지적으로 순서를 바꿨다).
   *
   * 슈퍼신호등은 「여러 목록에 **동시에** 걸린 초록」이다. 그 목록이 바로 여기서
   * 받는 것이라 — 분석이 먼저 돌아야 슈퍼가 오늘 목록으로 교집합을 낼 수 있다.
   *
   * 그리고 여기서 받은 목록을 슈퍼가 **그대로 쓴다**(`recentLists`). 따로 받으면
   * 조회가 두 배로 나가고, 그사이 순위가 바뀌어 「분석에서는 걸렸는데 슈퍼에서는
   * 안 걸린 종목」이 생긴다.
   */
  if (want("listTrack"))
    await step(
      "listTrack",
      "신호등 분석 (목록별)",
      async () => {
        const s2 = await runListTrack(client, { limit: 500, force: true });
        return `${s2.entries.length}건`;
      },
      () => {
        const j = listTrackJob();
        return j.status === "running" ? { done: j.done, total: j.total, note: j.step || "목록" } : null;
      },
    );

  /* ⑥ 슈퍼신호등 — ⑤가 받아 둔 목록으로 교집합. 조회가 거의 안 는다 */
  if (want("super"))
    await step("super", "슈퍼신호등 (교집합)", async () => {
      const s2 = await runSuperSignal(client, true);
      return `${s2.entries.filter((e) => e.active !== false).length}종목 추적 중`;
    });

  /*
   * ⑦ **교차 신호** — 주도주 태그 ∩ 슈퍼신호등.
   *
   * ⚠️ 여태 **자동으로 안 돌았다** (2026-09-01 발견). `marketPulse` 를 부르는 곳이
   * 화면 라우트뿐이라, 「시장 흐름」 화면을 열어야만 계산되고 그때 관심종목
   * 「슈퍼신호등+교차」 그룹 편입·이탈이 일어났다. 화면을 안 열면 그 그룹이
   * 며칠이고 낡은 채로 남는다.
   *
   * ⑥ 다음이다 — 슈퍼신호등 원장을 읽어 교집합을 내기 때문이다.
   */
  if (want("cross"))
    await step("cross", "교차 신호 (주도주 ∩ 슈퍼)", async () => {
      const p2 = await marketPulse(client, true);
      const n = p2.cross?.stocks?.length ?? 0;
      return `${n}종목`;
    });

  /*
   * ⑦-2 **전종목 마크** (2026-09-16) — 조회 0회.
   *
   * 벤티지: "쌍끌이나 자석이나 이런 거 많이 했잖아 … 그러면 모든 종목에 대해서 우리가 알 수 있는
   * 거잖아 … 조건 검색에도 그거를 활용할 수 있을 거 같거든."
   *
   * ①일봉·②원장이 방금 채워졌고 ⑥⑦이 슈퍼·교차를 오늘 것으로 만들어 놨다. 그 셋을 맞대면
   * 2,600종목의 마크가 **파일만 읽고** 나온다(`stockMarks.ts`). 여기 두는 이유가 그것이다 —
   * 앞이면 슈퍼·교차가 어제 것이고, 뒤로 더 가면 표본 만드는 시간에 밀린다.
   */
  /*
   * ⑧-0 **종목 밸류 수집** (2026-11-12) — 마크 **앞**이어야 한다.
   *
   * 벤티지: "PER, PBR 등 지표들 해가지고 그 종목 조회하는 거, 그리고 타 종목 대비 PER이
   * 고평가나 저평가인지도 평가 검색하는 거"
   *
   * 한투에서 종목별 `per`·`pbr` 과 **그때 주가**를 받아 둔다. 키움·한투의 PER 은 분모가
   * 「직전 결산 EPS」라 **1년에 한 번만** 바뀌므로, 매일 받을 이유가 없다 — 한 번 받아
   * 두면 마크가 오늘 종가로 되살린다(`stockValuation.ts`).
   *
   * 한 회차에 400 종목까지, 오래된 것부터. 2,700 종목이면 일곱 밤에 한 바퀴다.
   * 450ms 간격이라 3분쯤 걸리고, 그만큼 뒤 단계가 밀린다 — 결산이 연 1회라 그 값은 한다.
   *
   * 실패해도 **마크는 돈다.** PER 칸만 비고 나머지 마흔 몇 칸은 그대로다.
   */
  if (want("valuation"))
    await step("valuation", "종목 밸류 (한투, 400종목까지)", async () => {
      const codes = [...((await getCommonStockCodes(client).catch(() => null)) ?? [])];
      if (codes.length === 0) return "종목 목록을 못 받아 건너뜀";
      await refreshStockValuation(codes);
      const s = stockValuationStat();
      return `받음 ${s.받음} · 실패 ${s.실패} · 가진 것 ${s.종목수}종목`;
    });

  if (want("marks"))
    await step("marks", "전종목 마크 (조회 0회)", async () => {
      const m = await buildStockMarks(client);
      /* (2026-09-18 전수검증 A6) 문자열로 돌려주면 ✅ 로 적혀 재시도도 안 됐다 — 실패는 던진다 */
      if (m.error) throw new Error(m.error);
      return `${m.count.toLocaleString()}종목 · ${(m.ms / 1000).toFixed(1)}초`;
    }, () => {
      const p = marksProgress();
      return p.running ? { done: p.done, total: p.total, note: "종목" } : null;
    });

  /*
   * ⑧-3 **조건식 자동 실행** (2026-09-16) — 방금 만든 마크로, ⏰ 켜 둔 식만. 마크 전용 식은 조회 0회다.
   * 새로 걸린 종목만 텔레그램·알림함으로. 마크가 오늘 것이 아니면 안 돈다.
   */
  if (want("condAuto"))
    await step("condAuto", "조건식 자동 실행 (조회 0회)", async () => {
      /*
       * **설정으로 끄거나 시각을 옮길 수 있다** (2026-10-26, `condAutoConfig.ts`).
       * `fixed` 를 고르면 여기서는 안 돌고 그 시각에 따로 돈다 — 두 번 돌면 「새로
       * 걸린 종목」이 첫 회차에 다 소모되어 두 번째가 늘 조용해진다.
       */
      const cfg = await getCondAutoConfig();
      if (!cfg.enabled) return "꺼 둠 (설정 > 조건식 자동)";
      if (cfg.mode === "fixed") return `이 회차에서는 건너뜀 — ${String(cfg.hour).padStart(2, "0")}:${String(cfg.minute).padStart(2, "0")} 에 따로 돕니다`;
      const f = await loadStockMarks();
      const r = await runAutoPresets(client, f?.day ?? "");
      const parts = [`${r.ran}식 돌림`];
      const fresh = r.newHits.filter((h) => h.added.length > 0);
      if (fresh.length > 0) parts.push(`새로 ${fresh.map((h) => `${h.preset} ${h.added.length}`).join(" · ")}`);
      /*
       * **사유를 같이 적는다** (2026-09-18 전수검증 #10). 개수만 적으니 「마크가 오늘 것이 아니라 안 돌림」
       * (조건식 자동이 통째로 죽은 것)과 「식에 신호등 기준이 있어 손으로 돌려야 함」(정상)이 같은 글자로 보였다.
       */
      if (r.skipped.length > 0) parts.push(`건너뜀 ${r.skipped.length} (${r.skipped[0]}${r.skipped.length > 1 ? " 외" : ""})`);
      return parts.join(" · ");
    });

  /*
   * ⑧ **수출입 동향** — 관세청 발표를 받아 둔다.
   *
   * ⚠️ 여태 **자동으로 안 받았다** (2026-09-01 발견). `getTradeStats` 를 부르는
   * 곳이 화면 라우트뿐이라, 「수출 동향」 화면을 열어야만 갱신됐다. 발표가 나도
   * 아무도 안 알려 준다 — 벤티지: "오늘 수출입동향 발표 나오는 날인데 내 로직은
   * 안 읽어온 건지 읽어오고도 나한테 알림을 안 준 건지 모르겠네."
   *
   * 안 읽어온 쪽이었다. `tradeHistory.json` 이 8/31 에 멈춰 있었다.
   *
   * 발표는 매월 1일과 15일 언저리다 — 매일 불러도 값이 그대로면 캐시가 받고,
   * 새 값이 있으면 그날 알림에 실린다.
   */
  if (want("trade"))
    await step("trade", "수출입 동향", async () => {
      const r = await getTradeStats(true);
      const n = r.items?.length ?? 0;
      /* 한 품목도 못 받았으면 실패다 — 문자열로 돌려주면 ✅ 로 남아 재시도가 안 걸린다 (위 ④ 주석) */
      if (n === 0) throw new Error(r.error || "관세청에서 받은 것이 없다");
      return `${n}품목${r.error ? ` · ${r.error}` : ""}`;
    });

  /*
   * ⑧-2 **실적 캐시** (2026-09-02) — 표본의 실적 칸(연간 YoY·분기 셋)을 채울 재료.
   *
   * 종목당 한투 1콜 + DART 1콜. 분기 실적은 분기에 한 번 바뀌므로 **7일 지난 것만**
   * 다시 받는다 — 평소엔 몇 초, 첫 회차와 분기마다 15~20분. 25분 예산을 넘기면 멈추고
   * 다음 날 이어서 받는다. 한투가 없으면 연간(DART)만이라도.
   */
  if (want("finance"))
    await step("finance", "실적 캐시 (주 1회)", async () => {
      const codes = (await readdir(DAILY_DIR).catch(() => [] as string[]))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5));
      const p = await ensureFinance(codes, { maxAgeDays: 7, budgetMs: 25 * 60_000 });
      return (
        `${p.fetched}/${p.total} 받음` +
        (p.failed ? ` · 실패 ${p.failed}` : "") +
        (p.noQuarter ? ` · 한투 없음 ${p.noQuarter}` : "") +
        ` · ${Math.round(p.ms / 1000)}초`
      );
    });

  /*
   * ⑨ **검증 표본 — 원장으로 다시 만든다** (2026-09-01).
   *
   * ⚠️ 여태 이 자리는 「얼마나 낡았나」만 적었다. 재수집이 종목당 여러 콜에
   * 40~60분이라 두 시간짜리 파이프라인 뒤에 붙일 수가 없었기 때문이다. 그래서
   * 표본은 **손으로 눌러야만** 갱신됐고, 실제로 며칠씩 낡은 채로 있었다.
   *
   * 이제 ①일봉과 ②원장이 방금 채워졌다. 그 둘이면 표본을 만들 수 있다 —
   * **키움을 한 번도 안 부르고** 몇 분이면 끝난다. 조회가 0이니 파이프라인에
   * 붙지 않을 이유가 없다.
   *
   * 그래서 표본이 **매일 하루씩 자란다.** 어제 문턱을 정하며 본 성적이 오늘도
   * 같은 표본에서 나온다.
   */
  if (want("samples"))
    await step("samples", "검증 표본 (원장으로)", async () => {
      const p = await buildSamplesFromLedger(client);
      /* 실패는 던진다 — 문자열로 돌려주면 ✅ 로 남는다 (위 ④ 주석) */
      if (p.error) throw new Error(p.error);
      const note = `${p.obs.toLocaleString()}관측 · ${(p.total - p.skipped).toLocaleString()}종목`;
      /* ①②가 깨졌으면 표본도 그만큼 낡은 것으로 만들어진 것이다 */
      return bars.ok ? note : `${note} · ⚠️ 일봉이 실패해 어제까지로 만들어짐`;
    }, () => {
      const p = ledgerSamplesProgress();
      return p.total > 0 && p.done < p.total ? { done: p.done, total: p.total, note: `${p.obs.toLocaleString()}관측` } : null;
    });

  /*
   * ⑨-2 **항해일지 꾸러미 — 나란히 재기** (2026-11-17).
   *
   * 바로 위 ⑨ 가 표본을 만들면서 **오늘치 재료**(`signalSamplesLive.json`)도 같은 손으로
   * 남겼다. 그걸로 새 꾸러미가 오늘 고를 다섯을 적고, 쌓인 줄의 성적을 일봉으로 채운다.
   *
   * **사지는 않는다** — 벤티지가 "먼저 나란히 재 본다"를 골랐다. 실측은 분명했지만
   * (꾸러미 +3.2/61% vs 신호등 +0.6/53%) 표본이 전부 약세장이라 한 계절에 맞춰진 것일 수
   * 있고, 그건 앞으로 쌓아야만 갈린다.
   *
   * 조회 0회(파일만). 실패해도 파이프라인을 안 세운다 — 이건 관찰이지 오늘 장사가 아니다.
   */
  if (want("shadow"))
    await step("shadow", "항해일지 꾸러미 (나란히)", async () => {
      const picked = await runShadowPick();
      const filled = await fillShadowOutcomes();
      return `${picked.date || "—"} ${picked.picked}개 · ${picked.note} · 성적 채움 ${filled.filled} (대기 ${filled.pending})`;
    });

  /*
   * ⑨-2 **옛 신호등(세대 6) vs J 신호등 — 같은 날짜로 나란히** (2026-12-21 — 벤티지: 「뒤에서 계속 돌려 나란히」).
   * 위 ⑨ 의 오늘치 재료로 세대 6 초록을, J레이더 장부로 A·B 를 적는다. 조회 0회 · 실패해도 안 세운다.
   */
  if (want("duel"))
    await step("duel", "옛 신호등 vs J (나란히)", async () => {
      const { runDuelPick } = await import("./signalDuel.js");
      return runDuelPick(client);
    });

  /*
   * ⑩ **시나리오 레이스** (2026-10-27 — 벤티지: "완전 자동화로 가자. 내가 안 고를게").
   *
   * 바로 위 ⑨ 가 표본을 하루치 늘렸다 — 그 표본으로 계좌마다 시나리오 몇 개를 나란히 돌리고,
   * 세 겹(앞뒤 둘 다 홀드 위 · 거래 25건 · 3%p 차이)을 넘은 줄이 있으면 **파는 법만** 갈아끼운다.
   * 얼마를 걸지(비중·종목 수)와 무엇을 사는지(문턱)는 안 건드린다 — `ADOPTABLE_KEYS` 참고.
   *
   * 조회 0회다(표본 + 일봉 파일만 읽는다). 실패해도 파이프라인을 안 세운다 — 레이스는
   * 고려 재료이지 오늘 장사의 전제가 아니다. 안 돌면 어제 채택이 그대로 살아 있다.
   */
  if (want("race"))
    await step("race", "시나리오 레이스", async () => {
      const st = await runAllRaces();
      const ran = Object.values(st.races).filter((r) => r && r.rows.length > 0).length;
      const picks = Object.entries(st.adopted);
      return picks.length === 0
        ? `${ran}계좌 · 갈아탈 줄 없음 (지금 설정 유지)`
        : `${ran}계좌 · 채택 ${picks.map(([k, v]) => `${k}←${v!.label}`).join(" · ")}`;
    });

  /*
   * ⑪ **마무리 회차** (2026-09-16) — 20:10 에만. 애프터까지 끝난 뒤의 **그날 최종값**이다.
   * 판정(신호등·마크)은 이미 15:40 에 정규장 기준으로 냈다 — 여기서 다시 세지 않는다.
   */
  if (want("barsFinal"))
    await step(
      "barsFinal",
      "일봉 마무리 (애프터 포함)",
      async () => {
        /* force — 15:55 회차가 오늘 것을 박아 둔 뒤라 안 주면 전 종목을 건너뛰고 즉시 끝난다 */
        const s2 = await buildCloses(client, { force: true });
        return `${Object.keys(s2.bars ?? {}).length}종목 · 종가는 정규장 값으로 지킴`;
      },
      () => {
        const p = closesProgress();
        return p.running ? { done: p.done, total: p.total, note: "종목" } : null;
      },
    );

  if (want("ledgerFinal"))
    await step(
      "ledgerFinal",
      "공매도·대차·수급 확정값",
      async () => {
        if (collectProgress().running) throw new Error("다른 곳에서 이미 수집 중이라 건너뜀 — 재시도에 맡긴다");
        /*
         * **수급(flow)도 다시 받는다** (2026-12-17 — 벤티지: SK하이닉스 외국인 당일이 시세분석 표 +465억,
         * 상세 「투자자 수급」 탭 +1,966억). 9/16 에 「수급은 정규장 뒤 안 바뀐다」로 15:55 한 번만 받게 했는데,
         * 그 실측(`flowAfterProbe`)은 **KRX 단독 코드**로 잰 것이었다. 12/06 에 원장을 통합(_AL)으로 옮긴 뒤로는
         * 오늘 줄에 **NXT 애프터(~20:00) 체결이 계속 쌓인다** — 15:55 에 담은 값은 하루의 앞부분이다.
         * 그래서 20:10 에 한 번 더 받아 덮는다(`alreadyGotToday` 가 「애프터 뒤 한 번 더」를 허용, `mergeRows` 가 덮어씀).
         * 15:55 판정(신호등·종배)은 그때 값으로 이미 나갔으니 흔들리지 않는다.
         */
        const p = await startCollectDaily(client, ["short", "loan", "flow"]);
        /*
         * **시장 전체 합계를 여기서 센다** (2026-11-27). 원장이 막 확정값으로 채워진 자리다 —
         * 2,659개를 훑는 일이라(1.5초) 화면이 요청할 때마다 할 수는 없다. 단계를 새로 만들지 않고
         * 여기 붙인 것은 `WRAP_KEYS`·`wrapDone` 도장 조건을 안 건드리려는 것이다. 실패해도
         * 수집 자체는 끝난 것이라 단계를 깨뜨리지 않고 꼬리말로만 적는다.
         */
        const agg = await rebuildShortLoanMarket(client).catch((err: Error) => {
          console.warn("[afterClose] 공매도·대차 합계 실패 —", err.message);
          return null;
        });
        const tail = agg ? ` · 합계 ${agg.days.length}일` : " · 합계 실패";
        return `${p.done}/${p.total} · 실패 ${p.fails}${tail}`;
      },
      () => {
        const p = collectProgress();
        return p.running ? { done: p.done, total: p.total, note: p.fails ? `실패 ${p.fails}` : "종목" } : null;
      },
    );

  /*
   * ⑬-2 **애프터 반응 기록** (2026-09-16) — 마무리 회차 끝. 오늘 편입된 초록이 애프터에서 어떻게 갔나를
   * `c`(정규장 종가) 와 `ca`(애프터 종가)로 한 줄씩. 조회 0회. 12월 검증 재료다.
   */
  if (want("afterReaction"))
    await step("afterReaction", "애프터 반응 기록", async () => {
      const r = await recordAfterReaction();
      return r.rows === 0 ? "오늘 편입 없음" : `${r.rows}종목 · 애프터 값 ${r.withAfter}${r.avgAfterPct !== null ? ` · 평균 ${r.avgAfterPct > 0 ? "+" : ""}${r.avgAfterPct}%` : ""}`;
    });

  /*
   * ⑮ **네이버 대조** (2026-09-24) — 마무리 회차 맨 끝. 오늘 일봉(애프터 종가·고저·거래량)·어제 정규장 종가·오늘 수급을
   * 네이버 일별표와 맞댄다. 조회 0회. 우리 값이 맞는지를 **우리가 매일 재는** 자리 — 밖에서는 문단속 뒤라 못 잰다.
   */
  if (want("naverAudit"))
    await step("naverAudit", "네이버 대조", async () => auditNote(await runNaverAudit(day)));

  run.running = false;
  run.finishedAt = new Date().toISOString();
  run.at = undefined;
  run.atKey = undefined;
  await saveHistory().catch(() => undefined);
  /* (2026-09-10 전수 점검 F) 끝난 시각과 실패 단계를 파일에 — 재시작 뒤 이것만 다시 돈다 */
  {
    const failedNow = run.steps.filter((s) => !s.ok).map((s) => s.key);
    /* 부분 회차(only)면 안 돌린 단계의 옛 실패는 그대로 남긴다 */
    const carried = (state?.day === day ? state.failedSteps : []).filter((k) => !want(k));
    await saveState({
      day,
      startedAt: partial && state?.day === day ? state.startedAt : run.startedAt,
      /* 부분 회차(마무리·재시도·손으로 고른 것)가 끝나도 「끝난 시각」은 정규 회차 것 (2026-09-21 회귀 점검 🔴) */
      finishedAt: partial && state?.day === day ? (state.finishedAt ?? null) : run.finishedAt,
      failedSteps: [...new Set([...carried, ...failedNow])],
      retryTried: state?.day === day ? state.retryTried : 0,
    }).catch((e) => console.error("[afterClose] 상태 파일 못 씀 —", e instanceof Error ? e.message : e));
  }

  /*
   * ## **끝나면 알린다** — 텔레그램과 알림 센터 둘 다 (2026-09-01). 시작 알림은 위에.
   *
   * 벤티지: "데일리 리포트도 만들어졌으면 알람 줘야 하고, 시스템적으로 돌아가는
   * 배치들은 다 되면 나한테 알람 주는 구조로 만들어줘. 알람 메뉴 만들었잖아."
   *
   * 맞다. 여태 이 배치들은 **조용히 돌고 조용히 실패했다** — 오늘 하루에만
   * 일봉이 자동으로 안 돌던 것, 교차 신호가 화면을 열어야만 돌던 것, 수출입을
   * 아예 안 받던 것이 나왔는데 셋 다 **아무도 모르고 있었다.**
   *
   * 텔레그램은 자리를 비운 사이에 오고, 알림 센터는 화면에 남는다 — 둘은 서로를
   * 대신하지 못한다. 텔레그램을 놓치면 영영 못 보고, 알림 센터만 있으면 화면을
   * 안 열면 모른다.
   */
  const bad = run.steps.filter((s) => !s.ok);
  const total = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  await sendTelegram(
    [
      bad.length === 0
        ? `🌙 <b>마감 뒤 정리 완료</b> (${dur(total)})`
        : `🌙 <b>마감 뒤 정리 — ${bad.length}단계 실패</b> (${dur(total)})`,
      ``,
      ...run.steps.map(
        (s) =>
          `${s.ok ? "✅" : "⚠️"} ${s.label} · ${dur(s.ms)}${s.note ? ` — ${s.note}` : ""}${
            s.error ? ` — ${s.error}` : ""
          }`,
      ),
    ].join("\n"),
    "log",
  ).catch(() => undefined);

  /*
   * 알림 센터에도 남긴다. **실패가 있으면 warn** 이라 화면에서 색이 다르다 —
   * 「돌긴 돌았다」와 「돌았는데 세 개가 깨졌다」는 다른 소식이다.
   */
  await pushNotice({
      source: "afterClose",
    kind: "system",
    level: bad.length > 0 ? "warn" : "info",
    title:
      bad.length === 0
        ? `마감 뒤 정리 완료 (${dur(total)})`
        : `마감 뒤 정리 — ${bad.length}단계 실패`,
    body: run.steps
      .map((s) => `${s.ok ? "✅" : "⚠️"} ${s.label}${s.note ? ` — ${s.note}` : ""}${s.error ? ` — ${s.error}` : ""}`)
      .join("\n"),
    link: "#/settings",
    /* 하루 한 번이면 충분하다 — 손으로 다시 돌리면 그때는 새 줄이 된다 */
    dedupeKey: `afterClose:${run.day}:${bad.length}`,
    dedupeHours: 12,
  }).catch(() => undefined);

  return run;
}

/**
 * ## **실패한 단계는 다시 돌린다** (2026-09-02)
 *
 * 벤티지: "수집이 오류나서 끊기면 하루는 놓치는 거잖니."
 *
 * 맞았다. 파이프라인은 하루 한 번만 돌고(`alreadyDone`), 어느 단계가 실패해도
 * **그대로 끝났다.** 실패는 요약 알림에 적히지만 그건 「알려 준다」이지
 * 「고친다」가 아니다 — 그 알림을 놓치면 그날 원장은 영영 빈다. 그리고
 * **편입 원장은 소급이 안 된다.**
 *
 * 실패의 대부분은 **일시적인 것**이다. 키움이 잠깐 막히거나, 초당 제한에
 * 걸리거나, 네트워크가 끊긴다. 그런 건 30분 뒤에 다시 하면 대개 된다.
 *
 * ## 규칙
 *
 *   · 실패한 단계**만** 다시 돈다 (성공한 것을 또 돌리면 조회만 낭비다)
 *   · 30분 간격, **두 번까지**. 그래도 안 되면 사람이 볼 문제다
 *   · 마지막 시도까지 실패하면 **따로 알린다** — 요약에 묻히지 않게
 */
const RETRY_GAP_MS = 30 * 60_000;
const RETRY_MAX = 2;
let retry: { day: string; tried: number; at: number } | null = null;
/** 마무리 회차 시도 — 하루 세 번, 30분 간격 (재시작하면 이력 파일이 「이미 끝났나」를 말해 준다) */
let wrapTry: { day: string; n: number; at: number } = { day: "", n: 0, at: 0 };

export function startAfterCloseScheduler(client: KiwoomClient): void {
  if (timer) return;
  const tick = async () => {
    if (!shouldStart()) return;
    if (run?.running) return;

    const day = dayKey();

    /*
     * ⓪ **마무리 회차** (2026-09-16) — 20:10. 정규 회차(15:55)가 판정을 냈고, 여기서는 **그날
     * 최종값**만 받는다(일봉 애프터 포함 · 공매도·대차 공표값).
     *
     * 재시도보다 **앞에** 둔다 — 정규 회차에 실패한 단계가 남아 있어도 최종값 받는 일은 따로다.
     * 하루 한 번인지는 **이력 파일**로 본다(메모리 변수로 두면 재시작할 때마다 또 돈다).
     */
    if (shouldWrap()) {
      /*
       * (2026-09-18 전수검증 A1) 예전엔 이 블록의 모든 갈래가 `return` 이라 **20:10 을 넘기면 그날 정규 회차·실패
       * 재시도가 영영 안 돌았다** — 20:30 에 켠 미니PC, 재시도 시계가 20:10 을 넘긴 날. 이제 마무리는 「이번 틱에
       * 실제로 돌았을 때만」 return 하고, 나머지는 아래로 내려가 정규 회차·재시도가 **제 도장(상태 파일)** 으로 판단한다.
       * 정규 회차가 오늘 아직 안 돌았으면 그것부터(마무리는 ②원장을 전제로 한다) — 마무리는 다음 틱에.
       */
      const st0 = await loadState().catch(() => null);
      /* 정규 회차가 오늘 아직 안 끝났나 — 위와 같은 이유로 수집 이력(alreadyDone)은 안 본다 (2026-09-21) */
      const regularPending = !(st0?.day === day && st0.finishedAt);
      /*
       * 「오늘 마무리가 끝났나」는 **파일 도장**으로 본다 (2026-09-16 밤). 이력 파일로 보다가 그 파일이 깨진 로컬에서
       * 다 성공한 뒤에도 30분마다 또 돌았다(시작 텔레그램이 세 번). 도장은 세 단계가 다 ✅ 일 때만 찍는다.
       */
      if (!regularPending && !(await doneToday("wrapDone"))) {
        const last = await afterCloseLastByStep().catch(() => ({}) as Record<string, StepResult & { day: string }>);
        /* 네이버 대조는 도장 조건에 안 넣는다 — 네이버가 막혀도 마무리는 끝난 것이다 */
        const done = ["barsFinal", "ledgerFinal", "afterReaction"].every((k) => last[k]?.day === day && last[k]?.ok);
        if (done) {
          await markToday("wrapDone");
        } else if (wrapTry.day !== day || (wrapTry.n < 3 && Date.now() - wrapTry.at >= RETRY_GAP_MS)) {
          /*
           * 실패했으면 **30분 뒤에 한 번 더, 두 번까지** (2026-09-16 점검). 그냥 두면 5분 틱마다 다시 들어와
           * 시작 텔레그램이 자정까지 열두 번 간다 — 예컨대 ②원장이 아직 도는 중이라 ledgerFinal 이 던지는 날.
           */
          wrapTry = { day, n: wrapTry.day === day ? wrapTry.n + 1 : 1, at: Date.now() };
          const r = await runAfterClose(client, true, ["barsFinal", "ledgerFinal", "afterReaction", "naverAudit"], "마무리 회차 (일봉·공매도·대차 확정값)").catch(
            (e) => {
              console.error("[afterClose] 마무리 회차 실패 —", e instanceof Error ? e.message : e);
              return null;
            },
          );
          if (r && !r.running && r.steps.length > 0 && r.steps.every((s) => s.ok)) await markToday("wrapDone");
          return;
        }
        /* 시도 횟수를 다 썼거나 30분을 기다리는 중 — 실패는 요약 알림에 이미 적혔다. 아래 재시도는 따로 본다 */
      }
    }

    /*
     * (2026-09-10 전수 점검 F) **재시작 뒤** — 메모리(run·retry)가 비어 있으면 상태 파일에서 되살린다.
     * 오늘 끝났고 실패 없음 → 아무것도 안 한다. 실패 단계 있음 → 아래 ①이 그것만 다시 돌린다.
     */
    /*
     * ⚠️ `!run && !retry` 였다 (2026-09-21 회귀 점검 🟠). A1 이 마무리 블록의 `return` 을 걷어낸 뒤로는,
     * 20:10 마무리가 돈 날 `run` 에 **마무리 회차 결과**가 들어 있어 이 복구가 건너뛰어졌다. 그러면 아래 ①도
     * `retry` 가 없어 건너뛰고 ②가 **두 시간짜리 정규 회차를 통째로 다시** 돌렸다(성공한 단계까지, 시작 알림도 다시).
     * `retry` 만 보면 마무리 뒤에도 상태 파일에서 재시도 시계를 되살려 ①이 **실패한 단계만** 돌린다.
     */
    if (!retry) {
      const st = await loadState().catch(() => null);
      if (st?.day === day && st.finishedAt) {
        if (st.failedSteps.length === 0) return;
        retry = { day, tried: st.retryTried, at: new Date(st.finishedAt).getTime() };
        run = {
          day,
          startedAt: st.startedAt,
          finishedAt: st.finishedAt,
          running: false,
          steps: st.failedSteps.map((k) => ({ key: k, label: STEPS.find((s) => s.key === k)?.label ?? k, ok: false, ms: 0 })),
          reason: "재시작 뒤 되살림",
        };
      }
    }

    /* ① 실패한 단계가 있으면 그것만 다시 — 성공한 것은 안 건드린다 */
    if (run?.day === day && !run.running && retry?.day === day) {
      /*
       * (2026-09-18 전수검증 A1) 20:10 마무리가 돌면 메모리 `run` 은 마무리 회차라 정규 회차의 실패가 안 보인다 —
       * 상태 파일의 실패 목록을 합친다. 마무리 단계는 제 재시도(wrapTry)가 있으니 여기서 뺀다.
       */
      const failed = [...new Set([...run.steps.filter((s) => !s.ok).map((s) => s.key), ...(state?.day === day ? state.failedSteps : [])])].filter(
        (k) => !WRAP_KEYS.has(k),
      );
      if (failed.length > 0 && retry.tried < RETRY_MAX && Date.now() - retry.at >= RETRY_GAP_MS) {
        retry = { day, tried: retry.tried + 1, at: Date.now() };
        /* (2026-09-10 전수 점검 F) 횟수를 파일에도 — 재시작해도 두 번 넘게 안 돈다 */
        if (state?.day === day) await saveState({ ...state, retryTried: retry.tried }).catch(() => undefined);
        console.log(`[afterClose] 실패 단계 재시도 ${retry.tried}/${RETRY_MAX} — ${failed.join(", ")}`);
        const r = await runAfterClose(client, true, failed, `재시도 ${retry.tried}/${RETRY_MAX}`).catch(
          () => null,
        );
        const still = r?.steps.filter((s) => !s.ok).map((s) => s.label) ?? [];
        if (still.length > 0 && retry.tried >= RETRY_MAX) {
          await pushNotice({
      source: "afterClose",
            kind: "system",
            level: "warn",
            title: `마감 뒤 정리 — ${still.length}단계가 끝내 실패했습니다`,
            body:
              `${still.join(" · ")}\n\n` +
              `30분 간격으로 ${RETRY_MAX}번 다시 시도했지만 안 됐습니다. ` +
              `편입 원장은 소급이 안 되므로 **오늘 몫은 손으로 돌려야** 합니다 — ` +
              `설정 > 마감 뒤 정리에서 그 단계만 누르면 됩니다.`,
            link: "#/settings",
            dedupeKey: `afterClose:retryFail:${day}`,
            dedupeHours: 12,
          }).catch(() => undefined);
        }
        return;
      }
      return;
    }

    /* ② 오늘 첫 실행 — `runAfterClose` 안에서 이력을 보고 판단한다 */
    const r = await runAfterClose(client).catch((e) => {
      console.error("[afterClose] 정규 회차 실패 —", e instanceof Error ? e.message : e);
      return null;
    });
    /* 실패가 있으면 재시도 시계를 건다. 다 됐으면 걸 필요가 없다 */
    if (r && !r.running && r.steps.some((s) => !s.ok)) {
      retry = { day, tried: 0, at: Date.now() };
    }
  };
  timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  /* 켜자마자 한 번 — 저녁에 미니PC 를 켰으면 그날 몫이 돈다 */
  void tick();
}
