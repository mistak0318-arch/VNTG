/*
 * **서버 시각은 한국시각으로 고정한다** (2026-09-10 — 벤티지 "시스템 내의 모든 시간 포맷을
 * 확인하고 KST 기준으로 맞춰"). 텔레그램 문구·리포트의 `toLocaleString("ko-KR")` 50여 곳이
 * 프로세스 시간대를 따른다 — 미니PC 가 어느 시간대로 켜지든 같은 시각을 말하게 한다.
 * Node 는 process.env.TZ 를 바꾸는 순간 시간대를 다시 읽는다.
 */
process.env.TZ = "Asia/Seoul";
/*
 * **잡히지 않은 거부·예외에 죽지 않는다** (2026-09-10 저녁 전수 점검). Node 24 는 unhandledRejection 하나로
 * 프로세스를 끝낸다. `void fn()` 으로 던져 둔 곳이 서버에 110곳이 넘고, 그중 하나가 디스크 잠금 같은 이유로
 * 거부되면 소켓·스케줄러가 통째로 끊긴다(감시자가 다시 켜 주기까지 30초). 로그에 남기고 계속 간다 —
 * 매매 도구는 「죽어서 깨끗한 것」보다 「살아서 시세를 주는 것」이 낫다.
 */
/*
 * ⚠️ **`console.error` 는 허공이었다** (2026-10-07). 작업 스케줄러가 `node dist\index.js` 를 띄우며 출력을 아무 데도
 * 안 보내서, 10/6 밤 서버가 10분 간격으로 몇 번이나 죽는 동안 사인이 한 줄도 안 남았다. 아래 `noteLife` 가
 * 배포 폴더(공유돼 있어 밖에서 읽힌다)의 `lifecycle.log` 에 **동기로** 한 줄씩 적는다.
 */
import { installLifecycleHooks, noteLife } from "./lifecycle.js";
installLifecycleHooks();
process.on("unhandledRejection", (reason) => {
  const s = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  console.error("[process] unhandledRejection:", s);
  noteLife("WARN", `unhandledRejection ${s}`);
});
process.on("uncaughtException", (err) => {
  console.error("[process] uncaughtException:", err.stack ?? err.message);
  noteLife("FATAL", `uncaughtException ${err.stack ?? err.message}`);
});

