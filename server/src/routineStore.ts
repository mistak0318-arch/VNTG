import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildVerdict, type RoutineVerdict } from "./routineVerdict.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ITEMS_FILE = resolve(__dirname, "..", "data", "routine.json");
const LOG_FILE = resolve(__dirname, "..", "data", "routineLog.json");

/**
 * 하루 루틴 (2026-11-30 — 벤티지: "내가 매일 해야하는 일들을 예전엔 매일 했었는데
 * 지금은 안하고 있거든?").
 *
 * **복기 노트와 다른 자리다.** 복기 노트는 「한 매매를 왜 그렇게 했나」를 적고,
 * 이쪽은 「오늘 그걸 했나 안 했나」만 묻는다. 적을 것이 많으면 안 쓰게 되니
 * 체크 하나가 기본이고 메모는 곁가지다.
 *
 * 설계에서 신경 쓴 두 가지:
 *
 * ① **항목 정의와 날짜 기록을 다른 파일에 둔다.** 한 파일에 섞으면 항목을 하나
 *    고치려고 10년치 기록을 읽어 다시 쓴다. 기록은 하루에 열몇 줄씩만 늘지만
 *    통째로 들고 쓰는 건 이 서버에서 이미 한 번 데였다(OOM).
 *
 * ② **지운 항목의 지난 기록은 남긴다.** 기본 삭제는 `archived` 로 보내는 것이고,
 *    기록까지 지우는 건 `purge` 를 따로 말해야 한다. 「11월에 뭘 했었나」를 보는데
 *    12월에 뺀 항목이 사라져 버리면 그 달의 성적이 거짓이 된다.
 */

export type RoutineSlot = "오전" | "오후" | "저녁";

export const SLOTS: readonly RoutineSlot[] = ["오전", "오후", "저녁"] as const;

export interface RoutineItem {
  id: string;
  slot: RoutineSlot;
  label: string;
  /** 이모지 하나. 화면에서 고른다 */
  icon: string;
  /**
   * 권장 시각 `"HH:MM"` — 없으면(null) 시간 없는 항목이다.
   * 알림을 보내는 값이 **아니다**. 「이 시간쯤」을 적어 두고 늦었는지 눈으로 본다.
   */
  at: string | null;
  memo: string;
  /**
   * 요일 한정. **비어 있으면 매일**이다(0=일 … 6=토).
   * 장이 서는 날만 하는 항목이 많아서 넣었다 — 주말에 안 한 걸 「빠뜨림」으로
   * 세면 달력이 빨갛게 물들고, 그러면 안 보게 된다.
   */
  days: number[];
  /** 같은 slot 안에서의 순서 */
  order: number;
  /**
   * 우리 앱 안의 메뉴 키 — 누르면 그 화면으로 건너간다(`screener`·`sameNet` …).
   * 저녁 항목 넷이 전부 이 앱 안의 메뉴라서, 링크가 없으면 루틴이 두 손으로
   * 돌아간다(체크는 여기, 일은 저기).
   */
  link: string | null;
  archived: boolean;
  createdAt: string;
}

export interface RoutineCheck {
  done: boolean;
  /** 체크한 시각 (ISO) — 「몇 시에 했나」를 나중에 본다 */
  at: string;
  /** 그날 그 항목에 남긴 한 줄 */
  note: string;
}

/** 날짜(`YYYYMMDD`) → 항목 id → 체크 */
export type RoutineLog = Record<string, Record<string, RoutineCheck>>;

/* ---------------- 기본 항목 (벤티지가 적어 준 열하나) ---------------- */

/**
 * 처음 열 때 깔리는 열한 줄. **벤티지가 준 문장을 그대로 쓴다** — 내가 다듬으면
 * 본인이 쓰던 말이 아니게 되고, 그러면 자기 루틴으로 안 읽힌다.
 *
 * 시각은 내가 넣은 **제안**이다. 화면에서 고칠 수 있다.
 */
