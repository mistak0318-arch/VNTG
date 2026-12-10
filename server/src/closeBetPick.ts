import type { KiwoomClient } from "./kiwoomClient.js";
import { COMMON_PARAMS } from "./rankSpecs.js";
import { getMarketSnapshot } from "./marketSnapshot.js";
import { getStockIndex } from "./stockListCache.js";
import { bare, extras, toNum } from "./rankExtras.js";
import { cumulative, samplerStatus } from "./inquirySampler.js";
import { attachPrevTv } from "./prevTradeValue.js";

/**
 * **종가 베팅 후보 고르기** (2026-12-10 — 벤티지: "종가 베팅이라는 메뉴 … 체결강도 굉장히 높았고, 회전율도
 * 좋았고, 거래량도 역대급으로 갱신됐고, 실시간 조회순위에 많이 올라왔던 종목 상위 50개씩, 신고가 20개씩.
 * 시가총액이랑 거래량 조건은 내가 설정할 수 있게끔").
 *
 * ## 재료와 조회 수 (한 바퀴 TR 8건 안팎, 90초 캐시 — 화면을 연 사람이 있을 때만)
 *
 * | 칸 | 어디서 | 조회 |
 * |---|---|---|
 * | 체결강도 | ka10027 등락률 상위(통합) 300줄의 `cntr_str` | 3 |
 * | 회전율 | **전종목 스냅샷**(이미 받는 것) — 거래대금 ÷ 시총 = 거래량 ÷ 상장주식수 | 0 |
 * | 거래량 갱신 | ka10024 250일 · 60일 갱신 | 2~4 |
 * | 조회 상위 | 1분마다 쌓는 조회순위 표본(최근 6시간) | 0 |
 * | 신고가 | ka10016 250일 신고가 | 1 |
 * | 외국인·기관 | ka90009 외국인기관매매상위(당일, 통합) — 한 응답에 외국인·기관 순매수 상위가 나란히 온다 | 1~2 |
 *
 * ⚠️ 체결강도는 **오르는 종목 300개 안에서**만 잰다 — 전종목 체결강도를 주는 순위 TR 이 없다.
 * 종배 후보는 어차피 오른 종목이라 대부분 걸리지만, 보합·하락 종목의 체결강도는 안 보인다.
 * ⚠️ 회전율은 스냅샷(장중 10분 캐시)이라 몇 분 늦다. 등락률 300 안의 종목은 그 응답의 거래량으로 새로 잰다.
 *
 * 거르기(시총·거래대금·거래량·등락률·보통주만)는 **서버가 캐시된 재료 위에서** 한다 — 조건을 바꿔도 조회가 안 는다.
 */

export interface PickRow {
  code: string;
  name: string;
  price: number;
  rate: number | null;
  /** 시가총액(억원) */
  cap: number | null;
  /** 거래대금(억원) */
  tv: number | null;
  /** 거래량(주) — 등락률·갱신 응답에 있으면 그 값, 없으면 거래대금 ÷ 현재가 어림 */
  vol: number | null;
  /** 회전율(%) */
  turn: number | null;
  strength: number | null;
  /** 거래량 갱신 — 250 이면 1년 최대, 60 이면 60일 최대 */
  volRenew: number | null;
  /** 오늘 거래량 ÷ 그 기간 최대 거래량(직전) */
  volRenewX: number | null;
  /** 조회순위 등장 횟수(표본 수 대비) */
  inqHits: number | null;
  inqBest: number | null;
  newHigh: boolean;
  /** 외국인 당일 순매수(억원) — ka90009 상위에 든 종목만 */
  forNet: number | null;
  /** 기관 당일 순매수(억원) */
  instNet: number | null;
  common: boolean;
  etf: boolean;
  mkt: string;
}

interface Raw {
  at: number;
  rows: Map<string, PickRow>;
  inqSamples: number;
  inqFrom: number | null;
}

let cache: Raw | null = null;
let building: Promise<Raw> | null = null;
const TTL = 90_000;

async function pages(
  client: KiwoomClient,
  uri: string,
  apiId: string,
  listKey: string,
  body: Record<string, unknown>,
  maxPages: number,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let contYn = "N";
  let nextKey = "";
  for (let p = 0; p < maxPages; p += 1) {
    const res = await client.request<Record<string, unknown>>(`/api/dostk/${uri}`, apiId, body, p === 0 ? {} : { contYn, nextKey });
    const got = Array.isArray(res.data[listKey]) ? (res.data[listKey] as Record<string, unknown>[]) : [];
    if (got.length === 0) break;
    out.push(...got);
    contYn = res.contYn;
    nextKey = res.nextKey;
    if (contYn !== "Y" || !nextKey) break;
  }
  return out;
}

