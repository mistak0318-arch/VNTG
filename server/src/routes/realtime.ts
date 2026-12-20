import { Router } from "express";
import { getSpark, requestSparks } from "../sparkCache.js";
import { hantooRealtimeStatus } from "../hantooRealtime.js";
import type { KiwoomClient } from "../kiwoomClient.js";
import { RealtimeClient } from "../realtimeClient.js";
import { dualEnabled, getRealtime, peekRealtime, secondInfo, shouldRun, subCode, subscribedCount } from "../realtimeHub.js";
import { currentPhase, phaseSummary, readPhaseLog } from "../marketPhase.js";
import { runUsWsProbe } from "../usWsProbe.js";
import { analyzeTape } from "../tapeRepeat.js";
import { getStockIndex } from "../stockListCache.js";
import type { TapeTick } from "../realtimeStore.js";

/**
 * 실시간 웹소켓 — **아직 확인 단계다.**
 *
 * 접속 규약(로그인·PING)이 문서에 없어서, 붙여 보고 서버가 하는 말을 그대로 본다.
 * `/api/realtime/log` 가 주고받은 프레임을 그대로 돌려준다 — 그걸 읽고 맞춘다.
 *
 * 확인이 끝나면 이 라우터는 저장소를 읽는 자리로 바뀐다.
 */
/**
 * **열려 있는 SSE 스트림 장부** (2026-09-09).
 *
 * 벤티지: "미니창만 그런거 같은데."
 *
 * 미니창은 본창과 **다른 창**이라 스트림을 따로 연다. 그런데 화면 쪽에서는 「안 붙었다」와
 * 「붙었는데 값이 안 온다」가 똑같이 보인다 — 점이 안 켜지는 것뿐이다. 그 둘을 가르려면
 * **서버가 무엇을 받았는지**를 봐야 한다.
 *
 * 진단용 숫자만 남긴다 — 연결 수와 키 개수, 마지막으로 보낸 시각. 종목코드도 계좌도
 * 안 적는다(상태 파일에 실려 나가는 값이다).
 */
export const streamStats: {
  /** 지금 열려 있는 스트림 */
  open: number;
  /** 서버가 뜬 뒤 열린 총 횟수 */
  opened: number;
  /** 열려 있는 것들의 키 개수 — 창마다 몇 종목을 보고 있나 */
  keyCounts: number[];
  /** 마지막으로 이벤트를 내보낸 시각 */
  lastSentAt: string | null;
  /** 서버가 스트림을 거절한 횟수(키가 없거나 실시간이 꺼짐) */
  refused: number;
} = { open: 0, opened: 0, keyCounts: [], lastSentAt: null, refused: 0 };

