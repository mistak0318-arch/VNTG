import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_FILE = resolve(__dirname, "..", "data", "journalBoard.json");

/**
 * **시황보드** (2026-12-17 — 벤티지: "매매일지에 시황보드 하나넣자").
 *
 * 그날 시장을 움직인 것들을 **긍정 / 부정** 두 판에 포스트잇으로 붙인다. 매매 기록(복기 노트)이
 * 「내가 무엇을 했나」라면 이건 「시장이 어땠나」다 — 벤티지 2023 양식의 「시장」 칸이 이 자리다.
 *
 * 날짜 하나 = 판 하나. 화면은 그날 판을 **통째로** 보낸다(메모 몇 장뿐이라 쪼갤 까닭이 없다).
 */
export type BoardSide = "pos" | "neg";
export const BOARD_COLORS = ["yellow", "green", "blue", "pink", "purple", "orange"] as const;
export const BOARD_CATS = ["시장지표", "경제이슈", "섹터/테마", "기타"] as const;

export interface BoardNote {
  id: string;
  side: BoardSide;
  text: string;
  color: string;
  category: string;
  /** AI 가 붙인 메모 — 사람이 글을 고치면 false 가 된다. 「AI 다시」는 이것만 갈아 끼운다 */
  ai?: boolean;
}

export interface DayBoard {
  date: string;
  notes: BoardNote[];
  /** 당일 시황 한 줄 요약 */
  summary: string;
  /** 한 줄 요약을 AI 가 썼고 아직 안 고쳤다 */
  summaryAi?: boolean;
  /** AI 초안을 마지막으로 붙인 때 — 자동 초안은 날마다 한 번뿐 */
  aiAt?: string | null;
  updatedAt: string | null;
}

type Store = Record<string, Omit<DayBoard, "date">>;

let mem: Store | null = null;
let writing: Promise<void> = Promise.resolve();

