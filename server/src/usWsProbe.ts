import type { KiwoomClient } from "./kiwoomClient.js";

/**
 * **키움 미국 실시간 소켓 탐침** (2026-12-06 — 벤티지 "키움소켓을 미국장 시세에 붙이면 어떻게 되는거야?").
 *
 * 9/8 에 「키움 FE 는 등록만 받고 프레임을 안 준다」로 접었다(`realtimeHub.ts`). 그런데 그때
 * **국내 문**(`/api/dostk/websocket`)에 **글자 하나짜리 item**(`NVDA`)을 걸었다. 공식 저장소
 * (Kiwoom-Securities/Kiwoom-REST-API, examples/미국주식/실시간시세)의 미국 예제는 다르다:
 *
 *   주소  /api/us/websocket
 *   REG   data: [{ item: [{ jmcode: "NVDA", stex_tp: "ND" }], type: ["FE"] }]
 *
 * 그 꼴로 **잠깐(40초) 따로 붙어** 프레임이 오는지만 잰다. 국내 소켓은 건드리지 않는다 —
 * 토큰은 REST·국내 소켓과 같은 것(`accessToken()`)을 쓴다. 새로 받으면 8005 로 다 죽는다.
 *
 * 미국 세션마다 한 번씩(KST): 주간거래 11:10 · 프리 18:30 · 정규 23:45 · 애프터 06:30(화~토).
 * 결과는 health.json 「키움미국소켓」 — **개수·코드·FID 번호뿐**(종목·계좌는 안 싣는다).
 * 확인이 끝나면 이 파일은 걷어내거나 본 연결로 바꾼다.
 */

const URL_US = "wss://api.kiwoom.com:10000/api/us/websocket";
const WAIT_MS = 40_000;
/* 세 종목 — 어느 세션에도 거래가 있는 큰 것들 */
const ITEMS = [
  { jmcode: "NVDA", stex_tp: "ND" },
  { jmcode: "TSLA", stex_tp: "ND" },
  { jmcode: "AAPL", stex_tp: "ND" },
];

interface ProbeResult {
  at: string;
  세션: string;
  연결: boolean;
  로그인: string | null;
  등록: string | null;
  실시간프레임: number;
  타입별: Record<string, number>;
  /** 처음 온 REAL 의 FID 번호 목록 — 값은 안 싣는다 */
  필드: string[];
  /** 처음 온 REAL 의 현재가(10)·등락률(12)·체결시간(20) — 맞는 값인지 눈으로 보려고 */
  표본: Record<string, string> | null;
  그밖프레임: string[];
  오류: string | null;
}

const results: ProbeResult[] = [];
let running = false;

