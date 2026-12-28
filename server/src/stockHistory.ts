import type { KiwoomClient } from "./kiwoomClient.js";
import { alCode } from "./alCode.js";
import { isForeignBroker } from "./foreignBroker.js";
import { isTradingDate } from "./tradingDay.js";
import { peekRealtime } from "./realtimeHub.js";

/**
 * **거래원 날짜별 · 프로그램 시간대별** (2026-12-28 — 클로드 연결이 종목을 앱처럼 읽게).
 *
 * 화면의 거래원 탭은 「오늘 상위 5」와 「고른 창구 하나의 일별」뿐이고, 프로그램 장중은 실시간으로 물어 둔
 * 종목만 있다. 둘 다 아무 종목이나 되게 키움 조회로 받는다 — `ka10038`(하루씩) · `ka90008`.
 * **누가 물었을 때만** 받고, 지난 날은 안 바뀌므로 한 번 받으면 다시 안 받는다.
 */

const num = (v: unknown): number => {
  const x = Number(String(v ?? "").replace(/[+,\s]/g, "").replace(/^--/, "-"));
  return Number.isFinite(x) ? x : 0;
};
const kst = () => new Date(Date.now() + 9 * 3600_000).toISOString();

export interface BrokerDay {
  date: string;
  buy: { name: string; qty: number; foreign: boolean }[];
  sell: { name: string; qty: number; foreign: boolean }[];
  /** 외국계로 보이는 창구들의 합(주) — 이름으로 가른 것이라 키움 「외국계 추정합」과 조금 다를 수 있다 */
  foreignBuy: number;
  foreignSell: number;
  /** 받은 창구 수와 그 매수·매도 합 — 전체 거래량과 맞대 보면 목록이 온전한지 안다 */
  brokers: number;
  sumBuy: number;
  sumSell: number;
  volume: number;
  /** 모든 창구가 다 왔나 — 창구 합이 그날 거래량과 맞을 때만. 당일은 일부 창구만 와서 거짓이다 */
  final: boolean;
}

const done = new Map<string, BrokerDay>();
const MAX_DONE = 6_000;

async function brokerDay(client: KiwoomClient, code: string, ymd: string, today: string): Promise<BrokerDay | null> {
  const key = `${code}:${ymd}`;
  const hit = done.get(key);
  if (hit) return hit;
  /*
   * **두 번 물어 합친다.** `qry_tp` 2 는 순매수인 창구만, 1 은 순매도인 창구만 준다(2026-12-28 실측:
   * 삼성전자 오늘 매도 1위 한국투자 384만 주가 2 에는 없었다). 한쪽만 보면 매도 상위가 틀린다.
   */
  const ask = (qry_tp: string) =>
    client.request<Record<string, unknown>>("/api/dostk/rkinfo", "ka10038", { stk_cd: alCode(code), strt_dt: ymd, end_dt: ymd, qry_tp, dt: "" });
  const [b, s] = await Promise.all([ask("2"), ask("1")]);
  const data = b.data;
  const seen = new Map<string, Record<string, unknown>>();
  for (const r of [b, s]) for (const x of Array.isArray(r.data.stk_sec_rank) ? (r.data.stk_sec_rank as Record<string, unknown>[]) : []) seen.set(String(x.mmcm_nm ?? ""), x);
  const rows = [...seen.values()]
    .map((r) => ({ name: String(r.mmcm_nm ?? "").replace(/\s+/g, ""), buy: Math.abs(num(r.buy_qty)), sell: Math.abs(num(r.sell_qty)) }))
    .filter((r) => r.name && (r.buy > 0 || r.sell > 0));
  if (rows.length === 0) return null;
  const top = (k: "buy" | "sell") =>
    [...rows].sort((a, b) => b[k] - a[k]).slice(0, 5).filter((r) => r[k] > 0).map((r) => ({ name: r.name, qty: r[k], foreign: isForeignBroker(r.name) }));
  const sum = (k: "buy" | "sell", f = false) => rows.reduce((s, r) => s + (!f || isForeignBroker(r.name) ? r[k] : 0), 0);
  const out: BrokerDay = {
    date: ymd, buy: top("buy"), sell: top("sell"), foreignBuy: sum("buy", true), foreignSell: sum("sell", true),
    brokers: rows.length, sumBuy: sum("buy"), sumSell: sum("sell"), volume: Math.abs(num(data.prid_trde_qty)), final: false,
  };
  out.final = ymd !== today && out.volume > 0 && Math.abs(out.sumBuy / out.volume - 1) < 0.005 && Math.abs(out.sumSell / out.volume - 1) < 0.005;
  /* 다 온 날만 기억한다 — 자정 직후엔 어제 것이 아직 당일 잠정값이라, 그걸 굳히면 영영 틀린 채로 남는다 */
  if (out.final) {
    done.set(key, out);
    if (done.size > MAX_DONE) done.delete(done.keys().next().value as string);
  }
  return out;
}

