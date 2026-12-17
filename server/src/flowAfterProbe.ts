import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { afterMarketEra } from "./marketHours.js";
import { isTradingDay } from "./tradingDay.js";

/**
 * **투자자 수급에 애프터 체결이 들어가나** (2026-09-15 — 벤티지가 선택지에서 「오늘 밤 재서 표기」를 고름).
 *
 * `ka10060`(종목별 투자자) 의 오늘 줄이 16:00~20:00 KRX 애프터 체결까지 담는지 모른다. 담으면 화면의
 * 「오늘 외인·기관」은 하루 전체이고, 안 담으면 정규장 수급이다 — 표기가 달라져야 한다.
 *
 * ## 어떻게 가르나
 *
 * 한 번만 견주면 못 가른다 — 키움 수급은 장 끝나고 **잠정치가 확정치로 한 번 바뀐다.** 그래서 네 번 찍는다:
 * 15:45(공백) · 17:00 · 18:30 · 20:05. 앞 회차와 달라진 종목 수를 회차마다 센다.
 *   · 17:00·18:30·20:05 **매번** 달라지면 → 애프터 체결이 계속 들어간다(하루 전체)
 *   · **한 번만** 뛰고 멈추면 → 확정치 반영이다(정규장 수급)
 *   · 한 번도 안 바뀌면 → 정규장 수급, 잠정치도 없다
 *
 * 대형주 셋(거래가 늘 있다)만. 조회 열두 번. health.json 에는 **개수만** — 종목·금액은 싣지 않는다.
 *
 * ⚠️ **찍은 값은 파일에 둔다** (2026-09-15 점검). 처음엔 메모리에만 두었는데 그날 17:04 배포로 서버가 다시 뜨면서
 * 15:45 기준값이 날아갔다 — 기준이 없으면 「한 번 뛰었나 계속 바뀌나」를 못 가른다. `data/flowAfterProbe.json`
 * (그날 것만).
 */
const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, "..", "data", "flowAfterProbe.json");

const CODES = ["005930", "000660", "005380"];
const SLOTS = ["15:45", "17:00", "18:30", "20:05"] as const;
type Slot = (typeof SLOTS)[number];

interface Snap {
  fgn: number;
  org: number;
  ind: number;
}

let day = "";
const taken = new Map<Slot, Map<string, Snap>>();
const errors: string[] = [];
let restored = false;

async function restore(): Promise<void> {
  if (restored) return;
  restored = true;
  try {
    const raw = JSON.parse(await readFile(FILE, "utf-8")) as { day: string; taken: Record<string, Record<string, Snap>> };
    if (raw.day !== kst().date) return;
    day = raw.day;
    for (const [slot, m] of Object.entries(raw.taken ?? {})) taken.set(slot as Slot, new Map(Object.entries(m)));
  } catch {
    /* 없으면 처음이다 */
  }
}

async function persist(): Promise<void> {
  const obj: Record<string, Record<string, Snap>> = {};
  for (const [slot, m] of taken) obj[slot] = Object.fromEntries(m);
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify({ day, taken: obj }), "utf-8");
}

function kst(): { date: string; hm: string } {
  const iso = new Date(Date.now() + 9 * 3600_000).toISOString();
  return { date: iso.slice(0, 10), hm: iso.slice(11, 16) };
}

