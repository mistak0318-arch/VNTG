import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ALERT_CONFIG, getAlertConfig, saveAlertConfig } from "./alertRules.js";
import { listThemes, putNewTheme, removeTheme, updateTheme } from "./customThemes.js";
import * as disclosure from "./disclosureAlert.js";
import * as jradar from "./jRadar.js";
import { BOARD_CATS, boardOf, saveBoard, type BoardNote } from "./journalBoard.js";
import { freezeDay } from "./journalShots.js";
import * as keyword from "./keywordAlert.js";
import type { KiwoomClient } from "./kiwoomClient.js";
import { sharedKiwoom } from "./kiwoomShared.js";
import { getLeaderConfig, saveLeaderConfig } from "./leaderScan.js";
import { getNoticeConfig, NOTICE_SOURCES, saveNoticeConfig } from "./notifyCenter.js";
import { getSchedule, saveSchedule } from "./reportSchedule.js";
import { getStockIndex } from "./stockListCache.js";
import { dayOf, listItems, putCheck, type RoutineCheck } from "./routineStore.js";
import * as signal from "./signalLight.js";
import { loadSignboard, PAGE_MAX, saveSignboard } from "./signboard.js";
import { listNotes, priceNow, putNote, type StockNote } from "./stockNotes.js";
import { listEntries, MISTAKE_TAGS, MOOD_TAGS, removeEntry, saveEntry, WATCH_TAGS, type JournalEntry } from "./tradeJournal.js";
import { addGroup, CROSS_GROUP, DEFAULT_GROUP, listGroups, listWatchlist, putWatchItem, removeGroup, SUPER_GROUP, type WatchItem } from "./watchlist.js";
import { invalidateTrackingCache } from "./watchTracking.js";

/**
 * **리버(클로드)가 쓰는 길** (2026-12-30 — 벤티지가 전한 리버의 요청: "VNTG MCP에 쓰기 도구를 추가해 줘. 주문 도구는 만들지 말 것").
 *
 * 12/28 에 「전부 읽기 전용」으로 정했던 것을 벤티지가 바꾼 것이다. 그래서 선을 여기 한 파일에 모은다.
 *
 *  · **갈래별 스위치가 기본 꺼짐.** 켜는 것은 앱에서만 — 도구로는 못 켠다
 *  · 모든 쓰기는 한 줄(`WriteRow`)로 남는다: 무엇을, 전, 후. 되돌리기는 그 「전」을 그대로 다시 넣는다
 *  · ⚠️ **주문·계좌·열쇠 모듈은 여기서 import 하지 않는다**(orders·cisRun·mcpKey·auth). 계획표도 적기만 한다
 *  · 범위를 벗어난 값은 가까운 값으로 맞추지 않고 **거절**한다 — 앱의 저장 함수들은 조용히 조인다
 */

export const AREAS = {
  journal: "매매일지",
  routine: "하루 루틴",
  watchlist: "관심종목",
  signboard: "섹터 전광판",
  themes: "내 태그",
  memo: "종목 메모",
  settings: "설정값",
  plan: "매매 계획표",
  riverJournal: "리버 일지",
} as const;
/** 스위치 이름만으로 안 보이는 것 — 화면이 밑에 작게 적는다 */
const AREA_HINT: Partial<Record<keyof typeof AREAS, string>> = {
  journal: "내 일지·시황보드",
  settings: "J레이더·신호등·주도주·알림·리포트 시각",
  riverJournal: "리버가 따로 쓰는 일지",
};
export type Area = keyof typeof AREAS;
const AUTHOR = "리버";
const MAX_REMOVE = 5;
const MAX_ADD = 20;
const KEEP_ROWS = 500;

export interface TradePlan {
  id: string;
  at: string;
  by: string;
  code: string;
  name: string;
  side: "매수" | "매도";
  qty: number;
  price: number;
  stop: number;
  reason: string;
}
/**
 * **리버 일지** (2026-12-30 — 벤티지: "리버를 위한 매매일지 만드는건 어때 내가 쓰는거랑 리버가 쓰는거랑 비교하게").
 * 내 일지와 **다른 자리**다 — 섞이면 비교가 안 되고, 성적 통계(쓴 날·지킨 날)에 리버 글이 끼어든다.
 * 그날 매매는 종목·매수매도·시각·수익률만 박제한다. 금액·수량은 여기까지 오지 않는다.
 */
export const RIVER_FIELDS = ["시장상황", "매매기록", "패턴", "잘한점", "고칠점", "내일"] as const;
export interface RiverTrade {
  종목: string;
  코드: string;
  구분: "매수" | "매도";
  시각: string;
  수익률퍼센트?: number;
}
export interface RiverDay {
  at: string;
  fields: Partial<Record<string, string>>;
  trades: RiverTrade[];
}
type Kind = "riverJournal" | "journal" | "journalDay" | "routine" | "watch" | "signboard" | "theme" | "memo" | "setting" | "plan" | "watchGroup" | "newLabel" | "newTheme" | "boardNote" | "boardSummary";
/** 바뀐 칸 하나. `before`/`after` 는 되돌릴 때 그대로 다시 넣는 값이다 */
interface Cell {
  kind: Kind;
  key: string;
  label: string;
  before: unknown;
  after: unknown;
  /** 사람이 읽을 전/후 — 없으면 값 그대로 */
  show?: [unknown, unknown];
}
export interface WriteRow {
  id: string;
  at: string;
  by: string;
  area: Area;
  what: string;
  cells: Cell[];
  undoneAt?: string;
}
interface Store {
  switches: Partial<Record<Area, boolean>>;
  rows: WriteRow[];
  plans: TradePlan[];
  days: Record<string, RiverDay>;
}

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data", "riverWrites.json");
let store: Store | null = null;