async function load(): Promise<Store> {
  if (mem) return mem;
  try {
    mem = JSON.parse(await readFile(DATA_FILE, "utf-8")) as Store;
  } catch {
    mem = {};
  }
  return mem;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validDate(d: string): boolean {
  return DATE_RE.test(d);
}

export async function boardOf(date: string): Promise<DayBoard> {
  const s = await load();
  const b = s[date];
  return {
    date,
    notes: b?.notes ?? [],
    summary: b?.summary ?? "",
    summaryAi: b?.summaryAi ?? false,
    aiAt: b?.aiAt ?? null,
    updatedAt: b?.updatedAt ?? null,
  };
}

/** 기록이 있는 날짜들 — 달력에 점을 찍을 때 */
export async function boardDates(): Promise<string[]> {
  const s = await load();
  return Object.keys(s)
    .filter((d) => (s[d].notes?.length ?? 0) > 0 || (s[d].summary ?? "").trim() !== "")
    .sort();
}

function clean(raw: unknown): BoardNote[] {
  if (!Array.isArray(raw)) return [];
  const out: BoardNote[] = [];
  for (const r of raw.slice(0, 200)) {
    const o = (r ?? {}) as Record<string, unknown>;
    const id = String(o.id ?? "").slice(0, 40);
    if (!id) continue;
    out.push({
      id,
      side: o.side === "neg" ? "neg" : "pos",
      text: String(o.text ?? "").slice(0, 500),
      color: (BOARD_COLORS as readonly string[]).includes(String(o.color)) ? String(o.color) : "yellow",
      category: (BOARD_CATS as readonly string[]).includes(String(o.category)) ? String(o.category) : "기타",
      ...(o.ai === true ? { ai: true } : {}),
    });
  }
  return out;
}

export async function saveBoard(
  date: string,
  body: { notes?: unknown; summary?: unknown; summaryAi?: unknown },
): Promise<DayBoard> {
  const s = await load();
  const notes = clean(body.notes);
  const summary = String(body.summary ?? "").slice(0, 300);
  const summaryAi = body.summaryAi === true && summary.trim() !== "";
  /* AI 초안 시각은 화면이 안 보낸다 — 있던 걸 지킨다(안 그러면 자동 초안이 또 돈다) */
  const aiAt = s[date]?.aiAt ?? null;
  const updatedAt = new Date().toISOString();
  if (notes.length === 0 && summary.trim() === "" && !aiAt) delete s[date];
  else s[date] = { notes, summary, summaryAi, aiAt, updatedAt };
  await persist(s);
  return { date, notes, summary, summaryAi, aiAt, updatedAt };
}

async function persist(s: Store): Promise<void> {
  /* 쓰기는 줄 세운다 — 둘이 겹치면 반쯤 쓴 파일이 남는다. 임시 파일에 쓰고 바꿔 끼운다 */
  const snapshot = JSON.stringify(s);
  writing = writing.then(async () => {
    await mkdir(dirname(DATA_FILE), { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    await writeFile(tmp, snapshot, "utf-8");
    await rename(tmp, DATA_FILE);
  });
  await writing;
}

/* ------------------------------------------------------------------ */
/* AI 초안 (2026-12-17 — 벤티지: "ai 가 자동으로 1차 붙이고 내가 수정도 할수잇게")       */
/* ------------------------------------------------------------------ */

/**
 * **재료는 그날의 데일리 리포트뿐이다.** AI 가 제 상식으로 시황을 지어내지 않게 한다
 * (회사설명 때와 같은 규칙 — 앱이 모은 것으로만). 석간이 있으면 석간, 없으면 그날 마지막 판.
 * 리포트가 이미 지수·수급·뉴스·웹 리서치를 엮어 놓았으니 여기선 **나누고 줄이기만** 한다 —
 * 입력이 리포트 한 편(수천 토큰)이라 하루 한 번이면 몇십 원이다.
 */
async function reportTextOf(date: string): Promise<{ text: string; label: string } | null> {
  const { listReports, loadReport } = await import("./reportStore.js");
  const closing = await loadReport(date, "closing");
  if (closing?.summary?.text) return { text: closing.summary.text, label: closing.label };
  for (const r of await listReports(60)) {
    if (r.date !== date) continue;
    const rep = await loadReport(r.date, r.edition);
    if (rep?.summary?.text) return { text: rep.summary.text, label: rep.label };
  }
  return null;
}

const COLOR_OF: Record<string, string> = { 시장지표: "yellow", 경제이슈: "blue", "섹터/테마": "green", 기타: "purple" };

function draftPrompt(date: string, label: string, report: string): string {
  return `너는 주식 매매일지의 「시황보드」 초안을 붙이는 조수다. 아래 [리포트]는 ${date} ${label} 데일리 리포트다.
**이 리포트에 적힌 내용만** 써라. 리포트에 없는 사실·숫자·전망을 지어내지 마라.

그날 시장을 움직인 요소를 **긍정(pos)·부정(neg)** 으로 나눠 포스트잇 메모로 만든다.
- 각 쪽 3~5개. 리포트에 근거가 적으면 더 적게(0개도 된다).
- 메모 한 장 = 한 가지. **25자 안팎**, 명사형으로 끝낸다. 리포트의 숫자가 있으면 넣어라(예: "외국인 코스피 3,896억 순매수", "S&P500 +1.2% 강세 마감").
- 금액·지수·등락률은 리포트 표기 그대로 옮겨라. 단위를 바꾸거나 계산하지 마라.
- category 는 넷 중 하나만: "시장지표"(지수·수급·환율·금리 숫자), "경제이슈"(정책·지표 발표·대외 사건), "섹터/테마"(업종·테마·종목군), "기타".
- summary: 그날 시황 한 줄(50자 안팎).

JSON 하나만 답하라. 설명·코드블록 표시 없이:
{"pos":[{"text":"...","category":"..."}],"neg":[{"text":"...","category":"..."}],"summary":"..."}

[리포트]
${report.slice(0, 12000)}`;
}

function parseDraft(raw: string): { pos: { text: string; category: string }[]; neg: { text: string; category: string }[]; summary: string } | null {
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(raw.slice(a, b + 1)) as Record<string, unknown>;
    const list = (v: unknown) =>
      (Array.isArray(v) ? v : [])
        .map((x) => {
          const o = (x ?? {}) as Record<string, unknown>;
          const text = String(o.text ?? "").trim().slice(0, 120);
          const category = (BOARD_CATS as readonly string[]).includes(String(o.category)) ? String(o.category) : "기타";
          return { text, category };
        })
        .filter((x) => x.text)
        .slice(0, 6);
    return { pos: list(j.pos), neg: list(j.neg), summary: String(j.summary ?? "").trim().slice(0, 200) };
  } catch {
    return null;
  }
}

/**
 * AI 초안을 붙인다. **사람이 손댄 것은 안 건드린다** — 안 고친 AI 메모만 새 것으로 갈아 끼우고,
 * 한 줄 요약은 비었거나 AI 가 쓴 그대로일 때만 바꾼다.
 */
export async function draftBoard(date: string): Promise<DayBoard> {
  const rep = await reportTextOf(date);
  if (!rep) throw new Error(`${date} 데일리 리포트가 없어 초안 재료가 없습니다 (석간은 평일 18:00 발행)`);
  const { summarize } = await import("./summarize.js");
  const r = await summarize(draftPrompt(date, rep.label, rep.text), 1500, "report");
  if (!r.text) throw new Error(`AI 초안 실패 — ${r.error ?? "빈 답"}`);
  const d = parseDraft(r.text);
  if (!d) throw new Error("AI 답을 읽지 못했습니다 (JSON 아님) — 다시 눌러 주세요");

  const s = await load();
  const cur = await boardOf(date);
  const mine = cur.notes.filter((n) => !n.ai);
  const stamp = Date.now().toString(36);
  const made = (side: BoardSide) =>
    (side === "pos" ? d.pos : d.neg).map((x, i) => ({
      id: `ai${stamp}${side}${i}`,
      side,
      text: x.text,
      color: side === "neg" && x.category === "기타" ? "pink" : (COLOR_OF[x.category] ?? "yellow"),
      category: x.category,
      ai: true,
    }));
  /* 판마다 내 메모 앞에 AI 메모 — 「1차」가 위에 서고 내가 덧붙인 게 뒤로 */
  const notes: BoardNote[] = [
    ...made("pos"),
    ...mine.filter((n) => n.side === "pos"),
    ...made("neg"),
    ...mine.filter((n) => n.side === "neg"),
  ];
  const keepSummary = cur.summary.trim() !== "" && !cur.summaryAi;
  const summary = keepSummary ? cur.summary : d.summary;
  const summaryAi = keepSummary ? false : summary.trim() !== "";
  const aiAt = new Date().toISOString();
  s[date] = { notes, summary, summaryAi, aiAt, updatedAt: aiAt };
  await persist(s);
  console.log(`[시황보드] ${date} AI 초안 — 긍정 ${d.pos.length} · 부정 ${d.neg.length} (토큰 ${r.inputTokens}/${r.outputTokens}, ${rep.label})`);
  return { date, notes, summary, summaryAi, aiAt, updatedAt: aiAt };
}

/** 석간 발행 직후 — 그날 아직 AI 초안이 없을 때만 한 번 */
export async function autoDraftBoard(date: string): Promise<void> {
  const cur = await boardOf(date);
  if (cur.aiAt) return;
  await draftBoard(date);
}