const num = (v: unknown): number => {
  const n = Number(String(v ?? "").replace(/[+,]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

async function snapOne(client: KiwoomClient, code: string, ymd: string): Promise<Snap | null> {
  const res = await client.request<Record<string, unknown>>("/api/dostk/chart", "ka10060", {
    stk_cd: code,
    dt: ymd,
    amt_qty_tp: "2", // 수량 — 금액은 가격이 섞여 움직임을 흐린다
    trde_tp: "0",
    unit_tp: "1",
  });
  const rows = (res.data?.stk_invsr_orgn_chart ?? []) as Record<string, unknown>[];
  const r = rows.find((x) => String(x.dt ?? "").replace(/-/g, "") === ymd);
  return r ? { fgn: num(r.frgnr_invsr), org: num(r.orgn), ind: num(r.ind_invsr) } : null;
}

async function tick(client: KiwoomClient): Promise<void> {
  await restore();
  const t = kst();
  if (!afterMarketEra(t.date) || !isTradingDay()) return;
  if (t.date !== day) {
    day = t.date;
    taken.clear();
    errors.length = 0;
  }
  /* 지난 회차 중 아직 안 찍은 가장 늦은 것 — 서버가 잠깐 꺼져 있었으면 그 회차만 건너뛴다 */
  const due = [...SLOTS].reverse().find((s) => t.hm >= s);
  if (!due || taken.has(due)) return;
  const ymd = t.date.replace(/-/g, "");
  const got = new Map<string, Snap>();
  for (const code of CODES) {
    try {
      const s = await snapOne(client, code, ymd);
      if (s) got.set(code, s);
    } catch (e) {
      if (errors.length < 5) errors.push(`${due} ${e instanceof Error ? e.message : String(e)}`.slice(0, 120));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  taken.set(due, got);
  await persist().catch(() => undefined);
}

/** health.json 한 칸 — 회차마다 앞 회차와 달라진 종목 수. 종목·금액은 없다 */
export function flowAfterSnapshot(): Record<string, unknown> {
  const out: Record<string, unknown> = { day };
  let prev: Map<string, Snap> | null = null;
  for (const s of SLOTS) {
    const cur = taken.get(s);
    if (!cur) {
      out[s] = "안 찍음";
      continue;
    }
    if (!prev) {
      out[s] = `${cur.size}/${CODES.length}종목 받음 (기준)`;
    } else {
      let f = 0, o = 0, i = 0;
      for (const [code, v] of cur) {
        const p = prev.get(code);
        if (!p) continue;
        if (v.fgn !== p.fgn) f += 1;
        if (v.org !== p.org) o += 1;
        if (v.ind !== p.ind) i += 1;
      }
      out[s] = `${cur.size}/${CODES.length}종목 · 앞 회차와 달라짐 외인 ${f} · 기관 ${o} · 개인 ${i}`;
    }
    prev = cur;
  }
  if (errors.length > 0) out.오류 = errors;
  return out;
}

let timer: ReturnType<typeof setInterval> | null = null;
/**
 * **장 마감 뒤 수급 시험** (2026-12-17 — 벤티지: "오늘 투자자수급에 아래 한칸 추가해서 정규장 끝나고 3시 30분부터
 * 8시까지의 수급변화추이를 나타내주면 어때?"). 재료 후보가 둘이다:
 *   ① `ka10066` 장마감후투자자별매매요청 — 이름은 딱 맞는데 **시장 전체 목록**이고 무엇을 담는지 문서에 없다
 *   ② `ka10060` 을 거래소별(KRX 단독 · _NX · _AL)로 — 통합 − (그때까지의 값) 으로 뺄 수 있나
 * 서버가 뜨고 90초 뒤 **한 번** 불러 health.json 「장마감후시험」에 남긴다(조회 여섯 번). 대형주 둘만, 금액은 백만원 그대로.
 */
const afterTrTest: Record<string, unknown> = { 상태: "아직" };
async function runAfterTrTest(client: KiwoomClient): Promise<void> {
  afterTrTest.상태 = "도는 중";
  afterTrTest.시각 = kst().hm;
  const pickRow = (r: Record<string, unknown> | undefined) =>
    r ? { 외인: r.frgnr_invsr, 기관: r.orgn, 개인: r.ind_invsr, 거래량: r.trde_qty ?? r.acc_trde_qty, 현재가: r.cur_prc, dt: r.dt } : null;
  for (const stex of ["1", "2", "3"]) {
    try {
      const res = await client.request<Record<string, unknown>>("/api/dostk/mrkcond", "ka10066", { mrkt_tp: "000", amt_qty_tp: "1", trde_tp: "0", stex_tp: stex });
      const rows = (res.data?.opaf_invsr_trde ?? []) as Record<string, unknown>[];
      const by = (c: string) => rows.find((x) => String(x.stk_cd ?? "").replace(/_(AL|NX)$/i, "") === c);
      afterTrTest[`ka10066_stex${stex}`] = {
        줄수: rows.length,
        키: Object.keys(res.data ?? {}).join(","),
        첫줄: rows[0] ? { 코드: rows[0].stk_cd, 이름: rows[0].stk_nm, ...pickRow(rows[0]) } : null,
        하이닉스: pickRow(by("000660")),
        삼성전자: pickRow(by("005930")),
      };
    } catch (e) {
      afterTrTest[`ka10066_stex${stex}`] = `실패 ${e instanceof Error ? e.message : String(e)}`.slice(0, 160);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  const ymd = kst().date.replace(/-/g, "");
  for (const suf of ["", "_NX", "_AL"]) {
    try {
      const res = await client.request<Record<string, unknown>>("/api/dostk/chart", "ka10060", { stk_cd: `000660${suf}`, dt: ymd, amt_qty_tp: "1", trde_tp: "0", unit_tp: "1000" });
      const rows = (res.data?.stk_invsr_orgn_chart ?? []) as Record<string, unknown>[];
      afterTrTest[`ka10060_하이닉스${suf || "_KRX"}`] = pickRow(rows[0]);
    } catch (e) {
      afterTrTest[`ka10060_하이닉스${suf || "_KRX"}`] = `실패 ${e instanceof Error ? e.message : String(e)}`.slice(0, 160);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  afterTrTest.상태 = "봤다";
}
export function afterTrTestSnapshot(): Record<string, unknown> {
  return afterTrTest;
}

export function startFlowAfterProbe(client: KiwoomClient): void {
  if (timer) return;
  setTimeout(() => void runAfterTrTest(client).catch((e: Error) => (afterTrTest.상태 = `실패 ${e.message}`)), 90_000).unref?.();
  void restore(); // health.json 이 다음 틱 전에도 되살린 값을 보이게
  timer = setInterval(() => void tick(client).catch(() => undefined), 60_000);
  timer.unref?.();
}