export function createRealtimeRouter(client: KiwoomClient): Router {
  const router = Router();
  /* 만드는 자리는 `realtimeHub` 하나다 — 여기서 또 만들면 연결이 둘이 된다 */
  const hub = () => peekRealtime();

  /**
   * 장운영구분 관측 (2026-09-04) — `0s` 로 온 값을 **해석 없이** 돌려준다.
   *
   * 며칠 쌓이면 `summary` 가 「어떤 코드가 몇 시에 오는가」 표가 된다. 2026-09-14
   * 애프터시장 개편 작업 때 그 표를 보고 시간표를 갈아탄다 — 그때는 추측이 아니라 관측이다.
   */
  router.get("/phase", async (_req, res, next) => {
    try {
      res.json({ now: currentPhase(), summary: await phaseSummary(), log: await readPhaseLog(80) });
    } catch (e) {
      next(e);
    }
  });

  /**
   * SSE 푸시 (2026-08-25) — **폴링 없이 틱이 오는 대로 민다.**
   *
   * `/latest` 폴링은 값의 나이가 폴링 주기(1.5초)만큼이었다. 이 스트림은 키움
   * 프레임이 도착하는 그 순간 브라우저로 흘려서 틱→화면이 0.5초 안이다.
   *
   *   GET /api/realtime/stream?keys=0B:005930,0B:000660[&sub=1]
   *
   * 기본은 **읽기 전용**(구독 안 걸음 — 목록 오버레이용). `sub=1` 이면 임시구독을
   * 건다(호가창처럼 그 종목을 지금 보는 화면용). 키당 250ms 로 눌러 보낸다 —
   * 체결이 몰릴 때 브라우저에 초당 수백 이벤트를 던지면 그쪽이 먼저 죽는다.
   * 연결 직후에 들고 있는 최신값을 한 번 쏟아 화면이 바로 차게 한다.
   */
  router.get("/stream", async (req, res, next) => {
    try {
      const wantSub = String(req.query.sub ?? "") === "1";
      const keys = String(req.query.keys ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean)
        .slice(0, wantSub ? 40 : 120);
      if (keys.length === 0 || !RealtimeClient.enabled) {
        streamStats.refused += 1;
        res.status(400).json({ error: "keys 가 없거나 실시간이 꺼져 있습니다" });
        return;
      }
      const { client: rt, store } = await getRealtime(client);
      await rt.connect();

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      /*
       * ⚠️ 첫 바이트를 **즉시** 보낸다. Node 는 본문 첫 write 까지 헤더를 물고
       * 있어서, 초기값이 하나도 없으면(장 마감 뒤 등) 15초 하트비트까지
       * 브라우저가 「연결 중」에 매달렸다 — 실측으로 걸렸다.
       */
      res.write(": hi\n\n");

      const want = new Set(keys);
      /*
       * 장부에 올린다 — 닫힐 때 내린다(`req.on("close")`).
       *
       * ⚠️ 2026-09-09 재검토에서 잡힘: 처음 붙일 때 **이 증가 코드가 빠진 채** 커밋됐다.
       * 닫힐 때 빼는 코드만 있어서 장부가 영영 0 이었고, 그걸 보고 「아직 아무 화면도 안
       * 붙었다」고 읽었다 — 스트림은 붙고 있었다. 장부가 못 센 것이다.
       */
      streamStats.open += 1;
      streamStats.opened += 1;
      streamStats.keyCounts.push(keys.length);
      const send = (key: string, at: number, values: Record<string, string>) => {
        /*
         * (2026-09-10 전수 점검) 브라우저가 못 받아 가는 사이(절전·느린 회선)엔 건너뛴다. 소켓 버퍼가
         * 찼는데 계속 write 하면 서버 메모리에 쌓인다. 누적값이라 다음 틱이 대신하므로 잃는 게 없다.
         */
        if (res.writableNeedDrain) return;
        streamStats.lastSentAt = new Date().toISOString();
        res.write(`data: ${JSON.stringify({ key, at, values })}\n\n`);
      };

      // 들고 있는 값 먼저 — 첫 틱이 올 때까지 빈 화면이면 스트림이 느려 보인다
      for (const key of keys) {
        const [type, item] = key.split(":");
        if (!type || !item) continue;
        if (wantSub) rt.subscribeTransient(type, subCode(item));
        const got = store?.getLatest(type, item);
        if (got) send(key, got.at, got.values as Record<string, string>);
      }

      /* 키당 마지막 전송 시각 — 250ms 스로틀. 눌린 틱은 다음 틱이 대신한다(누적값이라 무손실) */
      const lastSent = new Map<string, number>();
      const off = rt.onFrame((f) => {
        const frame = f as { trnm?: string; data?: { type?: string; item?: string; values?: Record<string, string> }[] };
        if (frame.trnm !== "REAL" || !Array.isArray(frame.data)) return;
        const now = Date.now();
        for (const d of frame.data) {
          if (!d.type || !d.item || !d.values) continue;
          const key = `${d.type}:${String(d.item).replace(/_(AL|NX)$/, "")}`;
          if (!want.has(key)) continue;
          if (now - (lastSent.get(key) ?? 0) < 250) continue;
          lastSent.set(key, now);
          send(key, now, d.values);
        }
      });

      /*
       * **해외 실시간(한투)도 같은 스트림으로** (2026-09-08). 그 값은 키움 `onFrame` 을
       * 안 지나고 저장소로 바로 들어온다 — 이 줄이 없으면 붙을 때의 첫 값만 가고 화면이
       * 그대로 언다(벤티지 "바꾸고 나서 갱신주기가 더 느려진 거 같은데? 화면이 안 바껴").
       */
      const offExt = store?.onExternal((key, at, values) => {
        if (!want.has(key)) return;
        const now = Date.now();
        if (now - (lastSent.get(key) ?? 0) < 250) return;
        lastSent.set(key, now);
        send(key, at, values);
      });

      // 끊김 감지용 심장박동 — 프록시가 조용한 연결을 자르는 걸 막는 겸
      const beat = setInterval(() => {
        if (res.writableNeedDrain) return; // (2026-09-10 전수 점검) 막힌 연결엔 심장박동도 안 쌓는다
        /*
         * ⚠️ **주석이 아니라 진짜 이벤트로 보낸다** (2026-09-11 — 벤티지: "실시간 시세가 오다 말다
         * 하는 것 같은데 … 연결이 자꾸 끊겼다가"). `: beat` 는 SSE 주석이라 브라우저의 `onmessage`
         * 가 **안 깨어난다.** 어제 화면 쪽 `healthy` 를 「마지막 이벤트가 60초 안」으로 바꾸면서,
         * 한 종목만 보는 화면은 그 종목이 60초 조용하면 **연결이 끊긴 것으로 읽었다** — 서버
         * 소켓은 멀쩡한데 화면만 ●↔○ 로 깜빡였다.
         *
         * 이제 이름 붙은 `beat` 이벤트로 **서버 소켓의 건강까지 실어** 보낸다. 화면은 이걸로
         * 「연결」을 판정하고, 종목별 값의 나이는 따로 글로 적는다 — 둘은 다른 얘기다.
         */
        res.write(`event: beat\ndata: ${JSON.stringify({ healthy: rt.healthy, at: Date.now() })}\n\n`);
      }, 10_000);
      req.on("close", () => {
        clearInterval(beat);
        offExt?.();
        off();
        streamStats.open = Math.max(0, streamStats.open - 1);
        const i = streamStats.keyCounts.indexOf(keys.length);
        if (i >= 0) streamStats.keyCounts.splice(i, 1);
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 두 번째 웹소켓 탐침 (2026-08-25 — 정원 200 을 넘을 길이 있나).
   *
   * 문서에 없어서 실측만이 답이다: **같은 토큰으로 소켓을 하나 더** 열어
   * LOGIN → REG 가 받아지는지, 그리고 **기존 소켓이 쫓겨나는지**를 잰다.
   * 프로세스 안에서 같은 토큰 캐시를 쓴다 — 밖에서 토큰을 새로 받으면
   * 서버 REST 가 통째로 죽는다(8005).
   *
   * 진단용 일회성 — 성공하면 realtimeHub 를 두 연결로 재설계하는 근거가 되고,
   * 실패해도 그 답 자체가 결론이다.
   */
  /**
   * **NXT 시간대 실시간이 오는가** — `_AL`(통합) 구독 실측 (2026-08-31 요청).
   *
   * 실시간 구독은 지금 6자리 KRX 단독 코드로 건다. 그래서 NXT 프리마켓(08:00~08:50)·
   * 애프터마켓(15:40~20:00)에는 체결 프레임이 안 온다 — 실측으로 `keys: 0` 이었다.
   * 그런데 **슈퍼신호등 편입(15:45)과 종가배팅이 바로 그 시간대 매수를 전제로 한다.**
   *
   * REST TR 에서는 `_AL` 이 통합값을 준다는 게 확인됐지만 **웹소켓 REAL 도 그런지는
   * 모른다.** 추측으로 전체 구독을 바꾸면 멀쩡한 정규장 실시간을 깨뜨릴 수 있으므로,
   * 한 종목만 잠깐 걸어 보고 **프레임이 실제로 오는지**만 본다.
   *
   * `subscribeTransient` 를 쓰므로 상시 구독(관심종목·순위)을 밀어내지 않는다.
   */
  /**
   * **지금 화면에 보이는 종목을 실시간으로** (2026-10-21).
   *
   * 벤티지: "거래대금 상위 130은 고정을 하고 … 남은 걸로 내 다른 탭 이동하잖아.
   * 그럼 거기서 내 화면에 보이는 애들, 걔네를 실시간으로 붙이는 거야. 그러면 내가
   * 스크롤 내리면은 쭈르르르 새로 붙겠지."
   *
   * 그 전까지 스케줄러가 185 자리를 먹어 **화면 몫이 15** 뿐이었다. 그래서 거래대금
   * 상위 탭을 벗어나면(등락률 상위 등) 가격 앞 초록불이 안 켜졌다.
   *
   * ⚠️ `subscribeTransient` 를 쓴다 — 정원이 차면 **오래 본 것부터** 밀려나고
   * 스케줄러 몫(`keep`)은 안 다친다. 그래서 따로 해제할 필요가 없다. 스크롤로 사라진
   * 종목은 새 종목에 밀려 저절로 빠진다.
   * ⚠️ **`0B`(체결)만** 건다. 거래원·프로그램까지 걸면 프레임이 몇 배가 되는데,
   * 지나가며 보는 종목에 시계열까지 쌓을 일은 없다.
   * ⚠️ 장 밖에는 아무것도 안 한다 — 구독 자체가 꺼져 있다.
   */
  /**
   * 지금 **실제로 구독 중인 종목 코드**. 화면이 초록불을 정확히 그리는 데 쓴다 (2026-10-21).
   * 목록만 주고 값은 안 준다 — 값은 `/latest`·`/stream` 몫이다.
   */
  router.get("/subscribed", (_req, res, next) => {
    try {
      const { client: rt } = hub();
      const codes = rt?.subscribedCodes ?? [];
      res.json({ codes, live: shouldRun(), seats: rt?.seats ?? null });
    } catch (err) {
      next(err);
    }
  });

  router.post("/viewing", async (req, res, next) => {
    try {
      if (!shouldRun()) {
        res.json({ ok: true, live: false, n: 0 });
        return;
      }
      const raw = Array.isArray(req.body?.codes) ? req.body.codes : [];
      /* 한 화면에 보이는 줄은 많아야 서른 남짓이다. 그보다 크면 화면이 아니라 목록 전체다 */
      const codes = raw
        .map((x: unknown) => String(x ?? "").trim())
        .filter(Boolean)
        .slice(0, 60);
      const { client: rt } = await getRealtime(client);
      for (const code of codes) rt.subscribeTransient("0B", subCode(code));
      res.json({ ok: true, live: true, n: codes.length, seats: rt.seats });
    } catch (err) {
      next(err);
    }
  });

  router.post("/probe-nxt", async (req, res, next) => {
    try {
      const code = String(req.body?.code ?? "005930").replace(/[^0-9A-Za-z]/g, "");
      const waitMs = Math.min(60_000, Math.max(5_000, Number(req.body?.waitMs) || 25_000));
      const { client: rt, store } = await getRealtime(client);

      const bare = code;
      const al = `${code}_AL`;
      const before = {
        bare: store.getLatest("0B", bare)?.at ?? null,
        al: store.getLatest("0B", al)?.at ?? null,
        regErrors: rt.registrationErrors.length,
      };

      rt.subscribeTransient("0B", al);
      await new Promise((r) => setTimeout(r, waitMs));

      const after = {
        bare: store.getLatest("0B", bare)?.at ?? null,
        al: store.getLatest("0B", al)?.at ?? null,
      };
      const errs = rt.registrationErrors.slice(before.regErrors);

      res.json({
        code,
        waitedMs: waitMs,
        /** `_AL` 로 프레임이 왔나 — 이 값이 이 실측의 결론이다 */
        alFrames: after.al !== null && after.al !== before.al,
        /** 그 사이 KRX 단독으로도 왔나 (비교용) */
        bareFrames: after.bare !== null && after.bare !== before.bare,
        before,
        after,
        /** 구독이 거절됐으면 여기 남는다 */
        newRegErrors: errs,
        note:
          "alFrames 가 true 면 _AL 구독으로 NXT 시간대 체결을 받을 수 있다는 뜻이다. " +
          "false 라도 그 시각에 그 종목 체결이 없었을 수 있으니 거래가 있는 종목·시간에 다시 재라.",
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **해외 실시간(FE) 종목코드 형식 탐침** (2026-09-08 — 벤티지 "이것도 소켓 연결해서 갱신
   * 주기를 더 빨리 가져갈 수 있을 거 같은데. 국내주식이랑 비슷하게").
   *
   * 8월에 「FE 는 등록만 받고 프레임을 안 준다」로 접었는데, 그때 **item 을 맨 티커**
   * (`NVDA`)로 보냈다. 키움 REST 해외 조회는 거래소를 `stex_tp` 로 **따로** 받는데
   * (`{stex_tp:"ND", stk_cd:"NVDA"}`), 실시간 REG 에는 그런 칸이 없다 — 그러니 item 자체가
   * 거래소를 품은 다른 형식일 가능성이 크다. 등록은 어차피 거절이 안 나므로(키움이 형식을
   * 안 따진다) **프레임이 오는가**로만 가릴 수 있다.
   *
   * 후보를 한꺼번에 걸고 기다렸다가 **어느 형식에 값이 꽂혔는지**를 돌려준다.
   * 미국 정규장(22:30~05:00 KST)에 돌려야 뜻이 있다 — 거래가 없으면 다 false 다.
   */
  /** 키움 미국 소켓(/api/us/websocket) 40초 탐침 — `usWsProbe.ts`. 세션마다 자동으로도 돈다 (2026-12-06) */
  router.post("/probe-us-ws", async (_req, res, next) => {
    try {
      res.json(await runUsWsProbe(client, "수동"));
    } catch (err) {
      next(err);
    }
  });

  router.post("/probe-fe", async (req, res, next) => {
    try {
      const sym = String(req.body?.symbol ?? "NVDA").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      const stex = String(req.body?.stex ?? "ND").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const waitMs = Math.min(90_000, Math.max(5_000, Number(req.body?.waitMs) || 30_000));
      const { client: rt, store } = await getRealtime(client);

      /* 문서가 없으니 흔한 꼴을 전부 건다 — 자리는 임시 구독이라 끝나면 밀려난다 */
      const cands = [
        sym,
        `${stex}@${sym}`,
        `${sym}.${stex}`,
        `${stex}${sym}`,
        `${sym}${stex}`,
        `NAS@${sym}`,
        `${sym}.O`,
        `${sym}.N`,
      ];
      const before: Record<string, number | null> = {};
      for (const c of cands) before[c] = store.getLatest("FE", c)?.at ?? null;
      const errs0 = rt.registrationErrors.length;

      for (const c of cands) rt.subscribeTransient("FE", c);
      await new Promise((r) => setTimeout(r, waitMs));

      const got: string[] = [];
      const after: Record<string, number | null> = {};
      for (const c of cands) {
        after[c] = store.getLatest("FE", c)?.at ?? null;
        if (after[c] !== null && after[c] !== before[c]) got.push(c);
      }
      res.json({
        symbol: sym,
        stex,
        waitedMs: waitMs,
        /** 프레임이 온 형식들 — 비어 있으면 어느 꼴로도 안 온다 */
        worked: got,
        before,
        after,
        newRegErrors: rt.registrationErrors.slice(errs0),
        note:
          "worked 가 비어 있고 그 시각에 미국 정규장이 열려 있었다면, 키움 FE 는 이 계좌로는 " +
          "프레임을 안 주는 것이다(시세 이용 신청이 따로 필요할 수 있다).",
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/probe-second", async (_req, res, next) => {
    try {
      const { client: rt } = await getRealtime(client);
      const firstBefore = { state: rt.state, healthy: rt.healthy };
      const token = await client.accessToken();
      const log: string[] = [];
      // Node 22 내장 WebSocket — realtimeClient 와 같은 물건이다 (ws 패키지 아님)
      const ws = new WebSocket("wss://api.kiwoom.com:10000/api/dostk/websocket");

      const result = await new Promise<Record<string, unknown>>((resolve) => {
        const done = (why: string) => {
          try {
            ws.close();
          } catch {
            /* 이미 닫혔으면 그만 */
          }
          resolve({
            why,
            log,
            firstBefore,
            firstAfter: { state: rt.state, healthy: rt.healthy, lastSeen: rt.lastSeen },
          });
        };
        const timer = setTimeout(() => done("8초 관찰 끝"), 8000);
        ws.onopen = () => {
          log.push("(2번 소켓 연결됨)");
          ws.send(JSON.stringify({ trnm: "LOGIN", token }));
        };
        ws.onmessage = (ev: MessageEvent) => {
          const text = typeof ev.data === "string" ? ev.data : String(ev.data);
          log.push(`← ${text.slice(0, 300)}`);
          try {
            const f = JSON.parse(text) as { trnm?: string; return_code?: number };
            if (f.trnm === "LOGIN" && f.return_code === 0) {
              // 로그인 통과 — 종목 하나를 걸어 REG 응답을 본다
              ws.send(
                JSON.stringify({ trnm: "REG", grp_no: "1", refresh: "1", data: [{ item: ["005930"], type: ["0B"] }] }),
              );
            }
            if (f.trnm === "LOGIN" && f.return_code !== undefined && f.return_code !== 0) {
              clearTimeout(timer);
              done("LOGIN 거절");
            }
          } catch {
            /* JSON 아니어도 로그에는 남았다 */
          }
        };
        ws.onclose = (ev: { code?: number }) => {
          log.push(`(2번 소켓 닫힘 ${ev.code ?? "?"})`);
        };
        ws.onerror = () => {
          log.push("(소켓 오류)");
          clearTimeout(timer);
          done("소켓 오류");
        };
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/connect", async (_req, res, next) => {
    try {
      const { client: rt } = await getRealtime(client);
      await rt.connect();
      res.json({ ok: true, state: rt.state });
    } catch (err) {
      next(err);
    }
  });

  router.post("/subscribe", (req, res) => {
    const type = String(req.body?.type ?? "");
    const item = String(req.body?.item ?? "");
    const { client: rt } = hub();
    if (!rt) {
      res.status(400).json({ error: "먼저 connect 하세요" });
      return;
    }
    /* 손으로 거는 자리 — 화면과 같은 갈래다. 200 정원을 넘기면 오래된 것부터 빠진다 */
    rt.subscribeTransient(type, subCode(item));
    res.json({ ok: true, state: rt.state });
  });

  /**
   * 상태 — **화면이 폴링으로 되돌릴지 정하는 근거.**
   * `healthy` 가 거짓이면 실시간을 믿지 말고 평소대로 폴링하면 된다.
   */
  /**
   * **개발용 값 주입** (2026-09-08) — `localhost` 에서만.
   *
   * 한투 웹소켓은 **앱키당 세션 하나**라(실측 `OPSP8996`) 미니PC 가 물고 있으면 개발 PC 는
   * 붙을 수가 없다. 그러면 「밖에서 온 값이 SSE 로 잘 밀리는가」를 눈으로 볼 길이 없어진다 —
   * 실제로 그것 때문에 화면이 얼어붙은 회귀를 냈다. 그 길을 여기 만들어 둔다.
   */
  router.post("/inject", async (req, res, next) => {
    try {
      const host = String(req.hostname ?? "");
      if (!/^(localhost|127\.0\.0\.1|::1)$/.test(host)) {
        res.status(403).json({ error: "개발 PC 에서만" });
        return;
      }
      const b = req.body as { type?: string; item?: string; values?: Record<string, string> };
      const { store } = await getRealtime(client);
      store.takeExternal(String(b?.type ?? "FE"), String(b?.item ?? "TEST"), b?.values ?? { "10": "1" });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  /** 해외 실시간(한투 웹소켓) 상태 — 붙었나·몇 종목·프레임이 오나 (2026-09-08) */
  router.get("/us-status", (_req, res) => {
    res.json(hantooRealtimeStatus());
  });

  router.get("/status", (_req, res) => {
    const { client: rt, store } = hub();
    res.json({
      enabled: RealtimeClient.enabled,
      state: rt?.state ?? "안 붙음",
      healthy: rt?.healthy ?? false,
      lastSeen: rt?.lastSeen ?? null,
      /*
       * **건 종목 수**와 **값이 온 종목 수**를 갈라 적는다.
       *
       * 예전엔 `keys` 하나뿐이라 「129 면 잘 걸린 건가 아닌가」를 알 수가 없었다 —
       * 거래가 뜸한 종목은 걸려 있어도 키가 안 생기기 때문이다. 둘을 나란히 두면
       * `subscribed` 는 크고 `keys` 가 작을 때 **「걸리긴 걸렸는데 안 도는 종목이
       * 많다」**로 읽히고, 둘 다 작으면 **구독이 실패한 것**이다.
       */
      subscribed: subscribedCount(),
      /*
       * **정원이 어떻게 차 있나** (2026-09-02).
       *
       * `subscribed` 가 200 을 넘으면 키움이 REG 를 통째로 거절하는데(105115),
       * **누가 넘겼는지**를 알아야 고칠 자리가 정해진다 — 스케줄러(`keep`)면
       * 정원 배분을 줄여야 하고 화면(`transient`)이면 밀어내기가 안 도는 것이다.
       */
      seats: peekRealtime().client?.seats ?? null,
      /*
       * 2번 연결 (2026-08-25 이중화) — 정원 190→380. null 이면 안 떠 있는 것
       * (밤 국면이거나 REALTIME_DUAL=0 롤백). 문제가 보이면 .env 한 줄이 롤백이다.
       */
      second: secondInfo(),
      dual: dualEnabled(),
      /* 자리가 없어 못 건 구독 — 0 이 아니면 정원 배분을 줄여야 한다 (2026-09-09) */
      seatRefusals: rt?.seatRefusals ?? 0,
      lastRefused: rt?.lastRefused ?? null,
      keys: store?.health.keys ?? 0,
      /*
       * **등록이 거절된 기록.** 비어 있어야 정상이다.
       * 여기 뭐가 있으면 「연결은 됐는데 프레임이 안 온다」의 답이 여기 있다 —
       * 상태창이 healthy 라고 말해도 등록이 통째로 거절됐을 수 있다.
       */
      regErrors: rt?.registrationErrors ?? [],
    });
  });

  router.get("/log", (_req, res) => {
    const { client: rt } = hub();
    res.json({
      state: rt?.state ?? "안 붙음",
      healthy: rt?.healthy ?? false,
      lastSeen: rt?.lastSeen ?? null,
      log: rt?.log ?? [],
    });
  });

  /**
   * 지금 값 여러 개를 **한 번에** — 화면이 1~2초로 물어보는 자리.
   *
   * ## 물어보면 알아서 구독한다
   *
   * 화면마다 「구독하기」를 따로 챙기면 반드시 빠뜨린다. 여기서 달라는 키를 보고
   * 아직 안 걸린 것을 걸어 준다 — 처음 한두 번은 `null` 이 오지만 곧 채워진다.
   * 구독 요청은 `RealtimeClient` 가 모아서 한 번에 보내므로(105110 제한) 여기서
   * 키를 몇 개 주든 요청은 한 번이다.
   *
   * ## 왜 한 번에 받나
   *
   * 칸마다 따로 물어보면 1초에 열 번이 나간다. 키를 콤마로 이어 보내면 한 번이다.
   */
  /**
   * 체결 탭 — **같은 수량 반복 체결** (2026-12-20).
   *
   * 물어본 종목만 틱을 담기 시작한다(10분마다 다시 물어야 계속 담는다). 처음 물을 때 한 번 키움
   * 최근 체결(`ka10003`)을 앞에 깐다 — 탭을 열자마자 빈 화면이 아니게. 그 뒤로는 TR 을 안 부른다.
   * `win` 분(기본 30, `all` 이면 담은 전부) 안에서 무늬를 센다.
   */
  /**
   * X-Ray — 외국계 창구 순간체결 (2026-12-20). `code` 를 주면 그 종목만, 없으면 실시간 받는 전 종목에서.
   * `min` 원 이상만(기본: 전 종목 3천만 · 종목 0). TR 을 안 부른다 — 실시간 저장소가 이미 센 것을 꺼낼 뿐이다.
   */
  router.get("/xray", async (req, res, next) => {
    try {
      const code = String(req.query.code ?? "").replace(/_(AL|NX)$/i, "").toUpperCase();
      const one = /^[0-9A-Z]{6}$/.test(code) ? code : "";
      const min = Number(req.query.min ?? (one ? 0 : 30_000_000)) || 0;
      const { store } = peekRealtime();
      const raw = store?.getXray(one || undefined, 2000) ?? [];
      const events = raw.filter((e) => e.price === 0 || e.qty * e.price >= min).slice(0, one ? 300 : 400);
      let names: Record<string, string> = {};
      if (!one && events.length > 0) {
        try {
          const idx = await getStockIndex(client);
          for (const e of events) {
            const nm = idx.get(e.code)?.name;
            if (nm) names[e.code] = nm;
          }
        } catch {
          names = {};
        }
      }
      res.json({ live: shouldRun(), events, names });
    } catch (err) {
      next(err);
    }
  });

  router.get("/tape/:code", async (req, res, next) => {
    try {
      const code = String(req.params.code).replace(/_(AL|NX)$/i, "").toUpperCase();
      if (!/^[0-9A-Z]{6}$/.test(code)) {
        res.status(400).json({ error: "bad code" });
        return;
      }
      const winQ = String(req.query.win ?? "30");
      const win = winQ === "all" ? null : Math.max(1, Math.min(600, Number(winQ) || 30));
      const live = shouldRun();
      const { store } = peekRealtime();
      let seeded = false;
      if (RealtimeClient.enabled && live) {
        const { client: rt, store: st } = await getRealtime(client);
        await rt.connect();
        rt.subscribeTransient("0B", subCode(code));
        if (st.watchTape(code)) {
          try {
            const { data } = await client.request<Record<string, unknown>>("/api/dostk/stkinfo", "ka10003", { stk_cd: code });
            const rows = Array.isArray(data.cntr_infr) ? (data.cntr_infr as Record<string, unknown>[]) : [];
            const n = (v: unknown) => Number(String(v ?? "").replace(/[+,\s]/g, "")) || 0;
            const older: TapeTick[] = rows
              .map((r) => ({
                t: String(r.tm ?? "").trim(),
                p: Math.abs(n(r.cur_prc)),
                q: Number(String(r.cntr_trde_qty ?? "").replace(/[,\s]/g, "")) || 0,
              }))
              .filter((r) => r.t.length >= 6 && r.p > 0 && r.q !== 0)
              .reverse();
            st.seedTape(code, older);
            seeded = true;
          } catch {
            /* 깔기는 덤이다 — 실시간만으로도 쌓인다 */
          }
        }
      }
      const tape = (peekRealtime().store ?? store)?.getTape(code) ?? [];
      res.json({ code, live, seeded, collected: tape.length, ...analyzeTape(tape, win) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/latest", async (req, res, next) => {
    try {
      /*
       * 읽기 전용 모드 (2026-08-25, `sub=0`) — **목록 화면 오버레이용.**
       *
       * 시세분석·관심종목은 줄이 백 개다. 보통 모드로 백 개를 물으면 임시구독
       * 백 개가 정원(10자리)을 짓밟는다. 읽기 전용은 **구독을 안 걸고 이미 온 값만**
       * 준다 — 어차피 그 줄들(거래대금 상위·관심종목)은 스케줄러가 KEEP 으로 걸어
       * 뒀으니, 값이 있으면 오고 없으면 null 이다. null 은 화면이 REST 값을 그대로
       * 쓰면 된다. 키 상한도 그래서 넉넉하다(120).
       */
      const readOnly = String(req.query.sub ?? "") === "0";
      const keys = String(req.query.keys ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean)
        .slice(0, readOnly ? 120 : 40);
      if (keys.length === 0) {
        res.json({ enabled: RealtimeClient.enabled, healthy: false, values: {} });
        return;
      }
      if (!RealtimeClient.enabled) {
        res.json({ enabled: false, healthy: false, values: {} });
        return;
      }
      const { client: rt, store } = await getRealtime(client);
      await rt.connect();

      const values: Record<string, { at: number; values: Record<string, string> } | null> = {};
      for (const key of keys) {
        const [type, item] = key.split(":");
        if (!type || !item) continue;
        /*
          **화면이 보는 종목**이다 — 정원(200)에 닿으면 오래 본 것부터 빠진다.
          스케줄러가 건 관심종목·순위는 안 밀린다. 밀려나면 안 되는 쪽이 정해져 있다.
          읽기 전용(sub=0)은 안 건다 — 목록 오버레이가 정원을 먹으면 안 된다.
        */
        if (!readOnly) rt.subscribeTransient(type, subCode(item));
        values[key] = store?.getLatest(type, item) ?? null;
      }
      res.json({ enabled: true, healthy: rt.healthy, lastSeen: rt.lastSeen, values });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 하루치 시계열 — 화면이 그림을 그리는 자리.
   *
   * 오늘 것이 없으면 **파일이 남아 있는 가장 최근 장**으로 되짚는다(토요일이면 금요일).
   * 어느 날 것인지를 `day`·`stale` 로 같이 준다 — 지난 장 것을 오늘인 척 보여주면 안 된다.
   */
  router.get("/series", async (req, res, next) => {
    try {
      const type = String(req.query.type ?? "");
      const item = String(req.query.item ?? "");
      const { client: rt, store } = hub();

      /*
       * ⚠️ **장중에는 지난 장으로 되짚지 않는다.**
       *
       * 되짚기는 마감 뒤·주말에 복기하라고 만든 것이다. 그런데 장중에도 그게 돌아서,
       * 오늘 아직 안 쌓인 종목을 열면 **「8월 21일(금) 장 기준」**이 떴다 —
       * 12시에 지난 금요일 수급을 보여준 것이다. 「왜 전거래일 기준이냐」가 그래서 나왔다.
       *
       * 장중에 오늘 것이 없다는 건 **지금부터 쌓으면 되는 일**이지 지난 장을 볼 일이 아니다.
       */
      const live = shouldRun();

      /*
       * 그리고 **보고 있는 종목은 그 자리에서 구독한다.**
       *
       * 실시간은 스케줄러가 고른 종목(관심종목·거래대금 상위)만 물고 있었다. 그 밖의 종목은
       * 화면을 열어도 영영 안 쌓였다 — 거래상위에서 아무 종목이나 눌러 보는 게 이 앱을
       * 쓰는 방식인데 그때마다 빈 화면이었다.
       * 화면이 물어본 종목은 사람이 지금 보고 있는 종목이므로 구독할 값어치가 있다.
       */
      if (live && rt && type && item) rt.subscribeTransient(type, subCode(item));

      const got = store
        ? live
          ? { points: store.getSeries(type, item), day: "", stale: false }
          : await store.getSeriesOrLast(type, item)
        : { points: [], day: "", stale: false };

      res.json({
        type,
        item,
        points: got.points,
        day: got.day,
        stale: got.stale,
        /** 장중인가 — 화면이 「지금 쌓는 중」과 「지난 장」을 갈라 말할 수 있게 */
        live,
        latest: store?.getLatest(type, item) ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * **여러 종목의 장중 선을 한 번에** (2026-10-15 — 벤티지: "시세분석 리스트에서 봉 옆에
   * 미니스파크, 장중 흐름 그거 붙일 수 있겠어?").
   *
   * 표 한 쪽이 100줄이다. 종목마다 분봉을 받으면 조회 100번이라 말이 안 되고,
   * `/series` 를 100번 부르는 것도 요청이 100개다.
   *
   * **이미 쌓인 것을 읽기만 한다.** 서버는 거래대금 상위·관심종목을 체결(`0B`)로 물고
   * 30초에 한 점씩 하루치를 남긴다 — 그 창고에서 꺼내는 것이라 **키움 조회가 0**이고
   * 요청도 **한 번**이다.
   *
   * ⚠️ **여기서는 구독을 걸지 않는다.** `/series` 는 「사람이 그 종목을 보고 있다」는
   * 뜻이라 그 자리에서 구독하지만, 목록 100줄은 **훑고 지나가는 것**이다. 100종목을
   * 걸면 정원(190)이 한 번에 차서 정작 보고 있는 종목이 밀려난다.
   * 그래서 **안 쌓인 종목은 빈 배열**로 준다 — 화면은 그 칸을 비운다. 없는 것을
   * 있는 척하는 것보다 낫다.
   *
   * 점은 최대 `MAX_PTS` 개로 **고르게 솎는다.** 하루치 30초 간격이면 700점이 넘는데,
   * 48×18 픽셀 그림에 그만큼은 바이트만 먹고 모양은 같다.
   */
  router.get("/sparks", (req, res, next) => {
    try {
      const MAX_ITEMS = 220;
      const MAX_PTS = 40;
      const items = String(req.query.items ?? "")
        .split(",")
        .map((x) => x.trim().replace(/_(AL|NX)$/i, ""))
        .filter(Boolean)
        .slice(0, MAX_ITEMS);
      const { store } = hub();
      const out: Record<string, number[]> = {};
      const missing: string[] = [];
      for (const code of items) {
        const pts = store?.getSeries("0B", code) ?? [];
        if (pts.length < 2) {
          /*
           * **소켓에 없으면 분봉 캐시로** (2026-10-21 — 벤티지: "굳이 미니스파크 만드는 데
           * 소켓에까지 연결해야 되나? … ETF는 비어 있잖아").
           *
           * 구독 정원(185)에 못 든 종목·ETF·프리마켓은 소켓에 체결이 안 쌓여 늘 빈칸이었다.
           * 분봉은 종목당 1콜이라 그 자리에서 받을 수는 없고, **대기열에 넣고 다음 번에**
           * 채운다(`sparkCache`). 화면은 기다리지 않는다.
           */
          const line = getSpark(code);
          if (line && line.length >= 2) out[code] = line;
          else missing.push(code);
          continue;
        }
        const step = Math.max(1, Math.ceil(pts.length / MAX_PTS));
        const line: number[] = [];
        for (let i = 0; i < pts.length; i += step) {
          const v = Math.abs(Number(pts[i].v?.["10"]));
          if (Number.isFinite(v) && v > 0) line.push(v);
        }
        /* 마지막 점은 꼭 넣는다 — 솎다가 지금 값을 떨어뜨리면 선 끝이 과거가 된다 */
        const last = Math.abs(Number(pts[pts.length - 1].v?.["10"]));
        if (Number.isFinite(last) && last > 0 && line[line.length - 1] !== last) line.push(last);
        if (line.length >= 2) out[code] = line;
      }
      /* 못 채운 것은 배경에서 받아 둔다 — 이번 응답이 아니라 다음 번에 쓰인다 */
      const live = shouldRun();
      if (missing.length > 0) requestSparks(missing, live);
      res.json({ lines: out, live });
    } catch (err) {
      next(err);
    }
  });

  /**
   * 오늘 걸린 VI — **종목과 무관한 시장 전체 정보**다.
   *
   * `1h` 는 한 번만 걸면 전체 종목이 오므로, 화면은 이걸 읽기만 하면 된다.
   */
  router.get("/vi", (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 300);
    const { store, client: rt } = hub();
    res.json({ healthy: rt?.healthy ?? false, events: store?.getVi(limit) ?? [] });
  });

  /**
   * 무엇이 얼마나 쌓였나 — 진단용.
   *
   * 기본은 **한 줄 요약**이다. 종목이 천 개면 키 목록은 삼천 줄이라 터미널에서 못 읽는다.
   * 키별로 보려면 `?keys=1`.
   */
  router.get("/store", (req, res) => {
    const { store } = hub();
    if (req.query.keys === "1") {
      res.json({ items: store?.summary ?? [] });
      return;
    }
    res.json(store?.health ?? { day: "", keys: 0, points: 0, pending: 0, types: {} });
  });

  router.post("/close", (_req, res) => {
    hub().client?.close();
    res.json({ ok: true });
  });

  return router;
}