import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// dotenv 기본값은 실행 위치(cwd)의 .env라서, 작업 스케줄러처럼 다른 폴더에서
// 띄우면 키를 못 읽는다. 이 파일 기준으로 server/.env를 직접 지정한다.
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, ".."); // dist/ 또는 src/ 의 상위 = server/
dotenv.config({ path: path.join(serverRoot, ".env") });
import { createKiwoomClientFromEnv, KiwoomApiError } from "./kiwoomClient.js";
import { authState, requireAuth } from "./auth.js";
import { createMcpKeyRouter, createMcpRouter, createRiverRouter } from "./routes/mcp.js";
import { createAccountRouter } from "./routes/account.js";
import { createAlgoRouter } from "./routes/algo.js";
import { createAuthRouter } from "./routes/auth.js";
import { createNewsKeywordRouter } from "./routes/newsKeywords.js";
import { createNaverSyncRouter } from "./routes/naverSync.js";
import { createDataRouter } from "./routes/data.js";
import { startRetentionScheduler } from "./dataRetention.js";
import { startSparkWorker } from "./sparkCache.js";
import { createCalendarRouter } from "./routes/calendar.js";
import { createMarketRouter } from "./routes/market.js";
import { createUsKiwoomRouter } from "./routes/usKiwoom.js";
import { createNewsRouter } from "./routes/news.js";
import { createNotesRouter } from "./routes/notes.js";
import { createMemoRouter } from "./routes/memo.js";
/* 하루 루틴 (2026-11-30) — 매일 하던 것을 다시 매일 하게 하는 체크 달력 */
import { createRoutineRouter } from "./routes/routine.js";
/* 추적기 (2026-11-30) — 바구니별 성적을 나란히 */
import { createBasketRouter } from "./routes/basket.js";
import { createEtfRouter } from "./routes/etf.js";
import { createTelegramFeedRouter } from "./routes/telegramFeed.js";
import { createOverviewRouter } from "./routes/overview.js";
import { createRankingRouter } from "./routes/ranking.js";
import { createReportRouter } from "./routes/report.js";
import { startReportScheduler } from "./reportScheduler.js";
import { startSnapshotRefresher } from "./marketSnapshot.js";
import { startTrackingRefresher } from "./watchTracking.js";
import { createSettingsRouter } from "./routes/settings.js";
import { startAlertScheduler } from "./alertScheduler.js";
import { startCisScheduler } from "./cisScheduler.js";
import { startCloseBetScanScheduler } from "./closeBetScan.js";
import { startFlowAfterProbe } from "./flowAfterProbe.js";
import { startThemeBridgeLog } from "./themeBridge.js";
import { startHantooFutProbe } from "./hantooFutProbe.js";
import { startHantooUsRankProbe } from "./hantooUsRankProbe.js";
import { syncSuperGroup } from "./superSignal.js";
import { startCisWatch } from "./cisWatch.js";
import { startChannelScheduler } from "./channelScheduler.js";
import { startChannelCollector } from "./channelCollector.js";
import { startMajorFeedLoop } from "./majorFeed.js";
import { startBuzzScheduler } from "./buzzRadar.js";
import { startInquirySampler } from "./inquirySampler.js";
import { startKrxNoticeCollector } from "./krxNotices.js";
import { startNewsKeywordScheduler } from "./newsKeywords.js";
import { startCalendarSyncScheduler } from "./calendarSync.js";
import { startHantooScheduleSync } from "./hantooSchedule.js";
import { startFillStore } from "./fillStore.js";
import { startEtfHoldersScheduler } from "./etfHolders.js";
import { startThemeScheduler } from "./naverThemes.js";
import { loadCloses, startClosesScheduler } from "./dailyCloses.js";
/* 돋보기가 ETF 도 찾게 — 이름표를 기동 때 미리 받아 둔다 (2026-10-07) */
import { warmEtfIndex } from "./stockListCache.js";
import { startLoopLag } from "./loopLag.js";
import { routeStats } from "./routeStats.js";
import { moneyNow } from "./moneyNow.js";
/* 과부하 관문 — 죽는 대신 느려지게 (2026-10-07 밤) */
import { loadGate } from "./loadGate.js";
/* 같은 조회 합치기 — 창을 여럿 띄워 쓰는 사람을 위한 한 겹 (2026-10-08) */
import { shareGet } from "./shareGet.js";
/* 복구 루틴 — 나빠진 뒤 스스로 돌아온다 (2026-10-07 밤) */
import { startRecovery } from "./recovery.js";
import { startHeapWho } from "./heapWho.js";
import { loadStockValuation } from "./stockValuation.js";
import { setSharedKiwoom } from "./kiwoomShared.js";
import { createAiRouter } from "./routes/ai.js";
import { createAskRouter } from "./routes/ask.js";
import { createSysRouter } from "./routes/sys.js";
import { createOrderRouter } from "./routes/order.js";
import { startAutoWatch, startOrderAudit, startOrderHeartbeat } from "./orders.js";
import { startMarketSignalRecorder } from "./marketSignal.js";
import { startSysScheduler } from "./sysAssist.js";
import { createTradeRouter } from "./routes/trade.js";
import { createCustomThemeRouter } from "./routes/customThemes.js";
import { createRankSpecRouter } from "./routes/rankSpec.js";
import { createSectorFlowRouter } from "./routes/sectorFlow.js";
import { createPulseRouter } from "./routes/pulse.js";
import { createUsKrRouter } from "./routes/usKr.js";
import { createAlertRouter } from "./routes/alert.js";
import { createNotifyRouter } from "./routes/notify.js";
import { startRegimeScheduler } from "./regimeScheduler.js";
import { createBacktestRouter } from "./routes/backtest.js";
import { createWidgetRouter } from "./routes/widget.js";
import { createBriefingRouter } from "./routes/briefing.js";
import { createBreadthRouter } from "./routes/breadth.js";
import { createChannelsRouter } from "./routes/channels.js";
import { createCalendarVisionRouter } from "./routes/calendarVision.js";
import { createFocusRouter } from "./routes/focus.js";
import { createRealtimeRouter } from "./routes/realtime.js";
import { createJRadarRouter } from "./routes/jradar.js";
import { startRealtimeScheduler } from "./realtimeHub.js";
import { healthFileState, startHealthFile } from "./healthFile.js";
import { startUsWsProbe } from "./usWsProbe.js";
import { askSnapshotState, startAskSnapshot } from "./askSnapshot.js";
import { askNewsState, startAskNews } from "./askNews.js";
import { triageLogState } from "./triageLog.js";
import { startBrokerAuto } from "./brokerAuto.js";
import { startAfterCloseScheduler } from "./afterClose.js";
import { startCondAutoScheduler } from "./condAutoConfig.js";
import { closeStaleRuns } from "./dailyStore.js";
import { createSignalRouter } from "./routes/signal.js";
import { createPaperRouter } from "./routes/paper.js";
import { createCisRouter } from "./routes/cis.js";
import { createSimRouter } from "./routes/sim.js";
import { startSimScheduler } from "./simLive.js";
import { createJournalRouter } from "./routes/journal.js";
import { createDartRouter } from "./routes/dart.js";
import { createCompanyRouter } from "./routes/company.js";
import { createUsWatchRouter } from "./routes/usWatch.js";
import { createKeywordRouter } from "./routes/keyword.js";
import { createDisclosureRouter } from "./routes/disclosure.js";
import { startDisclosureScheduler } from "./disclosureAlert.js";
import { startCalendarAlertScheduler } from "./calendarAlert.js";
import { startKeywordScheduler } from "./keywordAlert.js";
import { startBacktestGridScheduler } from "./backtest.js";
import { startLeaderScanScheduler } from "./leaderScan.js";
import { createEventPlayRouter } from "./routes/eventPlay.js";
import { startCloseBetScheduler } from "./closeBetLog.js";
import { createWatchlistRouter } from "./routes/watchlist.js";
import { createScopeRouter } from "./routes/scope.js";

const app = express();

/*
 * CORS 를 좁힌다.
 *
 * 예전엔 `cors()` 전면 허용이었다. 집 안에서만 쓸 때는 문제가 없었지만,
 * **서버가 인터넷에 닿는 순간** 내가 방문한 아무 웹사이트나 이 API 를 부를 수 있게 된다 —
 * 그 페이지의 자바스크립트가 내 계좌 잔고와 관심종목을 읽어 갈 수 있다는 뜻이다.
 *
 * `ALLOWED_ORIGINS` 를 콤마로 적으면 그 출처만 허용한다.
 * **안 적으면 예전처럼 전면 허용**이라 지금 개발·집 안 사용은 그대로 돌아간다.
 * 밖으로 열 때 반드시 채울 것.
 */
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * **같은 출처인가** — `Origin` 의 host:port 가 이 요청의 `Host` 와 같으면 우리 자신이 보낸 페이지다.
 *
 * ⚠️ 2026-09-23 실측으로 고친 자리. 여기 「같은 출처면 브라우저가 Origin 을 안 보낸다」고 적어
 * 두었는데 **틀렸다.** Vite 는 자산을 `<script type="module" crossorigin>` 으로 내보내고, 그러면
 * 브라우저는 **같은 출처여도 CORS 모드로 받아 Origin 을 싣는다.**
 *
 * 그 탓에 tailnet 우회로(`http://100.88.182.35:4000`)로 들어가면 `ALLOWED_ORIGINS` 에 없는
 * 출처가 되어 **자기 자신의 JS·CSS 가 500 으로 거절**됐다 — 화면이 하얗게만 떴다(벤티지:
 * "되긴하는거 같은데 하얀창만뜨네"). 서버가 내준 페이지가 그 서버의 자산을 못 받는 꼴이다.
 *
 * 목록에 주소를 하나 더 적는 식으로 때우지 않는다. 그러면 `BIND_EXTRA` 와 `ALLOWED_ORIGINS` 를
 * 늘 손으로 맞춰야 하고, 포트를 바꾸면 또 어긋난다. **같은 출처는 정의상 남이 아니므로** 목록과
 * 무관하게 통과시키는 것이 맞다 — 남의 사이트를 막는다는 목적은 그대로 지켜진다.
 */
