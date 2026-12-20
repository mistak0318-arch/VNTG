import { Router } from "express";
import type { KiwoomClient } from "../kiwoomClient.js";
import { JR_DEFAULT } from "../jRadarEngine.js";
import {
  addHold,
  getBacktest,
  getConfig,
  holdViews,
  removeHold,
  resetConfig,
  saveConfig,
  scanRadar,
  startBacktest,
} from "../jRadar.js";

/** J레이더 (2026-12-20) — 판정은 jRadarEngine, 재료·파일은 jRadar. 조회 0회 */
export function createJRadarRouter(client: KiwoomClient): Router {
  const router = Router();

  router.get("/config", async (_req, res, next) => {
    try {
      res.json({ cfg: await getConfig(), defaults: JR_DEFAULT });
    } catch (err) {
      next(err);
    }
  });

  router.put("/config", async (req, res, next) => {
    try {
      res.json({ cfg: await saveConfig(req.body ?? {}), defaults: JR_DEFAULT });
    } catch (err) {
      next(err);
    }
  });

  router.post("/config/reset", async (_req, res, next) => {
    try {
      res.json({ cfg: await resetConfig(), defaults: JR_DEFAULT });
    } catch (err) {
      next(err);
    }
  });

  /* 옛 신호등(세대 6) vs J — 실전 나란히 성적 (2026-12-21) */
  router.get("/duel", async (_req, res, next) => {
    try {
      const { duelSummary } = await import("../signalDuel.js");
      res.json(await duelSummary());
    } catch (err) {
      next(err);
    }
  });

  router.get("/scan", async (req, res, next) => {
    try {
      res.json(await scanRadar(client, { force: req.query.force === "1" }));
    } catch (err) {
      next(err);
    }
  });

  router.get("/backtest", async (_req, res, next) => {
    try {
      res.json(await getBacktest());
    } catch (err) {
      next(err);
    }
  });

  router.post("/backtest", async (req, res, next) => {
    try {
      res.json(await startBacktest(client, Number(req.body?.days ?? 160)));
    } catch (err) {
      next(err);
    }
  });

  router.get("/hold", async (_req, res, next) => {
    try {
      res.json({ rows: await holdViews(client) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/hold", async (req, res, next) => {
    try {
      await addHold(req.body ?? {});
      res.json({ rows: await holdViews(client) });
    } catch (err) {
      const msg = (err as Error).message;
      if (/필요|이상/.test(msg)) {
        res.status(400).json({ error: msg });
        return;
      }
      next(err);
    }
  });

  router.delete("/hold/:code", async (req, res, next) => {
    try {
      await removeHold(String(req.params.code));
      res.json({ rows: await holdViews(client) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
