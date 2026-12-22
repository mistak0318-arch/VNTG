import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dropPhantomToday } from "./candleGuard.js";
import { loadBars } from "./dailyCloses.js";
import type { KiwoomClient } from "./kiwoomClient.js";
import type { JournalEntry } from "./tradeJournal.js";

/**
 * **매매일지 차트 박제** (2026-12-23).
 *
 * 벤티지: "맨위에 지수현황에는 해당일의 코스피 코스닥 차트를 일봉 기준으로 6개월치 … 매매한거 종목
 * 그것도 일봉 차트 좀 보여줘. 박제해놓게. 저장하면 이미지화 해서 저장해서 돌려볼 수 있게."
 *
 * ## 무엇을 얼리나
 *
 * 그날까지의 **봉**(6개월 + 이평선용 앞자락)을 날짜별 파일에 얼리고, 화면에는 그 봉으로 그린
 * **이미지(SVG)** 를 준다. 픽셀로 굳히지 않은 까닭: 매수·매도 표시는 노트를 고치면 따라 바뀌어야
 * 하고, 밝은 테마·어두운 테마에서 다 읽혀야 한다. 봉이 얼어 있으니 그림은 몇 년 뒤에도 같다 —
 * 액면분할로 수정주가가 바뀌어도 「그날 본 차트」가 남는다.
 *
 * ## 언제 굳나
 *
 * 장중에 저장하면 그날 봉이 덜 자랐다. 그건 `final: false` 로 두고, **장 마감 뒤 처음 볼 때**
 * 한 번 다시 얼린다. 마감 뒤에 얼린 것은 다시는 안 건드린다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, "..", "data", "journalShots");
const CHART = "/api/dostk/chart";

/** 화면에 보이는 봉 수 — 6개월 ≈ 122거래일 */
const SPAN = 122;
/** 60일선이 첫 봉부터 그려지게 앞에 더 둔다 */
const LEAD = 60;
/** 「그 뒤」에서 이어 붙이는 봉 수 */
const AFTER = 40;

/** 날짜(YYYYMMDD) · 시 · 고 · 저 · 종 · 거래량 */
type Bar = [string, number, number, number, number, number];

interface Shot {
  name: string;
  at: string;
  final: boolean;
  bars: Bar[];
}
type DayShots = Record<string, Shot>;

export interface ShotMark {
  dt: string;
  side: "buy" | "sell";
  price: number;
}

const INDEX: Record<string, { cd: string; name: string }> = {
  KOSPI: { cd: "001", name: "코스피" },
  KOSDAQ: { cd: "101", name: "코스닥" },
};

/** 차트 열쇠 — 지수 둘 또는 여섯 자리 코드(ETF 는 0091P0 처럼 글자가 섞인다) */
export function validShotKey(k: string): boolean {
  return k in INDEX || /^[0-9A-Z]{6}$/.test(k);
}

const kstNow = () => new Date(Date.now() + 9 * 3600_000).toISOString();
const today8 = () => kstNow().slice(0, 10).replaceAll("-", "");
/** 그날 봉이 다 자랐나 — 정규장 종가 정리(15:55)가 끝난 뒤로 넉넉히 */
const isFinal = (date: string) => kstNow().slice(0, 16) >= `${date}T16:30`;

const n = (v: unknown) => {
  const x = Math.abs(Number(String(v ?? "").replace(/[+,]/g, "")));
  return Number.isFinite(x) ? x : 0;
};

/* ── 봉 받기 — 같은 종목을 여러 장 그려도 조회는 한 번 ── */
const barCache = new Map<string, { at: number; p: Promise<Bar[]> }>();