function isSameOrigin(headers: Record<string, unknown>): boolean {
  const origin = typeof headers.origin === "string" ? headers.origin : "";
  const host = typeof headers.host === "string" ? headers.host : "";
  if (!origin) return true; // Origin 이 없으면 브라우저가 이미 같은 출처로 본 것
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

app.use(
  cors((req, cb) => {
    if (allowedOrigins.length === 0) {
      cb(null, { origin: true, credentials: true });
      return;
    }
    const headers = req.headers as unknown as Record<string, unknown>;
    const origin = typeof headers.origin === "string" ? headers.origin : "";
    if (!origin || allowedOrigins.includes(origin) || isSameOrigin(headers)) {
      cb(null, { origin: true, credentials: true });
    } else {
      cb(new Error("허용되지 않은 출처입니다"));
    }
  }),
);
/*
 * **과부하 관문** (2026-10-07 밤) — 죽는 대신 느려지게 한다.
 * 동시에 도는 무거운 요청 수를 묶고, 한계 가까이 가면 503 으로 돌려보낸다.
 * 아래 「무거운 요청」 기록보다 **먼저** 와야 줄에서 기다린 시간까지 같이 적힌다.
 */
/*
 * **같은 조회 합치기는 관문보다 앞** (2026-10-08) — 합쳐진 요청은 자리를 아예 안 쓴다.
 * 뒤에 두면 보드 셋이 자리를 셋 잡고서 하나로 합쳐지는 꼴이라 반만 버는 셈이다.
 */
/*
 * **길목마다 시간을 센다** (2026-10-14) — 관문보다 **앞**이다. 줄에서 기다린 시간까지
 * 넣어야 「이 길목이 비싸다」가 사람이 겪는 시간과 같아진다.
 */
/*
 * **클로드 연결** (2026-12-28) — 앱 로그인 대신 제 열쇠로 지킨다(routes/mcp.ts).
 * 과부하 관문보다 **앞**이다: 도구가 안에서 `/api` 를 다시 부르므로, 자리를 쥔 채 자리를 기다리면 서로 막힌다.
 * 안쪽 호출은 관문을 그대로 거친다.
 */
app.use("/mcp", createMcpRouter());
app.use(routeStats);
app.use(shareGet);
app.use(loadGate);
/*
 * **무거운 요청을 스스로 일러바치게 한다** (2026-10-07).
 *
 * 메모리가 분당 1GB 씩 느는데 **어느 창구가 먹는지** 알 길이 없어 코드를 뒤지고 있었다. 추측 대신 재게 한다 —
 * 요청 하나가 끝날 때 heap 이 얼마나 늘었고 몇 초 걸렸는지 보고, 큰 것만 `lifecycle.log` 에 남긴다.
 * 벤티지가 종목을 클릭하는 순간 범인 라우트가 이름을 드러낸다.
 *
 * ⚠️ heap 차이는 **GC 때문에 부정확**하고 동시 요청끼리 서로 섞인다 — 한 줄로 단정하면 안 되고, 여러 번
 * 같은 이름이 찍히는지로 읽는다. 재는 비용은 `memoryUsage()` 두 번뿐이라 무시할 만하다.
 * 문턱(60MB·4초)을 넘는 것만 적으므로 평소에는 한 줄도 안 쌓인다.
 */
app.use((req, res, next) => {
  const t0 = Date.now();
  const h0 = process.memoryUsage().heapUsed;
  res.on("finish", () => {
    const ms = Date.now() - t0;
    const dMB = Math.round((process.memoryUsage().heapUsed - h0) / 1048576);
    if (dMB >= 60 || ms >= 4000) {
      noteLife("WARN", `무거운 요청 ${req.method} ${req.path} ${dMB >= 0 ? "+" : ""}${dMB}MB ${ms}ms`);
    }
  });
  next();
});
app.use(express.json({ limit: "12mb" })); // 캘린더 이미지가 base64로 온다

const startedAt = Date.now();

/** 이 PC의 사설 IPv4 목록. 공유기가 IP를 바꿔도 헬스체크로 새 주소를 알 수 있다. */
function localIPv4(): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  return out;
}

/*
 * 헬스체크는 로그인 없이도 열어 둔다 — 살아 있는지 묻는 것뿐이고, 이게 막히면
 * 앞단이 서버를 죽은 것으로 볼 수 있다.
 *
 * 다만 **집 안 IP 목록은 로그인한 사람에게만** 준다. 그건 「살아 있나」의 답이
 * 아니라 내 공유기 안의 지도라, 문 앞에 붙여 둘 것이 아니다.
 */
app.get("/api/health", async (req, res) => {
  const { authed } = await authState(req);
  /* 배포 스크립트는 미니PC 자신(localhost)에서 이 길을 읽는다 — 로그인 없이도 진단은 준다 */
  const local = /^(localhost|127\.0\.0\.1|::1)$/.test(String(req.hostname ?? ""));
  res.json({
    ok: true,
    startedAt: new Date(startedAt).toISOString(),
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    ...(authed ? { addresses: localIPv4() } : {}),
    /*
     * 상태 파일이 써지고 있나 — 배포 로그로 원인을 읽는다 (2026-09-09).
     * 경로·오류문이 실리므로 **로그인했거나 localhost** 일 때만 (재검토에서 잡힘).
     */
    ...(authed || local ? { healthOut: healthFileState } : {}),
    /* 물어보기 스냅샷도 같은 자리에 — 「왜 now.json 이 안 생기지」를 밖에서 볼 수 있어야 한다 */
    ...(authed || local ? { askOut: askSnapshotState } : {}),
    /*
     * 화제 솎기 — **「멈췄는지」가 여기 보여야 한다** (2026-12-02). 판정은 미니PC 클로드가
     * 하는데 그쪽이 조용히 죽으면 화면에서는 「오늘은 고를 게 없었나 보다」로 보인다.
     * `triageAge` 가 계속 커지면 그건 조용함이 아니라 멈춘 것이다
     * ([[ai-stays-on-api]] 가 적어 둔 규칙 그대로).
     */
    ...(authed || local ? { askNews: askNewsState, triageLog: triageLogState } : {}),
    keysConfigured: {
      kiwoom: Boolean(process.env.KIWOOM_APP_KEY && process.env.KIWOOM_APP_SECRET),
      dart: Boolean(process.env.DART_API_KEY),
      naver: Boolean(process.env.NAVER_CLIENT_ID && process.env.NAVER_CLIENT_SECRET),
    },
  });
});