async function load(): Promise<Store> {
  if (store) return store;
  let raw: string | null = null;
  try {
    raw = await readFile(FILE, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  /* 깨진 파일을 빈 것으로 읽으면 다음 저장이 이력을 지운다 — 그때는 던져서 쓰기를 멈춘다 */
  const j = raw === null ? {} : (JSON.parse(raw) as Partial<Store>);
  store = { switches: j.switches ?? {}, rows: j.rows ?? [], plans: j.plans ?? [], days: j.days ?? {} };
  return store;
}
async function persist(s: Store): Promise<void> {
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(`${FILE}.tmp`, JSON.stringify(s), "utf8");
  await rename(`${FILE}.tmp`, FILE);
}

/** 쓰기는 한 줄로 — 도구가 한꺼번에 불려도 「전」을 읽고 쓰는 사이에 끼어들지 않게 */
let tail: Promise<unknown> = Promise.resolve();
function oneByOne<T>(fn: () => Promise<T>): Promise<T> {
  const p = tail.then(fn, fn);
  tail = p.catch(() => undefined);
  return p;
}

const kst = (d = new Date()) => new Date(d.getTime() + 9 * 3600_000).toISOString();
const today = () => kst().slice(0, 10);
const stamp = () => `[${AUTHOR} ${kst().slice(5, 16).replace("T", " ")}]`;
const newId = (p: string) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
function kiwoom(): KiwoomClient {
  const c = sharedKiwoom();
  if (!c) throw new Error("서버가 아직 준비 중입니다. 잠시 뒤 다시 부르세요");
  return c;
}

/* ───────── 설정 — 바꿔도 되는 항목과 허용 범위 ───────── */

type Rule = { t: "num"; lo: number; hi: number; int?: boolean; nul?: boolean } | { t: "bool" } | { t: "pick"; of: number[] } | { t: "time" } | { t: "words" };
interface Setting {
  rule: Rule;
  get: () => Promise<unknown>;
  set: (v: unknown) => Promise<unknown>;
}
const num = (lo: number, hi: number, o: { int?: boolean; nul?: boolean } = {}): Rule => ({ t: "num", lo, hi, ...o });
const B: Rule = { t: "bool" };

/** J레이더 칸 이름 — app_settings 가 보여 주는 이름과 **같은 표**를 쓴다. 범위는 `sanitizeConfig` 와 같다 */
export const JR: Record<string, [string, Rule]> = {
  capMin: ["시총_최소_억원", num(0, 10_000_000)],
  capMax: ["시총_최대_억원", num(0, 10_000_000, { nul: true })],
  tvMin: ["거래대금_최소_억원", num(0, 100_000)],
  themeOn: ["대세테마_조건_켬", B],
  themeDays: ["테마_기간_일", { t: "pick", of: [5, 10, 20] }],
  themeExcess: ["테마_시장대비_초과_퍼센트포인트", num(-50, 100)],
  themeBreadth: ["테마_상승폭_퍼센트", num(0, 100)],
  themeTop: ["테마_상위_몇개", num(1, 300, { int: true })],
  themeMinMembers: ["테마_최소종목수", num(2, 50, { int: true })],
  flowDays: ["수급_기간_일", { t: "pick", of: [5, 10, 20] }],
  needFgn: ["외국인_순매수_필요", B],
  needFgn5: ["외국인_5일_순매수_필요", B],
  needSmart: ["주포_필요", B],
  needPen: ["연기금_필요", B],
  needSamo: ["사모_필요", B],
  needTrust: ["투신_필요", B],
  aboveMa20: ["20일선_위", B],
  ma20Up: ["20일선_상승", B],
  maAlign: ["정배열_필요", B],
  maxGap20: ["20일선_이격_최대_퍼센트", num(0, 200, { nul: true })],
  strengthMin: ["체결강도_최소", num(0, 1000, { nul: true })],
  tapeBuy: ["체결무늬_매수우위", B],
  minMajor: ["외국인·연기금·사모·투신_중_순매수_주체수_최소", num(0, 4, { int: true })],
  fgnBpMin: ["외국인_순매수_시총대비_최소_bp", num(-1000, 10_000, { nul: true })],
  nearHighPct: ["60일고점_이내_퍼센트", num(0, 100, { nul: true })],
  volRatioMin: ["거래량비율_최소_배", num(0, 20, { nul: true })],
  stockExcess: ["종목_시장대비_초과_최소", num(-100, 200, { nul: true })],
  maxVol20: ["20일변동성_최대", num(0.1, 50, { nul: true })],
  stopPct: ["손절_퍼센트", num(0.5, 50)],
  targetPct: ["목표_퍼센트", num(1, 500, { nul: true })],
  trailPct: ["고점되돌림_퍼센트", num(1, 80, { nul: true })],
  exitMa20: ["20일선_이탈_매도", B],
  exitFlow: ["수급_이탈_매도", B],
  maxHold: ["최대보유_일", num(1, 250, { int: true })],
};
export const SETTING_GROUPS = ["J레이더", "신호등", "주도주", "알림", "리포트발행"] as const;

async function settingsOf(group: string): Promise<Record<string, Setting>> {
  const out: Record<string, Setting> = {};
  if (group === "J레이더") {
    for (const [k, [name, rule]] of Object.entries(JR))
      out[name] = { rule, get: async () => ((await jradar.getConfig()) as unknown as Record<string, unknown>)[k], set: (v) => jradar.saveConfig({ [k]: v }) };
  } else if (group === "신호등") {
    const f: [string, "greenAt" | "yellowAt" | "minMarketCap" | "minTradeValue", Rule][] = [
      ["초록_점수", "greenAt", num(1, 100)],
      ["노랑_점수", "yellowAt", num(0, 99)],
      ["최소시총_억원", "minMarketCap", num(0, 1_000_000)],
      ["최소거래대금_억원", "minTradeValue", num(0, 100_000)],
    ];
    for (const [name, k, rule] of f)
      out[name] = {
        rule,
        get: async () => (await signal.getConfig())[k],
        set: async (v) => {
          const next = { ...(copy(await signal.getConfig()) as signal.SignalConfig), [k]: v as number };
          if (next.yellowAt >= next.greenAt) throw new Error(`노랑 점수(${next.yellowAt})는 초록 점수(${next.greenAt})보다 낮아야 합니다`);
          return signal.saveConfig(next);
        },
      };
  } else if (group === "주도주") {
    const f: [string, keyof Awaited<ReturnType<typeof getLeaderConfig>>, Rule][] = [
      ["최소거래대금_억원", "minTradeValue", num(0, 100_000)],
      ["훑는종목수", "universe", num(20, 400, { int: true })],
      ["급등기준_퍼센트", "surgeRate", num(0, 30)],
      ["거래량배수", "volumeSpike", num(1, 20)],
      ["상위업종수", "topSectors", num(1, 20, { int: true })],
      ["업종최소종목수", "minMembers", num(1, 10, { int: true })],
    ];
    for (const [name, k, rule] of f) out[name] = { rule, get: async () => (await getLeaderConfig())[k], set: (v) => saveLeaderConfig({ [k]: v as number }) };
  } else if (group === "알림") {
    const al = "관심종목시그널";
    out[`${al}.켬`] = { rule: B, get: async () => (await getAlertConfig()).enabled, set: async (v) => saveAlertConfig({ ...(await getAlertConfig()), enabled: v as boolean }) };
    out[`${al}.간격_분`] = { rule: num(3, 120, { int: true }), get: async () => (await getAlertConfig()).intervalMin, set: async (v) => saveAlertConfig({ ...(await getAlertConfig()), intervalMin: v as number }) };
    for (const d of DEFAULT_ALERT_CONFIG.rules) {
      const one = async () => (await getAlertConfig()).rules.find((r) => r.key === d.key) ?? d;
      const put = async (p: object) => {
        const c = await getAlertConfig();
        return saveAlertConfig({ ...c, rules: c.rules.map((r) => (r.key === d.key ? { ...r, ...p } : r)) });
      };
      out[`${al}.${d.label}.켬`] = { rule: B, get: async () => (await one()).enabled, set: (v) => put({ enabled: v }) };
      /* 문턱 0 은 「문턱 없는 규칙」이라는 뜻 — 거기엔 값을 못 넣는다 */
      if (d.threshold > 0) out[`${al}.${d.label}.문턱`] = { rule: num(d.key === "priceJump" ? 1 : 1.1, d.key === "strengthJump" ? 500 : 30), get: async () => (await one()).threshold, set: (v) => put({ threshold: v }) };
    }
    /* 주문·손절 감시 알림은 뺀다 — 꺼지면 돈이 걸린 일을 모르고 지나간다 */
    for (const s of NOTICE_SOURCES.filter((x) => x.group !== "order"))
      out[`알림함.${s.label}`] = { rule: B, get: async () => (await getNoticeConfig())[s.key], set: (v) => saveNoticeConfig({ [s.key]: v as boolean }) };
    out["공시알림.켬"] = { rule: B, get: async () => (await disclosure.getConfig()).enabled, set: (v) => disclosure.saveConfig({ enabled: v as boolean }) };
    out["공시알림.간격_분"] = { rule: { t: "pick", of: disclosure.INTERVAL_CHOICES }, get: async () => (await disclosure.getConfig()).intervalMin, set: (v) => disclosure.saveConfig({ intervalMin: v as number }) };
    out["공시알림.관심종목만"] = { rule: B, get: async () => (await disclosure.getConfig()).watchedOnly, set: (v) => disclosure.saveConfig({ watchedOnly: v as boolean }) };
    out["키워드알림.켬"] = { rule: B, get: async () => (await keyword.getConfig()).enabled, set: (v) => keyword.saveConfig({ enabled: v as boolean }) };
    out["키워드알림.키워드"] = { rule: { t: "words" }, get: async () => (await keyword.getConfig()).keywords, set: (v) => keyword.saveConfig({ keywords: v as string[] }) };
  } else if (group === "리포트발행") {
    /* 시각만 — 켜기·끄기와 발송 여부는 안 연다(요청이 시각만이다) */
    for (const s of (await getSchedule()).slots)
      out[`${s.label}.시각`] = {
        rule: { t: "time" },
        get: async () => {
          const x = (await getSchedule()).slots.find((y) => y.id === s.id);
          return x ? `${String(x.hour).padStart(2, "0")}:${String(x.minute).padStart(2, "0")}` : null;
        },
        set: async (v) => {
          const [hour, minute] = String(v).split(":").map(Number);
          const c = await getSchedule();
          return saveSchedule({ ...c, slots: c.slots.map((x) => (x.id === s.id ? { ...x, hour, minute } : x)) });
        },
      };
  } else throw new Error(`그런 갈래가 없습니다. 바꿀 수 있는 것: ${SETTING_GROUPS.join(", ")}`);
  return out;
}
const ruleText = (r: Rule): string =>
  r.t === "bool" ? "true/false" : r.t === "pick" ? r.of.join("·") + " 중 하나" : r.t === "time" ? "HH:MM (00:00~23:59)" : r.t === "words" ? "2~30자 낱말 목록, 100개까지" : `${r.lo}~${r.hi}${r.int ? " 정수" : ""}${r.nul ? " 또는 null(안 봄)" : ""}`;
function checkValue(name: string, r: Rule, v: unknown): unknown {
  const no = () => new Error(`「${name}」 에 넣을 수 없는 값입니다. 허용: ${ruleText(r)}`);
  if (r.t === "bool") {
    if (typeof v !== "boolean") throw no();
    return v;
  }
  if (r.t === "time") {
    if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw no();
    return v;
  }
  if (r.t === "words") {
    if (!Array.isArray(v) || v.length > 100 || v.some((x) => typeof x !== "string" || x.trim().length < 2 || x.trim().length > 30)) throw no();
    return [...new Set(v.map((x) => String(x).trim()))];
  }
  if (v === null) {
    if (r.t === "num" && r.nul) return null;
    throw no();
  }
  if (typeof v !== "number" || !Number.isFinite(v)) throw no();
  if (r.t === "pick" ? !r.of.includes(v) : v < r.lo || v > r.hi || (r.int && !Number.isInteger(v))) throw no();
  return v;
}

/* ───────── 칸 읽기·쓰기 ───────── */

const TEXT: Record<string, keyof JournalEntry & string> = { 한일: "what", 까닭: "why", 배운점: "lesson", 내일: "tomorrow", 어긴원칙: "brokenRule" };
const LISTS: Record<string, { f: "mistakes" | "watchReasons"; tags: readonly { key: string; label: string }[] }> = {
  실수: { f: "mistakes", tags: MISTAKE_TAGS },
  관망이유: { f: "watchReasons", tags: WATCH_TAGS },
};
export const JOURNAL_FIELDS = ["태도", ...Object.keys(TEXT), ...Object.keys(LISTS), "기분", "원칙지킴"];
const entryOf = async (date: string) => (await listEntries(5000)).find((e) => e.date === date);
const EMPTY: Record<string, unknown> = { stance: null, followedRules: null, mistakes: [], watchReasons: [] };
const fieldOf = (e: JournalEntry | undefined, f: string): unknown => (e as unknown as Record<string, unknown> | undefined)?.[f] ?? (f in EMPTY ? EMPTY[f] : "");

const split = (key: string): [string, string] => {
  const i = key.indexOf("|");
  return [key.slice(0, i), key.slice(i + 1)];
};
const sectionOf = async (id: string) => (await loadSignboard(kiwoom())).pages.flatMap((p) => p.sections).find((s) => s.id === id);

async function readCell(kind: Kind, key: string): Promise<unknown> {
  switch (kind) {
    case "journal": {
      const [d, f] = split(key);
      return copy(fieldOf(await entryOf(d), f));
    }
    case "journalDay":
      return (await entryOf(key)) ? true : null;
    case "routine": {
      const [d, id] = split(key);
      return copy((await dayOf(d))[id] ?? null);
    }
    case "watch":
      return copy((await listWatchlist()).find((w) => w.code === key) ?? null);
    case "signboard":
      return copy((await sectionOf(key))?.codes ?? null);
    case "theme":
      return copy((await listThemes()).find((t) => t.id === key)?.codes ?? null);
    case "memo": {
      const [c, id] = split(key);
      return copy((await listNotes(c)).notes.find((n) => n.id === id) ?? null);
    }
    case "setting": {
      const [g, name] = split(key);
      return copy((await (await settingsOf(g))[name]?.get()) ?? null);
    }
    case "riverJournal":
      return copy((await load()).days[key] ?? null);
    case "watchGroup":
      return (await listGroups()).includes(key) ? true : null;
    case "newLabel": {
      const s = await sectionOf(key);
      return s ? { label: s.label, codes: [...s.codes] } : null;
    }
    case "newTheme": {
      const t = (await listThemes()).find((x) => x.id === key);
      return t ? { name: t.name, codes: [...t.codes] } : null;
    }
    case "boardNote": {
      const [d, id] = split(key);
      return copy((await boardOf(d)).notes.find((x) => x.id === id) ?? null);
    }
    case "boardSummary":
      return (await boardOf(key)).summary;
    case "plan":
      return copy((await load()).plans.find((p) => p.id === key) ?? null);
  }
}
async function writeCell(c: { kind: Kind; key: string }, v: unknown): Promise<void> {
  const { kind, key } = c;
  switch (kind) {
    case "journal": {
      const [date, f] = split(key);
      await saveEntry(kiwoom(), { date, [f]: v } as Partial<JournalEntry>);
      return;
    }
    case "journalDay": {
      /* 리버가 만든 날을 되돌릴 때 — 그새 벤티지가 적은 것이 하나라도 있으면 남긴다 */
      if (v !== null) return;
      const e = await entryOf(key);
      if (!e) return;
      const texts = [...Object.values(TEXT), "mood", "prevReview", "watchSector", "watchStocks", "aiReview"].some((f) => String(fieldOf(e, f) ?? "").trim());
      if (!texts && !e.stance && e.followedRules === null && !e.mistakes.length && !e.watchReasons?.length && !e.trades.length && !e.picks?.length) await removeEntry(key);
      return;
    }
    case "routine": {
      const [d, id] = split(key);
      await putCheck(d, id, v as RoutineCheck | null);
      return;
    }
    case "watch":
      await putWatchItem(key, v as WatchItem | null);
      invalidateTrackingCache();
      return;
    case "signboard": {
      const b = copy(await loadSignboard(kiwoom()));
      const s = b.pages.flatMap((p) => p.sections).find((x) => x.id === key);
      if (!s) throw new Error("그 레이블이 이제 없습니다");
      s.codes = v as string[];
      await saveSignboard(b);
      return;
    }
    case "theme":
      await updateTheme(key, { codes: v as string[] });
      return;
    case "memo": {
      const [code, id] = split(key);
      await putNote(code, id, v as StockNote | null, (await getStockIndex(kiwoom()).catch(() => null))?.get(code)?.name);
      return;
    }
    case "setting": {
      const [g, name] = split(key);
      const s = (await settingsOf(g))[name];
      if (!s) throw new Error(`「${name}」 설정이 이제 없습니다`);
      await s.set(v);
      return;
    }
    case "riverJournal": {
      const s = await load();
      if (v) s.days[key] = v as RiverDay;
      else delete s.days[key];
      return; // 저장은 부른 쪽이 이력과 함께
    }
    case "watchGroup":
      if (v) await addGroup(key);
      /* 그새 다른 종목이 담겼으면 그룹은 남긴다 — 지우면 그 종목들이 기본으로 밀려난다 */
      else if (!(await listWatchlist()).some((w) => w.groups.includes(key))) await removeGroup(key);
      return;
    case "newLabel": {
      const b = copy(await loadSignboard(kiwoom()));
      for (const p of b.pages) p.sections = p.sections.filter((x) => x.id !== key);
      if (v) {
        const { label, codes } = v as { label: string; codes: string[] };
        /* 뒤쪽 쪽부터 자리가 있는 데로 — 한 쪽 100종목·레이블 60개가 앱의 한도다 */
        const room = [...b.pages].reverse().find((p) => p.sections.length < 60 && new Set([...p.sections.flatMap((x) => x.codes), ...codes]).size <= PAGE_MAX);
        const sec = { id: key, label, codes };
        if (room) room.sections.push(sec);
        else if (b.pages.length < 30) b.pages.push({ id: newId("p").slice(-12), name: `${b.pages.length + 1}쪽`, sections: [sec] });
        else throw new Error("전광판에 자리가 없습니다");
      }
      await saveSignboard(b);
      return;
    }
    case "newTheme":
      if (v) await putNewTheme({ id: key, ...(v as { name: string; codes: string[] }) });
      else await removeTheme(key);
      return;
    case "boardNote": {
      const [d, id] = split(key);
      const b = await boardOf(d);
      const rest = b.notes.filter((x) => x.id !== id);
      await saveBoard(d, { ...b, notes: v ? [...rest, v] : rest });
      return;
    }
    case "boardSummary":
      await saveBoard(key, { ...(await boardOf(key)), summary: v, summaryAi: false });
      return;
    case "plan": {
      const s = await load();
      s.plans = s.plans.filter((p) => p.id !== key);
      if (v) s.plans.unshift(v as TradePlan);
      return; // 저장은 부른 쪽이 이력과 함께 한 번에
    }
  }
}
/** 되돌리기 전에 「그 뒤로 누가 또 고쳤나」 — 관심종목은 그룹만 본다(메모·편입가는 이 도구가 안 건드린다) */
function moved(c: Cell, now: unknown): boolean {
  if (c.kind === "journalDay" || c.kind === "watchGroup") return false;
  if (c.kind === "watch") {
    const g = (x: unknown) => (x ? [...(x as WatchItem).groups].sort() : null);
    return !same(g(now), g(c.after));
  }
  return !same(now, c.after);
}

/* ───────── 저장 ───────── */

interface Plan {
  area: Area;
  what: string;
  cells: Cell[];
  notes?: string[];
}
const view = (c: Cell) => ({ 무엇: c.label, 전: c.show ? c.show[0] : c.before, 후: c.show ? c.show[1] : c.after });

/** 도구 하나의 끝 — 스위치를 보고, 적고, 이력을 남기고, 전/후를 돌려준다 */
async function commit(p: Plan, dry: boolean): Promise<unknown> {
  const s = await load();
  const on = s.switches[p.area] === true;
  const cells = p.cells.filter((c) => !same(c.before, c.after));
  const base = { 갈래: AREAS[p.area], 한일: p.what, 바뀐것: cells.filter((c) => c.kind !== "journalDay").map(view), 알림: p.notes?.length ? p.notes : undefined };
  if (dry) return { 저장함: false, 미리보기: true, 쓰기스위치: on ? "켜짐" : "꺼짐 — 벤티지가 앱에서 켜야 저장됩니다", ...base };
  if (!on) throw new Error(`「${AREAS[p.area]}」 쓰기가 꺼져 있습니다. 벤티지가 앱의 설정 › 보안 › 「리버 쓰기 허용」에서 켜야 합니다`);
  if (cells.length === 0) return { 저장함: false, ...base, 까닭: "이미 그 상태라 바꿀 것이 없습니다" };
  const row: WriteRow = { id: newId("rw"), at: new Date().toISOString(), by: AUTHOR, area: p.area, what: p.what, cells };
  /*
   * 이력을 **먼저** 적는다. 쓰고 나서 이력 저장이 실패하면 되돌릴 길 없는 변경이 남는다.
   * 반대로 쓰기가 실패하면 이미 바꾼 칸을 되돌리고 이력도 뺀다.
   */
  s.rows.unshift(row);
  s.rows.length = Math.min(s.rows.length, KEEP_ROWS);
  const done: Cell[] = [];
  try {
    await persist(s);
    for (const c of cells) {
      done.push(c);
      await writeCell(c, c.after);
      /* 저장 함수가 다듬은 값(공백 정리 등)을 「후」로 — 되돌릴 때 비교하는 값이다 */
      if (c.kind !== "journalDay") c.after = await readCell(c.kind, c.key);
    }
  } catch (e) {
    for (const c of done.reverse()) await writeCell(c, c.before).catch(() => undefined);
    s.rows = s.rows.filter((r) => r !== row);
    await persist(s).catch(() => undefined);
    throw e;
  }
  await persist(s);
  return { 저장함: true, 작성자: AUTHOR, 시각: kst().slice(0, 16).replace("T", " "), 이력번호: row.id, ...base, 되돌리기: "벤티지가 앱의 리버 쓰기 이력에서 한 번에 되돌릴 수 있습니다" };
}

export async function riverState() {
  const s = await load();
  return {
    areas: (Object.keys(AREAS) as Area[]).map((k) => ({ key: k, label: AREAS[k], hint: AREA_HINT[k] ?? null, on: s.switches[k] === true })),
    rows: s.rows.slice(0, 100).map((r) => ({ id: r.id, at: r.at, by: r.by, area: AREAS[r.area], what: r.what, undoneAt: r.undoneAt ?? null, cells: r.cells.filter((c) => c.kind !== "journalDay").map((c) => ({ label: c.label, before: c.show ? c.show[0] : c.before, after: c.show ? c.show[1] : c.after })) })),
    plans: s.plans,
  };
}
export const setSwitch = (area: string, on: boolean) =>
  oneByOne(async () => {
    if (!Object.hasOwn(AREAS, area)) throw new Error("그런 갈래가 없습니다");
    const s = await load();
    s.switches[area as Area] = on;
    await persist(s);
  });
/** 앱에서만 부른다. 그 뒤로 값이 또 바뀌었으면 멈추고 묻는다(`force` 면 그래도) */
export const undoWrite = (id: string, force: boolean) =>
  oneByOne(async (): Promise<{ ok: boolean; changed?: string[] }> => {
    const s = await load();
    const row = s.rows.find((r) => r.id === id);
    if (!row) throw new Error("그 이력이 없습니다");
    if (row.undoneAt) return { ok: true };
    const changed: string[] = [];
    for (const c of row.cells) if (moved(c, await readCell(c.kind, c.key))) changed.push(c.label);
    if (changed.length && !force) return { ok: false, changed };
    for (const c of [...row.cells].reverse()) await writeCell(c, c.before);
    row.undoneAt = new Date().toISOString();
    await persist(s);
    return { ok: true };
  });
export const removePlan = (id: string) =>
  oneByOne(async () => {
    const s = await load();
    s.plans = s.plans.filter((p) => p.id !== id);
    await persist(s);
  });

/* ───────── 도구가 부르는 것 ───────── */

export interface Stock {
  code: string;
  name: string;
}
const dateOk = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) throw new Error("날짜는 YYYY-MM-DD 로 적어 주세요");
  if (d > today()) throw new Error("앞날에는 적을 수 없습니다");
  if (Date.parse(today()) - Date.parse(d) > 60 * 86_400_000) throw new Error("60일보다 오래된 날은 앱에서 고쳐 주세요");
  return d;
};