const DEFAULTS: Omit<RoutineItem, "id" | "createdAt" | "archived">[] = [
  /* 오전 — 장 열기 전 */
  { slot: "오전", label: "데일리 리포트 읽기", icon: "📰", at: "08:00", memo: "", days: [1, 2, 3, 4, 5], order: 0, link: "report" },
  { slot: "오전", label: "시황맨 오전 브리핑", icon: "🎙️", at: "08:10", memo: "", days: [1, 2, 3, 4, 5], order: 1, link: null },
  { slot: "오전", label: "한경 모닝루틴", icon: "☕", at: "08:20", memo: "", days: [1, 2, 3, 4, 5], order: 2, link: null },
  { slot: "오전", label: "출발 성공투자", icon: "📺", at: "08:30", memo: "", days: [1, 2, 3, 4, 5], order: 3, link: null },
  /* 오후 — 장중 */
  { slot: "오후", label: "점심 운동하며 멘탈 다지기", icon: "🏃", at: "12:30", memo: "", days: [1, 2, 3, 4, 5], order: 0, link: null },
  { slot: "오후", label: "뉴스 시황 읽기", icon: "📑", at: "13:30", memo: "", days: [1, 2, 3, 4, 5], order: 1, link: "topic" },
  { slot: "오후", label: "장중 체크 (다음날 매수 종목 찾기)", icon: "🔍", at: "14:30", memo: "", days: [1, 2, 3, 4, 5], order: 2, link: "scope" },
  /* 저녁 — 마감 뒤. 넷 다 이 앱 안의 메뉴다 */
  { slot: "저녁", label: "시세분석 메뉴에서 거래대금 상위 100개 분석", icon: "💰", at: "19:00", memo: "", days: [1, 2, 3, 4, 5], order: 0, link: "screener" },
  { slot: "저녁", label: "실시간 조회순위 분석", icon: "👀", at: "19:30", memo: "", days: [1, 2, 3, 4, 5], order: 1, link: "volume" },
  { slot: "저녁", label: "외국인/주포 쌍끌이 종목 분석", icon: "🤝", at: "20:00", memo: "", days: [1, 2, 3, 4, 5], order: 2, link: "sameNet" },
  { slot: "저녁", label: "누적등락률 상위 분석", icon: "📈", at: "20:30", memo: "", days: [1, 2, 3, 4, 5], order: 3, link: "continuous" },
];

/* ---------------- 읽기·쓰기 ---------------- */

let itemCache: RoutineItem[] | null = null;
let logCache: RoutineLog | null = null;