/*
 * 로그인 창구는 문지기 **앞**에 둔다 — 잠긴 문을 여는 손잡이까지 잠글 수는 없다.
 * (그 안에서 설정을 바꾸는 것들은 각자 로그인을 다시 확인한다. routes/auth.ts 참고)
 */
app.use("/api/auth", createAuthRouter());

/*
 * 여기서부터 아래 **전부**가 로그인 뒤에 있다.
 *
 * 라우터마다 하나씩 붙이지 않는 이유: 40개가 넘고 앞으로도 는다. 하나 빠뜨리면
 * 그게 곧 뚫린 구멍인데, 빠뜨렸다는 걸 알 방법이 없다. 그래서 **한 줄로 전부 덮고**
 * 열어 둘 것만 auth.ts 에 적는다 — 뚫린 곳이 아니라 열어 둔 곳을 세는 편이 안전하다.
 *
 * 잠금이 꺼져 있으면(기본값) 이 미들웨어는 아무것도 안 한다.
 */
app.use(requireAuth);

const client = createKiwoomClientFromEnv();
/*
 * 인자 없이 불리는 모듈이 키움을 쓸 수 있게 한 자리에 맡겨 둔다 (2026-11-12).
 * `globalMarket` 이 VKOSPI(업종 603)를 끼우는데, 그 함수는 인자를 안 받는다.
 */
setSharedKiwoom(client);
app.use("/api/mcp-key", createMcpKeyRouter());
app.use("/api/river", createRiverRouter());
app.use("/api/account", createAccountRouter(client));
app.use("/api/market", createMarketRouter(client));
app.use("/api/us-kiwoom", createUsKiwoomRouter(client));
app.use("/api/ranking", createRankingRouter(client));
app.use("/api/algo", createAlgoRouter(client));
app.use("/api/overview", createOverviewRouter(client));
app.use("/api/watchlist", createWatchlistRouter(client));
/* 현미경 — 매수 직전 종목 (2026-09-07) */
app.use("/api/scope", createScopeRouter(client));
app.use("/api/feed", createNewsRouter(client));
app.use("/api/settings", createSettingsRouter());
app.use("/api/calendar", createCalendarRouter());
app.use("/api/notes", createNotesRouter(client));
app.use("/api/memo", createMemoRouter());
app.use("/api/routine", createRoutineRouter());
app.use("/api/basket", createBasketRouter());
/* ETF 메뉴 (2026-08-27) — 전체 시세(ka40004). 상세 과세·추적오차는 market /etf/:code 가 병합 */
app.use("/api/etf", createEtfRouter(client));
/* VNTG 방 뷰어 (2026-08-27) — 봇이 보낸 방들을 브라우저에서 텔레그램처럼 */
app.use("/api/tg-feed", createTelegramFeedRouter());
app.use("/api/signal", createSignalRouter(client));
app.use("/api/paper", createPaperRouter(client));
app.use("/api/cis", createCisRouter(client));
/* 시뮬레이터 (2026-09-04) — 장부만 만진다. 실제 주문은 /api/order 하나뿐이다 */
app.use("/api/sim", createSimRouter(client));
app.use("/api/journal", createJournalRouter(client));
app.use("/api/dart", createDartRouter());
app.use("/api/company", createCompanyRouter());
app.use("/api/us-watch", createUsWatchRouter());
app.use("/api/keyword", createKeywordRouter());
app.use("/api/disclosure-alert", createDisclosureRouter());
app.use("/api/breadth", createBreadthRouter(client));
app.use("/api/alert", createAlertRouter(client));
/* 알림함 + 장세 점검 (2026-08-31) — 종 모양이 읽는 자리 */
app.use("/api/notify", createNotifyRouter(client));
app.use("/api/backtest", createBacktestRouter(client));
app.use("/api/widget", createWidgetRouter(client));
app.use("/api/briefing", createBriefingRouter(client));
app.use("/api/ai", createAiRouter());
app.use("/api/ask", createAskRouter(client));
/* 시스 — 플로팅 도우미. 일반 모드는 우리 데이터만(비용 0), AI 모드는 묶음을 문맥으로 askMarket */
app.use("/api/sys", createSysRouter(client));
/* 주문 (2026-09-03) — ORDERS_ENABLED=1 + 주문 앱키 + 주문 세션이 없으면 /status 말고는 전부 404 */
app.use("/api/order", createOrderRouter(client));
/* 주문 접근을 6시간마다 스스로 훑는다 — 이상이 없으면 조용하다 (2026-09-04) */
startOrderAudit();
/* 자동감시주문 (2026-09-07 밤) — 정규장에 값을 보다가 조건에 닿으면 미리 승인된 주문서를 한 번 낸다 */
startAutoWatch(client);
/* 살아 있다는 신호 · 08:55 아침 점검 · 저녁 정합성(애프터 마감 뒤 20:10) (개편 ②) */
startOrderHeartbeat(client);
/* 시장 신호등 하루 한 줄 기록(15:35) — 검증 표의 재료 (2026-09-07 밤) */
startMarketSignalRecorder(client);
app.use("/api/trade", createTradeRouter(client));
app.use("/api/custom-themes", createCustomThemeRouter(client));
app.use("/api/sector-flow", createSectorFlowRouter(client));
app.use("/api/rank", createRankSpecRouter(client));
app.use("/api/pulse", createPulseRouter(client));
app.use("/api/event-plays", createEventPlayRouter(client));
app.use("/api/us-kr", createUsKrRouter(client));
app.use("/api/channels", createChannelsRouter());
app.use("/api/calendar-vision", createCalendarVisionRouter());
/* 창들을 한 프로그램처럼 묶는 자리 — 지금 보고 있는 종목 */
app.use("/api/focus", createFocusRouter());
/* 실시간 웹소켓 — 접속 규약 확인 단계 */
app.use("/api/realtime", createRealtimeRouter(client));
/* J레이더 (2026-12-20) — 대세 테마 + 수급 + 차트 + 체결, 후보 3단과 매도 전략 */
app.use("/api/jradar", createJRadarRouter(client));
app.use("/api/report", createReportRouter(client));
app.use("/api/news-keywords", createNewsKeywordRouter());
app.use("/api/naver-sync", createNaverSyncRouter(client));
app.use("/api/data", createDataRouter(client));

