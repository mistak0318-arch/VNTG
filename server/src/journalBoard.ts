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
}

export interface DayBoard {
  date: string;
  notes: BoardNote[];
  /** 당일 시황 한 줄 요약 */
  summary: string;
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
  return { date, notes: b?.notes ?? [], summary: b?.summary ?? "", updatedAt: b?.updatedAt ?? null };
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
    });
  }
  return out;
}

export async function saveBoard(date: string, body: { notes?: unknown; summary?: unknown }): Promise<DayBoard> {
  const s = await load();
  const notes = clean(body.notes);
  const summary = String(body.summary ?? "").slice(0, 300);
  const updatedAt = new Date().toISOString();
  if (notes.length === 0 && summary.trim() === "") delete s[date];
  else s[date] = { notes, summary, updatedAt };
  /* 쓰기는 줄 세운다 — 둘이 겹치면 반쯤 쓴 파일이 남는다. 임시 파일에 쓰고 바꿔 끼운다 */
  const snapshot = JSON.stringify(s);
  writing = writing.then(async () => {
    await mkdir(dirname(DATA_FILE), { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    await writeFile(tmp, snapshot, "utf-8");
    await rename(tmp, DATA_FILE);
  });
  await writing;
  return { date, notes, summary, updatedAt };
}
