import { soft } from "./selfApi.js";

/**
 * **지수·해외 지표의 날짜별 종가** (2027-01-01 — 리버 요청: 리포트에 차트를 그리려면 지금 값만으로는 모자란다).
 * 전부 앱이 이미 쓰는 일봉 길에서 온다. 금리는 등락률보다 %p 가 뜻이 있어 같이 준다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const arr = (v: Any): Any[] => (Array.isArray(v) ? v : []);
const r2 = (v: number) => Math.round(v * 100) / 100;
const iso = (d: unknown) => String(d).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

export const HISTORY: Record<string, { 이름: string; 단위: string; yahoo?: string; krx?: string }> = {
  kospi: { 이름: "코스피", 단위: "포인트", krx: "001" },
  kosdaq: { 이름: "코스닥", 단위: "포인트", krx: "101" },
  sp500: { 이름: "S&P500", 단위: "포인트", yahoo: "^GSPC" },
  nasdaq: { 이름: "나스닥 종합", 단위: "포인트", yahoo: "^IXIC" },
  sox: { 이름: "필라델피아 반도체(SOX)", 단위: "포인트", yahoo: "^SOX" },
  vix: { 이름: "VIX", 단위: "포인트", yahoo: "^VIX" },
  wti: { 이름: "WTI 원유 선물", 단위: "달러/배럴", yahoo: "CL=F" },
  usdkrw: { 이름: "달러/원", 단위: "원", yahoo: "KRW=X" },
  us10y: { 이름: "미 국채 10년물 금리", 단위: "%", yahoo: "^TNX" },
  kospi_night: { 이름: "코스피200 야간선물", 단위: "포인트" },
};

/** 분기물 코드(A01YMM)의 만기일 — 그 달 둘째 목요일 */
function expiryOf(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const d = 1 + ((4 - first + 7) % 7) + 7;
  return `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 지금 월물에서 거꾸로 세 월물 — 각 월물이 「가장 가까운 것」이던 날들만 쓴다 */
export function nearContracts(code: string, now = new Date()): { code: string; from: string; to: string }[] {
  const m = /^A01(\d)(\d\d)$/.exec(code);
  if (!m) return [];
  const ny = new Date(now.getTime() + 9 * 3600_000).getUTCFullYear();
  let y = ny - (ny % 10) + Number(m[1]);
  if (y < ny - 5) y += 10;
  if (y > ny + 5) y -= 10;
  let mo = Number(m[2]);
  const out: { code: string; from: string; to: string }[] = [];
  for (let i = 0; i < 3; i += 1) {
    const py = mo <= 3 ? y - 1 : y;
    const pm = mo <= 3 ? 12 : mo - 3;
    /* 만기일 밤(18시 판)부터는 다음 월물이다 */
    out.push({ code: `A01${y % 10}${String(mo).padStart(2, "0")}`, from: expiryOf(py, pm), to: expiryOf(y, mo) });
    [y, mo] = [py, pm];
  }
  return out;
}

async function nightSeries(days: number): Promise<{ rows: unknown[][]; 안내: string; 못받음?: string }> {
  const us = await soft("/overview/section/usMajor");
  const code = String(us.data?.nightFutures?.symbol ?? "");
  const cs = nearContracts(code);
  if (cs.length === 0) return { rows: [], 안내: "", 못받음: us._실패 ?? "지금 월물을 못 찾았다" };
  const rows: unknown[][] = [];
  const miss: string[] = [];
  for (const c of cs) {
    const q = (mk: string) => soft(`/market/futures-chart?code=${c.code}&period=D&days=130&market=${mk}`);
    const [night, day] = await Promise.all([q("CM"), q("F")]);
    if (night._실패 || night.error) miss.push(`${c.code}: ${night._실패 ?? night.error}`);
    const reg = new Map(arr(day.candles).map((x) => [x.t, x.close]));
    for (const x of arr(night.candles)) {
      if (x.t < c.from || x.t >= c.to || !(x.volume > 0)) continue;
      const base = reg.get(x.t);
      rows.push([x.t, x.close, base ? r2((x.close / base - 1) * 100) : null, c.code]);
    }
    if (rows.length >= days) break;
  }
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return {
    rows: rows.slice(-days),
    안내: "날짜는 야간장이 시작한 날(18:00~다음날 06:00). 등락률은 같은 날 정규장 선물 종가 대비. 만기(3·6·9·12월 둘째 목요일) 밤부터 다음 월물로 이어 붙였다",
    ...(miss.length > 0 ? { 못받음: miss.join(", ") } : {}),
  };
}

export async function historyOf(key: string, days: number): Promise<Any> {
  const h = HISTORY[key];
  const head = { 키: key, 이름: h.이름, 단위: h.단위 };
  if (key === "kospi_night") {
    const s = await nightSeries(days);
    return { ...head, 안내: s.안내 || undefined, 못받음: s.못받음, 칸: ["날짜", "종가", "등락률퍼센트", "월물"], 줄: s.rows };
  }
  const d = h.krx ? await soft(`/overview/index/${h.krx}?range=day`) : await soft(`/market/yahoo-chart?symbol=${encodeURIComponent(h.yahoo!)}&range=6mo`);
  const cs = arr(d.candles)
    .filter((c) => c.close > 0 && (!h.krx || c.tradeValue > 0))
    .map((c) => ({ t: iso(h.krx ? c.dt : c.t), c: Number(c.close) }));
  if (cs.length === 0) return { ...head, 못받음: d._실패 ?? d.error ?? "일봉이 비어 있다" };
  const rate = h.단위 === "%";
  const rows = cs.slice(1).map((c, i) => {
    const p = cs[i].c;
    const v = rate ? Math.round(c.c * 1000) / 1000 : r2(c.c);
    return rate ? [c.t, v, r2((c.c / p - 1) * 100), Math.round((c.c - p) * 1000) / 1000] : [c.t, v, r2((c.c / p - 1) * 100)];
  });
  return {
    ...head,
    안내: h.krx
      ? "정규장 종가. 장중이면 마지막 줄은 지금 값이다"
      : `날짜는 현지 거래일. ${/=/.test(h.yahoo!) ? "거의 하루 종일 거래돼 마지막 줄은 아직 안 끝난 값일 수 있다" : "미국 장중이면 마지막 줄은 지금 값이다"}`,
    칸: rate ? ["날짜", "금리", "등락률퍼센트", "변화_퍼센트포인트"] : ["날짜", "종가", "등락률퍼센트"],
    줄: rows.slice(-days),
  };
}