export const journalWrite = (dateIn: string, items: Record<string, unknown>, mode: "append" | "replace", dry: boolean) =>
  oneByOne(async () => {
    const date = dateOk(dateIn);
    const names = Object.keys(items);
    if (!names.length) throw new Error(`적을 항목이 없습니다. 쓸 수 있는 것: ${JOURNAL_FIELDS.join(", ")}`);
    const e = await entryOf(date);
    const cells: Cell[] = [{ kind: "journalDay", key: date, label: date, before: e ? true : null, after: true }];
    const add = (name: string, f: string, after: unknown, show?: (v: unknown) => unknown) => {
      const before = copy(fieldOf(e, f));
      cells.push({ kind: "journal", key: `${date}|${f}`, label: `${date} ${name}`, before, after, ...(show ? { show: [show(before), show(after)] as [unknown, unknown] } : {}) });
    };
    const keyFor = (tags: readonly { key: string; label: string }[], v: unknown, name: string) => {
      const t = tags.find((x) => x.label === v || x.key === v);
      if (!t) throw new Error(`「${name}」 에 「${String(v)}」 는 없습니다. 있는 것: ${tags.map((x) => x.label).join(", ")}`);
      return t.key;
    };
    for (const name of names) {
      const v = items[name];
      if (Object.hasOwn(TEXT, name)) {
        if (typeof v !== "string" || !v.trim()) throw new Error(`「${name}」 에 적을 글이 비어 있습니다`);
        const f = TEXT[name];
        const old = String(fieldOf(e, f) ?? "");
        const text = `${stamp()} ${v.trim()}`;
        const next = mode === "append" && old.trim() ? `${old.trimEnd()}\n${text}` : text;
        const max = f === "brokenRule" ? 300 : 4000;
        if (next.length > max) throw new Error(`「${name}」 이 ${max}자를 넘습니다(${next.length}자). 줄여서 다시 부르세요`);
        add(name, f, next);
      } else if (Object.hasOwn(LISTS, name)) {
        const { f, tags } = LISTS[name];
        const keys = (Array.isArray(v) ? v : [v]).map((x) => keyFor(tags, x, name));
        const old = fieldOf(e, f) as string[];
        const next = [...new Set(mode === "append" ? [...old, ...keys] : keys)];
        if (next.length > 12) throw new Error(`「${name}」 은 12개까지입니다`);
        add(name, f, next, (x) => (x as string[]).map((k) => tags.find((t) => t.key === k)?.label ?? k));
      } else if (name === "기분") {
        add(name, "mood", keyFor(MOOD_TAGS, v, name), (x) => MOOD_TAGS.find((t) => t.key === x)?.label ?? x);
      } else if (name === "태도") {
        if (v !== "매매" && v !== "관망") throw new Error("「태도」 는 매매 또는 관망입니다");
        add(name, "stance", v === "매매" ? "trade" : "watch", (x) => (x === "trade" ? "매매" : x === "watch" ? "관망" : null));
      } else if (name === "원칙지킴") {
        if (typeof v !== "boolean") throw new Error("「원칙지킴」 은 true 또는 false 입니다");
        add(name, "followedRules", v);
      } else throw new Error(`「${name}」 은 쓸 수 없는 항목입니다. 쓸 수 있는 것: ${JOURNAL_FIELDS.join(", ")}`);
    }
    const r = await commit({ area: "journal", what: `${date} 일지 ${mode === "append" ? "덧붙임" : "바꿔 씀"} (${names.join(", ")})`, cells }, dry);
    if (!dry) {
      const saved = await entryOf(date);
      if (saved) void freezeDay(kiwoom(), saved).catch(() => undefined);
    }
    return r;
  });

