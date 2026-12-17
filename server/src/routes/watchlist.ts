import { Router } from "express";
import type { KiwoomClient } from "../kiwoomClient.js";
import { getKiwoomGroupStocks, listKiwoomGroups } from "../kiwoomWatchlist.js";
import { getMarketSnapshot } from "../marketSnapshot.js";
import { getTrackedWatchlist, invalidateTrackingCache, invalidateTracking } from "../watchTracking.js";
import {
  addGroup,
  addWatchItem,
  listGroups,
  listWatchlist,
  removeGroup,
  removeWatchItem,
  renameGroup,
  reorderGroups,
  DEFAULT_GROUP,
  reorderWatch,
  rebaseWatchItems,
  addDivider,
  toggleWatchGroup,
  updateWatchItem,
  WATCH_STATUSES,
  type WatchStatus,
} from "../watchlist.js";
import { AUTO_GROUPS, ETF_GROUP, isDivider } from "../watchlist.js";
import { getEtfInfo } from "../etfInfo.js";
import { alCode } from "../alCode.js";
import { etfAll } from "./etf.js";
import { resolveUsSymbols } from "../usNameResolve.js";
import { usFastQuotes } from "../usFastQuotes.js";
import { getStockIndex } from "../stockListCache.js";

export function createWatchlistRouter(client: KiwoomClient): Router {
  const router = Router();

  /**
   * 관심종목 통합(_AL) 시세 (2026-08-26) — 「관심종목에 NXT 값이 안 들어온다」.
   *
   * 화면 실시간 오버레이(0B)는 KRX 체결이라 NXT 프리(08:00~08:50)·애프터
   * (15:30~20:00)엔 조용하다. ka10095 는 여러 종목을 한 번에 받으므로,
   * `_AL` 로 통합 현재가·등락률만 가볍게 얹는다. 화면은 5초로 묻는다.
   */
  /*
   * **50개씩 끊고, 5초 묶고, 실패하면 지난 값** (2026-12-17 — 벤티지 전광판 캡처: 관심종목 칸에
   * 「허용된 요청 개수를 초과하였습니다[1634]」). 관심종목이 늘어(ETF 그룹만 37) ka10095 한 번에 전부
   * 실어 보냈다 — 다른 자리(cisRun·market/quotes·signboard/top)는 진작 50개씩 끊는다. 그리고 화면이
   * 여럿(관심종목 5초·전광판·마이페이지)이라 같은 조회를 5초 안에 몇 번씩 하므로 서버에서 묶는다.
   */
  let quotesShot: { at: number; quotes: Record<string, { price: number; changeRate: number }> } | null = null;
  let quotesRun: Promise<Record<string, { price: number; changeRate: number }>> | null = null;
  router.get("/quotes", async (_req, res, next) => {
    if (quotesShot && Date.now() - quotesShot.at < 5_000) {
      res.json({ quotes: quotesShot.quotes });
      return;
    }
    try {
      quotesRun ??= buildQuotes().finally(() => {
        quotesRun = null;
      });
      const quotes = await quotesRun;
      quotesShot = { at: Date.now(), quotes };
      res.json({ quotes });
    } catch (err) {
      /* 한도·지연으로 실패하면 2분 안의 지난 값을 준다 — 빈 칸보다 낫다 */
      if (quotesShot && Date.now() - quotesShot.at < 120_000) {
        res.json({ quotes: quotesShot.quotes, stale: true });
        return;
      }
      next(err);
    }
  });
  async function buildQuotes(): Promise<Record<string, { price: number; changeRate: number }>> {
    {
      const items = await listWatchlist();
      /*
       * ⚠️ **ETF 코드는 숫자가 아니다** (2026-12-02 — 벤티지가 ETF 37개를 담자마자
       * 「TIGER 반도체TOP10커버드콜」·「KODEX 전고체배터리ESS」가 **0원 0.00%** 로 떴다).
       * `0177R0`·`0209D0` 이 여기서 걸러져 시세를 못 받은 것이다.
       *
       * 바로 아래 `etf-expand` 를 오늘 아침 같은 이유로 고치면서 **이 줄을 보고 베껴
       * 썼는데 정작 원본을 안 고쳤다.** 여섯 자리 영숫자로 받는다.
       */
      const codes = [...new Set(items.map((i) => i.code).filter((c) => /^[0-9A-Z]{6}$/i.test(c)))];
      if (codes.length === 0) return {};
      const rows: Record<string, unknown>[] = [];
      for (let i = 0; i < codes.length; i += 50) {
        const { data } = await client.request<Record<string, unknown>>(
          "/api/dostk/stkinfo",
          "ka10095",
          /* `_AL` 은 숫자 6자리에만 — `0177R0_AL` 은 조회가 통째로 깨진다 (`alCode`) */
          { stk_cd: codes.slice(i, i + 50).map((c) => alCode(c)).join("|") },
        );
        if (Array.isArray(data.atn_stk_infr)) rows.push(...(data.atn_stk_infr as Record<string, unknown>[]));
      }
      const num = (v: unknown) => {
        const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
        return Number.isFinite(n) ? n : 0;
      };
      const quotes: Record<string, { price: number; changeRate: number }> = {};
      for (const r of rows) {
        const code = String(r.stk_cd ?? "").replace(/_(AL|NX)$/i, "");
        const price = Math.abs(num(r.cur_prc));
        if (code && price > 0) quotes[code] = { price, changeRate: num(r.flu_rt) };
      }
      /*
       * **개장 전엔 등락률이 0 으로 온다** (2026-09-22 — 벤티지가 07:58 관심종목 화면을 찍어 보냈다:
       * 「당일」이 70종목 전부 0.00%). ka10095 도 새 날이 시작되기 전에는 현재가=전일 종가·등락률 0 이다.
       *
       * 시황 스냅샷은 다음 개장까지 **어제 종가와 어제 등락률**을 들고 있으므로 그것으로 메운다.
       * **정확히 0 일 때만** 바꾼다 — 진짜 보합은 스냅샷도 0 이라 안 건드리고, 장중에는 같은 값이다.
       * 스냅샷은 40초 캐시라 조회가 안 는다. 같은 처방을 `rankSpec`·`ranking` 에도 넣었다.
       */
      const snap = await getMarketSnapshot(client).catch(() => null);
      if (snap) {
        for (const [code, q] of Object.entries(quotes)) {
          const s = snap.byCode.get(code);
          if (s && s.changeRate !== 0 && q.changeRate === 0) {
            q.price = Math.abs(s.price);
            q.changeRate = s.changeRate;
          }
        }
      }
      return quotes;
    }
  }

  /**
   * **ETF 펼치기** (2026-12-02 — 벤티지: "관심종목에 etf 펼치기 그룹 하나 추가해서 거기에는
   * etf 추가하면 etf 편입 종목들 아래에 쭉 나열해 줄 수 있나? 내가 키움에서 이런식으로
   * 종목을 보고있거든").
   *
   * 키움 관심종목의 그 모양이다 — 노란 띠에 「반도체 (TIGER 반도체TOP10)」, 그 아래로
   * 삼성전자·SK하이닉스… 가 현재가·등락률·거래대금과 함께 쭉.
   *
   * ## 새 그룹을 안 만들었다
   *
   * 벤티지가 「그룹 하나 추가해서」라고 했는데, **`ETF` 그룹이 이미 있고 거기 담아 두고
   * 있었다**(`AUTO_GROUPS` 의 `ETF_GROUP`, 사람이 담는 자물쇠 그룹). 새 그룹을 만들면
   * 같은 것을 두 군데서 관리하게 된다 — 있는 그룹을 **펼쳐서 보여 주는** 쪽이 맞다.
   * 그래서 이 입구는 그룹 이름을 받되 기본이 `ETF` 다.
   *
   * ## 조회를 거의 안 늘린다
   *
   * 구성종목은 **네이버**(`getEtfInfo`, 6시간 캐시, 인증 없음)라 키움 조회가 0 이고,
   * 시세는 ETF 와 구성종목을 **한 자루에 담아** ka10095 로 50개씩 끊어 부른다.
   * ETF 여섯 개면 66종목 → **두 번**이다.
   */
  router.get("/etf-expand", async (req, res, next) => {
    try {
      const group = String(req.query.group ?? "").trim() || ETF_GROUP;
      /*
       * `quotes=0` — **구성종목만** (2026-12-04). 시세분석의 펼치기는 시세를 제 조회(/rank)로 따로 받는다.
       * 여기서 또 받으면 ETF 39개 = 구성종목 400여 개 = ka10095 아홉 번이라 20초를 넘겨 통째로 실패했다
       * (벤티지 태블릿: 「키움이 20초 안에 응답하지 않았다 (ka10095)」). 키움 0회로 돌려준다.
       */
      const wantQuotes = String(req.query.quotes ?? "1") !== "0";
      /*
       * `etfs=코드,코드` — **이 ETF 들만** (2026-12-04). 관심종목 화면이 쪽을 나눠 한 쪽씩 시세를 받는다.
       * 그룹 전체(39개)를 한 번에 받으면 ka10095 아홉 번이라 20초를 넘겼다. 쪽 하나는 200종목 안 = 네 번.
       */
      const only = new Set(
        String(req.query.etfs ?? "")
          .split(",")
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean),
      );
      const items = await listWatchlist();
      /*
       * **어느 그룹이든 ETF 만 골라 펼친다** (2026-12-07 — 벤티지: "ETF 펼치기는 모든 관심 종목에서 … 그룹 새로
       * 만들어서 거기에 ETF 넣으면"). 전엔 `ETF` 그룹 하나만이라 다 ETF 라고 믿고 담긴 것을 다 펼쳤다.
       * 이제 종목과 섞인 그룹도 오므로 ETF 전체시세(ka40004, 3분 캐시)의 코드로 거른다.
       * 그 목록을 못 받으면 예전처럼 다 넘긴다 — 비-ETF 는 아래에서 「ETF 가 아닙니다」로 드러난다.
       */
      const etfSet = new Set((await etfAll(client).catch(() => [])).map((r) => r.code.toUpperCase()));
      const etfs = items
        .filter((i) => !isDivider(i.code) && (i.groups ?? []).includes(group))
        .filter((i) => etfSet.size === 0 || etfSet.has(i.code.toUpperCase()))
        .filter((i) => only.size === 0 || only.has(i.code.toUpperCase()))
        .sort((a, b) => (a.order?.[group] ?? 9999) - (b.order?.[group] ?? 9999));

      if (etfs.length === 0) {
        res.json({ group, at: new Date().toISOString(), etfs: [], empty: `「${group}」 그룹에 담긴 ETF 가 없습니다 — ETF 를 담으면 여기서 구성종목을 펼칩니다.` });
        return;
      }

      /* 구성종목 — 네이버. 한 번 받아 6시간 산다. ETF 가 아니면 `etf:false` 로 온다 */
      const infos = await Promise.all(
        etfs.map(async (e) => ({ item: e, info: await getEtfInfo(e.code).catch(() => null) })),
      );

      /* 시세는 **한 자루에** — ETF 자신과 구성종목을 같이 담아 묶음으로 부른다 */
      const wanted = new Set<string>();
      for (const { item, info } of infos) {
        /*
         * ⚠️ **ETF 코드는 숫자가 아니다** — `0091P0` 처럼 영문이 섞인다.
         * `^\d{6}$` 로 거르면 그 ETF 가 **조용히 시세 없이** 뜬다 (2026-12-02 — 벤티지:
         * "각 etf의 등락률이 안보이는게 있잖아". 노란 띠에 등락률이 빠진 게 그것이었다).
         * 같은 함정에 **네 번째**다(`etf-codes-are-not-digits`). 여섯 자리 **영숫자**로 받는다.
         */
        if (/^[0-9A-Z]{6}$/i.test(item.code)) wanted.add(item.code);
        for (const c of info?.constituents ?? []) if (/^[0-9A-Z]{6}$/i.test(c.code)) wanted.add(c.code);
      }
      const codes = [...wanted];
      const num = (v: unknown) => {
        const n = Number(String(v ?? "").replace(/[+,\s]/g, ""));
        return Number.isFinite(n) ? n : 0;
      };
      const quote = new Map<string, { price: number; rate: number; tv: number }>();
      for (let i = 0; wantQuotes && i < codes.length; i += 50) {
        const part = codes.slice(i, i + 50);
        const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
          /*
           * `_AL`(KRX+NXT 통합)은 **숫자 6자리에만** 붙는다 — `alCode` 가 그 규칙을 들고
           * 있다. 손으로 붙이면 `0091P0_AL` 이 되어 조회가 통째로 깨진다.
           */
          stk_cd: part.map((c) => alCode(c)).join("|"),
        });
        for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
          const code = String(r.stk_cd ?? "").replace(/_(AL|NX)$/i, "");
          if (!code) continue;
          const price = Math.abs(num(r.cur_prc));
          /* 거래대금은 현재가 × 거래량 어림 — ka10095 가 거래대금을 안 준다. 억으로 */
          quote.set(code, {
            price,
            rate: num(r.flu_rt),
            tv: Math.round((price * Math.abs(num(r.trde_qty))) / 1e8),
          });
        }
      }
      /*
       * 개장 전엔 등락률이 0 으로 온다 — 위 `/quotes` 와 **같은 처방**(스냅샷으로 메운다).
       * 두 화면이 같은 종목에 다른 등락률을 적으면 안 된다.
       */
      const snap = wantQuotes ? await getMarketSnapshot(client).catch(() => null) : null;
      if (snap) {
        for (const [code, q] of quote) {
          const sv = snap.byCode.get(code);
          if (sv && sv.changeRate !== 0 && q.rate === 0) {
            q.price = Math.abs(sv.price);
            q.rate = sv.changeRate;
          }
        }
      }

      /*
       * **해외 구성종목** (2026-12-07 — 벤티지: "해외 etf 종목군을 가져올 수는 없어?"). 네이버가 코드를 비우고
       * 영문 이름만 주는 줄을 미국 티커로 맞추고(`usNameResolve`, 7일 기억) 야후 spark 묶음으로 시세를 붙인다.
       * 키움 조회 0회 — 그래서 `quotes=0`(시세분석)이어도 붙인다. 시세분석은 이 값을 그대로 그린다.
       */
      const usNames = infos.flatMap(({ info }) => (info?.constituents ?? []).filter((c) => !c.code && c.name).map((c) => c.name));
      const usSym = usNames.length > 0 ? await resolveUsSymbols(usNames).catch(() => new Map<string, string>()) : new Map<string, string>();
      const usQ = usSym.size > 0 ? await usFastQuotes([...new Set(usSym.values())]).catch(() => new Map()) : new Map();

      res.json({
        group,
        at: new Date().toISOString(),
        etfs: infos.map(({ item, info }) => {
          const q = quote.get(item.code) ?? null;
          return {
            code: item.code,
            name: info?.name || item.name || item.code,
            baseIndex: info?.baseIndex ?? null,
            issuer: info?.issuer ?? null,
            fee: info?.fee ?? null,
            deviation: info?.deviation ?? null,
            price: q?.price ?? null,
            rate: q?.rate ?? null,
            tv: q?.tv ?? null,
            /* 「왜 비었나」를 숨기지 않는다 — ETF 가 아닌 것을 담았을 수도 있다 */
            error: info === null ? "구성종목을 못 받았습니다" : info.etf === false ? "ETF 가 아닙니다" : null,
            items: (info?.constituents ?? []).map((c) => {
              const sym = !c.code ? usSym.get(c.name.trim()) : undefined;
              if (sym) {
                const uq = usQ.get(sym) ?? null;
                return {
                  code: sym,
                  name: c.name,
                  weight: c.weight,
                  price: uq?.price ?? null,
                  rate: uq?.changeRate ?? null,
                  tv: null,
                  us: true,
                };
              }
              const cq = quote.get(c.code) ?? null;
              return {
                code: c.code,
                name: c.name,
                weight: c.weight,
                price: cq?.price ?? null,
                rate: cq?.rate ?? null,
                tv: cq?.tv ?? null,
              };
            }),
          };
        }),
        note: "구성종목은 네이버 상위 10종목(비중 순)입니다 — 전량이 아닙니다. 거래대금은 현재가×거래량 어림(억).",
      });
    } catch (err) {
      next(err);
    }
  });

  /** 상태 목록 — 화면이 서버와 같은 말을 쓰게 한다 */
  router.get("/statuses", (_req, res) => {
    res.json({ statuses: WATCH_STATUSES });
  });

  /**
   * 섹터 집중도 (2026-08-25) — 「다 초록인데 전부 반도체」를 잡는 안전벨트.
   *
   * 관심종목 전체와 보유 표시분의 업종 분포를 스냅샷에서 세어 준다. 신호등이
   * 종목 하나하나는 봐도 **묶음이 한 방향으로 쏠렸는지**는 아무도 안 보고 있었다.
   * 조회는 0 — 이미 있는 전종목 스냅샷과 관심종목 목록만 겹쳐 센다.
   */
  router.get("/concentration", async (_req, res, next) => {
    try {
      const [items, snap] = await Promise.all([listWatchlist(), getMarketSnapshot(client)]);
      const dist = (rows: { code: string }[]) => {
        const bySector = new Map<string, number>();
        let counted = 0;
        for (const r of rows) {
          const s = snap.byCode.get(r.code)?.sector;
          if (!s) continue;
          counted += 1;
          bySector.set(s, (bySector.get(s) ?? 0) + 1);
        }
        return {
          total: counted,
          top: [...bySector.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 4)
            .map(([sector, count]) => ({
              sector,
              count,
              pct: counted > 0 ? (count / counted) * 100 : 0,
            })),
        };
      };
      const stocks = items.filter((i) => !i.divider);
      res.json({
        all: dist(stocks),
        holding: dist(stocks.filter((i) => i.status === "holding")),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/", async (_req, res, next) => {
    try {
      res.json({ items: await listWatchlist() });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **여러 개를 한 번에 담기** (2026-12-02 — 벤티지: "관심종목 그룹 etf에 여기 종목들 좀
   * 추가해줘" + 캡처 다섯 장에 ETF 37개).
   *
   * 지금까지는 검색창에서 **하나씩** 담는 길뿐이라 37번을 눌러야 했다. 코드를 줄바꿈·
   * 쉼표·공백 아무렇게나 붙여 넣으면 한 번에 담는다.
   *
   * ⚠️ **이름은 서버가 찾는다.** 화면이 보낸 이름을 믿으면 오타가 원장에 그대로 박힌다 —
   * 종목 목록(`getStockIndex`)에서 코드로 찾고, 없으면 코드를 이름으로 쓴다(그 줄은
   * 응답의 `모름` 에 담아 화면이 말하게 한다).
   *
   * ⚠️ **ETF 코드는 숫자가 아니다** — `0167A0`·`0209D0`. 벤티지가 보낸 37개 중 **14개**가
   * 영문이 섞여 있었다. 여섯 자리 **영숫자**로 받는다([[etf-codes-are-not-digits]]).
   */
  /**
   * **지금부터 다시 재기** (2026-12-02 — 벤티지: "편입일이랑 수익률 리셋 … 지금부터
   * 재보고 싶을때가 있어서").
   *
   * 고른 종목들의 편입일·편입가를 **지금 값**으로 다시 잡는다. 값은 **서버가 받는다** —
   * 화면이 보낸 가격을 믿으면 낡은 화면의 값이 원장에 박힌다.
   *
   * 되돌릴 수 없는 일이라 응답에 **바뀐 것과 건너뛴 것**을 나눠 싣는다. 값을 못 받은
   * 종목은 안 건드린다(편입가 0 이 되면 수익률이 거짓으로 치솟는다).
   */
  router.post("/rebase", async (req, res, next) => {
    try {
      const codes = (Array.isArray(req.body?.codes) ? req.body.codes : [])
        .map((c: unknown) => String(c).trim().toUpperCase())
        .filter((c: string) => /^[0-9A-Z]{6}$/.test(c))
        .slice(0, 200);
      if (codes.length === 0) {
        res.status(400).json({ error: "종목코드가 없습니다." });
        return;
      }
      const priceOf = new Map<string, number>();
      for (let i = 0; i < codes.length; i += 50) {
        const part = codes.slice(i, i + 50);
        const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10095", {
          stk_cd: part.map((c: string) => alCode(c)).join("|"),
        });
        for (const r of (data.atn_stk_infr ?? []) as Record<string, unknown>[]) {
          const code = String(r.stk_cd ?? "").replace(/_(AL|NX)$/i, "").toUpperCase();
          const n = Number(String(r.cur_prc ?? "").replace(/[+,\s]/g, ""));
          if (code && Number.isFinite(n) && Math.abs(n) > 0) priceOf.set(code, Math.abs(n));
        }
      }
      const r = await rebaseWatchItems(codes, priceOf);
      invalidateTrackingCache();
      res.json({ ok: true, 다시잰것: r.done.length, 건너뜀: r.skipped, items: r.items });
    } catch (err) {
      next(err);
    }
  });

  router.post("/bulk-add", async (req, res, next) => {
    try {
      const group = String(req.body?.group ?? "").trim() || DEFAULT_GROUP;
      const raw = String(req.body?.codes ?? "");
      const codes = [
        ...new Set(
          raw
            .split(/[\s,;]+/)
            .map((c) => c.trim().toUpperCase())
            .filter((c) => /^[0-9A-Z]{6}$/.test(c)),
        ),
      ].slice(0, 200);
      if (codes.length === 0) {
        res.status(400).json({ error: "여섯 자리 종목코드를 찾지 못했습니다." });
        return;
      }
      const index = await getStockIndex(client).catch(() => new Map<string, { name?: string }>());
      const 모름: string[] = [];
      let 담음 = 0;
      for (const code of codes) {
        const name = String(index.get(code)?.name ?? "").trim();
        if (!name) 모름.push(code);
        await addWatchItem({ code, name: name || code, addedPrice: 0, memo: "", groups: [group] });
        담음 += 1;
      }
      res.json({ ok: true, group, 담음, 모름, codes });
    } catch (err) {
      next(err);
    }
  });

  router.post("/", async (req, res, next) => {
    try {
      const { code, name, addedPrice, memo, group, groups } = req.body ?? {};
      if (typeof code !== "string" || !code) {
        res.status(400).json({ error: "code는 필수입니다." });
        return;
      }
      /*
       * **`groups` 를 반드시 넘긴다.**
       *
       * 화면(`WatchAddSheet`)은 내가 고른 그룹들을 `groups` 배열로 보내는데,
       * 예전엔 여기서 `group` 단수만 꺼내 쓰고 배열을 **통째로 버렸다.**
       * 그래서 어느 그룹을 골라도 항상 기본 그룹으로 들어갔다.
       * `addWatchItem` 은 처음부터 둘 다 받게 돼 있었다 — 중간에서 잃어버린 것이다.
       */
      const items = await addWatchItem({
        code,
        name: typeof name === "string" ? name : code,
        addedPrice: Number(addedPrice) || 0,
        memo: typeof memo === "string" ? memo : "",
        group: typeof group === "string" ? group : undefined,
        groups: Array.isArray(groups)
          ? groups.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
          : undefined,
      });
      invalidateTrackingCache();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:code", async (req, res, next) => {
    try {
      const items = await removeWatchItem(req.params.code);
      invalidateTrackingCache();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:code", async (req, res, next) => {
    try {
      const { memo, addedPrice, group, status } = req.body ?? {};
      const items = await updateWatchItem(req.params.code, {
        memo: typeof memo === "string" ? memo : undefined,
        addedPrice: addedPrice === undefined ? undefined : Number(addedPrice),
        group: typeof group === "string" ? group : undefined,
        // 모르는 값은 watchlist 쪽에서 걸러 낸다 — 여기서 두 번 검사하면 규칙이 두 군데가 된다
        status: typeof status === "string" ? (status as WatchStatus) : undefined,
      });
      invalidateTrackingCache();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  // 키움 MTS/HTS에 등록된 관심종목 그룹 (읽기 전용)
  router.get("/kiwoom/groups", async (_req, res, next) => {
    try {
      res.json({ groups: await listKiwoomGroups(client) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/kiwoom/groups/:code", async (req, res, next) => {
    try {
      res.json({ items: await getKiwoomGroupStocks(client, req.params.code) });
    } catch (err) {
      next(err);
    }
  });

  // 마이페이지용 — 관심종목 + 수급/정배열 추적 지표
  router.get("/tracking", async (req, res, next) => {
    try {
      const force = req.query.force === "1";
      res.json({ items: await getTrackedWatchlist(client, force) });
    } catch (err) {
      next(err);
    }
  });

  // ---------------- 관심종목 그룹 ----------------

  router.get("/groups", async (_req, res, next) => {
    try {
      /*
       * **자동 그룹이 무엇인지 같이 보낸다** (2026-09-01).
       *
       * 화면이 목록을 하드코딩하면 서버가 그룹을 늘렸을 때(점수대 넷이 그랬다)
       * 화면만 모르는 상태가 된다 — 자물쇠가 안 그려지고, 사용자는 고칠 수 있는
       * 줄 알고 고치다가 서버 오류를 본다.
       */
      res.json({ groups: await listGroups(), autoGroups: AUTO_GROUPS });
    } catch (err) {
      next(err);
    }
  });

  router.post("/groups", async (req, res, next) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name : "";
      res.json({ groups: await addGroup(name) });
    } catch (err) {
      next(err);
    }
  });

  /*
   * 순서 바꾸기. `/groups/:name` 보다 **먼저** 등록해야 한다 —
   * 아래 patch 가 `:name` 을 무엇이든 받으므로 "reorder" 를 그룹 이름으로 먹어 버린다.
   */
  router.put("/groups/reorder", async (req, res, next) => {
    try {
      const order = Array.isArray(req.body?.order)
        ? (req.body.order as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      res.json({ groups: await reorderGroups(order) });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/groups/:name", async (req, res, next) => {
    try {
      const to = typeof req.body?.name === "string" ? req.body.name : "";
      res.json({ groups: await renameGroup(decodeURIComponent(req.params.name), to) });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/groups/:name", async (req, res, next) => {
    try {
      const groups = await removeGroup(decodeURIComponent(req.params.name));
      invalidateTrackingCache();
      res.json({ groups });
    } catch (err) {
      next(err);
    }
  });

  /** 그룹 하나를 넣거나 뺀다 (표에서 칩 토글) */
  /**
   * 그룹 안 **종목 순서**를 바꾼다 — 화면이 보이는 순서를 통째로 보낸다.
   *
   * ⚠️ `/:code/...` 보다 **위**에 둔다. 아래 있으면 `reorder` 가 종목코드로 먹힌다.
   */
  router.put("/reorder", async (req, res, next) => {
    try {
      const group = String(req.body?.group ?? "").trim() || DEFAULT_GROUP;
      const codes = Array.isArray(req.body?.codes) ? req.body.codes.map(String) : [];
      const items = await reorderWatch(group, codes);
      /* 순서가 바뀌었으니 추적 캐시도 버린다 — 안 그러면 새로고침에 옛 순서가 돌아온다 */
      invalidateTracking();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  /** 구분선 한 줄 넣기 — 종목 사이를 눈으로 가르는 빈 줄 */
  router.post("/divider", async (req, res, next) => {
    try {
      const group = String(req.body?.group ?? "").trim() || DEFAULT_GROUP;
      const label = String(req.body?.label ?? "").trim().slice(0, 20);
      const items = await addDivider(group, label);
      invalidateTracking();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **일괄 처리** (2026-09-01 — "관심종목이 많으니깐 편집이 힘들다").
   *
   * 42종목을 하나씩 지우려면 요청이 42번 나가고, 그때마다 파일을 읽고 쓴다.
   * 중간에 하나가 실패하면 **어디까지 됐는지도 모른다.**
   *
   * 여기서는 한 번에 받아 한 번에 쓴다. 어느 종목이 처리됐는지도 돌려준다 —
   * 「42개 눌렀는데 40개만 지워졌다」를 화면이 알 수 있어야 한다.
   *
   * ⚠️ `/:code` 라우트보다 **먼저** 등록해야 한다. 아래 있으면 "bulk" 가
   * 종목코드로 먹힌다.
   */
  router.post("/bulk", async (req, res, next) => {
    try {
      const body = req.body as {
        codes?: string[];
        /** remove = 목록에서 뺀다 · group = 그룹을 넣거나 뺀다 · status = 상태 바꾼다 */
        action?: "remove" | "group" | "status";
        group?: string;
        status?: string;
      };
      const codes = (Array.isArray(body.codes) ? body.codes : [])
        .map((c) => String(c).trim())
        .filter(Boolean)
        /* 한 번에 200개까지 — 그보다 많으면 실수로 전체를 지우는 것에 가깝다 */
        .slice(0, 200);
      if (codes.length === 0) {
        res.status(400).json({ error: "종목이 없습니다" });
        return;
      }

      const done: string[] = [];
      const failed: string[] = [];
      for (const code of codes) {
        try {
          if (body.action === "remove") {
            await removeWatchItem(code);
          } else if (body.action === "group" && typeof body.group === "string") {
            await toggleWatchGroup(code, body.group);
          } else if (body.action === "status" && typeof body.status === "string") {
            await updateWatchItem(code, { status: body.status as WatchStatus });
          } else {
            failed.push(code);
            continue;
          }
          done.push(code);
        } catch {
          failed.push(code);
        }
      }
      invalidateTrackingCache();
      /* 마지막 상태를 한 번만 읽어 돌려준다 — 화면이 다시 받을 필요가 없다 */
      res.json({ done, failed, items: await listWatchlist() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/:code/groups/:group", async (req, res, next) => {
    try {
      res.json({ items: await toggleWatchGroup(req.params.code, decodeURIComponent(req.params.group)) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