function newId(): string {
  return `rt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function loadItems(): Promise<RoutineItem[]> {
  if (itemCache) return itemCache;
  try {
    const rows = JSON.parse(await readFile(ITEMS_FILE, "utf-8")) as RoutineItem[];
    /* 옛 파일에 없던 칸을 채운다 — 한 번 쓰고 끝나는 파일이 아니라 계속 늘어난다 */
    itemCache = rows.map((r) => ({
      ...r,
      icon: r.icon || "✅",
      at: r.at ?? null,
      memo: r.memo ?? "",
      days: Array.isArray(r.days) ? r.days : [],
      link: r.link ?? null,
      archived: Boolean(r.archived),
    }));
  } catch {
    /**
     * 파일이 없으면 **기본 열한 줄로 시작한다.** 빈 화면을 주고 "직접 넣으세요"
     * 하면 그날 저녁에 안 넣고, 그러면 이 메뉴는 끝이다.
     */
    itemCache = DEFAULTS.map((d) => ({
      ...d,
      id: newId(),
      archived: false,
      createdAt: new Date().toISOString(),
    }));
    await persistItems(itemCache);
  }
  return itemCache;
}

async function persistItems(rows: RoutineItem[]): Promise<void> {
  itemCache = rows;
  await mkdir(dirname(ITEMS_FILE), { recursive: true });
  await writeFile(ITEMS_FILE, JSON.stringify(rows, null, 2), "utf-8");
}

async function loadLog(): Promise<RoutineLog> {
  if (logCache) return logCache;
  try {
    logCache = JSON.parse(await readFile(LOG_FILE, "utf-8")) as RoutineLog;
  } catch {
    logCache = {};
  }
  return logCache;
}

async function persistLog(log: RoutineLog): Promise<void> {
  logCache = log;
  await mkdir(dirname(LOG_FILE), { recursive: true });
  await writeFile(LOG_FILE, JSON.stringify(log, null, 2), "utf-8");
}

/* ---------------- 항목 ---------------- */

function sortItems(rows: RoutineItem[]): RoutineItem[] {
  return [...rows].sort((a, b) => {
    const s = SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot);
    if (s !== 0) return s;
    if (a.order !== b.order) return a.order - b.order;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/** 살아 있는 항목만 — 화면이 쓰는 목록 */
export async function listItems(includeArchived = false): Promise<RoutineItem[]> {
  const rows = await loadItems();
  return sortItems(includeArchived ? rows : rows.filter((r) => !r.archived));
}

export async function addItem(patch: Partial<RoutineItem> & { label: string }): Promise<RoutineItem> {
  const rows = await loadItems();
  const slot: RoutineSlot = SLOTS.includes(patch.slot as RoutineSlot) ? (patch.slot as RoutineSlot) : "오전";
  const sameSlot = rows.filter((r) => r.slot === slot && !r.archived);
  const item: RoutineItem = {
    id: newId(),
    slot,
    label: patch.label.trim(),
    icon: patch.icon || "✅",
    at: patch.at ?? null,
    memo: patch.memo ?? "",
    days: Array.isArray(patch.days) ? patch.days : [],
    /* 새 항목은 그 칸의 맨 아래로 */
    order: sameSlot.length > 0 ? Math.max(...sameSlot.map((r) => r.order)) + 1 : 0,
    link: patch.link ?? null,
    archived: false,
    createdAt: new Date().toISOString(),
  };
  await persistItems([...rows, item]);
  return item;
}

export async function updateItem(id: string, patch: Partial<RoutineItem>): Promise<RoutineItem | null> {
  const rows = await loadItems();
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const next: RoutineItem = {
    ...rows[i],
    ...(patch.slot !== undefined && SLOTS.includes(patch.slot as RoutineSlot) ? { slot: patch.slot as RoutineSlot } : {}),
    ...(patch.label !== undefined ? { label: String(patch.label).trim() } : {}),
    ...(patch.icon !== undefined ? { icon: String(patch.icon) || "✅" } : {}),
    ...(patch.at !== undefined ? { at: patch.at } : {}),
    ...(patch.memo !== undefined ? { memo: String(patch.memo) } : {}),
    ...(patch.days !== undefined ? { days: Array.isArray(patch.days) ? patch.days : [] } : {}),
    ...(patch.order !== undefined ? { order: Number(patch.order) } : {}),
    ...(patch.link !== undefined ? { link: patch.link } : {}),
    ...(patch.archived !== undefined ? { archived: Boolean(patch.archived) } : {}),
  };
  const rest = [...rows];
  rest[i] = next;
  await persistItems(rest);
  return next;
}

/**
 * 지우기. 기본은 **보관**(archived)이고, `purge` 면 기록까지 지운다.
 *
 * 보관을 기본으로 둔 이유는 위 머리말에 적었다 — 지난 달의 성적이 거짓이 되지
 * 않게 하려는 것이다. 완전히 지우고 싶은 건 「잘못 만든 항목」뿐이고, 그건 드물다.
 */
export async function removeItem(id: string, purge = false): Promise<void> {
  const rows = await loadItems();
  if (!purge) {
    await updateItem(id, { archived: true });
    return;
  }
  await persistItems(rows.filter((r) => r.id !== id));
  const log = await loadLog();
  let touched = false;
  for (const day of Object.keys(log)) {
    if (log[day][id]) {
      delete log[day][id];
      touched = true;
      if (Object.keys(log[day]).length === 0) delete log[day];
    }
  }
  if (touched) await persistLog(log);
}

/** 한 칸(오전·오후·저녁) 안의 순서를 통째로 다시 매긴다 — 끌어 옮길 때 */
export async function reorder(slot: RoutineSlot, ids: string[]): Promise<RoutineItem[]> {
  const rows = await loadItems();
  const pos = new Map(ids.map((id, i) => [id, i]));
  await persistItems(
    rows.map((r) => (r.slot === slot && pos.has(r.id) ? { ...r, order: pos.get(r.id)! } : r)),
  );
  return listItems();
}

/* ---------------- 그날의 체크 ---------------- */

/** `YYYYMMDD` 로 못 읽히는 값은 **오늘**로 돌린다 — 잘못된 키로 기록이 흩어지지 않게 */
function dayKey(v: unknown): string {
  const s = String(v ?? "").replace(/-/g, "");
  if (/^\d{8}$/.test(s)) return s;
  const d = new Date(Date.now() + 9 * 3600_000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

export async function dayOf(date: string): Promise<Record<string, RoutineCheck>> {
  const log = await loadLog();
  return log[dayKey(date)] ?? {};
}

export async function setCheck(
  date: string,
  itemId: string,
  patch: { done?: boolean; note?: string },
): Promise<RoutineCheck> {
  const key = dayKey(date);
  const log = await loadLog();
  const day = log[key] ?? {};
  const prev = day[itemId];
  const next: RoutineCheck = {
    done: patch.done !== undefined ? Boolean(patch.done) : (prev?.done ?? false),
    /* 체크를 **켤 때만** 시각을 새로 찍는다. 메모만 고치면서 시각이 바뀌면 거짓이 된다 */
    at: patch.done === true && !prev?.done ? new Date().toISOString() : (prev?.at ?? new Date().toISOString()),
    note: patch.note !== undefined ? String(patch.note) : (prev?.note ?? ""),
  };
  /* 껐고 메모도 없으면 줄을 **지운다** — 안 한 날을 빈칸으로 남겨야 파일이 안 분다 */
  if (!next.done && !next.note.trim()) {
    delete day[itemId];
  } else {
    day[itemId] = next;
  }
  if (Object.keys(day).length === 0) delete log[key];
  else log[key] = day;
  await persistLog(log);
  return next;
}

/** 체크 한 칸을 **통째로** 넣는다(null 이면 지운다) — 리버 쓰기와 되돌리기용. 시각까지 그대로 살린다 */
export async function putCheck(date: string, itemId: string, v: RoutineCheck | null): Promise<void> {
  const key = dayKey(date);
  const log = await loadLog();
  const day = { ...(log[key] ?? {}) };
  if (v) day[itemId] = v;
  else delete day[itemId];
  if (Object.keys(day).length === 0) delete log[key];
  else log[key] = day;
  await persistLog(log);
}

/* ---------------- 달 보기 ---------------- */

export interface RoutineDaySummary {
  date: string;
  /** 그날 해야 했던 수 (요일 한정을 따져서) */
  due: number;
  done: number;
}

/**
 * 한 달 요약 — 달력 칸마다 「몇 개 중 몇 개」를 찍는다.
 *
 * ⚠️ **분모는 그날 기준으로 센다.** 오늘 목록으로 지난 달을 재면 그 뒤에 늘린
 * 항목까지 "안 했다"로 세어 **지난 달이 억울하게 깎인다**. 그래서 그 날짜보다
 * 늦게 만든 항목은 분모에서 뺀다(신호등에서 커버리지로 한 번 데인 그 문제다).
 */
export async function monthSummary(year: number, month: number): Promise<RoutineDaySummary[]> {
  const items = await loadItems();
  const log = await loadLog();
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out: RoutineDaySummary[] = [];
  for (let d = 1; d <= last; d++) {
    const date = `${year}${String(month).padStart(2, "0")}${String(d).padStart(2, "0")}`;
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    const due = items.filter((it) => {
      if (it.createdAt.slice(0, 10).replace(/-/g, "") > date) return false;
      /* 보관한 항목은 **보관 뒤 날짜에서만** 뺀다 — 쓰던 동안의 날은 그대로 센다 */
      if (it.archived && !log[date]?.[it.id]) return false;
      return it.days.length === 0 || it.days.includes(dow);
    }).length;
    const done = Object.values(log[date] ?? {}).filter((c) => c.done).length;
    out.push({ date, due, done });
  }
  return out;
}

/** 그날까지의 평가 — 숫자는 전부 체크 기록에서 센다 (2026-12-23) */
export async function verdictOf(date: string): Promise<RoutineVerdict> {
  return buildVerdict(dayKey(date), sortItems(await loadItems()), await loadLog());
}

/** 이어서 며칠째인가 — 오늘(또는 준 날짜)부터 거꾸로, 「해야 할 걸 다 한 날」을 센다 */
export async function streak(date: string): Promise<{ current: number; best: number }> {
  const items = await loadItems();
  const log = await loadLog();
  const key = dayKey(date);
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));

  const dueOn = (dt: Date): number => {
    const k = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
    return items.filter((it) => {
      if (it.createdAt.slice(0, 10).replace(/-/g, "") > k) return false;
      if (it.archived && !log[k]?.[it.id]) return false;
      return it.days.length === 0 || it.days.includes(dt.getUTCDay());
    }).length;
  };
  const doneOn = (dt: Date): number => {
    const k = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
    return Object.values(log[k] ?? {}).filter((c) => c.done).length;
  };

  let current = 0;
  const cur = new Date(Date.UTC(y, m - 1, d));
  /* 넉넉히 3년까지만 거슬러 본다 — 그보다 긴 연속은 세어 봐야 의미가 없다 */
  for (let i = 0; i < 1100; i++) {
    const due = dueOn(cur);
    /* 쉬는 날(해야 할 것이 0)은 **끊지 않고 건너뛴다** */
    if (due > 0) {
      if (doneOn(cur) < due) break;
      current++;
    }
    cur.setUTCDate(cur.getUTCDate() - 1);
  }

  /* 최고 기록 — 기록이 있는 날들만 훑는다 */
  let best = 0;
  let run = 0;
  const days = Object.keys(log).sort();
  if (days.length > 0) {
    const walk = new Date(Date.UTC(Number(days[0].slice(0, 4)), Number(days[0].slice(4, 6)) - 1, Number(days[0].slice(6, 8))));
    const end = new Date(Date.UTC(y, m - 1, d));
    while (walk <= end) {
      const due = dueOn(walk);
      if (due > 0) {
        if (doneOn(walk) >= due) {
          run++;
          best = Math.max(best, run);
        } else {
          run = 0;
        }
      }
      walk.setUTCDate(walk.getUTCDate() + 1);
    }
  }
  return { current, best: Math.max(best, current) };
}
