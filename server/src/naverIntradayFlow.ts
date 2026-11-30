import { recordApiCall } from "./apiUsage.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { getSection, type MarketFlow } from "./marketOverview.js";
import { futuresFlow } from "./naverFuturesFlow.js";

/**
 * 장중 투자자별 **누적 순매수** (2026-08-26 실측 — 「차트 밑에 장중 수급 변화 찍어줘」).
 *
 * 네이버 금융 investorDealTrendTime.naver — 일별(Day)과 같은 표를 **2분 간격**으로
 * 준다. `bizdate=YYYYMMDD&sosok=` 01 코스피 · 02 코스닥 · 03 K200 선물.
 *
 *   행 = <td class="date2">HH:MM</td> + 숫자 10칸(개인·외국인·기관계·기관 세부 6·기타)
 *   단위 = 코스피/코스닥 **억원**, 선물 **계약** (머리글 실측)
 *   한 쪽 10행, 하루 37쪽쯤(09:00~18:06) — 쪽수는 Nnavi 의 최댓값
 *
 * 하루치 = 쪽 수만큼의 요청이다. **시트를 열 때만** 부르고, 오늘은 10분·지난 날짜는
 * 하루 캐시한다. 값이 누적이라 곡선 자체가 「장중 수급 변화」다.
 */

export interface IntraFlowPoint {
  /** HH:MM */
  t: string;
  individual: number;
  foreign: number;
  institution: number;
  /**
   * 표본이 아니라 **마감 확정치로 못 박은 점** (2026-11-30). 화면이 세로 축을 잴 때 이 점을 뺀다 —
   * 마감 구간이 장중 폭의 다섯 배면 낮의 흐름이 바닥에 깔려 안 보인다(벤티지: "잔물결이 작아보이긴 하는데").
   */
  fixed?: true;
}

export type FlowMarket = "01" | "02" | "03";

const cache = new Map<string, { at: number; date: string; points: IntraFlowPoint[] }>();
let goneUntil = 0; // (2026-09-18 E1-b) 410 을 만난 뒤 한 시간은 안 두드린다

/*
 * **우리가 직접 찍는 표본** (2026-09-18 — 벤티지: "지수 클릭하면 당일 수급현황 그래프 보여줬던 거 왜 없앴어? 다시 살려").
 *
 * 네이버가 Time 표를 닫아(410) 곡선이 사라졌다. 같은 그림을 남의 표 없이 그린다 — 시황 「국내 지수」 카드가 이미
 * 받는 오늘 누적 수급(ka10051, flow 섹션·억원)을 **2분마다 한 점씩** 파일에 적어 두면 하루가 곧 누적 곡선이다.
 * 코스피(01)·코스닥(02)은 키움 flow 섹션, K200 선물(03)은 네이버 새 API(m.stock.naver.com/api/index/FUT/trend) — 셋 다 억원.
 * 파일은 data/intradayFlow/YYYY-MM-DD.json 하나에 두 시장. 재시작해도 이어 붙는다.
 */
const SAMPLE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "intradayFlow");
type SampleFile = Partial<Record<FlowMarket, IntraFlowPoint[]>>;
const sampleCache = new Map<string, SampleFile>();

async function loadSamples(date: string): Promise<SampleFile> {
  const hit = sampleCache.get(date);
  if (hit) return hit;
  let f: SampleFile = {};
  try {
    f = JSON.parse(await readFile(join(SAMPLE_DIR, `${date}.json`), "utf-8")) as SampleFile;
  } catch {
    f = {};
  }
  sampleCache.set(date, f);
  return f;
}

/**
 * **표본을 어디서 끊나** (2026-11-30 — 벤티지: "선물은 4시 10분에 끝나잖아 마지막까지. 안 받아온게 문제 아냐?").
 *
 * 맞았다. 15:40 에 손을 떼고 있었다. 그날 선물 곡선은 외국인 **+725** 로 끝났는데 바로 아래 확정 일별 수급은
 * **-13,386** 이었다 — 규모가 네 배, 부호가 반대. **마지막 30분을 통째로 안 받은 것**이다.
 *
 * - **주식(01·02)은 15:40 그대로.** 그 뒤 값은 애프터가 섞인다 — 판정은 정규장 기준이라는 결정(09-16)을 따른다.
 * - **선물(03)은 17:00 까지.** 주간거래가 16:10 에 끝나고 네이버가 ±10분 늦으니 여유를 둔다. 10분에 한 점이라
 *   늘어나는 네이버 호출은 하루 여덟 건뿐이다.
 */
const SAMPLE_TO = { 주식: 15 * 60 + 40, 선물: 17 * 60 } as const;

