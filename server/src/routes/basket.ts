import { Router } from "express";
import { basketJob, basketStale, loadBasketReport, refreshBasketReport } from "../basketTrack.js";

/**
 * 추적기 — 바구니별 성적 (2026-11-30).
 *
 * 화면은 **구워 둔 작은 파일만** 읽는다. 다시 재는 일(50MB 표본 훑기)은 따로
 * 눌러야 돌고, 그동안 화면은 옛 값을 그대로 보여 준다 — 빈 화면보다 낫다.
 */
export function createBasketRouter(): Router {
  const router = Router();

  router.get("/", async (_req, res, next) => {
    try {
      const [report, stale] = await Promise.all([loadBasketReport(), basketStale()]);
      res.json({ report, stale, job: basketJob() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/job", (_req, res) => {
    res.json(basketJob());
  });

  /** 다시 재기. `force=1` 이면 표본이 그대로여도 다시 센다 */
  router.post("/run", (req, res) => {
    if (basketJob().status === "running") {
      res.status(409).json({ error: "이미 재는 중입니다." });
      return;
    }
    void refreshBasketReport(req.query.force === "1" || req.body?.force === true);
    res.json({ ok: true, job: basketJob() });
  });

  return router;
}
