import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig } from "./signalLight.js";
import { loadSamples, scoreFeat, type Sample } from "./signalSamples.js";
import { regimeMap } from "./signalSimulate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = resolve(__dirname, "..", "data", "basketTrack.json");
/** 표본 파일 — 내용을 읽지 않고 **바뀌었는지만** 보려고 경로를 갖고 있는다 */
const SAMPLE_FILE = resolve(__dirname, "..", "data", "signalSamples.json");

/**
 * 추적기 — **바구니별 성적을 나란히** (2026-11-30).
 *
 * 벤티지: "쌍끌이 종목, 주포 올+, 외국인 올+, 슈퍼신호등, 신호등 80점 이상 … 각
 * 항목들의 상승률 분석할 수 있는 메뉴 … 과연 어떤 데이터가 검증이 가능한지 보자고"
 *
 * ## 새 원장을 안 만든다
 *
 * 「내일부터 꾸준히 기록」할 장치를 따로 짜려다 말았다. **표본(`signalSamples`)이
 * 이미 그 일을 하고 있다** — 매일 원장에서 다시 만들어지고, 한 줄마다 그날의
 * 수급·일봉값과 **그 뒤 20거래일 성적**(`outcomeOf`)이 들어 있다. 바구니는 그 줄을
 * 어떻게 고르느냐일 뿐이라, 표본 위에 세우면 **소급도 앞으로도 공짜**다.
 *
 * 원장을 또 만들면 두 곳이 서로 어긋나고, 어긋난 날 어느 쪽이 맞는지 아무도 모른다.
 *
 * ## 반드시 **날짜 중립**으로 잰다
 *
 * 절대 상승률로 줄을 세우면 「장이 좋은 날에 많이 걸리는 조건」이 실력으로 둔갑한다.
 * 그래서 모든 수익률에서 **같은 날 전체 평균**을 뺀다. 0 이면 「아무거나 산 것과
 * 같다」는 뜻이고, 그게 이 화면이 답해야 하는 물음이다.
 *
 * ## 대조군이 첫 줄이다
 *
 * 「전체」가 맨 위에 있어야 나머지 숫자가 뜻을 갖는다. 바구니만 늘어놓으면 다 좋아
 * 보인다 — 2026 봄~가을은 대부분의 조건이 플러스가 나오는 구간이었다.
 */

export interface BasketStat {
  key: string;
  label: string;
  icon: string;
  /** 무엇을 거르는 조건인지 한 줄 */
  desc: string;
  /** 묶음 — 화면에서 나눠 그린다 */
  group: "수급" | "신호등" | "교집합" | "기타";
  /** 몇 관측 */
  n: number;
  /** 하루 평균 몇 개 걸렸나 — 성적이 같으면 **후보가 많은 쪽**이 쓸모 있다 */
  perDay: number;
  /** 같은 날 전체 평균을 뺀 초과수익 % */
  e1: number | null;
  e5: number | null;
  e10: number | null;
  e20: number | null;
  /** 20일 뒤 종가가 플러스인 비율 % (절대값이다 — 장을 탄다) */
  win20: number | null;
  /** 보유 중 최대 상승·최대 하락 평균 % */
  mfe: number | null;
  mae: number | null;
}

export interface BasketReport {
  builtAt: string;
  /** 표본이 만들어진 시각 (표본 안에 적힌 값) */
  sampleBuiltAt: string;
  /** 표본 **파일**이 마지막으로 바뀐 때 — 다시 잴지는 이걸로 판단한다 (파일을 안 연다) */
  sampleMtime: string;
  n: number;
  codeCount: number;
  from: string;
  to: string;
  days: number;
  baskets: BasketStat[];
}

/* ---------------- 바구니 정의 ---------------- */

const pos = (v: number | null | undefined): boolean => v !== null && v !== undefined && v > 0;

/**
 * 판정에 쓰는 값. `score`·`level` 은 표본에 없어서 **그 자리에서 다시 채점**한
 * 것이다(설정이 바뀌면 점수도 바뀌는 게 맞다 — 표본은 원시값만 들고 있다).
 */