// 07/12/18시에 리포트를 발행한다 (AI 요약은 이때만 생성)
startReportScheduler(client);
startSnapshotRefresher(client);
startTrackingRefresher(client);
startAlertScheduler(client);
/* 장세 점검 (2026-08-31) — 장중 재고. 표본은 마감 뒤 정리가 매일 만들고, 그게 실패한 날만 21:30 그물 */
startRegimeScheduler(client);
/* CIS 일지 — 설정에서 켜야 실제로 돈다(기본 꺼짐) */
startCisScheduler(client);
/* 종배 스캔 (2026-09-15) — 15:40 에 오늘 초록만 따로. 파이프라인(15:55)보다 앞이라 종배 판단이 안 밀린다 */
startCloseBetScanScheduler(client);
/* 수급에 애프터가 들어가나 — 15:45·17:00·18:30·20:05 대형주 셋 (2026-09-15, 개수만 health.json 에) */
startFlowAfterProbe(client);
/* 국내 테마 ↔ 미국 업종 다리 — 거래일 15:40 에 짝별 등락을 한 줄씩 (2026-09-15) */
startThemeBridgeLog(client);
/* 해외선물 계좌 키(_2)로 미국 선물 시세가 열리나 — 결과만 health.json 에 (2026-09-15) */
startHantooFutProbe();
/* 한투 해외 순위·업종 TR 시험 (2026-09-16 밤) — 되는 것만 네이버의 두 번째 출처로 연다. health.json 「한투해외순위시험」 */
startHantooUsRankProbe();
/* 시뮬레이터 실전 진행 (2026-09-04) — 시각이 아니라 일봉이 왔는지를 본다 */
startSimScheduler(client);
/*
 * 슈퍼신호등 이탈분을 관심종목 그룹에서 정리한다 (2026-08-31) — 자가 치유.
 * 이탈 시 빼는 길이 생기기 전에 쌓인 것들이 있고, 어긋나면 재시작에 맞춰진다.
 */
void syncSuperGroup()
  .then((r) => {
    if (r.removed.length > 0) {
      console.log(`[super] 관심종목 그룹 정리 — 이탈분 ${r.removed.length}종목 제거`);
    }
  })
  .catch(() => undefined);
/*
 * 신호등 세대 7(J레이더)로 한 번 갈아 끼운다 (2026-12-21) — 옛 원장은 보관함으로. 표식 파일이 있으면 아무것도 안 한다.
 * 일봉 예열(2초 뒤)과 겹치지 않게 1분 뒤에.
 */
setTimeout(() => {
  void import("./jSignal.js")
    .then((m) => m.ensureJSignalSwitch())
    .catch((e) => console.error("[jSignal] 전환 실패:", e));
}, 60_000).unref?.();
/* 장중 상시 감시 — 1분마다 팔 자리와 흔들림을 본다. AI 는 안 부른다 */
startCisWatch(client);
startChannelScheduler();
/* 해외 관심종목 시세를 뒤에서 데워 둔다 — 들어가자마자 묵은 값이 뜨지 않게 (2026-12-23) */
void import("./usWatchlist.js").then((m) => m.startUsWatchWarm()).catch(() => undefined);
/* 채널 글 창고 (2026-09-05) — 10분마다 조금씩. 검색이 여기만 읽는다 */
startChannelCollector();
  startKeywordScheduler();
/* 주요 채널 — 골라 둔 채널의 글을 5분마다 빠짐없이 아카이브 (「주요 채널」 방이 읽는다) */
startMajorFeedLoop();
/* 버즈 레이더 — 채널 언급 급증을 30분마다 판정, 강한 것은 시그널 방으로 */
startBuzzScheduler(client);
/* 조회순위 누적 표본 — 1분에 조회 1회, 07~24시 KST (2026-09-09) */
startInquirySampler(client);
/* KRX(KIND) 공시 — 07~22시 10분마다 오늘치 (2026-09-10) */
startKrxNoticeCollector(client);
/* 뉴스 키워드 흐름 (2026-08-30) — 버즈 레이더의 「뉴스판 귀」. 사전을 공유한다 */
startNewsKeywordScheduler();
/* 구독 캘린더 자동 동기화 (2026-08-30) — 예전엔 단추를 눌러야만 들어왔다 */
startCalendarSyncScheduler();
startHantooScheduleSync();
/* 체결 창고 — 차트 「복기」가 읽는다. 지난 90일 채우고 장중 30분마다 오늘치 (2026-09-10) */
startFillStore(client);
/* 데이터 보관 기간 정리 (2026-08-31) — 실시간 로그가 무한히 쌓고 있었다 */
startRetentionScheduler();
/*
 * 미니스파크 분봉 워커 (2026-10-21) — 화면이 찾았는데 소켓에 없던 종목을 **한 건씩**
 * 천천히 받아 캐시에 넣는다. 조회가 몰리지 않게 간격을 두므로 키움 큐를 막지 않는다.
 */
startSparkWorker(client);
/* 「이 종목을 담은 ETF」 역인덱스 — 하루 1회(애프터 마감 20:00 뒤). 화면은 파일만 읽는다 */
startEtfHoldersScheduler(client);
/* 시스 되짚기 — 평일 15:50, 오늘 물어본 종목이 그 뒤로 어떻게 됐나 (2026-09-03) */
startSysScheduler(client);
/* 네이버 테마 DB — 주 1회(일요일 04시). 구성은 매일 바뀌는 값이 아니다 */
startThemeScheduler();
/* 전종목 일봉 캐시 — 하루 1회(애프터 마감 20:00 뒤). 테마 5·20일 누적과 신호등이 같이 쓴다. 파이프라인도 제 차례에 부른다 */
startClosesScheduler(client);
/*
 * ⚠️ **꺼 뒀다** (2026-09-01) — `afterClose` 파이프라인이 차례로 부른다.
 *
 * 시각으로만 잡혀 있어서 앞 작업이 안 끝나도 다음이 시작했다. 슈퍼신호등이
 * 일봉보다 먼저 돌고, 신호등 분석이 원장보다 먼저 도는 식이었다.
 */