export async function riverDays(limit: number, date?: string) {
  const d = (await load()).days;
  return Object.keys(d).filter((k) => !date || k === date).sort().reverse().slice(0, limit).map((k) => ({ date: k, ...d[k] }));
}
export const riverJournalWrite = (dateIn: string, items: Record<string, unknown>, trades: RiverTrade[] | null, mode: "append" | "replace", dry: boolean) =>
  oneByOne(async () => {
    const date = dateOk(dateIn);
    const names = Object.keys(items);
    if (!names.length) throw new Error(`적을 항목이 없습니다. 쓸 수 있는 것: ${RIVER_FIELDS.join(", ")}`);
    const before = copy((await load()).days[date] ?? null);
    const fields = { ...(before?.fields ?? {}) };
    for (const name of names) {
      if (!(RIVER_FIELDS as readonly string[]).includes(name)) throw new Error(`「${name}」 은 없는 항목입니다. 쓸 수 있는 것: ${RIVER_FIELDS.join(", ")}`);
      const v = items[name];
      if (typeof v !== "string" || !v.trim()) throw new Error(`「${name}」 에 적을 글이 비어 있습니다`);
      const next = mode === "append" && fields[name] ? `${fields[name]}\n${v.trim()}` : v.trim();
      if (next.length > 4000) throw new Error(`「${name}」 이 4,000자를 넘습니다(${next.length}자)`);
      fields[name] = next;
    }
    /* 매매를 못 읽었으면(null) 지난 박제를 지킨다 — 「매매 없음」으로 덮으면 거짓이 된다 */
    const after: RiverDay = { at: new Date().toISOString(), fields, trades: trades ?? before?.trades ?? [] };
    const show = (d: RiverDay | null) => (d ? names.map((k) => `${k}: ${d.fields[k] ?? "없음"}`).join("\n") : "없음");
    return commit({ area: "riverJournal", what: `${date} 리버 일지 (${names.join(", ")})`, cells: [{ kind: "riverJournal", key: date, label: `${date} 리버 일지`, before, after, show: [show(before), show(after)] }], notes: trades ? undefined : ["그날 매매를 못 읽어 매매 목록은 새로 담지 않았습니다"] }, dry);
  });

