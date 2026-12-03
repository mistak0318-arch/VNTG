import { newsFeed } from "../newsFeed.js";
import { readTriage, serverPicks } from "../askNews.js";
import { Router } from "express";
import { listThemes } from "../customThemes.js";
import { getFinance } from "../dartFinance.js";
import { estimatePerform } from "../estimatePerform.js";
import { quarterFinance } from "../quarterFinance.js";
import { peekSnapshot } from "../marketSnapshot.js";
import { breakingNews, fetchNewsSpan, getDisclosures, newsCounts, searchNews, sectorNews } from "../newsDisclosure.js";
import { mainNews, naverNews, type NaverCat } from "../naverMainNews.js";
import { newsBody, newsLeads, newsThumbs } from "../newsLead.js";
import { activeMeasures, collectorStatus, kstDate, recentNotices } from "../krxNotices.js";
import { stockStatus } from "../stockStatus.js";
import { stockEvents } from "../hantooSchedule.js";
import { hantooNews } from "../hantooNews.js";
import { listWatchlist } from "../watchlist.js";
import { getKiwoomGroupStocks, listKiwoomGroups } from "../kiwoomWatchlist.js";
import type { KiwoomClient } from "../kiwoomClient.js";

/**
 * 질의 하나가 네이버 호출 하나다. 종목을 무한정 넣으면 하루 할당량이 녹는다.
 * 관심종목이 우선이고, 남는 자리만 내 테마 종목으로 채운다.
 */
const MAX_STOCK_QUERIES = 12;

/**
 * 어느 종목으로 뉴스를 검색할까.
 *
 * **내가 실제로 보고 있는 종목**이어야 한다. 분야별 질의(「코스피 마감 시황」 등)는
 * 개별 기업 기사를 거의 못 잡아서, 그것만으로는 「쓸 만한 걸 퍼온다」는 느낌이 안 났다.
 *
 * 두 곳을 정해 두고 그 순서로 채운다.
 *   1. **관심종목 (AI_HTS)** — 내가 직접 담은 것
 *   2. **키움_HTS 첫 번째 그룹** — 키움에서 늘 맨 앞에 두는 그 묶음
 *
 * 자리가 남으면 내 테마 구성종목으로 채운다. 「위주로」이지 「만」은 아니다.
 */
async function mineQueryNames(
  client: KiwoomClient,
  watchNames: string[],
): Promise<{ names: string[]; sources: string[] }> {
  const out: string[] = [];
  const seen = new Set<string>();
  const sources: string[] = [];
  const push = (n: string) => {
    if (!n || seen.has(n)) return;
    seen.add(n);
    out.push(n);
  };

  for (const n of watchNames) push(n);
  if (out.length > 0) sources.push(`관심종목 ${out.length}`);

  // 키움 첫 번째 그룹 — 목록의 맨 앞이 늘 내가 제일 자주 보는 묶음이다
  if (out.length < MAX_STOCK_QUERIES) {
    try {
      const groups = await listKiwoomGroups(client);
      const first = groups[0];
      if (first) {
        const stocks = await getKiwoomGroupStocks(client, first.code);
        const before = out.length;
        for (const st of stocks) {
          if (out.length >= MAX_STOCK_QUERIES) break;
          push(st.name);
        }
        if (out.length > before) sources.push(`${first.name} ${out.length - before}`);
      }
    } catch {
      // 키움이 막혀도 관심종목만으로 돈다 — 뉴스가 통째로 비면 안 된다
    }
  }

  // 남는 자리만 내 테마 종목으로.
  // 코드→이름은 전종목 스냅샷에서 본다. 스냅샷이 없으면 건너뛴다
  // (뉴스 때문에 65회 조회를 유발하지 않는다).
  if (out.length < MAX_STOCK_QUERIES) {
    const snap = peekSnapshot();
    if (snap) {
      const before = out.length;
      for (const t of await listThemes().catch(() => [])) {
        for (const code of t.codes) {
          if (out.length >= MAX_STOCK_QUERIES) break;
          const name = snap.byCode.get(code)?.name;
          if (name) push(name);
        }
        if (out.length >= MAX_STOCK_QUERIES) break;
      }
      if (out.length > before) sources.push(`내 테마 ${out.length - before}`);
    }
  }

  return { names: out.slice(0, MAX_STOCK_QUERIES), sources };
}