interface Ctx {
  s: Sample;
  score: number;
  level: string;
}

interface BasketDef {
  key: string;
  label: string;
  icon: string;
  desc: string;
  group: BasketStat["group"];
  hit: (c: Ctx) => boolean;
}

/**
 * ⚠️ **주포(`smart`)는 5·20 두 칸뿐이다.** 표본에 `smart10` 이 없다
 * (`fgn` 은 5·10·20·60 네 칸인데 `smart` 는 5·20·60 이다). 그래서 여기 쌍끌이는
 * 「외국인 세 칸 + 주포 두 칸」이고, 시세분석 표의 `twinFromSpans`(여섯 칸)보다
 * 아주 조금 넓다. 같은 이름이라 **화면에 그 차이를 적는다** — 두 화면이 같은
 * 이름으로 다른 것을 세면 그게 가장 고치기 어려운 거짓말이 된다.
 */
const DEFS: BasketDef[] = [
  { key: "all", label: "전체", icon: "⚖️", desc: "모든 관측 — 이게 0 이고 나머지는 이것과의 차이입니다", group: "기타", hit: () => true },

  /* ── 수급 ── */
  { key: "fgn3", label: "외국인 올+", icon: "🌊", desc: "외국인이 5·10·20일 세 칸 전부 순매수", group: "수급", hit: ({ s }) => pos(s.fgn5) && pos(s.fgn10) && pos(s.fgn20) },
  { key: "smart", label: "주포 올+", icon: "🏦", desc: "투신·연기금·사모 합이 5·20일 전부 순매수", group: "수급", hit: ({ s }) => pos(s.smart5) && pos(s.smart20) },
  { key: "inst3", label: "기관 올+", icon: "🏛️", desc: "기관 전체가 5·10·20일 세 칸 전부 순매수", group: "수급", hit: ({ s }) => pos(s.inst5) && pos(s.inst10) && pos(s.inst20) },
  { key: "twin", label: "쌍끌이", icon: "🧲", desc: "외국인 세 칸 + 주포 두 칸 전부 순매수", group: "수급", hit: ({ s }) => pos(s.fgn5) && pos(s.fgn10) && pos(s.fgn20) && pos(s.smart5) && pos(s.smart20) },
  { key: "fgnStreak", label: "외국인 연속매수 5일+", icon: "📶", desc: "외국인이 닷새 넘게 쉬지 않고 사들인 종목", group: "수급", hit: ({ s }) => (s.fgnStreak ?? 0) >= 5 },

  /* ── 신호등 ── */
  { key: "g80", label: "신호등 80점+", icon: "🚦", desc: "오늘 설정으로 다시 채점해 80점 이상", group: "신호등", hit: ({ score }) => score >= 80 },
  { key: "g70", label: "신호등 70점+", icon: "🚥", desc: "70점 이상 — 80점보다 넓은 그물", group: "신호등", hit: ({ score }) => score >= 70 },
  { key: "green", label: "신호등 초록", icon: "🟢", desc: "등급이 초록 (점수컷이 아니라 등급 판정)", group: "신호등", hit: ({ level }) => level === "green" },

  /* ── 교집합 — 이 화면의 진짜 물음이다 ── */
  { key: "g80fgn", label: "80점+ & 외국인 올+", icon: "✨", desc: "신호등이 좋고 외국인도 세 칸 사들인 것", group: "교집합", hit: ({ s, score }) => score >= 80 && pos(s.fgn5) && pos(s.fgn10) && pos(s.fgn20) },
  { key: "g80twin", label: "80점+ & 쌍끌이", icon: "🌟", desc: "가장 좁은 그물 — 신호등 80점에 쌍끌이까지", group: "교집합", hit: ({ s, score }) => score >= 80 && pos(s.fgn5) && pos(s.fgn10) && pos(s.fgn20) && pos(s.smart5) && pos(s.smart20) },
  { key: "greenFgn", label: "초록 & 외국인 올+", icon: "💫", desc: "초록 등급에 외국인 세 칸", group: "교집합", hit: ({ s, level }) => level === "green" && pos(s.fgn5) && pos(s.fgn10) && pos(s.fgn20) },

  /* ── 기타 ── */
  /*
   * `hiPct` 는 **60일 최고 대비 현재가의 비율**이다(100 이면 신고가). 처음에
   * 「고점 대비 −N%」로 읽고 `>= -3` 으로 걸었다가 **전 종목이 걸렸다** — 값이
   * 0~134 라 항상 참이었다. 뜻을 확인하지 않고 부호만 보면 이렇게 된다.
   */
  { key: "hi97", label: "신고가 근접", icon: "🏔️", desc: "60일 최고가의 97% 이상 — 고점 3% 이내", group: "기타", hit: ({ s }) => s.hiPct !== null && s.hiPct >= 97 },
  { key: "vol", label: "거래대금 300억+", icon: "💰", desc: "그날 거래대금이 300억 넘은 종목", group: "기타", hit: ({ s }) => (s.volEok ?? 0) >= 300 },
  { key: "ma", label: "정배열", icon: "📈", desc: "5 > 20 > 60일선이 차례로 선 상태", group: "기타", hit: ({ s }) => { const [m5, , m20, m60] = [s.ma[0], s.ma[1], s.ma[2], s.ma[3]]; return m5 !== null && m20 !== null && m60 !== null && m5 > m20 && m20 > m60; } },
];