/** 시황 flow 섹션의 오늘 누적을 한 점 적는다 — 스케줄러가 장중 2분마다 부른다. 같은 분이면 안 적는다 */
export async function sampleIntradayFlow(client: KiwoomClient): Promise<void> {
  const d = new Date(Date.now() + 9 * 3600_000);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (minute < 9 * 60 || minute > SAMPLE_TO.선물) return;
  const date = d.toISOString().slice(0, 10).replace(/-/g, "");
  const t = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const srcs: [FlowMarket, { individual: number; foreign: number; institution: number }][] = [];

  /*
   * `force` 로 **지금 값**을 받는다 (2026-09-21 회귀 점검 🟡). flow 섹션 TTL 이 60초라 2분 주기에서는 늘 만료
   * 상태인데, `getSection` 은 만료면 **옛 값을 주고 뒤에서 갱신**한다 — 그래서 찍히는 점이 늘 한 회차(2분) 늦었다.
   * 어차피 만료라 갱신 조회는 나가고 있었으니 호출 수는 그대로고, 값만 제 시각 것이 된다.
   *
   * ⚠️ 15:40 이 넘으면 **키움은 아예 안 부른다** — 선물 때문에 창을 늘린 것이지 주식 조회를 늘린 게 아니다.
   */
  if (minute <= SAMPLE_TO.주식) {
    const flow = (await getSection("flow", client, { force: true })).data as MarketFlow | null;
    if (flow) srcs.push(["01", flow.kospi], ["02", flow.kosdaq]);
  }

  /* K200 선물(03)은 네이버 새 API(오늘 누적, 억원) */
  /*
   * 선물은 **5분에 한 번만** (2026-09-21 회귀 점검 🟡). 2분마다 부르면 네이버 호출이 하루 200회가 넘는다 —
   * 응답이 100바이트라도 차단 위험은 횟수에 붙는다. 곡선은 5분 간격이면 충분히 읽힌다.
   */
  const fut = d.getUTCMinutes() % 5 === 0 ? await futuresFlow(1).catch(() => []) : [];
  const futToday = fut.length > 0 && fut[fut.length - 1].date.replace(/-/g, "") === date ? fut[fut.length - 1] : null;
  if (futToday) srcs.push(["03", futToday]);
  if (srcs.length === 0) return;

  const f = await loadSamples(date);
  let changed = false;
  for (const [m, src] of srcs) {
    const arr = f[m] ?? (f[m] = []);
    const last = arr[arr.length - 1];
    if (last && last.t === t) continue;
    /* 값이 하나도 안 바뀌었으면(섹션 캐시가 그대로) 점을 안 늘린다 — 곡선이 계단으로 굳지 않게 */
    if (last && last.individual === src.individual && last.foreign === src.foreign && last.institution === src.institution) continue;
    arr.push({ t, individual: src.individual, foreign: src.foreign, institution: src.institution });
    changed = true;
  }
  if (!changed) return;
  try {
    await mkdir(SAMPLE_DIR, { recursive: true });
    await writeFile(join(SAMPLE_DIR, `${date}.json`), JSON.stringify(f), "utf-8");
  } catch {
    /* 못 적어도 다음 2분에 다시 */
  }
}

/** 선물 주간거래 마감 — 마지막 점을 여기보다 뒤로 밀지 않는다 */
const FUT_CLOSE = "16:10";

/**
 * **곡선의 끝을 확정치에 못 박는다** (2026-11-30).
 *
 * 창을 17:00 까지 늘렸어도 표본은 10분에 한 점이고 네이버는 ±10분 늦다 — 마지막 점이 그날 확정치와
 * 어긋날 자리가 남는다. 그런데 바로 아래 「투자자별 순매수」가 **같은 값**을 적는다. 둘이 다르면
 * 화면이 자기모순이다. 표본의 끝과 확정치가 다르면 **확정치를 마지막 점으로 붙인다** — 곡선은 늘
 * 아래 숫자에서 끝난다. 호출은 안 는다(`futuresFlow` 는 5분 캐시, 시트가 어차피 부른다).
 */
async function pinToConfirmed(date: string, pts: IntraFlowPoint[]): Promise<IntraFlowPoint[]> {
  const tail = pts[pts.length - 1];
  if (!tail) return pts;
  const days = await futuresFlow(1).catch(() => []);
  const fix = days[days.length - 1];
  if (!fix || fix.date !== date) return pts;
  if (fix.individual === tail.individual && fix.foreign === tail.foreign && fix.institution === tail.institution) return pts;
  const d = new Date(Date.now() + 9 * 3600_000);
  const now = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const at = now > FUT_CLOSE ? FUT_CLOSE : now;
  const fixed = { t: at, individual: fix.individual, foreign: fix.foreign, institution: fix.institution, fixed: true as const };
  /* 같은 분(또는 그보다 이른 시각)이면 **덧붙이지 않고 갈아끼운다** — 같은 `t` 가 둘이면 간격 계산이 0 분을 본다 */
  return at > tail.t ? [...pts, fixed] : [...pts.slice(0, -1), { ...fixed, t: tail.t }];
}