export async function brokerHistory(client: KiwoomClient, code: string, days: number): Promise<{ rows: BrokerDay[]; missing: string[] }> {
  const now = kst();
  const today = now.slice(0, 10).replace(/-/g, "");
  const dates: string[] = [];
  for (let i = 0; dates.length < days && i < days * 2 + 20; i += 1) {
    const d = new Date(Date.now() + 9 * 3600_000 - i * 86400_000).toISOString().slice(0, 10);
    if (!isTradingDate(d) || (i === 0 && now.slice(11, 16) < "08:00")) continue;
    dates.push(d.replace(/-/g, ""));
  }
  const rows: BrokerDay[] = [];
  const missing: string[] = [];
  /* 둘씩 — 화면 조회와 나눠 쓰는 줄이라 한꺼번에 스무 개를 쏘지 않는다 */
  for (let i = 0; i < dates.length; i += 2) {
    const part = dates.slice(i, i + 2);
    const got = await Promise.all(part.map((d) => brokerDay(client, code, d, today).catch(() => null)));
    got.forEach((g, k) => (g ? rows.push(g) : missing.push(part[k])));
  }
  return { rows, missing };
}

export interface ProgramTick {
  /** HHMMSS */
  t: string;
  price: number;
  /** 그 시각까지 누적(백만원). 가격은 앱이 쌓은 줄에는 없다(0) */
  buy: number;
  sell: number;
  net: number;
}

const progCache = new Map<string, { at: number; day: string; rows: ProgramTick[]; full: boolean }>();

export async function programByTime(client: KiwoomClient, code: string): Promise<{ day: string; rows: ProgramTick[]; full: boolean }> {
  const now = kst();
  let day = now.slice(0, 10);
  for (let i = 0; i < 15 && (!isTradingDate(day) || (i === 0 && now.slice(11, 16) < "08:00")); i += 1) {
    day = new Date(Date.parse(`${day}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
  }
  const ymd = day.replace(/-/g, "");
  const hit = progCache.get(code);
  if (hit && hit.day === ymd && Date.now() - hit.at < 60_000) return hit;
  /*
   * **앱이 쌓은 것이 먼저다** — 화면이 그리는 바로 그 줄이고 조회가 0이다. 거래가 많은 종목은 `ka90008` 이
   * 몇 초 간격으로 와서(삼성전자 200줄 = 25분) 하루를 못 채우는데, 그런 종목은 대개 앱이 쌓고 있다.
   */
  const saved = (points: { t: string; v: Record<string, string> }[]): ProgramTick[] => {
    let [maxB, maxS] = [0, 0];
    return points
      .map((p) => ({ t: p.t, price: 0, buy: Number(p.v["208"]) || 0, sell: Number(p.v["204"]) || 0, net: Number(p.v["212"]) || 0 }))
      .filter((p) => {
        /* 누적은 하루 안에서 안 준다 — 줄어든 점은 다른 줄기다 (ProgramFlowPanel 과 같은 규칙) */
        if ((p.buy === 0 && p.sell === 0 && p.net === 0) || p.buy < maxB || p.sell < maxS) return false;
        maxB = p.buy;
        maxS = p.sell;
        return true;
      });
  };
  const store = peekRealtime()?.store;
  const keep = (o: { day: string; rows: ProgramTick[]; full: boolean }) => {
    progCache.set(code, { at: Date.now(), ...o });
    if (progCache.size > 60) progCache.delete(progCache.keys().next().value as string);
    return o;
  };
  if (store && day === now.slice(0, 10)) {
    const pts = store.getSeries("0w", code);
    if (pts.length >= 2 && pts[0].t <= "090500") return keep({ day: ymd, rows: saved(pts), full: true });
  }
  const body = { amt_qty_tp: "1", stk_cd: alCode(code), date: ymd };
  const rows: ProgramTick[] = [];
  let r = await client.request<Record<string, unknown>>("/api/dostk/mrkcond", "ka90008", body);
  let full = false;
  for (let page = 1; ; page += 1) {
    const list = Array.isArray(r.data.stk_tm_prm_trde_trnsn) ? (r.data.stk_tm_prm_trde_trnsn as Record<string, unknown>[]) : [];
    for (const x of list) {
      rows.push({ t: String(x.tm ?? ""), price: Math.abs(num(x.cur_prc)), buy: Math.abs(num(x.prm_buy_amt)), sell: Math.abs(num(x.prm_sell_amt)), net: num(x.prm_netprps_amt) });
    }
    if (r.contYn !== "Y" || !r.nextKey || list.length === 0) {
      full = true;
      break;
    }
    if (page >= 30) break;
    r = await client.request<Record<string, unknown>>("/api/dostk/mrkcond", "ka90008", body, { contYn: "Y", nextKey: r.nextKey });
  }
  /* 다 못 채웠으면 지난 장 파일을 본다 — 자정이 지나 오늘 것이 비었을 때 */
  if (!full && store && day !== now.slice(0, 10)) {
    const got = await store.getSeriesOrLast("0w", code).catch(() => null);
    if (got && got.points.length >= 2 && got.day.replace(/-/g, "") === ymd && got.points[0].t <= "090500") return keep({ day: ymd, rows: saved(got.points), full: true });
  }
  return keep({ day: ymd, rows: rows.filter((x) => /^\d{6}$/.test(x.t)).sort((a, b) => a.t.localeCompare(b.t)), full });
}