/** 시황보드에 쪽지를 붙인다. 붙어 있는 것을 고치거나 떼지는 않는다. 한 줄 요약은 바꿔 쓴다 */
export const boardWrite = (dateIn: string, notes: { side: string; cat: string; text: string }[], summary: string, dry: boolean) =>
  oneByOne(async () => {
    const date = dateOk(dateIn);
    const b = await boardOf(date);
    if (!notes.length && !summary) throw new Error("쪽지나 한줄요약 중 하나는 있어야 합니다");
    if (notes.length > 20 || b.notes.length + notes.length > 200) throw new Error("쪽지는 한 번에 20개, 하루 200개까지입니다");
    const cells: Cell[] = notes.map((x) => {
      if (x.side !== "호재" && x.side !== "악재") throw new Error("구분은 호재 또는 악재입니다");
      const cats = BOARD_CATS as readonly string[];
      if (x.cat && !cats.includes(x.cat)) throw new Error(`분류는 ${cats.join(", ")} 중 하나입니다`);
      const text = `${stamp()} ${x.text.trim()}`;
      if (!x.text.trim() || text.length > 500) throw new Error("쪽지 내용은 1~480자입니다");
      const id = newId("rv");
      const after: BoardNote = { id, side: x.side === "호재" ? "pos" : "neg", text, color: "yellow", category: x.cat || "기타" };
      return { kind: "boardNote", key: `${date}|${id}`, label: `${date} 시황보드 ${x.side}`, before: null, after, show: ["없음", text] };
    });
    if (summary) {
      if (summary.length > 300) throw new Error("한줄요약은 300자까지입니다");
      cells.push({ kind: "boardSummary", key: date, label: `${date} 시황 한줄요약`, before: b.summary, after: summary });
    }
    return commit({ area: "journal", what: `${date} 시황보드 ${notes.length ? `쪽지 ${notes.length}개` : ""}${notes.length && summary ? "·" : ""}${summary ? "한줄요약" : ""}`, cells }, dry);
  });