// startSignalTrackScheduler(client);
/* 추적기 5분 뒤 — 신호등 캐시가 데워진 채로 교집합을 평가한다 */
// startSuperSignalScheduler(client);  ← afterClose 가 차례로 부른다
/* 밤 그리드 — 조건 조합을 자동으로 돌려 리더보드를 채운다 */
startBacktestGridScheduler(client);
startLeaderScanScheduler(client);
startCloseBetScheduler(client);
/*
 * 장 시간에 알아서 붙어 거래원·프로그램매매를 쌓는다 — 화면을 안 봐도.
 *
 * ## ⚠️ 개발 PC 에서는 끈다 (2026-12-02 — 벤티지: "미니PC가 소켓을 다 해야지.
 * 메인 PC가 갖고 있을 필요가 없는 거 아닌가?")
 *
 * 맞는 말이고, 한도보다 더 나쁜 것이 있다 — **키움 토큰은 하나다.** 개발 PC 서버가
 * 뜨면서 토큰을 새로 받으면 **미니PC 의 소켓이 끊긴다**. 나눠 쓰는 게 아니라
 * 빼앗는 것이다. 메인 PC 는 소켓을 가질 이유가 없다: 화면은 미니PC 의 API 를
 * 보면 된다(`web/run-dev-remote.cmd`).
 *
 * 기본값은 **건드리지 않았다** — 미니PC 에는 이 변수가 없으므로 지금까지와 똑같이
 * 붙는다(실시간이 밤에 끊기면 배포 확인이 깨진다). 끄는 쪽만 만들어 개발용
 * `server/run-dev.cmd` 에 박아 둔다.
 *
 * ⚠️ 이것은 **소켓만** 막는다. 배경 스케줄러 서른 몇 개는 그대로 돌며 조회를 쓴다.
 * 로컬 백엔드를 띄우는 한 조회 한도는 여전히 나눠 쓰는 셈이니, 화면만 볼 때는
 * 로컬 백엔드를 **아예 띄우지 않는 것**이 답이다.
 */
if (process.env.VNTG_NO_REALTIME === "1") {
  console.log("실시간: VNTG_NO_REALTIME=1 — 소켓을 붙이지 않습니다 (개발 PC)");
} else {
  startRealtimeScheduler(client);
}

/*
 * 상태 파일 (2026-09-09) — 배포 공유 폴더에 30초마다. 자격증명 없이 밖에서 상태를 보는 길이다.
 * `HEALTH_OUT_DIR` 이 없으면 아무 일도 안 한다(개발 PC 는 그래서 꺼져 있다).
 */
startHealthFile();
startUsWsProbe(client);

/*
 * **물어보기용 스냅샷** (2026-11-24) — 같은 공유 폴더의 `ask\` 에 시황 요약을 떨군다.
 * 미니PC 의 클로드 코드(폰에서 조종)가 **원장 대신 이 작은 파일을 읽게** 하려는 것이다.
 * 까닭과 위험은 `askSnapshot.ts` 머리에. 배포 폴더가 없는 개발 PC 에서는 아무 일도 안 한다.
 */
startAskSnapshot(client);
/* 뉴스·텔레그램을 솎으라고 떨군다 — 답은 ask\out\triage.json 으로 돌아온다 (2026-12-02) */
startAskNews();

/*
 * **장중 거래원 시계열 자동 수집** (2026-09-01).
 *
 * `ka10040` 은 누적만 주므로 부를 때마다 한 점씩 찍어야 시계열이 생긴다. 여태
 * 그걸 부르는 게 화면뿐이라 **내가 열어 둔 종목만** 쌓였다 — 벤티지가 "한번
 * 클릭해야 동작한다고 써있던데"라고 짚은 자리다.
 *
 * 전종목은 안 된다(30초 주기면 초당 81콜, 제한의 16배). 관심종목과 오늘 초록을
 * 최대 80종목까지 **초당 1콜**로 돈다 — 제한의 20%만 쓰고 나머지는 남긴다.
 */
startBrokerAuto(client);

/*
 * **전종목 일별 수집** (2026-09-01) — 마감 뒤 정리(15:55)가 제 차례에 부른다. 공매도·대차만 20:10 마무리에서.
 *
 * 종목당 5콜 × 2,444종목이라 한 바퀴 약 41분이고 그동안 키움 한도를 거의 다
 * 쓴다. 장중에 돌리면 다른 화면이 다 느려지고, 장중 값은 미집계라(대차잔고가
 * 0 으로 온다) 담아 봐야 다시 받아야 한다.
 */
/*
 * **마감 뒤 파이프라인** (2026-09-01) — 시각이 아니라 차례로 돈다.
 *
 *   일봉 → 원장 → 장세 → 추적기 → **신호등 분석 → 슈퍼신호등** → 교차 → 전종목 마크
 *   → 수출입 → 실적 캐시 → 표본,  그리고 20:10 마무리(일봉·공매도·대차 확정값)
 *
 * ⚠️ 분석이 슈퍼신호등보다 **먼저**다 — 슈퍼는 분석이 받아 둔 목록으로 교집합을 낸다.
 *   (여기 순서를 거꾸로 적어 둬서 한동안 코드와 문서가 서로 다른 말을 했다)
 *
 * 벤티지: "장 마감하고 일봉이랑 데이터 다 받아오고 나서 트리거를 통해서
 * 신호등 분석이랑 슈퍼신호등 한번 돌려야 하는 거 아냐?"
 */
startAfterCloseScheduler(client);
/* 조건식 자동 — `fixed` 모드일 때만 실제로 일한다 (2026-10-26) */
startCondAutoScheduler(client);

/* 점수대 그룹 자가 치유는 걷어냈다 (2026-12-03) — 점수대 그룹 자체가 없어졌다(`watchlist.load` 가 이사) */

