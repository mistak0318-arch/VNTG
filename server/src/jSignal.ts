import type { KiwoomClient } from "./kiwoomClient.js";
import type { AxisResult, CheckResult, Level, SignalResult } from "./signalLight.js";
import { jVerdictBook, type JVerdict } from "./jRadar.js";
import type { CondResult } from "./jRadarEngine.js";
import { shouldRun } from "./realtimeHub.js";

/**
 * **신호등 세대 7 = J레이더** (2026-12-21).
 *
 * 벤티지: "신호등 체계도 J 레이더에 맞춰서 해줄 수 있어?" → "B안으로 하고 모든걸 그 기준으로 …
 * 백업해둘래? 나중에 비교해서 쓸 수 있게?" → 「뒤에서 계속 돌려 나란히」.
 *
 * 신호등을 쓰는 곳(종목 상세·목록·슈퍼신호등·추적기·항해일지·종가배팅)은 전부 `evaluateSignal`
 * 하나를 거친다. 엔진이 `jradar` 면 거기서 이 함수로 갈라져, **J레이더가 그 종목에 내린 판정**을
 * 신호등 모양(`SignalResult`)으로 옮겨 돌려준다. 판정 규칙은 `jRadarEngine` 하나뿐이다 — 여기서
 * 새 규칙을 만들지 않는다.
 *
 * ## 색과 점수
 *
 *   A 진입 → 초록 70~100  (외국인 강도가 셀수록 위: 70 + 외국인 bp/10, 최대 100)
 *   B 대기 → 노랑 60~69   (하나 모자람)
 *   C 관찰 → 노랑 50~59   (둘 이상 모자라지만 외국인·주포가 5일째 들어옴)
 *   나머지 → 빨강 0~49    (조건 통과 비율만큼) · 대세 테마 밖 20 · 체 미달 10
 *
 * C 를 빨강으로 두면 항해일지가 「빨강은 안 산다」에 걸려 후보가 하루 몇 개로 말라붙는다.
 * 레이더 화면의 「관찰」과 같은 뜻으로 노랑 아래쪽에 둔다.
 *
 * ## 조회 0회
 *
 * 레이더 스캔이 이미 들고 있는 재료(일봉 캐시·수급 원장 파일·테마 파일·스냅샷·실시간 0B)만 쓴다.
 * 옛 엔진(세대 6)은 종목마다 DART·키움을 불렀다 — 이쪽이 더 싸다.
 */

const AXIS_OF: Record<CondResult["group"], CheckResult["axis"]> = { 수급: "flow", 차트: "trend", 장중: "trend" };

function levelOf(score: number | null): Level {
  if (score === null) return "unknown";
  return score >= 70 ? "green" : score >= 50 ? "yellow" : "red";
}

function axisScore(checks: CheckResult[], axis: CheckResult["axis"]): number | null {
  const xs = checks.filter((c) => c.axis === axis && c.grade !== null);
  if (xs.length === 0) return null;
  return Math.round(xs.reduce((a, c) => a + (c.grade ?? 0), 0) / xs.length);
}

function fmtCap(eok: number): string {
  return eok >= 10000 ? `${(eok / 10000).toFixed(1)}조` : `${Math.round(eok).toLocaleString("ko-KR")}억`;
}