export const routineCheck = (dateIn: string, label: string, done: boolean, dry: boolean) =>
  oneByOne(async () => {
    const date = dateOk(dateIn);
    const items = await listItems();
    const q = label.replace(/\s/g, "");
    const full = items.filter((i) => i.label.replace(/\s/g, "") === q);
    const hit = full.length ? full : q ? items.filter((i) => i.label.replace(/\s/g, "").includes(q)) : [];
    if (hit.length !== 1) throw new Error(`「${label}」 ${hit.length ? "에 걸리는 루틴이 여럿입니다" : "루틴이 없습니다"}. 있는 것: ${items.map((i) => i.label).join(" / ")}`);
    const key = `${date.replace(/-/g, "")}|${hit[0].id}`;
    const before = (await readCell("routine", key)) as RoutineCheck | null;
    const was = before?.done === true;
    const after = was === done ? before : done ? { done: true, at: new Date().toISOString(), note: before?.note ?? "" } : before?.note.trim() ? { ...before, done: false } : null;
    return commit({ area: "routine", what: `${date} 「${hit[0].label}」 ${done ? "했음" : "안 했음"}`, cells: [{ kind: "routine", key, label: hit[0].label, before, after, show: [was ? "했음" : "안 했음", done ? "했음" : "안 했음"] }] }, dry);
  });

