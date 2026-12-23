import { Router } from "express";
import {
  addItem,
  dayOf,
  listItems,
  monthSummary,
  removeItem,
  reorder,
  setCheck,
  streak,
  updateItem,
  verdictOf,
  type RoutineSlot,
} from "../routineStore.js";
import { CATEGORIES, quoteCounts, quoteOfDay, QUOTES, type QuoteCategory } from "../quotes/index.js";

/** 하루 루틴 — 항목 관리 + 날짜별 체크 + 그날의 명언 (2026-11-30) */
export function createRoutineRouter(): Router {
  const router = Router();

  /** 오늘(서울) `YYYYMMDD` */
  function today(): string {
    const d = new Date(Date.now() + 9 * 3600_000);
    return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  /**
   * 한 날짜에 필요한 것을 **한 번에** 준다 — 항목, 그날의 체크, 명언, 연속 일수.
   *
   * 넷으로 나눠 부르면 화면이 네 번 깜빡인다. 어차피 같이 쓸 것이라 한 줄로 묶었다.
   */
  router.get("/", async (req, res, next) => {
    try {
      const date = typeof req.query.date === "string" && /^\d{8}$/.test(req.query.date) ? req.query.date : today();
      const cat = typeof req.query.quoteCategory === "string" && CATEGORIES.includes(req.query.quoteCategory as QuoteCategory)
        ? (req.query.quoteCategory as QuoteCategory)
        : null;
      const [items, checks, s] = await Promise.all([listItems(), dayOf(date), streak(date)]);
      res.json({
        date,
        items,
        checks,
        streak: s,
        quote: quoteOfDay(date, cat),
        quoteTotal: QUOTES.length,
      });
    } catch (err) {
      next(err);
    }
  });

  /** 달력용 — 그 달의 날짜마다 「몇 개 중 몇 개」 */
  router.get("/month", async (req, res, next) => {
    try {
      const now = new Date(Date.now() + 9 * 3600_000);
      const year = Number(req.query.year) || now.getUTCFullYear();
      const month = Number(req.query.month) || now.getUTCMonth() + 1;
      if (month < 1 || month > 12) {
        res.status(400).json({ error: "월은 1~12 사이여야 합니다." });
        return;
      }
      res.json({ year, month, days: await monthSummary(year, month) });
    } catch (err) {
      next(err);
    }
  });

  /** 그날의 독한 한마디 (2026-12-23) */
  router.get("/verdict", async (req, res, next) => {
    try {
      const date = typeof req.query.date === "string" && /^\d{8}$/.test(req.query.date) ? req.query.date : today();
      res.json(await verdictOf(date));
    } catch (err) {
      next(err);
    }
  });

  /** 갈래 목록 — 명언을 한 갈래로 좁히고 싶을 때 */
  router.get("/quote-categories", (_req, res) => {
    res.json({ total: QUOTES.length, categories: quoteCounts() });
  });

  router.post("/items", async (req, res, next) => {
    try {
      const { slot, label, icon, at, memo, days, link } = req.body ?? {};
      if (!String(label ?? "").trim()) {
        res.status(400).json({ error: "할 일 이름은 비울 수 없습니다." });
        return;
      }
      res.json({
        item: await addItem({
          slot: slot as RoutineSlot,
          label: String(label),
          icon: typeof icon === "string" ? icon : undefined,
          at: typeof at === "string" && /^\d{2}:\d{2}$/.test(at) ? at : null,
          memo: typeof memo === "string" ? memo : "",
          days: Array.isArray(days) ? days.map(Number).filter((n) => n >= 0 && n <= 6) : [],
          link: typeof link === "string" && link ? link : null,
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/items/:id", async (req, res, next) => {
    try {
      const { slot, label, icon, at, memo, days, order, link, archived } = req.body ?? {};
      const item = await updateItem(req.params.id, {
        ...(slot !== undefined ? { slot: slot as RoutineSlot } : {}),
        ...(label !== undefined ? { label: String(label) } : {}),
        ...(icon !== undefined ? { icon: String(icon) } : {}),
        /* `at` 는 **null 로 지우는 것**이 뜻이 있다 — 빈 문자열도 null 로 본다 */
        ...(at !== undefined ? { at: typeof at === "string" && /^\d{2}:\d{2}$/.test(at) ? at : null } : {}),
        ...(memo !== undefined ? { memo: String(memo) } : {}),
        ...(days !== undefined ? { days: Array.isArray(days) ? days.map(Number).filter((n) => n >= 0 && n <= 6) : [] } : {}),
        ...(order !== undefined ? { order: Number(order) } : {}),
        ...(link !== undefined ? { link: link ? String(link) : null } : {}),
        ...(archived !== undefined ? { archived: Boolean(archived) } : {}),
      });
      if (!item) {
        res.status(404).json({ error: "그런 항목이 없습니다." });
        return;
      }
      res.json({ item });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 지우기. 기본은 **보관**이라 지난 기록이 살아 있다.
   * `?purge=1` 이면 기록까지 지운다 — 잘못 만든 항목용이다.
   */
  router.delete("/items/:id", async (req, res, next) => {
    try {
      await removeItem(req.params.id, req.query.purge === "1");
      res.json({ ok: true, items: await listItems() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/reorder", async (req, res, next) => {
    try {
      const { slot, ids } = req.body ?? {};
      if (!Array.isArray(ids)) {
        res.status(400).json({ error: "순서를 배열로 보내 주세요." });
        return;
      }
      res.json({ items: await reorder(slot as RoutineSlot, ids.map(String)) });
    } catch (err) {
      next(err);
    }
  });

  /** 체크 켜기·끄기, 그날의 한 줄 */
  router.post("/check", async (req, res, next) => {
    try {
      const { date, itemId, done, note } = req.body ?? {};
      if (!String(itemId ?? "")) {
        res.status(400).json({ error: "항목을 지정해 주세요." });
        return;
      }
      const d = typeof date === "string" && /^\d{8}$/.test(date) ? date : today();
      const check = await setCheck(d, String(itemId), {
        ...(done !== undefined ? { done: Boolean(done) } : {}),
        ...(note !== undefined ? { note: String(note) } : {}),
      });
      res.json({ check, checks: await dayOf(d), streak: await streak(d) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