/*
 * **죽은 수집 회차를 닫는다** (2026-09-01) — 서버가 뜰 때 한 번.
 *
 * 41분짜리 수집이 도는 중에 재시작되면 작업이 죽는데, 이력에는 `running` 인 채로
 * 남는다. 그대로 두면 화면이 영영 「수집 중」을 보여 준다 — 실제로 그 일이 있었다.
 */
void closeStaleRuns().catch(() => undefined);
  startDisclosureScheduler();
  /* 캘린더 일정 — 전날 18시·당일 8시. 조회가 없어 켜 두는 값이 싸다 */
  startCalendarAlertScheduler();

/**
 * 프로덕션(미니PC)에서는 web을 빌드한 결과(web/dist)를 이 서버가 같이 서빙한다.
 * 프로세스 하나·포트 하나로 끝나서 pm2 등록과 방화벽 설정이 단순해진다.
 * dist가 없으면(개발 중) 그냥 건너뛰고 Vite dev 서버를 쓰면 된다.
 */
const webDist = path.resolve(serverRoot, "../web/dist");
if (existsSync(webDist)) {
  /**
   * **들어온 길에 따라 앱 이름을 다르게** (2026-09-23 — 벤티지: "VNTG(IP) 이렇게 이름 나오게 하고").
   *
   * 이제 앱에 닿는 길이 둘이다 — 평소의 `vntgts.com`(Cloudflare 터널)과, Cloudflare 가 말썽일 때
   * 쓰는 tailnet 직통(`nucbox-g10.…ts.net`). 둘 다 PWA 로 깔면 **바탕화면에 똑같이 생긴 아이콘이
   * 둘** 생겨서 어느 것을 누르는지 알 수가 없다.
   *
   * 매니페스트의 `name` 을 길에 따라 바꿔 준다 — 직통으로 들어왔으면 「VNTG(IP)」.
   * `start_url`·`scope` 는 `"./"` 상대경로라 출처마다 알아서 갈린다(그래서 크롬은 둘을 다른 앱으로
   * 본다) — 손댈 필요가 없다.
   *
   * ⚠️ **`express.static` 보다 위에 있어야 한다.** 아래면 정적 파일이 먼저 나가 이 손질이 안 먹는다.
   *
   * ⚠️ IP(`http://100.88.182.35:4000`)로는 **크롬이 PWA 설치를 안 해 준다** — 평문 HTTP 는 보안
   * 컨텍스트가 아니라서다(localhost 만 예외). 설치하려면 Tailscale 이 주는 HTTPS 이름을 쓴다:
   * `https://nucbox-g10.<tailnet>.ts.net` — 진짜 인증서가 붙어 있어 설치가 된다.
   */
  app.get("/manifest.json", (req, res, next) => {
    try {
      const raw = readFileSync(path.join(webDist, "manifest.json"), "utf8");
      const m = JSON.parse(raw) as Record<string, unknown>;
      const hostname = String(req.headers.host ?? "").split(":")[0].toLowerCase();
      /* 정식 주소(ALLOWED_ORIGINS)가 아니면 직통으로 들어온 것이다 */
      const canonical = allowedOrigins.some((o) => {
        try {
          return new URL(o).hostname.toLowerCase() === hostname;
        } catch {
          return false;
        }
      });
      if (!canonical && hostname) {
        m.name = "VNTG(IP)";
        m.short_name = "VNTG(IP)";
        m.description = `${String(m.description ?? "")} — tailnet 직통(Cloudflare 안 거침)`.trim();
      }
      /* 캐시하면 길이 바뀌어도 옛 이름이 남는다 */
      res.set("Cache-Control", "no-store").type("application/manifest+json").send(JSON.stringify(m));
    } catch {
      next(); // 못 읽으면 원본 파일이 그대로 나간다
    }
  });
  app.use(express.static(webDist));
  // 해시 라우팅이라 SPA fallback은 index.html 하나면 충분하다
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(webDist, "index.html"));
  });
  console.log(`web/dist 서빙: ${webDist}`);
} else {
  console.log("web/dist 없음 — 개발 모드 (Vite dev 서버를 따로 실행하세요)");
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  if (err instanceof KiwoomApiError) {
    res.status(502).json({ error: err.message, returnCode: err.returnCode, raw: err.raw });
    return;
  }
  const message = err instanceof Error ? err.message : "알 수 없는 서버 오류";
  res.status(500).json({ error: message });
});

const port = Number(process.env.PORT ?? 4000);
/*
 * 어디에 귀를 열까.
 *
 * 기본은 `0.0.0.0` — 같은 Wi-Fi 의 휴대폰에서 이 PC 의 IP 로 들어와야 하기 때문이다.
 *
 * **터널을 쓸 때는 `BIND_HOST=127.0.0.1` 로 좁힌다.** 터널(cloudflared)은 같은 기계
 * 안에서 로컬로 붙으므로 밖에 귀를 열 이유가 없다 — 좁혀 두면 공유기 안의 다른 기기에도
 * 안 보인다. 열린 문은 적을수록 좋다.
 */
const host = process.env.BIND_HOST ?? "0.0.0.0";
/*
 * **`BIND_EXTRA` — 더 열 주소를 콕 집어서** (2026-09-23 — 벤티지: "tailnet 자체가 보안이니깐 이거
 * 동시에 켜두는건 어때 Cloudflare 문제일때 우회 접속하게").
 *
 * 2026-09-21~22 에 Cloudflare 홍콩 엣지가 말썽을 부려 도메인으로 붙는 길이 통째로 느려졌다.
 * 그때 쓸 **우회로**가 필요한데, 미니PC 는 `BIND_HOST=127.0.0.1` 이라 터널 말고는 아무도 못 닿았다.
 *
 * 그렇다고 `0.0.0.0` 으로 되돌리면 **공유기 안의 아무 기기나** 닿는다. 그래서 되돌리는 대신
 * **들을 주소를 하나 더 지정한다** — Tailscale 주소만. 쉼표로 여럿도 된다.
 *
 *   BIND_HOST=127.0.0.1        터널(cloudflared)이 쓰는 길 — 그대로
 *   BIND_EXTRA=100.88.182.35   tailnet 에서 들어오는 길 — 새로 여는 것
 *
 * ⚠️ **방화벽 규칙보다 이 편이 확실하다.** 규칙은 프로필(개인/공용)이 어긋나면 조용히 안 먹지만,
 * 소켓을 그 주소에만 묶으면 **운영체제가 아예 다른 인터페이스로는 안 받는다.** 랜(192.168.x)으로는
 * 연결 자체가 성립하지 않는다.
 *
 * 우회로로 들어와도 **앱 로그인은 그대로 걸린다**(`app.use(requireAuth)`). Cloudflare Access 는
 * 그 바깥의 한 겹이고, 이 길은 그 겹 대신 tailnet(WireGuard 상호 인증)이 맡는 셈이다.
 */
