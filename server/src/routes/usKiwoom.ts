import { Router } from "express";
import type { KiwoomClient } from "../kiwoomClient.js";
import { usKiwoomDetail } from "../usKiwoomDetail.js";
import { usRich } from "../usRich.js";

/**
 * 키움 미국주식.
 *
 * 문서(344시트)를 전수 확인해 보니 미국주식 TR 이 130개 있고, 한투·야후로는 못 하던
 * 호가·체결내역·시가총액·업종이 다 있다.
 *
 * ## ✅ 2026-08-25 — **내 계정으로 실제로 된다** (첫 실측)
 *
 * 문서에 있다는 것과 내 계정으로 된다는 것은 다른 말이라 탐침만 만들어 두고 있었다.
 * NVDA(ND)로 둘 다 쐈고 정상 응답을 받았다:
 *
 *   `usa20100` — 시총(`mac`)·상장주식수·52주 고저+날짜·연중 고저·**프리장 시고저**
 *                (`pre_open/high/low_pric` — 야후·한투가 안 주던 값)·
 *                **진짜 업종**(`lg_inds_cd` IT / `sm_inds_cd` 반도체 및 반도체장비)·
 *                환율(`base_exrt` 1384.10)
 *   `usa20101` — 필드 90개: 10호가 전체 + 거래대금(`trde_prica`) +
 *                **회전율**(`trde_tern_rt`) + 전일비 거래량(`pre_trde_rt`) + 호가시각
 *
 * 가격은 국내 TR 처럼 **부호가 등락 표시**다(`-209.4600` = 하락 중 209.46).
 * 쓰는 쪽에서 절댓값을 취해야 한다.
 *
 * ## 방향 — **교체가 아니라 증설이다**
 *
 * 한투가 주는 것(시간외 가격·야간선물·목표주가)은 키움에 없다 — 그건 그대로 둔다.
 * 키움만 주는 것(호가·업종·프리장 OHLC·회전율·실시간 FE)을 **얹는다.**
 * 로드맵은 TODO H절: ① 상세에 usa20100 세부 → ② 미국 호가창 → ③ 실시간 FE(228·290).
 *
 * ⚠️ 거래소 구분(`stex_tp`)이 **필수**다 — NA: AMEX, ND: NASDAQ, NY: NYSE.
 * 종목만 주면 안 되고 어느 거래소인지 같이 줘야 한다.
 */
