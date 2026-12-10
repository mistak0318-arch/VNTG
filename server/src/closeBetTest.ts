import type { KiwoomClient } from "./kiwoomClient.js";
import { loadBars, type DayBar } from "./dailyCloses.js";
import { getMarketSnapshot } from "./marketSnapshot.js";

/**
 * **종배 테스트** (2026-12-11 — 벤티지: "종가 베팅 여러 가지 고를 수 있게 해놨잖아. 그 종목에 내가 몇 개를 골라.
 * 그런 다음에 종배 테스트에 집어넣어. … 전날 얘가 종배했을 때 이익을 할 수 있는지 없는지 그걸 테스트하는 탭").
 *
 * 종목마다 세 가지를 낸다.
 *   ① **이번 종배** — 고른 날 정규장 종가에 샀다면, 다음날 시가·고가·저가·종가(또는 지금)에 몇 %인가.
 *   ② **최근 n일 종배 성적** — 매일 종가에 사서 다음날 판 성적(모든 날).
 *   ③ **「강한 날」만** — 그날 +3%↑ 이고 거래량이 20일 평균 2배↑ 였던 날만. 종가 베팅 후보가 되는 날과 닮은 날.
 *
 * 재료는 **우리 일봉 원장(`DayBar`)** — 정규장 종가(`c`)가 박혀 있다. ka10081 은 애프터 종가를 주므로 쓰지 않는다
 * ([[krx-close-vs-afterhours]]). 키움 조회 0건. 오늘 봉이 아직 원장에 없으면 시세 스냅샷(몇 분 늦을 수 있음)으로 「지금」을 채운다.
 */

export interface BetTrade {
  /** 산 날 YYYYMMDD */
  d: string;
  entry: number;
  /** 판 날 — 없으면 아직 다음날이 안 왔다 */
  nd: string | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  /** 다음날이 오늘이고 아직 원장에 없어서 「지금 값」으로 채웠다 */
  live: boolean;
}

export interface BetStats {
  n: number;
  /** 다음날 시가가 산 값보다 높았던 비율(%) */
  openWin: number;
  openAvg: number;
  /** 다음날 고가 — 「잘 팔았다면」의 상한 */
  highAvg: number;
  /** 다음날 고가가 +2% 이상 닿은 비율(%) */
  high2: number;
  lowAvg: number;
  closeWin: number;
  closeAvg: number;
}

export interface BetTestRow {
  code: string;
  name: string;
  /** 고른 날의 종배 — 고른 날이 없거나 원장에 없으면 null */
  pick: BetTrade | null;
  /** 고른 날 종가가 아직 안 났다(장중에 고름) — 지금 값으로 산 셈 */
  pickPending: boolean;
  all: BetStats;
  strong: BetStats;
  /** 최근 거래들(최신 먼저, 최대 days) — 화면의 작은 표 */
  recent: (BetTrade & { strong: boolean; rate: number | null })[];
  bars: number;
}

const pct = (a: number | null, b: number) => (a === null || !(b > 0) ? null : Math.round(((a - b) / b) * 10000) / 100);

function stats(ts: BetTrade[]): BetStats {
  const ok = ts.filter((t) => t.open !== null && !t.live);
  const n = ok.length;
  const avg = (f: (t: BetTrade) => number | null) => {
    const v = ok.map(f).filter((x): x is number => x !== null);
    return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 100) / 100 : 0;
  };
  const win = (f: (t: BetTrade) => number | null, th = 0) =>
    n ? Math.round((ok.filter((t) => (f(t) ?? -1e9) > th).length / n) * 1000) / 10 : 0;
  const o = (t: BetTrade) => pct(t.open, t.entry);
  const h = (t: BetTrade) => pct(t.high, t.entry);
  const l = (t: BetTrade) => pct(t.low, t.entry);
  const c = (t: BetTrade) => pct(t.close, t.entry);
  return { n, openWin: win(o), openAvg: avg(o), highAvg: avg(h), high2: win(h, 2 - 1e-9), lowAvg: avg(l), closeWin: win(c), closeAvg: avg(c) };
}