export function signalFromVerdict(code: string, v: JVerdict | undefined, capMin: number, tvMin: number): SignalResult {
  const now = new Date().toISOString();
  if (!v) {
    return {
      code,
      level: "unknown",
      score: 0,
      checks: [],
      axes: [],
      riskCapped: false,
      missing: ["J레이더 재료(일봉 62일·주식수)가 없는 종목"],
      coverage: 0,
      evaluatedAt: now,
    };
  }
  const m = v.metrics;
  const base: CheckResult[] = [
    {
      key: "j:cap",
      label: `시총 ${fmtCap(capMin)} 이상`,
      axis: "value",
      grade: m.cap >= capMin ? 100 : 0,
      pass: m.cap >= capMin,
      value: fmtCap(m.cap),
      weight: 1,
    },
    {
      key: "j:tv",
      label: `20일 평균 거래대금 ${tvMin}억 이상`,
      axis: "value",
      grade: m.tv20 === null ? null : m.tv20 >= tvMin ? 100 : 0,
      pass: m.tv20 === null ? null : m.tv20 >= tvMin,
      value: m.tv20 === null ? "모름" : `${Math.round(m.tv20).toLocaleString("ko-KR")}억`,
      weight: 1,
    },
  ];
  const themeCheck = (pass: boolean, themes: string[]): CheckResult => ({
    key: "j:theme",
    label: "대세 테마",
    axis: "trend",
    grade: pass ? 100 : 0,
    pass,
    value: pass ? themes.join(" · ") || "통과" : "대세 테마 밖",
    weight: 1,
  });

  let checks: CheckResult[];
  let score: number;
  let vetoedBy: string[] | undefined;
  if (v.stage === "universe") {
    checks = base;
    score = 10;
    vetoedBy = ["J 체(시총·거래대금)"];
  } else if (v.stage === "theme") {
    checks = [...base, themeCheck(false, [])];
    score = 20;
    vetoedBy = ["대세 테마 밖"];
  } else {
    const conds: CheckResult[] = v.conds.map((c) => ({
      key: `j:${c.key}`,
      label: c.label,
      axis: AXIS_OF[c.group],
      grade: c.pass === null ? null : c.pass ? 100 : 0,
      pass: c.pass,
      value: c.value,
      weight: 1,
    }));
    checks = [...base, themeCheck(true, v.themes), ...conds];
    const judged = v.conds.filter((c) => c.pass !== null);
    const ratio = judged.length > 0 ? judged.filter((c) => c.pass).length / judged.length : 0;
    if (v.tier === "A") score = Math.min(100, 70 + Math.max(0, Math.round((m.fgnBp ?? 0) / 10)));
    else if (v.tier === "B") score = 60 + Math.min(9, Math.round(ratio * 9));
    else if (v.tier === "C") score = 50 + Math.min(9, Math.round(ratio * 9));
    else score = Math.min(49, 25 + Math.round(ratio * 24));
  }
  const axes: AxisResult[] = (["trend", "flow", "value"] as const).map((k) => {
    const sc = axisScore(checks, k);
    return { key: k, label: k === "trend" ? "차트·테마" : k === "flow" ? "수급" : "체(시총·대금)", score: sc, level: levelOf(sc) };
  });
  const missing = checks.filter((c) => c.pass === null).map((c) => c.label);
  const judged = checks.length;
  return {
    code,
    level: levelOf(score),
    score,
    checks,
    axes,
    riskCapped: false,
    vetoedBy,
    coverage: judged > 0 ? (judged - missing.length) / judged : 0,
    missing: missing.length > 0 ? missing : undefined,
    tradeEok20: m.tv20,
    capEok: Math.round(m.cap),
    tooSmall: m.cap < capMin,
    tooThin: m.tv20 !== null && m.tv20 < tvMin,
    evaluatedAt: now,
  };
}

/**
 * 장부 나이 — 장중 2분, 장 밖 10분. 신호등은 종목마다 불리므로 스캔을 종목마다 돌리면 안 된다.
 * (레이더 화면은 자기 주기 20초로 따로 스캔하고, 그 결과가 같은 장부를 갱신한다)
 */
export async function evaluateJSignal(client: KiwoomClient, code: string): Promise<SignalResult> {
  const book = await jVerdictBook(client, shouldRun() ? 2 * 60_000 : 10 * 60_000);
  if (!book) return signalFromVerdict(code, undefined, 0, 0);
  return signalFromVerdict(code, book.map.get(code), book.cfg.capMin, book.cfg.tvMin);
}

/**
 * **한 번만 갈아 끼운다** (2026-12-21) — 벤티지가 고른 길: 「이탈도 모두 제거하고 다시 시작 … 백업해둘래?
 * 나중에 비교해서 쓸 수 있게」 → 「뒤에서 계속 돌려 나란히」.
 *
 *  ① 옛 원장 셋(슈퍼신호등·추적기·신호등 분석)과 자동 그룹을 **보관하고 비운다** — `resetSignalLedgers`.
 *     지우지 않고 `*.archive-<날짜시각>.json` 으로 옮기므로 설정 > 보관함이 옛 편입을 계속 쫓아간다.
 *     그때의 신호등 설정(세대 6)도 같이 보관된다.
 *  ② 신호등 엔진을 세대 7(jradar)로 바꾼다.
 *  ③ 표식 파일을 남긴다 — 다음 기동부터는 아무것도 안 한다. 벤티지가 설정에서 세대 6 으로 되돌려도
 *     다시 덮어쓰지 않는다(고른 것을 존중한다).
 */
export async function ensureJSignalSwitch(): Promise<void> {
  const { readFile, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const mark = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "jSignalSwitch.json");
  try {
    await readFile(mark, "utf-8");
    return;
  } catch {
    /* 없으면 처음이다 */
  }
  const { getConfig, saveConfig } = await import("./signalLight.js");
  const { engineOf } = await import("./signalEngines.js");
  const { resetSignalLedgers } = await import("./ledgerReset.js");
  const eng = engineOf("jradar");
  if (!eng) return;
  const before = await getConfig();
  let moved = 0;
  if (before.engine !== "jradar") {
    const rep = await resetSignalLedgers(false);
    moved = rep.totalMoved;
    await saveConfig({ ...eng.config, engine: eng.id });
  }
  await writeFile(
    mark,
    JSON.stringify({ at: new Date().toISOString(), from: before.engine ?? null, archivedEntries: moved }, null, 2),
    "utf-8",
  );
  console.log(`[jSignal] 신호등을 세대 7(J레이더)로 바꿨다 — 옛 엔진 ${before.engine ?? "-"}, 보관한 원장 ${moved}건`);
}