async function fetchBars(client: KiwoomClient, key: string): Promise<Bar[]> {
  const idx = INDEX[key];
  const base_dt = today8();
  let raw: Record<string, unknown>[];
  if (idx) {
    const { data } = await client.request<{ inds_dt_pole_qry?: Record<string, unknown>[] }>(CHART, "ka20006", {
      inds_cd: idx.cd,
      base_dt,
    });
    raw = dropPhantomToday(data.inds_dt_pole_qry ?? []);
  } else {
    const { data } = await client.request<{ stk_dt_pole_chart_qry?: Record<string, unknown>[] }>(
      CHART,
      "ka10081",
      { stk_cd: key, base_dt, upd_stkpc_tp: "1" },
      { noAl: true },
    );
    raw = dropPhantomToday(data.stk_dt_pole_chart_qry ?? []);
  }
  const div = idx ? 100 : 1;
  /* ka10081 의 종가는 애프터가 섞인다 — 정규장 종가(DayBar.c)로 덮는다 */
  const reg = idx ? null : new Map((await loadBars(key).catch(() => [])).map((b) => [b.d, b.c]));
  return raw
    .map((r): Bar => {
      const dt = String(r.dt ?? "");
      const c = reg?.get(dt);
      return [dt, n(r.open_pric) / div, n(r.high_pric) / div, n(r.low_pric) / div, c && c > 0 ? c : n(r.cur_prc) / div, n(r.trde_qty)];
    })
    .filter((b) => /^\d{8}$/.test(b[0]) && b[4] > 0 && b[1] > 0)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function barsOf(client: KiwoomClient, key: string): Promise<Bar[]> {
  const hit = barCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.p;
  const p = fetchBars(client, key);
  barCache.set(key, { at: Date.now(), p });
  p.catch(() => barCache.delete(key));
  if (barCache.size > 40) barCache.delete(barCache.keys().next().value as string);
  return p;
}

const upTo = (bars: Bar[], date: string) => {
  const d8 = date.replaceAll("-", "");
  return bars.filter((b) => b[0] <= d8).slice(-(SPAN + LEAD));
};

/* ── 파일 — 하루에 하나. 같은 날 두 장이 동시에 쓰면 하나가 지워지므로 줄을 세운다 ── */
async function readDay(date: string): Promise<DayShots> {
  try {
    return JSON.parse(await readFile(join(DIR, `${date}.json`), "utf-8")) as DayShots;
  } catch {
    return {};
  }
}
let chain: Promise<unknown> = Promise.resolve();
function putShot(date: string, key: string, shot: Shot): Promise<void> {
  const run = chain.then(async () => {
    const day = await readDay(date);
    if (day[key]?.final) return;
    day[key] = shot;
    await mkdir(DIR, { recursive: true });
    const f = join(DIR, `${date}.json`);
    await writeFile(`${f}.tmp`, JSON.stringify(day), "utf-8");
    await rename(`${f}.tmp`, f);
  });
  chain = run.catch(() => undefined);
  return run;
}

/** 얼린 것을 준다. 없거나 덜 자란 봉이면 다시 얼린다 */
async function frozen(client: KiwoomClient, date: string, key: string, name: string): Promise<Shot> {
  const old = (await readDay(date))[key];
  if (old && (old.final || !isFinal(date))) return old;
  try {
    const bars = upTo(await barsOf(client, key), date);
    if (bars.length === 0) throw new Error("그날까지의 봉이 없습니다");
    const shot: Shot = { name, at: new Date().toISOString(), final: isFinal(date), bars };
    await putShot(date, key, shot);
    return shot;
  } catch (e) {
    if (old) return old;
    throw e;
  }
}

/** 저장할 때 — 지수 둘과 그날 매매 종목을 얼린다. 장중 저장분은 새 봉으로 갈아 끼운다 */
export async function freezeDay(client: KiwoomClient, entry: JournalEntry): Promise<void> {
  const keys = new Map<string, string>(Object.entries(INDEX).map(([k, v]) => [k, v.name]));
  for (const t of entry.trades) if (validShotKey(t.code)) keys.set(t.code, t.name);
  const day = await readDay(entry.date);
  for (const [key, name] of keys) {
    if (day[key]?.final) continue;
    try {
      const bars = upTo(await barsOf(client, key), entry.date);
      if (bars.length > 0) await putShot(entry.date, key, { name, at: new Date().toISOString(), final: isFinal(entry.date), bars });
    } catch (e) {
      console.warn(`[일지 차트] ${entry.date} ${key} 못 얼림:`, e instanceof Error ? e.message : e);
    }
  }
}

/* ── 그리기 ── */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const THEME = {
  dark: { bg: "#11161d", grid: "#232c38", text: "#e6edf3", sub: "#8b98a9", up: "#f0555f", down: "#4a8bf5" },
  light: { bg: "#ffffff", grid: "#e6e9ee", text: "#1b2430", sub: "#66717f", up: "#d92d3a", down: "#2563eb" },
} as const;
const MA = [
  { p: 5, c: "#e8a13a" },
  { p: 20, c: "#c26bd6" },
  { p: 60, c: "#35a37a" },
];
const BUY = "#ff9f1c";
const SELL = "#17b8cc";

export interface DrawOpts {
  key: string;
  name: string;
  date: string;
  bars: Bar[];
  marks: ShotMark[];
  stop?: number;
  target?: number;
  light?: boolean;
  /** 폰 — 좁은 판. 글자 크기는 같고 폭만 줄어, 작은 화면에서도 읽힌다 */
  narrow?: boolean;
  /** 아래 줄에 적을 말 — 박제 시각 등 */
  foot: string;
}

/** 봉 → SVG 한 장. 휴대폰 폭으로 줄어도 읽히게 글자를 크게 잡는다 */
export function drawShot(o: DrawOpts): string {
  const T = o.light ? THEME.light : THEME.dark;
  const W = o.narrow ? 440 : 720;
  const H = 400;
  const L = 12;
  const R = 78;
  const top = 58;
  const priceH = 238;
  const volTop = top + priceH + 12;
  const volH = 44;
  const isIdx = o.key in INDEX;
  const fmt = (v: number) =>
    isIdx ? v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : Math.round(v).toLocaleString("en-US");
  const f = (v: number) => v.toFixed(1);

  const d8 = o.date.replaceAll("-", "");
  /* 기준일(그날)이 어느 봉인가 — 휴일에 적은 일지면 바로 앞 거래일 */
  let dayIdx = -1;
  for (let i = 0; i < o.bars.length; i++) if (o.bars[i][0] <= d8) dayIdx = i;
  if (dayIdx < 0) dayIdx = o.bars.length - 1;
  const from = Math.max(0, dayIdx - SPAN + 1);
  const view = o.bars.slice(from);
  const day = o.bars[dayIdx];
  const prev = o.bars[dayIdx - 1];

  const lines = MA.map((m) => ({
    ...m,
    v: view.map((_, i) => {
      const e = from + i;
      if (e < m.p - 1) return null;
      let s = 0;
      for (let k = e - m.p + 1; k <= e; k++) s += o.bars[k][4];
      return s / m.p;
    }),
  }));

  const barHi = Math.max(...view.map((b) => b[2]));
  const barLo = Math.min(...view.map((b) => b[3]));
  const room = barHi - barLo || 1;
  /* 손절·목표선은 봉 범위에서 너무 멀면 봉이 납작해진다 — 가까울 때만 자에 넣고 긋는다 */
  const plan: { v: number; t: string; c: string }[] = [
    { v: o.stop ?? 0, t: "손절", c: T.down },
    { v: o.target ?? 0, t: "목표", c: T.up },
  ].filter((p) => p.v > 0 && p.v > barLo - room * 0.35 && p.v < barHi + room * 0.35);
  const hi = Math.max(barHi, ...plan.map((p) => p.v)) + room * 0.06;
  const lo = Math.min(barLo, ...plan.map((p) => p.v)) - room * 0.06;
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * priceH;
  const step = (W - L - R) / view.length;
  const x = (i: number) => L + step * (i + 0.5);
  const bw = Math.max(1.4, step * 0.66);
  const maxVol = Math.max(1, ...view.map((b) => b[5]));

  const s: string[] = [];
  s.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${T.bg}"/>`,
  );

  /* 머리 — 이름 · 그날 종가 · 등락률 */
  const rate = prev ? ((day[4] - prev[4]) / prev[4]) * 100 : 0;
  const rc = rate > 0 ? T.up : rate < 0 ? T.down : T.sub;
  s.push(
    `<text x="${L}" y="26" font-size="19" font-weight="700" fill="${T.text}">${esc(o.name)}<tspan dx="10" fill="${rc}">${fmt(day[4])}</tspan><tspan dx="8" font-size="16" fill="${rc}">${rate > 0 ? "+" : ""}${rate.toFixed(2)}%</tspan></text>`,
    `<text x="${W - 12}" y="46" font-size="14" text-anchor="end" fill="${T.sub}">${day[0].slice(0, 4)}.${day[0].slice(4, 6)}.${day[0].slice(6)}</text>`,
    `<text x="${L}" y="46" font-size="13">${MA.map((m, i) => `<tspan${i ? ` dx="10"` : ""} fill="${m.c}">${m.p}일선</tspan>`).join("")}</text>`,
  );

  /* 가로 눈금 넷 · 달 바뀜 세로줄 */
  const mag = 10 ** Math.floor(Math.log10((hi - lo) / 4));
  const unit = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((u) => (hi - lo) / u <= 5) ?? mag * 10;
  const lastY = y(view[view.length - 1][4]);
  for (let v = Math.ceil(lo / unit) * unit; v <= hi; v += unit) {
    s.push(`<line x1="${L}" x2="${W - R}" y1="${f(y(v))}" y2="${f(y(v))}" stroke="${T.grid}"/>`);
    /* 마지막 종가 딱지와 겹치면 숫자는 뺀다 */
    if (Math.abs(y(v) - lastY) < 17) continue;
    s.push(`<text x="${W - R + 6}" y="${f(y(v) + 4)}" font-size="13" fill="${T.sub}">${v.toLocaleString("en-US")}</text>`);
  }
  let lastLabel = -99;
  view.forEach((b, i) => {
    if (i === 0 || b[0].slice(0, 6) === view[i - 1][0].slice(0, 6)) return;
    s.push(`<line x1="${f(x(i) - step / 2)}" x2="${f(x(i) - step / 2)}" y1="${top}" y2="${volTop + volH}" stroke="${T.grid}"/>`);
    if (x(i) - lastLabel < 34 || x(i) > W - R - 20) return;
    lastLabel = x(i);
    s.push(`<text x="${f(x(i))}" y="${volTop + volH + 16}" font-size="13" fill="${T.sub}">${Number(b[0].slice(4, 6))}월</text>`);
  });

  /* 「그 뒤」가 붙은 그림이면 그날에 세로선 */
  const di = dayIdx - from;
  if (di < view.length - 1) {
    s.push(
      `<rect x="${f(x(di) + step / 2)}" y="${top}" width="${f(W - R - x(di) - step / 2)}" height="${volTop + volH - top}" fill="${T.sub}" opacity="0.1"/>`,
      `<line x1="${f(x(di))}" x2="${f(x(di))}" y1="${top - 6}" y2="${volTop + volH}" stroke="${T.sub}" stroke-dasharray="4 3"/>`,
      `<text x="${f(x(di) - 5)}" y="${top + 6}" font-size="13" text-anchor="end" fill="${T.sub}">이날</text>`,
    );
  }

  view.forEach((b, i) => {
    const up = b[4] !== b[1] ? b[4] > b[1] : i === 0 || b[4] >= view[i - 1][4];
    const c = up ? T.up : T.down;
    const t = y(Math.max(b[1], b[4]));
    const h = Math.max(1.2, Math.abs(y(b[1]) - y(b[4])));
    const vh = (b[5] / maxVol) * volH;
    s.push(
      `<line x1="${f(x(i))}" x2="${f(x(i))}" y1="${f(y(b[2]))}" y2="${f(y(b[3]))}" stroke="${c}"/>`,
      `<rect x="${f(x(i) - bw / 2)}" y="${f(t)}" width="${f(bw)}" height="${f(h)}" fill="${c}"/>`,
      `<rect x="${f(x(i) - bw / 2)}" y="${f(volTop + volH - vh)}" width="${f(bw)}" height="${f(vh)}" fill="${c}" opacity="0.55"/>`,
    );
  });
  for (const m of lines) {
    const pts = m.v.flatMap((v, i) => (v === null || v > hi || v < lo ? [] : [`${f(x(i))},${f(y(v))}`]));
    if (pts.length > 1) s.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${m.c}" stroke-width="1.4"/>`);
  }

  /* 6개월 최고·최저 */
  const hiI = view.findIndex((b) => b[2] === barHi);
  const loI = view.findIndex((b) => b[3] === barLo);
  const lab = (i: number, v: number, t: string, dy: number, c: string) => {
    const right = x(i) > (W - R) / 2;
    s.push(`<text x="${f(x(i) + (right ? -6 : 6))}" y="${f(y(v) + dy)}" font-size="13" text-anchor="${right ? "end" : "start"}" fill="${c}">${t} ${fmt(v)}</text>`);
  };
  lab(hiI, barHi, "최고", 1, T.up);
  lab(loI, barLo, "최저", 11, T.down);

  for (const p of plan) {
    s.push(
      `<line x1="${L}" x2="${W - R}" y1="${f(y(p.v))}" y2="${f(y(p.v))}" stroke="${p.c}" stroke-dasharray="6 4"/>`,
      `<text x="${L + 2}" y="${f(y(p.v) - 4)}" font-size="13" font-weight="700" fill="${p.c}">${p.t} ${fmt(p.v)}</text>`,
    );
  }

  /* 매수 ▲ 는 봉 아래, 매도 ▼ 는 봉 위. 값에는 짧은 가로줄 */
  for (const m of o.marks) {
    const i = view.findIndex((b) => b[0] === m.dt);
    if (i < 0) continue;
    const buy = m.side === "buy";
    const c = buy ? BUY : SELL;
    const px = x(i);
    const py = buy ? Math.min(y(view[i][3]) + 7, top + priceH - 10) : Math.max(y(view[i][2]) - 7, top + 10);
    const d = buy ? 1 : -1;
    s.push(`<path d="M${f(px)} ${f(py)}l6 ${10 * d}h-12z" fill="${c}" stroke="${T.bg}"/>`);
    if (m.price > 0 && m.price <= hi && m.price >= lo) {
      s.push(`<line x1="${f(px - 9)}" x2="${f(px + 9)}" y1="${f(y(m.price))}" y2="${f(y(m.price))}" stroke="${c}" stroke-width="2"/>`);
    }
  }

  /* 오른쪽 자에 마지막 종가 */
  const last = view[view.length - 1];
  const lc = last[4] >= (view[view.length - 2]?.[4] ?? last[1]) ? T.up : T.down;
  s.push(
    `<rect x="${W - R + 2}" y="${f(y(last[4]) - 10)}" width="${R - 6}" height="20" rx="3" fill="${lc}"/>`,
    `<text x="${W - R + 6}" y="${f(y(last[4]) + 5)}" font-size="13" font-weight="700" fill="#fff">${fmt(last[4])}</text>`,
    `<text x="${L}" y="${H - 8}" font-size="12" fill="${T.sub}">${esc(o.foot)}</text>`,
    o.marks.length > 0
      ? `<text x="${W - 12}" y="${H - 8}" font-size="12" text-anchor="end"><tspan fill="${BUY}">▲ 매수</tspan><tspan dx="8" fill="${SELL}">▼ 매도</tspan></text>`
      : "",
    `</svg>`,
  );
  return s.join("");
}