function kstYmd(ms = Date.now()): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

export async function closeBetTest(
  client: KiwoomClient,
  picks: { code: string; name: string; date: string }[],
  days = 60,
): Promise<{ at: number; today: string; rows: BetTestRow[] }> {
  const today = kstYmd();
  const got = await getMarketSnapshot(client).catch(() => null);
  /* 오늘 09:00 뒤에 찍힌 스냅샷만 「지금」으로 — 새벽엔 어제(애프터) 값이라 오늘 결과로 오해한다 */
  const snapKst = got ? new Date(got.at + 9 * 3600_000) : null;
  const snap =
    got && got.traded && snapKst && snapKst.toISOString().slice(0, 10).replace(/-/g, "") === today && snapKst.getUTCHours() >= 9 ? got : null;
  const rows: BetTestRow[] = [];
  for (const p of picks) {
    const bars: DayBar[] = (await loadBars(p.code).catch(() => [])).filter((b) => b.c > 0 && b.o > 0);
    const s = snap?.byCode.get(p.code);
    /* 오늘 봉이 원장에 없으면 지금 값으로 한 봉 덧댄다 — 시·고·저는 모르니 지금 값만 */
    const live = s && s.price > 0 && (bars.length === 0 || bars[bars.length - 1].d < today) ? { d: today, price: s.price } : null;

    const trades: (BetTrade & { strong: boolean; rate: number | null })[] = [];
    /* 전부 센다 — 담은 날이 성적 기간보다 오래돼도 찾게. 성적은 아래에서 최근 days 만 */
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i];
      const nb = bars[i + 1];
      /* 강한 날 — 그날 +3%↑ & 거래량이 앞 20일 평균의 2배↑ */
      const prev = bars[i - 1];
      const rate = prev && prev.c > 0 ? Math.round(((b.c - prev.c) / prev.c) * 10000) / 100 : null;
      const w = bars.slice(Math.max(0, i - 20), i);
      const avgV = w.length ? w.reduce((x, y) => x + (y.v || 0), 0) / w.length : 0;
      const strong = rate !== null && rate >= 3 && avgV > 0 && b.v >= avgV * 2;
      if (nb) {
        trades.push({ d: b.d, entry: b.c, nd: nb.d, open: nb.o, high: nb.h, low: nb.l, close: nb.c, live: false, strong, rate });
      } else if (live) {
        trades.push({ d: b.d, entry: b.c, nd: live.d, open: null, high: null, low: null, close: live.price, live: true, strong, rate });
      } else {
        trades.push({ d: b.d, entry: b.c, nd: null, open: null, high: null, low: null, close: null, live: false, strong, rate });
      }
    }

    /* 고른 날 */
    let pick: BetTrade | null = null;
    let pickPending = false;
    if (p.date) {
      /* 그날 봉이 없으면(주말·휴일에 담음) 그 뒤 첫 거래일 종가에 산다 */
      const hit = trades.find((t) => t.d === p.date) ?? trades.find((t) => t.d > p.date);
      if (hit) pick = hit;
      else if (live && p.date <= today) {
        /* 오늘 고른 것 — 정규장 종가가 아직이면 지금 값을 산 값으로 친다(장 마감 뒤엔 원장에 들어와 확정된다) */
        pick = { d: today, entry: live.price, nd: null, open: null, high: null, low: null, close: null, live: true };
        pickPending = true;
      }
    }
    rows.push({
      code: p.code,
      name: p.name || s?.name || p.code,
      pick,
      pickPending,
      all: stats(trades.slice(-days)),
      strong: stats(trades.slice(-days).filter((t) => t.strong)),
      recent: trades.slice(-days).reverse(),
      bars: bars.length,
    });
  }
  return { at: Date.now(), today, rows };
}