const extraHosts = (process.env.BIND_EXTRA ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  /* 이미 듣고 있는 주소를 또 열면 EADDRINUSE 로 서버가 안 뜬다 */
  .filter((h) => h !== host && !(host === "0.0.0.0"));

app.listen(port, host, () => {
  console.log(`VNTG HTS server listening on ${host}:${port}`);
  if (host === "0.0.0.0") for (const ip of localIPv4()) console.log(`  http://${ip}:${port}`);
  if (allowedOrigins.length > 0) console.log(`  CORS 허용: ${allowedOrigins.join(", ")}`);
  /*
   * **일봉을 미리 올려 둔다** (2026-10-07). `dailyCloses.json`(84MB)은 올리는 데 몇 초가 걸리고 그동안
   * **이벤트 루프가 막힌다.** 그걸 사용자의 첫 요청이 뒤집어쓰면 화면 하나가 통째로 멈춘 것처럼 보이고,
   * 감시자까지 health 응답을 못 받아 멀쩡한 서버를 끊었다(10/07 00:38·00:39 실측).
   * 아무도 안 보는 기동 직후에 치른다 — 감시자도 재시작 뒤 90초는 묻지 않는다.
   */
  setTimeout(() => {
    const t0 = Date.now();
    void loadCloses()
      .then((s) => console.log(`[dailyCloses] 예열 완료 — ${Object.keys(s.bars ?? {}).length}종목 · ${Date.now() - t0}ms`))
      .catch(() => undefined);
  }, 2000).unref?.();
  /*
   * ETF 이름표도 같이 데운다 (2026-10-07) — 돋보기로 ETF 를 찾으려면 있어야 한다.
   * 조회 15건짜리라 **검색이 기다리게 두면 안 되고**, 여기서 미리 받아 두면 하루 종일 쓴다.
   * 일봉 예열(84MB 파싱)과 겹치지 않게 조금 뒤로 미룬다.
   */
  setTimeout(() => warmEtfIndex(client), 20_000).unref?.();
  /*
   * **돈의 흐름도 미리 데운다** (2026-10-14).
   *
   * `lifecycle.log` 를 집계해 보니 `/money-now` 가 최근 사흘 「무거운 요청」 45건에
   * **중앙 14.0초**로 압도적 1위인데, 그중 **41건이 서버 시작 3분 안**이었다.
   * 60초 캐시가 받쳐 주므로 느린 것은 **재시작 뒤 첫 빌드 하나뿐**이고, 그 하나를
   * 사용자가 통째로 뒤집어쓴다. 오늘처럼 배포를 열 번 하면 벤티지가 열 번 기다린다.
   *
   * 어차피 한 번은 치러야 하는 값이다. 아무도 안 보는 기동 직후로 옮긴다 —
   * 일봉(2초)·ETF 이름표(20초) 다음이라 셋이 겹치지 않는다.
   *
   * ⚠️ 실패해도 조용히 넘어간다. 데우기가 안 되면 **예전처럼 첫 요청이 짓는 것**이지
   * 서버가 뜨는 데 지장이 있으면 안 된다.
   */
  setTimeout(() => {
    const t0 = Date.now();
    void moneyNow(client)
      .then(() => console.log(`[moneyNow] 예열 완료 — ${Date.now() - t0}ms`))
      .catch(() => undefined);
  }, 40_000).unref?.();
  /*
   * **복구 루틴** (2026-10-07 밤) — 3초마다 heap 을 보고, 차면 캐시를 놓고 GC 를 직접 부르고,
   * 그래도 안 내려오면 깨끗하게 내려간다(감시자가 다시 띄운다).
   * 막는 것(관문·상한)만으로는 나빠진 상태에 갇힌다 — 돌아오는 길이 있어야 한다.
   */
  /* 루프가 실제로 멈추는지 재 둔다 — 재는 값이 거의 공짜다(네이티브 히스토그램) */
  startLoopLag();
  /*
   * **누가 할당하나**를 재 둔다 (2026-11-10). 「무거운 요청」 로그는 동시에 도는 것끼리
   * 섞여 범인을 못 집는다 — 64KB 마다 한 점이라 늘 켜 둬도 싸다. `/api/sys/heap-who`.
   */
  startHeapWho();
  /*
   * 종목 밸류(PER·PBR)를 **메모리로 올려 둔다** (2026-11-17). 파일에 1,200종목이 있는데
   * `health.json` 의 `종목밸류.종목수` 가 기동 직후 **0** 으로 보였다 — 통계가 메모리만
   * 보기 때문이다. 「아직 안 읽음」과 「없음」이 밖에서 똑같아 보이면 안 된다.
   */
  void loadStockValuation();
  startRecovery((why) => {
    noteLife("EXIT", why);
    /* 쓰던 응답이 마저 나가도록 한 박자 뒤에 — OOM 즉사와 다른 점이 이것이다 */
    setTimeout(() => process.exit(0), 1500).unref?.();
  });
});
for (const extra of extraHosts) {
  /*
   * 하나가 실패해도 **본 서버는 살려 둔다.** Tailscale 이 아직 안 올라와 그 주소가 없으면
   * EADDRNOTAVAIL 이 나는데, 그걸로 서버 전체가 죽으면 우회로를 만들려다 본길을 잃는다.
   */
  app
    .listen(port, extra, () => console.log(`  추가 주소로도 듣는 중: http://${extra}:${port}`))
    .on("error", (e: NodeJS.ErrnoException) =>
      console.warn(`[bind] ${extra}:${port} 못 열었다 — ${e.code ?? e.message} (본 서버는 그대로 돈다)`),
    );
}