/** 신호등이 채우고 비우는 그룹 — 넣어도 다음 동기화가 덮는다. 현미경은 12/30 벤티지가 열었다 */
const LOCKED = [SUPER_GROUP, CROSS_GROUP];
/** 새로 만들 이름 — 줄바꿈·# 을 털고 길이를 본다 */
function newName(v: string, max: number): string {
  const s = v.replace(/^#/, "").replace(/\s+/g, " ").trim();
  if (!s || s.length > max) throw new Error(`새 이름은 1~${max}자입니다`);
  return s;
}
const names = (xs: Stock[]) => xs.map((x) => x.name).join(", ");
function limits(action: string, stocks: Stock[]) {
  if (!stocks.length) throw new Error("종목을 적어 주세요");
  if (action === "빼기" && stocks.length > MAX_REMOVE) throw new Error(`빼기는 한 번에 ${MAX_REMOVE}개까지입니다(${stocks.length}개를 적었습니다)`);
  if (stocks.length > MAX_ADD) throw new Error(`한 번에 ${MAX_ADD}개까지입니다`);
}

export const watchlistEdit = (action: string, stocks: Stock[], group: string, from: string, priceOf: (code: string) => Promise<number>, dry: boolean, create = false) =>
  oneByOne(async () => {
    limits(action, stocks);
    const groups = await listGroups();
    const cells: Cell[] = [];
    if (create && group && action !== "빼기" && !groups.includes(group)) {
      group = newName(group, 20);
      if (!groups.includes(group)) cells.push({ kind: "watchGroup", key: group, label: `새 그룹 「${group}」`, before: null, after: true, show: ["없음", "만듦"] });
      groups.push(group);
    }
    for (const g of [group, from])
      if (g) {
        if (!groups.includes(g)) throw new Error(`「${g}」 그룹이 없습니다. 새로 만들려면 create_new=true. 있는 그룹: ${groups.join(", ")}`);
        if (LOCKED.includes(g)) throw new Error(`「${g}」 그룹은 신호등이 자동으로 채우는 자리라 손댈 수 없습니다`);
      }
    const items = (await listWatchlist()).filter((w) => !w.divider);
    const put = (s: Stock, before: WatchItem | null, after: WatchItem | null) => cells.push({ kind: "watch", key: s.code, label: `${s.name}(${s.code})`, before: copy(before), after, show: [before?.groups ?? "관심종목에 없음", after?.groups ?? "관심종목에서 뺌"] });
    const reorder = (w: WatchItem, gs: string[]): WatchItem => ({ ...w, groups: gs, ...(w.order ? { order: Object.fromEntries(Object.entries(w.order).filter(([g]) => gs.includes(g))) } : {}) });
    for (const s of stocks) {
      const w = items.find((x) => x.code === s.code) ?? null;
      if (action === "추가") {
        const g = group || DEFAULT_GROUP;
        if (w) put(s, w, w.groups.includes(g) ? copy(w) : reorder(w, [...w.groups, g]));
        else put(s, null, { code: s.code, name: s.name, addedAt: new Date().toISOString(), addedPrice: await priceOf(s.code), memo: "", groups: [g] });
        continue;
      }
      if (!w) throw new Error(`${s.name} 은 관심종목에 없습니다`);
      if (action === "그룹이동") {
        if (!group) throw new Error("옮길 그룹을 적어 주세요");
        const free = w.groups.filter((g) => !LOCKED.includes(g));
        const src = from || (free.length === 1 ? free[0] : "");
        if (!src) throw new Error(`${s.name} 은 ${w.groups.join("·")} 에 들어 있습니다. 어디서 옮길지 이전그룹에 적어 주세요`);
        if (!w.groups.includes(src)) throw new Error(`${s.name} 은 「${src}」 그룹에 없습니다`);
        put(s, w, src === group ? copy(w) : reorder(w, [...new Set(w.groups.map((g) => (g === src ? group : g)))]));
      } else if (action === "빼기") {
        if (group && !w.groups.includes(group)) throw new Error(`${s.name} 은 「${group}」 그룹에 없습니다`);
        const held = w.groups.filter((g) => LOCKED.includes(g));
        if (!group && held.length) throw new Error(`${s.name} 은 「${held.join("·")}」 에도 들어 있어 통째로 뺄 수 없습니다. 그룹을 적으면 그 그룹에서만 뺍니다`);
        const left = group ? w.groups.filter((g) => g !== group) : [];
        put(s, w, left.length ? reorder(w, left) : null);
      } else throw new Error("동작은 추가, 빼기, 그룹이동 중 하나입니다");
    }
    if (action === "빼기" || action === "그룹이동") {
      const next = items.map((w) => { const c = cells.find((x) => x.kind === "watch" && x.key === w.code); return c ? (c.after as WatchItem | null) : w; }).filter((w): w is WatchItem => w !== null);
      for (const g of new Set(items.flatMap((w) => w.groups)))
        if (!next.some((w) => w.groups.includes(g))) throw new Error(`그러면 「${g}」 그룹이 통째로 비게 됩니다. 비우는 것은 앱에서만 할 수 있습니다`);
    }
    return commit({ area: "watchlist", what: `${names(stocks)} ${action}${group ? ` (${group})` : ""}`, cells }, dry);
  });

/** 전광판 레이블·내 태그 — 종목을 넣고 뺀다. `create` 면 없는 이름을 새로 만든다. 지우는 것은 앱에서만 */
export const bucketEdit = (area: "signboard" | "themes", action: string, bucket: string, stocks: Stock[], dry: boolean, create = false) =>
  oneByOne(async () => {
    limits(action, stocks);
    if (action !== "추가" && action !== "빼기") throw new Error("동작은 추가 또는 빼기입니다");
    const all: { id: string; name: string; codes: string[] }[] =
      area === "signboard" ? (await loadSignboard(kiwoom())).pages.flatMap((p) => p.sections.map((s) => ({ id: s.id, name: s.label, codes: s.codes }))) : await listThemes();
    const q = bucket.replace(/^#/, "").replace(/\s/g, "").toLowerCase();
    const plain = (x: { name: string }) => x.name.replace(/\s/g, "").toLowerCase();
    const full = all.filter((x) => plain(x) === q);
    const near = q ? all.filter((x) => plain(x).includes(q)) : [];
    if (create && !full.length) {
      if (action !== "추가") throw new Error("새로 만들 때 동작은 추가입니다");
      const name = newName(bucket, area === "signboard" ? 80 : 30);
      const codes = stocks.map((s) => s.code);
      const board = area === "signboard";
      return commit(
        {
          area,
          what: `새 ${board ? "레이블" : "태그"} 「${name}」 (${names(stocks)})`,
          cells: [{ kind: board ? "newLabel" : "newTheme", key: board ? newId("").slice(-12) : newId("ct"), label: `새 ${board ? "레이블" : "태그"} 「${name}」`, before: null, after: board ? { label: name, codes } : { name, codes }, show: ["없음", `${codes.length}종목 — ${names(stocks)}`] }],
          notes: near.length ? [`비슷한 이름이 이미 있습니다: ${near.map((x) => x.name).join(", ")}`] : undefined,
        },
        dry,
      );
    }
    const hit = full.length ? full : near;
    if (hit.length !== 1) throw new Error(`「${bucket}」 ${hit.length ? "에 걸리는 것이 여럿입니다" : "은 없습니다. 새로 만들려면 create_new=true"}. ${hit.length ? "걸린 것" : "있는 것"}: ${(hit.length ? hit : all).map((x) => x.name).join(", ")}`);
    const t = hit[0];
    const set = new Set(stocks.map((s) => s.code));
    if (action === "빼기") {
      const no = stocks.filter((s) => !t.codes.includes(s.code));
      if (no.length) throw new Error(`「${t.name}」 에 없는 종목입니다: ${names(no)}`);
    }
    const after = action === "추가" ? [...new Set([...t.codes, ...set])] : t.codes.filter((c) => !set.has(c));
    if (!after.length) throw new Error(`그러면 「${t.name}」 이 통째로 비게 됩니다. 비우는 것은 앱에서만 할 수 있습니다`);
    if (area === "signboard" && after.length > 80) throw new Error("레이블 하나에 80종목까지입니다");
    const changed = stocks.filter((s) => (action === "추가" ? !t.codes.includes(s.code) : true));
    return commit(
      {
        area,
        what: `「${t.name}」 ${names(stocks)} ${action}`,
        cells: [{ kind: area === "signboard" ? "signboard" : "theme", key: t.id, label: `${t.name}${changed.length ? ` — ${names(changed)} ${action}` : ""}`, before: [...t.codes], after, show: [`${t.codes.length}종목`, `${after.length}종목`] }],
        notes: area === "themes" && action === "추가" ? ["시총 1,000억 미만 종목은 담겨도 태그 등락률과 화면에는 안 나옵니다"] : undefined,
      },
      dry,
    );
  });

export const memoWrite = (s: Stock, text: string, mode: "append" | "replace", dry: boolean) =>
  oneByOne(async () => {
    const body = text.trim();
    if (!body) throw new Error("메모 내용이 비어 있습니다");
    if (body.length > 3000) throw new Error("메모는 3,000자까지입니다");
    const full = `${stamp()} ${body}`;
    const label = `${s.name}(${s.code}) 메모`;
    const show = (n: StockNote | null): unknown => (n ? n.text : "없음");
    if (mode === "replace") {
      const old = (await listNotes(s.code)).notes[0];
      if (!old) throw new Error(`${s.name} 에는 바꿀 메모가 없습니다. append 로 새로 적으세요`);
      const after = { ...old, text: full };
      return commit({ area: "memo", what: `${s.name} 가장 최근 메모 바꿔 씀`, cells: [{ kind: "memo", key: `${s.code}|${old.id}`, label, before: copy(old), after, show: [show(old), show(after)] }] }, dry);
    }
    /* 번호와 그때 가격은 저장 함수가 붙인다 — 값을 받아 와서 같은 칸으로 다룬다 */
    const id = newId("nt");
    const q = dry || (await load()).switches.memo !== true ? { price: 0, changeRate: 0 } : await priceNow(kiwoom(), s.code);
    const after: StockNote = { id, at: new Date().toISOString(), ...q, text: full };
    return commit({ area: "memo", what: `${s.name} 메모 새로 적음`, cells: [{ kind: "memo", key: `${s.code}|${id}`, label, before: null, after, show: ["없음", full] }] }, dry);
  });

export const settingsUpdate = (group: string, item: string, value: unknown, dry: boolean) =>
  oneByOne(async () => {
    const all = await settingsOf(group);
    if (!Object.hasOwn(all, item)) throw new Error(`「${group}」 에서 바꿀 수 있는 항목이 아닙니다. 있는 것: ${Object.entries(all).map(([k, s]) => `${k} (${ruleText(s.rule)})`).join(", ")}`);
    const s = all[item];
    const after = checkValue(item, s.rule, value);
    if (group === "신호등" && (item === "초록_점수" || item === "노랑_점수")) {
      const c = await signal.getConfig();
      const [g, y] = item === "초록_점수" ? [after as number, c.yellowAt] : [c.greenAt, after as number];
      if (y >= g) throw new Error(`노랑 점수(${y})는 초록 점수(${g})보다 낮아야 합니다`);
    }
    return commit({ area: "settings", what: `${group} › ${item}`, cells: [{ kind: "setting", key: `${group}|${item}`, label: `${group} › ${item}`, before: copy((await s.get()) ?? null), after }], notes: [`허용 범위: ${ruleText(s.rule)}`, ...(group === "J레이더" ? ["J레이더 조건은 지금 신호등 채점에도 그대로 쓰입니다"] : [])] }, dry);
  });

export const tradePlanWrite = (s: Stock, p: { side: string; qty: number; price: number; stop: number; reason: string }, dry: boolean) =>
  oneByOne(async () => {
    if (p.side !== "매수" && p.side !== "매도") throw new Error("방향은 매수 또는 매도입니다");
    if (!Number.isInteger(p.qty) || p.qty < 1 || p.qty > 1_000_000) throw new Error("수량은 1~1,000,000 정수입니다");
    for (const [k, v] of [["가격", p.price], ["손절선", p.stop]] as const) if (!Number.isFinite(v) || v <= 0 || v > 100_000_000) throw new Error(`${k}은 0보다 큰 원 단위 값입니다`);
    if (p.side === "매수" && p.stop >= p.price) throw new Error("매수 계획의 손절선은 가격보다 낮아야 합니다");
    const reason = p.reason.trim();
    if (!reason || reason.length > 1000) throw new Error("이유를 1~1,000자로 적어 주세요");
    const plan: TradePlan = { id: newId("pl"), at: new Date().toISOString(), by: AUTHOR, code: s.code, name: s.name, side: p.side, qty: p.qty, price: p.price, stop: p.stop, reason };
    const line = `${p.side} ${p.qty.toLocaleString("ko-KR")}주 · ${p.price.toLocaleString("ko-KR")}원 · 손절 ${p.stop.toLocaleString("ko-KR")}원 · ${reason}`;
    return commit({ area: "plan", what: `${s.name} ${p.side} 계획`, cells: [{ kind: "plan", key: plan.id, label: `${s.name}(${s.code})`, before: null, after: plan, show: ["없음", line] }], notes: ["계획표에 적기만 합니다. 주문은 나가지 않고 주문창과도 이어지지 않습니다"] }, dry);
  });