/* ---------------- 집계 ---------------- */

const mean = (xs: number[]): number | null => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = (v: number | null): number | null => (v === null ? null : Math.round(v * 100) / 100);

/**
 * 표본을 훑어 바구니별 성적을 낸다.
 *
 * ⚠️ **무겁다** — 표본 파일이 50MB 를 넘는다. 화면이 부를 때마다 돌리면 서버가
 * 죽는다(이 서버는 큰 JSON 을 통째로 들다 OOM 으로 여러 번 내려갔다). 그래서
 * 결과만 작은 파일로 구워 두고, 화면은 그 파일을 읽는다.
 */
export async function buildBasketReport(): Promise<BasketReport | null> {
  const file = await loadSamples();
  if (!file || file.samples.length === 0) return null;
  const S = file.samples;
  const cfg = await getConfig();
  const reg = regimeMap(S, cfg);

  /* 채점은 한 번만 — 바구니마다 다시 매기면 열다섯 배다 */
  const ctx: Ctx[] = S.map((s) => {
    const sc = scoreFeat(s, cfg, reg.get(s.date));
    return { s, score: sc?.score ?? -1, level: sc?.level ?? "" };
  });

  const dates = [...new Set(S.map((s) => s.date))].sort();

  /** 그날 전체 평균 — 날짜 중립의 기준선 */
  const dayMean = new Map<string, Record<"d1" | "d5" | "d10" | "d20", number | null>>();
  {
    const acc = new Map<string, Record<string, { sum: number; n: number }>>();
    for (const s of S) {
      let a = acc.get(s.date);
      if (!a) {
        a = { d1: { sum: 0, n: 0 }, d5: { sum: 0, n: 0 }, d10: { sum: 0, n: 0 }, d20: { sum: 0, n: 0 } };
        acc.set(s.date, a);
      }
      for (const k of ["d1", "d5", "d10", "d20"] as const) {
        const v = s[k];
        if (v !== null) {
          a[k].sum += v;
          a[k].n += 1;
        }
      }
    }
    for (const [d, a] of acc) {
      dayMean.set(d, {
        d1: a.d1.n ? a.d1.sum / a.d1.n : null,
        d5: a.d5.n ? a.d5.sum / a.d5.n : null,
        d10: a.d10.n ? a.d10.sum / a.d10.n : null,
        d20: a.d20.n ? a.d20.sum / a.d20.n : null,
      });
    }
  }

  const baskets: BasketStat[] = DEFS.map((def) => {
    const hits = ctx.filter((c) => def.hit(c));
    const exc = (k: "d1" | "d5" | "d10" | "d20"): number | null =>
      mean(
        hits
          .map((c) => {
            const v = c.s[k];
            const m = dayMean.get(c.s.date)?.[k];
            return v === null || m === null || m === undefined ? null : v - m;
          })
          .filter((v): v is number => v !== null),
      );
    const d20s = hits.map((c) => c.s.d20).filter((v): v is number => v !== null);
    return {
      key: def.key,
      label: def.label,
      icon: def.icon,
      desc: def.desc,
      group: def.group,
      n: hits.length,
      perDay: dates.length > 0 ? Math.round((hits.length / dates.length) * 10) / 10 : 0,
      e1: r2(exc("d1")),
      e5: r2(exc("d5")),
      e10: r2(exc("d10")),
      e20: r2(exc("d20")),
      win20: d20s.length > 0 ? Math.round((d20s.filter((v) => v > 0).length / d20s.length) * 1000) / 10 : null,
      mfe: r2(mean(hits.map((c) => c.s.mfe20).filter((v): v is number => v !== null))),
      mae: r2(mean(hits.map((c) => c.s.mae20).filter((v): v is number => v !== null))),
    };
  });

  const report: BasketReport = {
    builtAt: new Date().toISOString(),
    sampleBuiltAt: file.builtAt,
    sampleMtime: await stat(SAMPLE_FILE).then((st) => st.mtime.toISOString()).catch(() => ""),
    n: S.length,
    codeCount: file.codeCount,
    from: dates[0] ?? "",
    to: dates[dates.length - 1] ?? "",
    days: dates.length,
    baskets,
  };
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(report, null, 2), "utf-8");
  return report;
}

