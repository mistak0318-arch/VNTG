import { getCreed, setCreed } from "../journalCreed.js";
import { BOARD_CATS, BOARD_COLORS, boardDates, boardOf, draftBoard, saveBoard, validDate } from "../journalBoard.js";
import { Router } from "express";
import { freezeDay, shotSvg, validShotKey } from "../journalShots.js";
import type { KiwoomClient } from "../kiwoomClient.js";
import { trackTrades } from "../tradeTrack.js";
import { diaryOfDay, ordersOfDay, summarize } from "../journalOrders.js";
import {
  MISTAKE_TAGS,
  MOOD_TAGS,
  REASON_TAGS,
  SELL_TAGS,
  WATCH_TAGS,
  journalStats,
  listEntries,
  listEntriesGraded,
  removeEntry,
  saveEntry,
  prevDayReview,
  journalPositions,
  journalSellFills,
  journalRounds,
  journalWindows,
  captureContext,
} from "../tradeJournal.js";

/** 복기 노트 */
export function createJournalRouter(client: KiwoomClient): Router {
  const router = Router();

  /*
   * **시황보드** (2026-12-17) — `/:date` 꼴 라우트보다 **먼저** 둔다(「board」가 날짜로 읽히지 않게).
   */
  router.get("/board", async (_req, res, next) => {
    try {
      res.json({ dates: await boardDates(), colors: BOARD_COLORS, categories: BOARD_CATS });
    } catch (err) {
      next(err);
    }
  });
  router.get("/board/:date", async (req, res, next) => {
    try {
      if (!validDate(req.params.date)) {
        res.status(400).json({ error: "날짜 형식이 아닙니다 (YYYY-MM-DD)" });
        return;
      }
      res.json(await boardOf(req.params.date));
    } catch (err) {
      next(err);
    }
  });
  /* AI 초안 — 그날 데일리 리포트를 나눠 붙인다. 누른 만큼만 돈다 */
  router.post("/board/:date/ai", async (req, res, next) => {
    try {
      if (!validDate(req.params.date)) {
        res.status(400).json({ error: "날짜 형식이 아닙니다 (YYYY-MM-DD)" });
        return;
      }
      res.json(await draftBoard(req.params.date));
    } catch (err) {
      if (err instanceof Error) {
        res.status(422).json({ error: err.message });
        return;
      }
      next(err);
    }
  });
  router.put("/board/:date", async (req, res, next) => {
    try {
      if (!validDate(req.params.date)) {
        res.status(400).json({ error: "날짜 형식이 아닙니다 (YYYY-MM-DD)" });
        return;
      }
      res.json(await saveBoard(req.params.date, req.body ?? {}));
    } catch (err) {
      next(err);
    }
  });

  router.get("/", async (_req, res, next) => {
    try {
      res.json({
        /* 열 때 밀린 예측을 채점한다 — 채점할 게 없으면 조회 0회 (2026-08-27) */
        entries: await listEntriesGraded(client, 90),
        stats: await journalStats(),
        mistakeTags: MISTAKE_TAGS,
        moodTags: MOOD_TAGS,
        reasonTags: REASON_TAGS,
        sellTags: SELL_TAGS,
        watchTags: WATCH_TAGS,
      });
    } catch (err) {
      next(err);
    }
  });

  router.put("/", async (req, res, next) => {
    try {
      await saveEntry(client, req.body ?? {});
      const entries = await listEntries(90);
      res.json({ entries, stats: await journalStats() });
      /* 차트 박제는 답을 보낸 뒤에 — 키움 조회 때문에 「저장 중…」이 길어지면 안 된다 */
      const saved = entries.find((e) => e.date === req.body?.date);
      if (saved) void freezeDay(client, saved).catch(() => undefined);
    } catch (err) {
      next(err);
    }
  });

  /** 그날 차트 한 장 (2026-12-23) — 얼린 일봉으로 그린 이미지. journalShots.ts 머리말 */
  router.get("/shot/:date/:key", async (req, res, next) => {
    try {
      const key = req.params.key.toUpperCase();
      if (!validDate(req.params.date) || !validShotKey(key)) {
        res.status(400).json({ error: "날짜나 종목이 잘못됐습니다" });
        return;
      }
      const svg = await shotSvg(client, await listEntries(2000), {
        date: req.params.date,
        key,
        name: typeof req.query.name === "string" ? req.query.name.slice(0, 40) : undefined,
        light: req.query.theme === "light",
        narrow: req.query.w === "s",
        after: req.query.after === "1",
      });
      res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=60");
      res.send(svg);
    } catch (err) {
      next(err);
    }
  });

  /*
   * 내 판단 추적 — **`/:date` 보다 먼저 등록해야 한다.**
   * 아래 delete 는 `:date` 를 쓰지만 get 이 하나라도 `/:something` 이 되면
   * 「track」이 날짜로 읽힌다. 신호등 라우터에서 그걸로 한 번 당했다.
   */
  /**
   * 11번 「오늘의 주문·체결」 — 지금 로그에서 바로 (2026-09-10). 저장본과 별개로, 화면이
   * 열릴 때 그날 것을 다시 본다. `POST /orders/sync` 는 그날 저널에 박아 둔다(주문 메뉴의
   * 「복기 노트에 담기」).
   */
  router.get("/orders", async (req, res, next) => {
    try {
      const date =
        typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      const [rows, diary] = await Promise.all([ordersOfDay(date), diaryOfDay(date, client)]);
      res.json({ date, rows, summary: summarize(rows), diary });
    } catch (err) {
      next(err);
    }
  });
  router.post("/orders/sync", async (req, res, next) => {
    try {
      const date =
        typeof req.body?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
          ? req.body.date
          : new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      const entries = await saveEntry(client, { date });
      const e = entries.find((x) => x.date === date);
      res.json({ date, count: e?.orders?.length ?? 0, summary: summarize(e?.orders ?? []) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/track", async (req, res, next) => {
    try {
      const days = Number(req.query.days) || undefined;
      res.json(await trackTrades(client, { days }));
    } catch (err) {
      next(err);
    }
  });

  /*
   * **전일 매매복기** (2026-11-25) — 어제 산 것이 오늘 어떻게 됐나.
   * `:date` 보다 **위**에 둔다. 아래에 두면 `/prev-review` 가 날짜로 잡힌다.
   */
  /** 내 종목 현황 — 보유/정리 + 어제 대비 변화 (2026-11-25) */
  router.get("/positions", async (req, res, next) => {
    try {
      const date = String(req.query.date ?? "") || new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      /*
       * 판 줄의 성적을 **같이 싣는다** (2026-11-30). 창구를 따로 내면 화면이 한 번 더
       * 부르는데, 둘 다 같은 노트 파일 하나만 읽으므로 나눌 이유가 없다.
       */
      const [pos, sells] = await Promise.all([journalPositions(date, client), journalSellFills(date)]);
      res.json({ ...pos, sells });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **종목 한 생애** (2026-11-30) — 처음 산 날부터 전량 판 날까지 한 덩어리.
   * `:date` 보다 **위**에 둔다. 아래에 두면 `/rounds` 가 날짜로 잡힌다.
   */
  router.get("/rounds", async (req, res, next) => {
    try {
      const upto = String(req.query.date ?? "") || undefined;
      res.json({ rounds: await journalRounds(upto) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 구간별 매매·수익 현황 (2026-11-27). `:date` 보다 **위**에 둔다.
   */
  router.get("/windows", async (req, res, next) => {
    try {
      const date = String(req.query.date ?? "") || new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      res.json({ windows: await journalWindows(date, client) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **아직 저장 안 한 날의 시장** (2026-11-27 — 벤티지: "저장하고 나면 코스피 코스닥 이런거
   * 지수현황 보이는데 처음에 기록할때도 보일 수 있게").
   *
   * 저장할 때 박제하는 것과 **같은 함수**(`captureContext`)를 부른다. 두 벌로 만들면
   * 적을 때 본 숫자와 박힌 숫자가 달라지는 날이 반드시 온다.
   * 전부 대시보드 섹션 캐시라 신선하면 조회가 0 이다.
   */
  router.get("/context", async (req, res, next) => {
    try {
      const date = String(req.query.date ?? "") || new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      res.json({ date, context: await captureContext(client, date) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/prev-review", async (req, res, next) => {
    try {
      const date = String(req.query.date ?? "") || new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      res.json(await prevDayReview(date, client));
    } catch (err) {
      next(err);
    }
  });

  /*
   * **#매일읽기** (2026-11-25) — 내 원칙·매수전략·매도전략. 복기 노트 안에서 매일 읽는다.
   * `:date` 보다 위에 둔다(아래면 `/creed` 가 날짜로 잡힌다).
   */
  router.get("/creed", async (_req, res, next) => {
    try {
      res.json(await getCreed());
    } catch (err) {
      next(err);
    }
  });
  router.put("/creed", async (req, res, next) => {
    try {
      res.json(await setCreed(String((req.body as { text?: string })?.text ?? "")));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:date", async (req, res, next) => {
    try {
      await removeEntry(req.params.date);
      res.json({ entries: await listEntries(90), stats: await journalStats() });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