async function build(client: KiwoomClient): Promise<Raw> {
  const [snap, index] = await Promise.all([
    getMarketSnapshot(client).catch(() => null),
    getStockIndex(client).catch(() => new Map()),
  ]);
  const rows = new Map<string, PickRow>();

  const ensure = (code: string, name: string): PickRow => {
    let r = rows.get(code);
    if (!r) {
      const s = snap?.byCode.get(code);
      const entry = index.get(code);
      const ex = extras({ cur_prc: String(s?.price ?? 0), now_trde_qty: "0", stk_cd: code }, entry);
      const cap = s?.marketCap ?? ex.cap;
      const tv = s?.tradeValue ?? null;
      r = {
        code,
        name: name || s?.name || String(entry?.name ?? code),
        price: Math.abs(s?.price ?? 0),
        rate: s ? s.changeRate : null,
        cap: cap ?? null,
        tv,
        vol: tv !== null && s && s.price > 0 ? Math.round((tv * 1e8) / Math.abs(s.price)) : null,
        turn: tv !== null && cap ? (tv / cap) * 100 : null,
        strength: null,
        volRenew: null,
        volRenewX: null,
        inqHits: null,
        inqBest: null,
        newHigh: false,
        forNet: null,
        instNet: null,
        common: ex.common,
        etf: ex.etf,
        mkt: ex.mkt,
      };
      rows.set(code, r);
    }
    return r;
  };
  /** 순위 TR 의 한 줄로 가격·거래량을 새로 덮는다(스냅샷보다 최신) */
  const freshen = (r: PickRow, src: Record<string, unknown>) => {
    const price = Math.abs(toNum(src.cur_prc) ?? 0);
    const rate = toNum(src.flu_rt);
    const qty = toNum(src.now_trde_qty) ?? toNum(src.trde_qty);
    if (price > 0) r.price = price;
    if (rate !== null) r.rate = rate;
    if (qty !== null && qty > 0) {
      r.vol = qty;
      const entry = index.get(r.code);
      if (entry?.shares) r.turn = (qty / entry.shares) * 100;
      if (price > 0) {
        const tv = Math.round((qty * price) / 1e8);
        if (r.tv === null || tv > r.tv) r.tv = tv;
      }
    }
  };

  /* 회전율 — 스냅샷 전종목 (조회 0) */
  if (snap) for (const s of snap.byCode.values()) ensure(s.code, s.name);

  const base = { ...COMMON_PARAMS, mrkt_tp: "000", stex_tp: "3" };

  /* 체결강도 — 등락률 상위 300 */
  const flu = await pages(client, "rkinfo", "ka10027", "pred_pre_flu_rt_upper", base, 3).catch(() => []);
  for (const f of flu) {
    const code = bare(f.stk_cd);
    if (!code) continue;
    const r = ensure(code, String(f.stk_nm ?? "").trim());
    freshen(r, f);
    const st = toNum(f.cntr_str);
    if (st !== null) r.strength = st;
  }

  /* 거래량 갱신 — 250일 먼저, 그다음 60일 */
  for (const cycle of [250, 60]) {
    const got = await pages(client, "stkinfo", "ka10024", "trde_qty_updt", { ...base, cycle_tp: String(cycle), trde_qty_tp: "50" }, 2).catch(() => []);
    for (const g of got) {
      const code = bare(g.stk_cd);
      if (!code) continue;
      const r = ensure(code, String(g.stk_nm ?? "").trim());
      freshen(r, g);
      if (r.volRenew === null) {
        r.volRenew = cycle;
        const prev = toNum(g.prev_trde_qty);
        const now = toNum(g.now_trde_qty);
        r.volRenewX = prev && now ? Math.round((now / prev) * 100) / 100 : null;
      }
    }
  }

  /* 신고가 — 250일 */
  const hi = await pages(
    client,
    "stkinfo",
    "ka10016",
    "ntl_pric",
    { mrkt_tp: "000", high_low_close_tp: "1", stk_cnd: "1", trde_qty_tp: "00050", crd_cnd: "0", updown_incls: "1", dt: "250", stex_tp: "3", ntl_tp: "1" },
    1,
  ).catch(() => []);
  for (const h of hi) {
    const code = bare(h.stk_cd);
    if (!code) continue;
    const r = ensure(code, String(h.stk_nm ?? "").trim());
    freshen(r, h);
    r.newHigh = true;
  }

  /*
   * 외국인·기관 — ka90009 (2026-12-10 — 벤티지: "외국인 기관 수급도 봐야겠다").
   * 한 줄에 「외국인 순매수 n위 종목」과 「기관 순매수 n위 종목」이 나란히 온다(서로 다른 종목). 금액 단위 천원(명세) → 억 = ÷1e5.
   * ⚠️ 단위는 명세 기준 — 실측 대조 전이다([[number-units-verify-by-product]]). 순위만 쓰고 금액은 참고로 보인다.
   */
  const fi = await pages(client, "rkinfo", "ka90009", "frgnr_orgn_trde_upper", { mrkt_tp: "000", amt_qty_tp: "1", qry_dt_tp: "0", stex_tp: "3" }, 2).catch(() => []);
  for (const x of fi) {
    const fc = bare(x.for_netprps_stk_cd);
    const fa = toNum(x.for_netprps_amt);
    if (fc && fa !== null && fa > 0) {
      const r = ensure(fc, String(x.for_netprps_stk_nm ?? "").trim());
      if (r.forNet === null) r.forNet = Math.round(fa / 1e3) / 100;
    }
    const oc = bare(x.orgn_netprps_stk_cd);
    const oa = toNum(x.orgn_netprps_amt);
    if (oc && oa !== null && oa > 0) {
      const r = ensure(oc, String(x.orgn_netprps_stk_nm ?? "").trim());
      if (r.instNet === null) r.instNet = Math.round(oa / 1e3) / 100;
    }
  }

  /* 조회 상위 — 표본(최근 6시간, 조회 0) */
  const inq = cumulative(6 * 60);
  for (const c of inq.rows) {
    const r = ensure(c.code, c.name);
    r.inqHits = c.hits;
    r.inqBest = c.bestRank;
  }

  return { at: Date.now(), rows, inqSamples: inq.samples, inqFrom: inq.oldestAt };
}