export function createUsKiwoomRouter(client: KiwoomClient): Router {
  const router = Router();

  const MRKCOND = "/api/us/mrkcond";

  /**
   * 세부 한 덩어리 — 해외 상세 화면이 쓴다.
   * 거래소는 `usExchanges.json` 에서 자동으로 푼다(미국이 아니면 `unsupported`).
   */
  router.get("/detail/:symbol", async (req, res, next) => {
    try {
      res.json(await usKiwoomDetail(client, req.params.symbol));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 풍부한 상세 (2026-09-07 밤) — 키움 추가 필드·업종·동종·SEC 재무·야후 의견/실적/보유/내부자·뉴스·국내 연동.
   * 조각마다 따로 실패한다(`missing`). `?summary=1` 이면 뉴스 한글 요약(하루 1회 캐시)까지.
   */
  router.get("/rich/:symbol", async (req, res, next) => {
    try {
      res.json(await usRich(client, req.params.symbol, { summary: req.query.summary === "1" }));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 키움 미국 순위 (2026-12-06) — 시세분석(해외)의 두 탭.
   *
   *   `kind=gap&sort=0|3`   usa24290 주간거래 괴리율 상위 — 0 상승률 · 3 하락율.
   *                         12/07(한국 11:00)부터 21:00~04:00 ET 가 공식 야간장(주간거래)이 된다.
   *                         ⚠️ 이 TR 만 stex_tp 가 1 NYSE · 2 AMEX · 3 NASDAQ (usa20540 과 순서가 다르다) — 전체(0)만 쓴다.
   *   `kind=kw&qry=1|2|3&unit=1|2|3`  usa20880 키움 고객 매수·매도·순매수 상위 (일·주·월)
   *
   * 키움 조회 예산 — 조합마다 60초 캐시, 같은 조합 동시 요청은 하나로 묶는다.
   * 값은 명세 기준(부호 = 등락 표시, USD 소수 넷째 자리). 괴리율(`dispty_rt`)은 명세에 단위가 없다 — % 로 보고 실측 뒤 확인.
   */
  const rankCache = new Map<string, { at: number; p: Promise<unknown> }>();
  const sNum = (v: unknown): number | null => {
    const s = String(v ?? "").replace(/[,\s]/g, "");
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };
  const sAbs = (v: unknown) => {
    const n = sNum(v);
    return n === null ? null : Math.abs(n);
  };
  const STEX: Record<string, string> = { ND: "NASDAQ", NY: "NYSE", NA: "AMEX" };
  router.get("/rank", async (req, res, next) => {
    try {
      const kind = req.query.kind === "kw" ? "kw" : "gap";
      const sort = req.query.sort === "3" ? "3" : "0";
      const qry = ["1", "2", "3"].includes(String(req.query.qry)) ? String(req.query.qry) : "3";
      const unit = ["1", "2", "3"].includes(String(req.query.unit)) ? String(req.query.unit) : "1";
      const key = kind === "gap" ? `gap:${sort}` : `kw:${qry}:${unit}`;
      const hit = rankCache.get(key);
      if (!hit || Date.now() - hit.at > 60_000) {
        const p = (async () => {
          type R = Record<string, unknown>;
          const { data } =
            kind === "gap"
              ? await client.request<R>("/api/us/rkinfo", "usa24290", {
                  stex_tp: "0", inds_cd: "000", inds_cls_tp: "0", stk_tp: "0", stk_cnd: "0",
                  pric_cnd: "0", trde_qty_tp: "0", trde_prica_cnd: "0", sort_tp: sort,
                })
              : await client.request<R>("/api/us/rkinfo", "usa20880", { qry_tp: qry, dt_unit_tp: unit });
          const list = Array.isArray(data.result_list) ? (data.result_list as R[]) : [];
          const rows = list
            .map((r, i) => ({
              rank: sNum(kind === "gap" ? r.rank : r.kw_high_rank) ?? i + 1,
              symbol: String(r.stk_cd ?? "").trim(),
              name: String(r.stk_nm ?? "").trim() || String(r.stk_enm ?? "").trim(),
              exchange: STEX[String(r.stex_tp ?? "").trim()] ?? String(r.stex_tp ?? "").trim(),
              price: sAbs(r.cur_prc),
              rate: sNum(r.flu_rt),
              regClose: sAbs(r.reg_close_pric),
              regDiff: sNum(r.reg_pre),
              gap: sNum(r.dispty_rt),
              strength: sAbs(r.cntr_str),
              time: String(r.cntr_tm ?? "").trim() || null,
              rankMove: kind === "kw" ? { sig: String(r.kw_high_rank_sig ?? ""), by: sAbs(r.kw_high_rank_hl) } : null,
            }))
            .filter((r) => r.symbol);
          return { kind, at: new Date().toISOString(), rows };
        })();
        rankCache.set(key, { at: Date.now(), p });
        p.catch(() => rankCache.delete(key));
      }
      res.json(await rankCache.get(key)!.p);
    } catch (err) {
      next(err);
    }
  });

  /** 미국주식 현재가 종목정보 (usa20100) */
  router.get("/quote/:symbol", async (req, res, next) => {
    try {
      const stex = String(req.query.stex ?? "ND").toUpperCase();
      const { data } = await client.request<Record<string, unknown>>(MRKCOND, "usa20100", {
        stex_tp: stex,
        stk_cd: String(req.params.symbol).toUpperCase(),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  /** 미국주식 10호가 (usa20101) */
  router.get("/orderbook/:symbol", async (req, res, next) => {
    try {
      const stex = String(req.query.stex ?? "ND").toUpperCase();
      const { data } = await client.request<Record<string, unknown>>(MRKCOND, "usa20101", {
        stex_tp: stex,
        stk_cd: String(req.params.symbol).toUpperCase(),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
