import { Router } from "express";
import { cachedReportPicks } from "../reportPicks.js";
import type { KiwoomClient } from "../kiwoomClient.js";

import { buildDigest, holidayHead, morningHead } from "../aiSummary.js";
import { buildMarketDrivers } from "../reportBuilder.js";
import { newsletterHtml } from "../newsletter.js";
import { deliverReport } from "../reportDelivery.js";
import { publishAdhoc, publishEdition } from "../reportScheduler.js";
import { listReviewable, reviewReport } from "../reportReview.js";
import {
  DEFAULT_SCHEDULE,
  currentSlot,
  getSchedule,
  saveSchedule,
} from "../reportSchedule.js";
import { latestEdition, listReports, loadReport, type EditionKey } from "../reportStore.js";
import { activeJobs, createJob, getJob, reporterFor } from "../reportProgress.js";

/**
 * 리포트 전용 라우트.
 * 웹 화면·메일·텔레그램이 모두 이 응답을 그대로 쓴다.
 */
export function createReportRouter(client: KiwoomClient): Router {
  const router = Router();

  /**
   * 다이제스트 미리보기 (2026-08-26) — **AI 를 부르지 않는다.** 발행 때 프롬프트에
   * 들어가는 시장 데이터 본문만 그대로 돌려준다. 리포트 입력을 개편할 때 실제로
   * 무엇이 들어가는지 눈으로 확인하는 용도다 (발행·발송·비용 없음).
   */
  router.get("/digest-preview", async (_req, res, next) => {
    try {
      const digest = await buildDigest(client);
      /* 조간 맨 위에 서버가 직접 적는 칸도 같이 보여 준다 */
      res.type("text/plain; charset=utf-8").send(`${holidayHead()}${await morningHead().catch(() => "")}${digest}`);
    } catch (err) {
      next(err);
    }
  });

  /** 최신 발행분이 무엇인지만 — 사이드바 N 배지가 1분마다 물어본다(파일 목록 읽기 수준) */
  router.get("/status", async (_req, res, next) => {
    try {
      const [head] = await listReports(1);
      res.json({ latest: head ? `${head.date}_${head.edition}` : null });
    } catch (err) {
      next(err);
    }
  });

  /** 오늘 시장을 움직인 것 — 강한 테마·업종과 그 이유(관련 뉴스) */
  router.get("/drivers", async (req, res, next) => {
    try {
      const topN = Math.min(Number(req.query.top) || 5, 15);
      res.json(await buildMarketDrivers(client, { topN }));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 발행된 리포트 조회. 화면은 **저장된 것만** 읽는다 (여기서 AI를 부르지 않는다).
   * 파라미터 없으면 지금 시점의 최신 판.
   */
  router.get("/published", async (req, res, next) => {
    try {
      const latest = latestEdition();
      const date = typeof req.query.date === "string" ? req.query.date : latest.date;
      const edition = (typeof req.query.edition === "string" ? req.query.edition : latest.edition) as EditionKey;

      let report = await loadReport(date, edition);

      /*
       * 판을 콕 집어 요청했는데 그 날짜에 없으면 최근 목록에서 찾아 준다.
       *
       * latestEdition() 은 새벽 시간대를 "전일"로 본다(07시 전이면 아직 조간이 안 나왔으니
       * 전날 석간이 최신이 맞다). 그런데 00:28 에 「지금 발행」하면 파일은 오늘 날짜로
       * 저장되므로, 어제 날짜에서 now-0028 을 찾다가 못 찾고 빈 화면이 됐다.
       */
      if (!report && typeof req.query.edition === "string" && !req.query.date) {
        const hit = (await listReports(30)).find((r) => r.edition === edition);
        if (hit) report = await loadReport(hit.date, hit.edition);
      }

      res.json({
        report,
        requested: { date, edition },
        editions: (await getSchedule()).slots,
        recent: await listReports(20),
      });
    } catch (err) {
      next(err);
    }
  });

  /** 수동 발행 — 아직 발행 시각이 안 됐거나 실패했을 때 쓴다 */
  router.post("/publish", async (req, res, next) => {
    try {
      const schedule = await getSchedule();
      const fallback = currentSlot(schedule, new Date())?.id ?? "midday";
      const edition = String(req.body?.edition ?? fallback);
      // 정기 발행분을 손으로 다시 만드는 것이므로 전송 여부는 그 판의 설정을 따른다
      const slot = schedule.slots.find((s) => s.id === edition);
      res.json({ report: await publishEdition(client, edition, undefined, slot?.deliver ?? false) });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 즉시 발행 — 지금 이 순간의 시장을 바로 본다.
   *
   * 정기 판과 파일을 다투면 안 되므로 `now-HHMM` 이라는 별도 id로 저장한다.
   * 조간을 눌러놓고 오후에 즉시발행을 하면 조간 파일이 오후 내용으로 덮여버리기 때문이다.
   * 시각에 따라 프롬프트(kind)를 자동으로 고른다 — 장 전이면 개장 전 브리핑이 맞다.
   */
  router.post("/publish-now", async (req, res, next) => {
    try {
      const now = new Date();
      const day = now.getDay();
      const mins = now.getHours() * 60 + now.getMinutes();
      const kind =
        day === 0 || day === 6
          ? "weekend"
          : mins < 9 * 60
            ? "morning"
            : mins < 15 * 60 + 40
              ? "intraday"
              : "closing";

      const id = `now-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
      const label = `즉시 ${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`;
      const deliver = req.body?.deliver === true;

      /*
       * 곧바로 jobId 를 돌려주고 뒤에서 돈다.
       *
       * 예전엔 이 POST 하나가 1~3분을 물고 있어서 화면이 아무것도 못 보여줬다 —
       * 멈춘 건지 도는 건지 알 수가 없었다. 스크리너·알고리즘 스캔과 같은 방식으로 맞춘다.
       */
      const { id: jobId, job } = createJob(label);
      const reporter = reporterFor(job);

      void publishAdhoc(client, { id, label, kind, deliver }, reporter)
        .then((report) => {
          job.report = report;
          job.status = "done";
        })
        .catch((err: unknown) => {
          job.status = "error";
          job.error = err instanceof Error ? err.message : "발행 실패";
          // 돌던 단계를 실패로 닫아야 화면이 영영 "진행 중"으로 남지 않는다
          for (const s of job.steps) if (s.state === "running") s.state = "failed";
        });

      res.json({ jobId });
    } catch (err) {
      next(err);
    }
  });

  /** 발행 진행 상황 폴링 */
  /*
   * 진행 중인 작업 목록. **페이지를 옮겨도 진행 상황을 되찾으려고** 있다.
   * 서버는 어차피 계속 돌고 있었는데, 화면이 jobId 를 잃어버려 볼 수가 없었다.
   */
  router.get("/jobs/active", (_req, res) => {
    res.json({ jobs: activeJobs() });
  });
  router.get("/publish/:jobId", (req, res) => {
    const job = getJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: "작업을 찾을 수 없습니다 (서버 재시작 시 사라집니다)" });
      return;
    }
    res.json(job);
  });

  /**
   * 복기 — 지난 리포트의 체크포인트를 실제 결과와 대조한다.
   * 채점은 기계가 하므로 AI 비용이 없다.
   */
  router.get("/reviewable", async (_req, res, next) => {
    try {
      res.json({ reports: await listReviewable(30) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/review", async (req, res, next) => {
    try {
      const date = String(req.query.date ?? "");
      const edition = String(req.query.edition ?? "");
      if (!date || !edition) {
        res.status(400).json({ error: "date 와 edition 이 필요합니다." });
        return;
      }
      res.json({ result: await reviewReport(client, date, edition) });
    } catch (err) {
      next(err);
    }
  });

  /** 발행 일정 설정 */
  /**
   * 매매 참고 종목 목록 — 리포트와 **같은 함수**로 뽑는다 (2026-10-21).
   * 마켓 브리핑 「지금」 탭이 쓴다. 10분 캐시라 자주 불러도 조회가 안 는다.
   */
  router.get("/picks", async (_req, res, next) => {
    try {
      const schedule = await getSchedule();
      res.json({ picks: await cachedReportPicks(client, schedule.earningsMode === true) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/schedule", async (_req, res, next) => {
    try {
      res.json({ schedule: await getSchedule(), defaults: DEFAULT_SCHEDULE });
    } catch (err) {
      next(err);
    }
  });

  router.put("/schedule", async (req, res, next) => {
    try {
      res.json({ schedule: await saveSchedule(req.body) });
    } catch (err) {
      next(err);
    }
  });

  /** 저장된 리포트를 다시 보낸다 (AI 재호출 없음 → 비용 0) */
  router.post("/deliver", async (req, res, next) => {
    try {
      const latest = latestEdition();
      const date = String(req.body?.date ?? latest.date);
      const edition = String(req.body?.edition ?? latest.edition) as EditionKey;
      const report = await loadReport(date, edition);
      if (!report) {
        res.status(404).json({ error: "해당 판이 아직 발행되지 않았습니다." });
        return;
      }
      res.json(await deliverReport(report, client));
    } catch (err) {
      next(err);
    }
  });

  /**
   * 뉴스레터 미리보기 — **보내지 않는다.**
   *
   * 메일은 한 번 나가면 되돌릴 수 없다. 모양이 깨졌는지는 보내기 전에 봐야 하고,
   * 그러려면 브라우저로 열 수 있어야 한다. `text/html` 로 그대로 준다.
   */
  router.get("/newsletter", async (req, res, next) => {
    try {
      const latest = latestEdition();
      const date = String(req.query.date ?? latest.date);
      const edition = String(req.query.edition ?? latest.edition) as EditionKey;
      const report = await loadReport(date, edition);
      if (!report) {
        res.status(404).send("해당 판이 아직 발행되지 않았습니다.");
        return;
      }
      res.type("html").send(await newsletterHtml(client, report));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
