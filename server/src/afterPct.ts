import { latestRegularCloses, loadCloses } from "./dailyCloses.js";
import { isTradingDay, lastTradingDay } from "./tradingDay.js";

/**
 * **시간외 ±%** — 정규장 종가 대비 지금 값 (2026-12-04).
 *
 * 벤티지: "정규장 지나서는 등락률 옆에 시간외에서 몇프로 등락중인지 작은 글씨로 보여주면 좋을듯?"
 * 저녁 목록의 등락률(−5.91%)은 **전일 종가 대비 지금 값**이라 애프터 움직임이 섞여 있다. 정규장에선 −6.28% 로
 * 끝났고 애프터에서 +0.40% 오른 것인데 한 숫자로는 안 갈린다. 종목상세 머리는 이미 둘을 가른다 — 목록도 같게.
 *
 * - 분모: 15:40 에 KRX 가격으로 찍은 **정규장 종가 파일**(`captureRegularCloses`). 조회 0회.
 * - 분자: 줄의 현재가(`cur_prc`, 통합) — 종목상세 「애프터」 줄과 같은 값.
 * - 언제: 거래일 15:40 뒤 ~ 다음 날 08:00 전, 휴장일 내내. 그 세션의 파일이 있을 때만.
 *   08:00(NXT 프리)부터 15:40 까지는 등락률이 곧 그 세션 값이라 붙이지 않는다(null).
 */

function kstNow(now = new Date()): { ymd: string; hm: number; date: Date } {
  const k = new Date(now.getTime() + 9 * 3600_000);
  return { ymd: k.toISOString().slice(0, 10), hm: k.getUTCHours() * 100 + k.getUTCMinutes(), date: now };
}

/** 지금 「시간외」가 붙을 세션의 날짜(YYYY-MM-DD) — 없으면 null */
function afterSessionDate(now = new Date()): string | null {
  const k = kstNow(now);
  const tradingToday = isTradingDay(now);
  if (tradingToday && k.hm >= 1540) return k.ymd;
  if (tradingToday && k.hm >= 800) return null;
  return lastTradingDay(now);
}

let mem: { at: number; date: string; closes: Map<string, number> | null } | null = null;

/** 장 시작 전(거래일 00:00~09:00)에만 붙는 직전 거래일 값 */
export interface PrevSession {
  /** 직전 거래일 YYYYMMDD */
  date: string;
  close: number;
  /** 그날 정규장 등락률 */
  rate: number | null;
  /** 그날 시간외 마지막 가격의 정규장 종가 대비 */
  afterRate: number | null;
}

/**
 * **장 시작 전엔 키움이 등락률을 0 으로 준다** (2026-12-29 — 리버 점검). 새날 자리로 이미 넘어가서다. 전일 시간외 가격도
 * 같이 사라진다. 그래서 우리 일봉(정규장 종가 `c`, 시간외 종가 `ca`)에서 직전 거래일 값을 따로 붙인다.
 */
async function prevSessions(codes: string[]): Promise<Map<string, PrevSession>> {
  const out = new Map<string, PrevSession>();
  const k = kstNow();
  if (!isTradingDay() || k.hm >= 900) return out;
  const { bars } = await loadCloses();
  const today = k.ymd.replace(/-/g, "");
  const want = lastTradingDay(new Date()).replace(/-/g, "");
  for (const code of codes) {
    const b = (bars?.[code] ?? []).filter((x) => x.d < today);
    const last = b[b.length - 1];
    const prev = b[b.length - 2];
    if (!last || last.d !== want || !(last.c > 0)) continue; // 묵은 일봉이면 안 붙인다
    out.set(code, {
      date: last.d,
      close: last.c,
      rate: prev && prev.c > 0 ? (last.c / prev.c) * 100 - 100 : null,
      afterRate: last.ca && last.ca > 0 ? (last.ca / last.c) * 100 - 100 : null,
    });
  }
  return out;
}

export async function attachAfterPct<T extends { code: string }>(rows: T[]): Promise<(T & { afterPct: number | null; regClose: number | null; prevSession?: PrevSession })[]> {
  const prev = await prevSessions(rows.map((r) => r.code)).catch(() => new Map<string, PrevSession>());
  const date = afterSessionDate();
  let closes: Map<string, number> | null = null;
  if (date) {
    if (!mem || mem.date !== date || Date.now() - mem.at > 60_000) {
      const rc = await latestRegularCloses(date).catch(() => null);
      /* 그 세션 파일이 아니면(서버가 15:40 에 꺼져 있었다) 붙이지 않는다 — 어제 종가 대비를 「시간외」로 보이면 거짓말 */
      mem = { at: Date.now(), date, closes: rc && rc.date === date ? rc.closes : null };
    }
    closes = mem.closes;
  }
  return rows.map((r) => {
    const reg = closes?.get(r.code);
    const px = Math.abs(Number((r as unknown as { cur_prc?: unknown }).cur_prc));
    const afterPct = reg && reg > 0 && Number.isFinite(px) && px > 0 ? (px / reg) * 100 - 100 : null;
    /* 정규장 종가도 같이 — 화면이 실시간 가격으로 다시 낸다 */
    const ps = prev.get(r.code);
    return { ...r, ...(ps ? { prevSession: ps } : {}), afterPct, regClose: afterPct === null ? null : (reg as number) };
  });
}