/**
 * **다시 잴 거리가 생겼나** — 표본 파일이 리포트를 구운 뒤에 바뀌었는지만 본다.
 * `stat` 이라 파일을 열지 않는다. 장중에 50MB 를 저절로 읽는 일이 없어야 한다.
 */
export async function basketStale(): Promise<boolean> {
  const cur = await loadBasketReport();
  if (!cur) return true;
  const mt = await stat(SAMPLE_FILE).then((st) => st.mtime.toISOString()).catch(() => "");
  return Boolean(mt) && cur.sampleMtime !== mt;
}

export async function loadBasketReport(): Promise<BasketReport | null> {
  try {
    return JSON.parse(await readFile(FILE, "utf-8")) as BasketReport;
  } catch {
    return null;
  }
}

/* ---------------- 다시 재기 (한 번에 하나만) ---------------- */

let job: { status: "idle" | "running" | "done" | "error"; at: string; msg: string } = {
  status: "idle",
  at: "",
  msg: "",
};

export function basketJob() {
  return job;
}

/**
 * 표본이 그대로면 다시 안 잰다.
 *
 * ⚠️ **파일이 바뀌었는지는 `mtime` 으로 본다.** 처음엔 표본을 읽어 `builtAt` 을
 * 견줬는데, 그러면 **「안 재도 된다」를 알아내려고 50MB 를 읽는다.** 서버가 뜰
 * 때마다 그걸 하면 아낀 것이 없고, 이 서버는 큰 JSON 을 들다 OOM 으로 여러 번
 * 내려갔다. `stat` 은 파일을 안 연다.
 */
export async function refreshBasketReport(force = false): Promise<void> {
  if (job.status === "running") return;
  job = { status: "running", at: new Date().toISOString(), msg: "표본을 읽는 중" };
  try {
    if (!force) {
      const cur = await loadBasketReport();
      const mt = await stat(SAMPLE_FILE)
        .then((s) => s.mtime.toISOString())
        .catch(() => "");
      if (cur && mt && cur.sampleMtime === mt) {
        job = { status: "done", at: new Date().toISOString(), msg: "표본이 그대로라 그냥 둡니다" };
        return;
      }
    }
    const got = await buildBasketReport();
    job = {
      status: got ? "done" : "error",
      at: new Date().toISOString(),
      msg: got ? `${got.n.toLocaleString("ko-KR")}관측 · 바구니 ${got.baskets.length}개` : "표본이 없습니다",
    };
  } catch (e) {
    job = { status: "error", at: new Date().toISOString(), msg: e instanceof Error ? e.message : "실패" };
  }
}