/** 오늘(없으면 가장 최근 닷새 안) 표본 — 시간 오름차순 */
async function sampledFlow(sosok: FlowMarket): Promise<{ date: string; points: IntraFlowPoint[] }> {
  for (let back = 0; back < 5; back++) {
    const ymd = kstDate(back);
    const f = await loadSamples(ymd);
    const pts = f[sosok] ?? [];
    if (pts.length === 0) continue;
    const date = `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
    return { date, points: sosok === "03" ? await pinToConfirmed(date, pts) : pts };
  }
  return { date: "", points: [] };
}

function num(s: string): number {
  const n = Number(s.replace(/[,+\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function kstDate(back: number): string {
  return new Date(Date.now() + 9 * 3600_000 - back * 86_400_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

async function fetchPage(
  sosok: FlowMarket,
  bizdate: string,
  page: number,
): Promise<{ points: IntraFlowPoint[]; maxPage: number }> {
  const res = await fetch(
    `https://finance.naver.com/sise/investorDealTrendTime.naver?bizdate=${bizdate}&sosok=${sosok}&page=${page}`,
    { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = new TextDecoder("euc-kr").decode(await res.arrayBuffer());

  const points: IntraFlowPoint[] = [];
  const rowRe = /<td class="date2">(\d{2}:\d{2})<\/td>([\s\S]*?)<\/tr>/g;
  for (const m of html.matchAll(rowRe)) {
    const nums = [...m[2].matchAll(/>\s*([+-]?[\d,]+)\s*</g)].map((x) => num(x[1]));
    if (nums.length < 3) continue;
    points.push({ t: m[1], individual: nums[0], foreign: nums[1], institution: nums[2] });
  }

  // 그 날짜의 총 쪽수 — 링크가 &amp;page= 로 이스케이프라 앞걸이 없이 page= 만 본다
  let maxPage = 1;
  const navAt = html.indexOf('class="Nnavi"');
  if (navAt >= 0) {
    const nav = html.slice(navAt, html.indexOf("</table>", navAt) + 8);
    for (const m of nav.matchAll(/page=(\d+)/g)) maxPage = Math.max(maxPage, Number(m[1]));
  }
  return { points, maxPage };
}

/** 하루치 장중 누적 곡선 — 시간 오름차순 */
export async function intradayFlow(
  sosok: FlowMarket,
): Promise<{ date: string; points: IntraFlowPoint[] }> {
  const hit = cache.get(sosok);
  /* 네이버가 닫혀 있으면 우리 표본으로 */
  if (Date.now() < goneUntil) return sampledFlow(sosok);
  if (hit) {
    const past = hit.date !== kstDate(0);
    if (Date.now() - hit.at < (past ? 24 * 3600_000 : 10 * 60_000)) {
      return { date: hit.date, points: hit.points };
    }
  }

  try {
    // 오늘이 휴장이면 표가 빈다 — 값이 나오는 날까지 최대 닷새 물러난다
    for (let back = 0; back < 5; back++) {
      const bizdate = kstDate(back);
      const first = await fetchPage(sosok, bizdate, 1);
      if (first.points.length === 0) continue;

      const maxPage = Math.min(first.maxPage, 40);
      const all = [...first.points];
      // 4개씩 묶어서 — 37쪽을 줄줄이 기다리면 시트가 10초를 넘긴다
      for (let p = 2; p <= maxPage; p += 4) {
        const batch = await Promise.all(
          [p, p + 1, p + 2, p + 3]
            .filter((x) => x <= maxPage)
            .map((x) => fetchPage(sosok, bizdate, x).catch(() => ({ points: [], maxPage: 0 }))),
        );
        for (const b of batch) all.push(...b.points);
      }

      const seen = new Set<string>();
      const points = all
        .filter((x) => (seen.has(x.t) ? false : (seen.add(x.t), true)))
        .sort((a, b) => a.t.localeCompare(b.t));
      const date = `${bizdate.slice(0, 4)}-${bizdate.slice(4, 6)}-${bizdate.slice(6, 8)}`;
      cache.set(sosok, { at: Date.now(), date, points });
      void recordApiCall("naver", `intraFlow:${sosok}`, "ok");
      return { date, points };
    }
    /*
     * 닷새를 물러도 다 비었다 — 200 인데 표가 없는 것이니(주소가 바뀌었거나 점검) 410 과 같은 길로:
     * 실패로 적고 한 시간 쉬고 우리 표본으로 (2026-09-23 전수검토 (나)). 전엔 빈 채로 돌려주고 아무 기록도 없었다.
     */
    void recordApiCall("naver", `intraFlow:${sosok}`, "failed", undefined, "닷새 모두 빈 표");
    goneUntil = Date.now() + 3600_000;
    return sampledFlow(sosok);
  } catch (e) {
    void recordApiCall("naver", `intraFlow:${sosok}`, "failed");
    if (hit) return { date: hit.date, points: hit.points };
    /*
     * (2026-09-18 전수검증 E1-b) 네이버가 이 주소를 **닫았다**(HTTP 410 Gone, 어제 날짜로 물어도 410). 던지면 시트가
     * 열릴 때마다 500 + 스택이다. 「없음」으로 주고 한 시간 동안 다시 안 두드린다. 대체 출처는 따로 정할 일.
     */
    if (e instanceof Error && /HTTP 410/.test(e.message)) {
      goneUntil = Date.now() + 3600_000;
      return sampledFlow(sosok);
    }
    throw e;
  }
}