const stamp = (iso: string) => {
  const k = new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString();
  return `${k.slice(5, 7)}/${k.slice(8, 10)} ${k.slice(11, 16)}`;
};

/**
 * 화면이 부르는 한 장.
 *
 * 노트가 있고 그날 매매한 종목(또는 지수)이면 **얼린 것**을, 아직 저장 전이면 지금 봉으로 그린
 * 미리보기를 준다. `after` 면 그날 뒤 봉까지 이어 그린다 — 복기는 「그래서 어떻게 됐나」다.
 */
export async function shotSvg(
  client: KiwoomClient,
  entries: JournalEntry[],
  q: { date: string; key: string; name?: string; light?: boolean; narrow?: boolean; after?: boolean },
): Promise<string> {
  const entry = entries.find((e) => e.date === q.date);
  const mine = entry?.trades.filter((t) => t.code === q.key) ?? [];
  const name = INDEX[q.key]?.name ?? mine[0]?.name ?? q.name ?? q.key;
  let bars: Bar[];
  let foot: string;
  if (q.after) {
    const all = await barsOf(client, q.key);
    const d8 = q.date.replaceAll("-", "");
    const head = all.filter((b) => b[0] <= d8);
    const tail = all.slice(head.length, head.length + AFTER);
    bars = [...head.slice(-(SPAN + LEAD)), ...tail];
    foot = tail.length > 0 ? `일봉 · 이날 뒤 ${tail.length}거래일까지` : "일봉 · 이날 뒤 거래일이 아직 없습니다";
  } else if (entry && (q.key in INDEX || mine.length > 0)) {
    const shot = await frozen(client, q.date, q.key, name);
    bars = shot.bars;
    foot = `일봉 6개월 · ${stamp(shot.at)} 박제${shot.final ? "" : " (장중 — 마감 뒤 확정)"}`;
  } else {
    bars = upTo(await barsOf(client, q.key), q.date);
    foot = "일봉 6개월 · 미리보기 — 저장하면 박제됩니다";
  }
  if (bars.length === 0) throw new Error("그날까지의 봉이 없습니다");

  /* 앞서 산 자리도 같이 찍는다 — 오늘 판 종목이면 어디서 샀는지가 복기의 절반이다 */
  const marks: ShotMark[] =
    q.key in INDEX
      ? []
      : entries
          .filter((e) => q.after || e.date <= q.date)
          .flatMap((e) =>
            e.trades
              .filter((t) => t.code === q.key)
              .map((t) => ({ dt: e.date.replaceAll("-", ""), side: t.kind, price: t.price })),
          );
  const buy = [...mine].reverse().find((t) => t.kind === "buy");
  return drawShot({ key: q.key, name, date: q.date, bars, marks, stop: buy?.stop, target: buy?.target, light: q.light, narrow: q.narrow, foot });
}