export function createNewsRouter(client: KiwoomClient): Router {
  const router = Router();

  // 뉴스 검색 — 종목명이나 임의 키워드
  router.get("/news", async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      if (!q) {
        res.status(400).json({ error: "검색어(q)가 필요합니다." });
        return;
      }
      /*
       * 기간 (2026-12-03) — 0·없음이면 예전 그대로(최신 100건 한 장). 1~30일이면 그 기간을 덮을
       * 때까지 받고, 목록도 그 기간 것을 다 준다(최대 1,000건 — 네이버 상한).
       */
      const daysRaw = Number(req.query.days);
      const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(30, daysRaw) : 0;
      const limit = Math.min(Number(req.query.display) || 30, days ? 1000 : 100);
      // scope=all 이면 전체, 기본은 주요 언론사만
      const majorOnly = req.query.scope !== "all";
      const [items, counts, span] = await Promise.all([
        searchNews(q, { majorOnly, limit, days }),
        newsCounts(q, days),
        days ? fetchNewsSpan(q, days) : Promise.resolve(null),
      ]);
      /* 상한에 걸려 기간을 다 못 덮었으면 어디까지 덮었나 — 화면이 숨기지 않고 적는다 */
      const oldest = span?.capped
        ? span.items.reduce<string | null>((m, i) => (i.publishedAt && (!m || i.publishedAt < m) ? i.publishedAt : m), null)
        : null;
      res.json({ items, counts, span: span ? { days, capped: span.capped, oldest } : null });
    } catch (err) {
      next(err);
    }
  });

  /** 섹터별 뉴스 — 데일리 리포트용. 증시/글로벌/정책/산업/부동산으로 나눠서 준다 */
  /** 한투 뉴스창 제목 — 종목코드 달린 속보 (FHKST01011800, 2026-09-10). srno 로 다음 장, code 로 종목 */
  router.get("/hantoo-news", async (req, res, next) => {
    try {
      const srno = typeof req.query.srno === "string" && /^\d{6,24}$/.test(req.query.srno) ? req.query.srno : undefined;
      const code = typeof req.query.code === "string" && /^\d{6}$/.test(req.query.code) ? req.query.code : undefined;
      res.json(await hantooNews({ srno, code }));
    } catch (err) {
      next(err);
    }
  });
  router.get("/news/sectors", async (req, res, next) => {
    try {
      const majorOnly = req.query.scope !== "all";
      // 상한이 20이라 화면이 30을 요청해도 잘려나갔다. 읽을거리가 부족한 쪽이 더 나쁘다.
      const perSector = Math.min(Number(req.query.per) || 20, 60);
      // 관심종목이 언급된 기사를 위로 올리기 위해 종목명을 넘긴다
      const watchNames = (await listWatchlist().catch(() => [])).map((w) => w.name);

      /**
       * "내 종목" 탭에 쓸 검색어.
       * 관심종목을 먼저 넣고, 남는 자리를 내가 만든 테마의 구성종목으로 채운다.
       * 질의 하나가 네이버 호출 하나라서 상한을 둔다 (5분 캐시가 있어 반복 조회 부담은 적다).
       */
      const mine =
        req.query.mine === "0"
          ? { names: [] as string[], sources: [] as string[] }
          : await mineQueryNames(client, watchNames);
      const stockNames = mine.names;

      const sort = req.query.sort === "recent" ? "recent" : "importance";
      const out = await sectorNews({ majorOnly, perSector, watchNames, stockNames, sort });
      // 어디서 온 종목으로 검색했는지 화면에 밝힌다 — 안 밝히면 왜 이 기사가 떴는지 모른다
      res.json({ ...out, mineSources: mine.sources, mineNames: stockNames });
    } catch (err) {
      next(err);
    }
  });

  /** 속보 — [속보]·[단독]·[긴급] 머리표가 붙은 것만, 증시·기업 갈래 우선 */
  /*
   * **지금 — 뉴스와 채널을 한 줄로** (2026-11-26). 「지금의 화제」 메뉴의 첫 탭이 쓴다.
   * 둘 다 이미 다른 화면이 부르던 재료라 새로 긁는 것이 없다(`newsFeed` 머리 참고).
   */
  router.get("/news/feed", async (req, res, next) => {
    try {
      const minutes = Math.min(1440, Math.max(10, Number(req.query.minutes) || 180));
      res.json(await newsFeed(minutes));
    } catch (err) {
      next(err);
    }
  });

  /*
   * **화제 솎기** (2026-12-02) — 미니PC 클로드가 `ask\out	riage.json` 에 써 둔 판정.
   *
   * 서버는 **기다리지 않는다.** 파일이 없거나 90분보다 낡으면 `null` 이고, 화면은 띠만
   * 빼고 목록을 그대로 그린다. AI 가 멈춰도 화면이 멈추면 안 된다.
   */
  router.get("/news/triage", async (_req, res, next) => {
    try {
      /* AI 판정이 살아 있으면 그것, 아니면 서버가 고른 것 (2026-12-03 미니PC AI 뺌) */
      const ai = process.env.VNTG_ASK_AI === "1" ? await readTriage() : null;
      res.json({ triage: ai ?? (await serverPicks()) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/news/breaking", async (_req, res, next) => {
    try {
      res.json(await breakingNews());
    } catch (err) {
      next(err);
    }
  });

  /** 네이버 증권 주요뉴스 — 편집자가 고른 목록, 썸네일 포함 (5분 캐시) */
  router.get("/news/main", async (req, res, next) => {
    try {
      res.json({ items: await mainNews(Math.min(Number(req.query.size) || 20, 40)) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 네이버 뉴스 카테고리 + 페이지 (2026-08-26, 2026-09-22 개편) —
   * main 주요 · flash 속보 는 모바일 증권 API(한 쪽 20건),
   * market 증권 · company 산업·재계 · world 글로벌 경제 · estate 부동산 · money 금융 은
   * news.naver.com 경제 섹션(한 쪽 36건). 옛 PC 금융뉴스는 302 로 죽었다 — naverMainNews.ts 참고.
   */
  /** 뉴스 카드 채우기 — 본문 앞 400자 + 관련 종목 (2026-09-08). 한 쪽치 링크를 한 번에 */
  /** 기사 전문 — 시세분석 조회순위 팝업이 창 안에서 읽는다 (2026-09-09) */
  /** 기사 썸네일(og:image) — 네이버 기사만, 한 번에 60개까지 (2026-09-10) */
  router.post("/news/thumbs", async (req, res, next) => {
    try {
      const links = Array.isArray(req.body?.links)
        ? (req.body.links as unknown[]).map((l) => String(l)).filter((l) => /^https:\/\//.test(l)).slice(0, 60)
        : [];
      res.json({ thumbs: await newsThumbs(links) });
    } catch (err) {
      next(err);
    }
  });
  router.get("/news/body", async (req, res, next) => {
    try {
      const link = String(req.query.link ?? "");
      if (!/^https:\/\/n\.news\.naver\.com\//.test(link)) {
        res.json({ text: "", reason: "네이버 뉴스 링크만 본문을 읽습니다" });
        return;
      }
      res.json({ text: await newsBody(link) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/news/naver/leads", async (req, res, next) => {
    try {
      const items = Array.isArray(req.body?.items) ? (req.body.items as { link: string; title: string; summary: string }[]) : [];
      res.json({ leads: await newsLeads(items.filter((x) => typeof x?.link === "string")) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/news/naver", async (req, res, next) => {
    try {
      const cat = String(req.query.cat ?? "main") as NaverCat;
      /* money(금융)는 2026-09-22 개편 때 붙였다 — 네이버 경제 섹션 259 */
      if (!["main", "flash", "market", "company", "world", "estate", "money"].includes(cat)) {
        res.status(400).json({ error: "모르는 카테고리입니다" });
        return;
      }
      const page = Math.min(Math.max(Number(req.query.page) || 1, 1), 30);
      res.json(await naverNews(cat, page));
    } catch (err) {
      next(err);
    }
  });

  // 종목 공시 (DART)
  /**
   * KRX(KIND) 공시 (2026-09-10) — 시장조치 포함, 그날 KIND 에 오른 것 전부. `days` 최근 며칠.
   * `/krx/measures/:code` 는 지금 걸려 있는 조치(공매도 과열·투자경고…)만.
   */
  router.get("/krx/measures/:code", async (req, res, next) => {
    try {
      const [items, flags, events] = await Promise.all([
        activeMeasures(req.params.code),
        stockStatus(client, req.params.code),
        /* 한투 예탁원 일정 — 주총·합병분할·신주 상장·배당 (2026-09-10) */
        stockEvents(req.params.code).catch(() => []),
      ]);
      res.json({ items, flags, events });
    } catch (err) {
      next(err);
    }
  });
  router.get("/krx/day", async (req, res, next) => {
    try {
      const date = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : kstDate(0);
      const measures = req.query.measures === "1";
      const all = await recentNotices(60, undefined, measures);
      res.json({ date, items: all.filter((x) => x.date === date), collector: collectorStatus() });
    } catch (err) {
      next(err);
    }
  });
  router.get("/krx/:code", async (req, res, next) => {
    try {
      const days = Math.min(Number(req.query.days) || 30, 60);
      res.json({ items: await recentNotices(days, req.params.code), collector: collectorStatus() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/disclosures/:code", async (req, res, next) => {
    try {
      const days = Math.min(Number(req.query.days) || 180, 365);
      res.json({ items: await getDisclosures(req.params.code, days) });
    } catch (err) {
      next(err);
    }
  });

  /*
   * 재무제표 3년치 + 배당 (DART) + **분기 손익 (한투)**.
   *
   * DART 는 사업보고서라 마지막 줄이 작년이다 — 8월에도 작년이 마지막이라
   * "지금 벌고 있나"를 볼 수 없었다. 한투 분기를 같이 실어 보낸다.
   * 한투 키가 없거나 실패하면 분기만 빈 채로 나가고 연간은 그대로 나온다.
   */
  router.get("/finance/:code", async (req, res, next) => {
    try {
      /* 실패와 「분기가 없는 종목」은 다른 것 — 실패면 한 줄 이유를 같이 보낸다 (2026-09-23 전수검토 (나)) */
      let quartersError: string | null = null;
      const [annual, quarters, estimate] = await Promise.all([
        getFinance(req.params.code),
        quarterFinance(req.params.code, Math.min(Number(req.query.limit) || 8, 24)).catch((e: unknown) => {
          quartersError = e instanceof Error ? e.message : String(e);
          return [];
        }),
        // 160여 개 대형주만 있다 — 없으면 null 이고 그건 오류가 아니다
        estimatePerform(req.params.code).catch(() => null),
      ]);
      res.json({ ...annual, quarters, quartersError, estimate });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