export async function runUsWsProbe(kiwoom: KiwoomClient, 세션 = "수동"): Promise<ProbeResult> {
  if (running) throw new Error("탐침이 이미 도는 중");
  running = true;
  const r: ProbeResult = {
    at: new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " "),
    세션,
    연결: false,
    로그인: null,
    등록: null,
    실시간프레임: 0,
    타입별: {},
    필드: [],
    표본: null,
    그밖프레임: [],
    오류: null,
  };
  try {
    const token = await kiwoom.accessToken();
    await new Promise<void>((resolve) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(URL_US);
      } catch (e) {
        r.오류 = String((e as Error).message ?? e).slice(0, 160);
        resolve();
        return;
      }
      const done = () => {
        try {
          ws.close();
        } catch {
          /* 이미 닫힘 */
        }
        resolve();
      };
      const timer = setTimeout(done, WAIT_MS);
      ws.onopen = () => {
        r.연결 = true;
        ws.send(JSON.stringify({ trnm: "LOGIN", token }));
      };
      ws.onerror = (ev) => {
        r.오류 = `소켓 오류 ${String((ev as unknown as { message?: string }).message ?? "")}`.slice(0, 160);
      };
      ws.onclose = (ev) => {
        if (!r.오류 && r.실시간프레임 === 0) r.오류 = `닫힘 ${ev.code} ${ev.reason ?? ""}`.slice(0, 160);
        clearTimeout(timer);
        resolve();
      };
      ws.onmessage = (ev: MessageEvent) => {
        const text = typeof ev.data === "string" ? ev.data : String(ev.data);
        let f: Record<string, unknown>;
        try {
          f = JSON.parse(text) as Record<string, unknown>;
        } catch {
          if (r.그밖프레임.length < 5) r.그밖프레임.push(text.slice(0, 120));
          return;
        }
        const trnm = String(f.trnm ?? "");
        if (trnm === "PING") {
          ws.send(text);
          return;
        }
        if (trnm === "LOGIN") {
          r.로그인 = `${f.return_code ?? "?"} ${String(f.return_msg ?? "")}`.slice(0, 120);
          if (Number(f.return_code) === 0) {
            ws.send(JSON.stringify({ trnm: "REG", grp_no: "1", refresh: "1", data: [{ item: ITEMS, type: ["FE"] }] }));
          }
          return;
        }
        if (trnm === "REG") {
          r.등록 = `${f.return_code ?? "?"} ${String(f.return_msg ?? "")}`.slice(0, 120);
          return;
        }
        if (trnm === "REAL") {
          const data = Array.isArray(f.data) ? (f.data as { type?: string; values?: Record<string, string> }[]) : [];
          for (const d of data) {
            r.실시간프레임 += 1;
            const t = String(d.type ?? "?");
            r.타입별[t] = (r.타입별[t] ?? 0) + 1;
            if (!r.표본 && d.values) {
              r.필드 = Object.keys(d.values).slice(0, 40);
              r.표본 = { "10": d.values["10"] ?? "", "12": d.values["12"] ?? "", "20": d.values["20"] ?? "" };
            }
          }
          return;
        }
        /* 종목 코드가 섞일 수 있어 앞 80자만, 다섯 개까지 */
        if (r.그밖프레임.length < 5) r.그밖프레임.push(text.slice(0, 80));
      };
    });
  } catch (e) {
    r.오류 = String((e as Error).message ?? e).slice(0, 160);
  } finally {
    running = false;
  }
  results.push(r);
  while (results.length > 8) results.shift();
  console.log(`[키움미국소켓] ${r.세션} 로그인=${r.로그인} 등록=${r.등록} 프레임=${r.실시간프레임} 오류=${r.오류 ?? "-"}`);
  return r;
}

/** KST 요일(0=일)·분 → 이 시각에 돌릴 세션 이름 */
const SLOTS: { min: number; days: number[]; 세션: string }[] = [
  { min: 11 * 60 + 10, days: [1, 2, 3, 4, 5], 세션: "주간거래" },
  { min: 18 * 60 + 30, days: [1, 2, 3, 4, 5], 세션: "프리" },
  { min: 23 * 60 + 45, days: [1, 2, 3, 4, 5], 세션: "정규" },
  { min: 6 * 60 + 30, days: [2, 3, 4, 5, 6], 세션: "애프터" },
];

export function startUsWsProbe(kiwoom: KiwoomClient): void {
  if (process.env.KIWOOM_US_WS_PROBE === "0") return;
  const fired = new Set<string>();
  setInterval(() => {
    const d = new Date(Date.now() + 9 * 3600_000);
    const min = d.getUTCHours() * 60 + d.getUTCMinutes();
    const dow = d.getUTCDay();
    const date = d.toISOString().slice(0, 10);
    for (const s of SLOTS) {
      if (!s.days.includes(dow) || min !== s.min) continue;
      const key = `${date}:${s.세션}`;
      if (fired.has(key)) continue;
      fired.add(key);
      void runUsWsProbe(kiwoom, s.세션).catch(() => undefined);
    }
    if (fired.size > 50) fired.clear();
  }, 20_000).unref?.();
}

/** health.json 에 실을 것 */
export function usWsProbeSnapshot(): ProbeResult[] {
  return results.slice();
}