async function raw(client: KiwoomClient): Promise<Raw> {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (!building) {
    building = build(client)
      .then((r) => (cache = r))
      .finally(() => {
        building = null;
      });
  }
  return building;
}

export interface PickFilter {
  /** 시가총액 최소(억원) */
  minCap: number;
  /** 거래대금 최소(억원) */
  minTv: number;
  /** 거래량 최소(주) */
  minVol: number;
  /** 등락률 최소(%) — null 이면 안 건다 */
  minRate: number | null;
  /** ETF·우선주 빼기 */
  commonOnly: boolean;
}

export type CaseKey = "strength" | "turn" | "volume" | "inquiry" | "newHigh" | "foreign" | "inst";

export const CASE_SIZE: Record<CaseKey, number> = { strength: 50, turn: 50, volume: 50, inquiry: 50, newHigh: 20, foreign: 50, inst: 50 };

export async function closeBetPick(client: KiwoomClient, f: PickFilter) {
  const r = await raw(client);
  const ok = [...r.rows.values()].filter(
    (x) =>
      x.price > 0 &&
      (f.minCap <= 0 || (x.cap ?? 0) >= f.minCap) &&
      (f.minTv <= 0 || (x.tv ?? 0) >= f.minTv) &&
      (f.minVol <= 0 || (x.vol ?? 0) >= f.minVol) &&
      (f.minRate === null || (x.rate ?? -999) >= f.minRate) &&
      (!f.commonOnly || (x.common && !x.etf)),
  );
  const by = (pick: (x: PickRow) => number | null) =>
    ok.filter((x) => pick(x) !== null).sort((a, b) => (pick(b) ?? 0) - (pick(a) ?? 0) || (b.tv ?? 0) - (a.tv ?? 0));
  const cases: Record<CaseKey, string[]> = {
    strength: by((x) => x.strength).slice(0, CASE_SIZE.strength).map((x) => x.code),
    turn: by((x) => x.turn).slice(0, CASE_SIZE.turn).map((x) => x.code),
    /* 1년 갱신이 60일 갱신보다 먼저, 같은 기간 안에선 거래대금 순 */
    volume: ok
      .filter((x) => x.volRenew !== null)
      .sort((a, b) => (b.volRenew ?? 0) - (a.volRenew ?? 0) || (b.tv ?? 0) - (a.tv ?? 0))
      .slice(0, CASE_SIZE.volume)
      .map((x) => x.code),
    inquiry: ok
      .filter((x) => x.inqHits !== null)
      .sort((a, b) => (b.inqHits ?? 0) - (a.inqHits ?? 0) || (a.inqBest ?? 99) - (b.inqBest ?? 99))
      .slice(0, CASE_SIZE.inquiry)
      .map((x) => x.code),
    newHigh: by((x) => (x.newHigh ? x.tv ?? 0 : null)).slice(0, CASE_SIZE.newHigh).map((x) => x.code),
    foreign: by((x) => x.forNet).slice(0, CASE_SIZE.foreign).map((x) => x.code),
    inst: by((x) => x.instNet).slice(0, CASE_SIZE.inst).map((x) => x.code),
  };
  const used = new Set(Object.values(cases).flat());
  const picked = attachPrevTv(ok.filter((x) => used.has(x.code)));
  const st = samplerStatus();
  return {
    at: r.at,
    inqSamples: r.inqSamples,
    inqFrom: r.inqFrom,
    inqError: st.lastError,
    cases,
    rows: picked,
  };
}
