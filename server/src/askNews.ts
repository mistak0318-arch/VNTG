import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deployOutDir } from "./healthFile.js";
import { newsFeed } from "./newsFeed.js";
import { sessionOf } from "./marketHours.js";

/**
 * **뉴스·텔레그램을 솎으라고 떨군다** (2026-12-02 — 벤티지: "지금의 화제 쪽에 뉴스 쫙
 * 나열하고 텔레그램도 쫙 나열하잖아 … AI로 뉴스를 좀 솎아서 중요도나 이런 거 부분을 더
 * 잘 판단하고").
 *
 * ## 왜 API 가 아니라 파일인가
 *
 * 처음엔 API 로 부르려 했다. 벤티지가 되물었다 — "덩어리 DB들은 사이즈가 크잖아. 이 모든
 * 걸 API로 하기에는 무리가 있어 보이거든." **맞는 말이었다.** 재 보니:
 *
 *     지금의 화제 창(최근 3시간, 상위 N)   ≈      6,000 토큰   ← API 로 충분
 *     뉴스 원장 하루치 newsKeywords/*.json ≈    700,000 토큰   ← 100배가 넘는다
 *     두 달치 84일 전체                    ≈ 6,000만 토큰      ← API 로는 불가능
 *
 * 그런데 **중요도를 제대로 매기려면 원장이 있어야 한다.** 「이 키워드가 오늘 16건인데
 * 평소 1건」을 알아야 급한 건지 아닌지가 갈린다. 원장은 그 기계(미니PC)에 이미 있으므로,
 * **거기 상주하는 클로드가 직접 읽으면 입력 토큰이 0원**이다.
 *
 * ⚠️ 2026-11-24 에 「`claude -p` 로 옮기기」를 접었던 것과 **다른 얘기**다. 그때는
 * *이미 API 로 잘 도는 배치를 옮기는* 문제였고 아껴지는 게 연 8만 원이었다. 이번은
 * **API 로는 아예 못 하는 일**이고, 서버가 CLI 를 부르지도 않는다 — 파일만 오간다.
 *
 * ## 길
 *
 *     서버  → ask\\news.json       최근 창의 뉴스+채널 (이 파일)
 *     클로드 → 원장을 날짜 파일 **하나씩** 읽어 맥락을 댄다
 *     클로드 → ask\\out\\triage.json  고른 것·중요도·한 줄 이유
 *     서버  → 읽어서 「지금의 화제」 맨 위 띠로
 *
 * **서버는 기다리지 않는다.** `triage.json` 이 없거나 낡으면 띠만 빠지고 목록은 그대로
 * 돈다 — AI 가 멈춰도 화면이 멈추지 않는다.
 */

const FILE = "news.json";
/** 돌아오는 길 — 클로드가 **쓸 수 있는 유일한 자리** */
const OUT_DIR = "out";
const OUT_FILE = "triage.json";

/** 한 창에 몇 건까지 떨구나 — 150건이면 30KB 안팎이다 */
const MAX_ITEMS = 150;
/** 몇 분 창을 보여주나 — 화면 기본과 같다 */
const WINDOW_MIN = 180;

export const askNewsState = {
  dir: "",
  wrote: 0,
  bytes: 0,
  lastOk: null as string | null,
  lastError: null as string | null,
  /** 돌아온 결과를 마지막으로 읽은 때 — 「클로드가 돌고 있나」가 이 칸으로 보인다 */
  triageAt: null as string | null,
  triageAge: null as number | null,
};

/** KST 오늘 — 원장 파일 이름이 이 모양이다 */
function kstToday(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

async function build(): Promise<Record<string, unknown>> {
  const feed = await newsFeed(WINDOW_MIN);
  const items = feed.items.slice(0, MAX_ITEMS).map((it, i) => ({
    번호: i + 1,
    시각: it.at,
    종류: it.fromId ? "채널" : "뉴스",
    출처: it.from,
    제목: it.title,
    머리: it.body.slice(0, 120),
    주요: it.major === true ? true : undefined,
    갈래: it.category,
    링크: it.link,
  }));

  const today = kstToday();
  return {
    기준: new Date().toISOString(),
    창분: WINDOW_MIN,
    설명:
      "최근 " +
      WINDOW_MIN +
      "분의 뉴스와 텔레그램 채널 글입니다. 시각 순으로 섞여 있고, 중요도는 매기지 않았습니다 — " +
      "그걸 골라 달라고 떨구는 파일입니다.",
    뉴스건수: feed.newsCount,
    주요건수: feed.majorCount,
    채널건수: feed.channelCount,
    잘린수: feed.dropped,
    항목: items,
    원장: {
      설명:
        "같은 기계의 뉴스 원장입니다. 「오늘 16건인데 평소 1건」 같은 맥락은 여기서만 나옵니다. " +
        "⚠️ 폴더를 통째로 열지 말고 **날짜 파일 하나씩** 읽으세요(하루 4MB).",
      폴더: "C:\\vntg-hts\\server\\data\\newsKeywords",
      오늘: today + ".json",
      구조: {
        byMinute: "키워드 → {분: 건수}. 평소 대비 급증을 이걸로 잽니다",
        articlesByMinute: "분별 전체 기사 수 — 분모",
        samples: "키워드 → [{title, link, press, at}] 실제 기사 제목",
        codes: "키워드 → [종목코드] 매핑",
        presses: "키워드 → {언론사: 건수}",
      },
    },
    돌려주는법: {
      자리: "out\\" + OUT_FILE + "  (이 폴더에서 쓸 수 있는 **유일한** 자리)",
      양식: {
        기준: "ISO 시각 — 네가 판정한 때",
        창분: WINDOW_MIN,
        고른것: [
          {
            번호: "위 항목의 번호",
            중요도: "1~10 정수. 10 이 장을 움직일 사건",
            이유: "한 줄. 왜 중요한지만. 매수·매도 추천 금지, 목표주가 금지",
            종목: ["관련 종목코드 (알면)"],
          },
        ],
      },
      규칙: [
        "열 건 안팎으로 골라라. 서른 건을 고르면 안 고른 것과 같다.",
        "번호는 위 항목에 있는 것만 써라. 없는 번호를 지어내면 그 줄은 버려진다.",
        "이유는 **한 줄**이다. 길게 쓰면 비용이 늘고 화면에서 잘린다.",
        "할 말이 없으면 적게 골라라. 억지로 채우면 지어내게 된다.",
      ],
    },
  };
}

export async function writeAskNews(): Promise<void> {
  const base = await deployOutDir();
  if (!base) return; // 배포 폴더가 없는 기계(개발 PC)에서는 아무 일도 안 한다
  const dir = join(base, "ask");
  askNewsState.dir = dir;
  try {
    const body = JSON.stringify(await build(), null, 1);
    await mkdir(join(dir, OUT_DIR), { recursive: true });
    /* 반쯤 쓰인 파일을 읽히지 않게 — 임시로 쓰고 바꿔치기(askSnapshot 과 같은 수법) */
    const tmp = join(dir, `${FILE}.tmp`);
    await writeFile(tmp, body, "utf-8");
    await rename(tmp, join(dir, FILE));
    askNewsState.wrote += 1;
    askNewsState.bytes = Buffer.byteLength(body);
    askNewsState.lastOk = new Date().toISOString();
    askNewsState.lastError = null;
  } catch (err) {
    askNewsState.lastError = err instanceof Error ? err.message.slice(0, 120) : "알 수 없는 오류";
  }
}

/* ── 돌아오는 길 ──────────────────────────────────────────────────────── */

export interface TriagePick {
  번호: number;
  중요도: number;
  이유: string;
  종목?: string[];
  /** 서버가 번호로 되찾아 붙인다 — 화면은 이것만 본다 */
  제목?: string;
  출처?: string;
  링크?: string;
  시각?: string;
  종류?: string;
}

export interface TriageResult {
  기준: string;
  /** 몇 분 전 판정인가 — 화면이 낡음을 숨기지 않는다 */
  낡음분: number;
  고른것: TriagePick[];
}

/** 이보다 낡으면 안 보여준다 — 두 시간 전 「지금의 화제」는 화제가 아니다 */
const STALE_MIN = 90;

/**
 * 클로드가 써 둔 판정을 읽어 **지금 창의 항목에 붙인다.**
 *
 * 번호만 돌려받으므로 제목·링크는 서버가 다시 붙인다 — 그래야 클로드가 제목을 **옮겨
 * 적다가 틀리는** 일이 없고(저작권 문제도 피한다), 돌려줄 글자 수도 줄어 비용이 준다.
 * 지금 창에 없는 번호는 **버린다** — 창이 흘러가면 그 기사는 이미 화면에 없다.
 */
export async function readTriage(): Promise<TriageResult | null> {
  const base = await deployOutDir();
  if (!base) return null;
  const path = join(base, "ask", OUT_DIR, OUT_FILE);
  try {
    const st = await stat(path);
    const ageMin = (Date.now() - st.mtimeMs) / 60_000;
    askNewsState.triageAt = new Date(st.mtimeMs).toISOString();
    askNewsState.triageAge = Math.round(ageMin);
    if (ageMin > STALE_MIN) return null;

    const raw = JSON.parse(await readFile(path, "utf-8")) as {
      기준?: string;
      고른것?: TriagePick[];
    };
    const picks = Array.isArray(raw.고른것) ? raw.고른것 : [];
    if (picks.length === 0) return null;

    /* 지금 창을 다시 떠서 번호를 맞춘다 — 캐시된 피드라 조회가 안 는다 */
    const feed = await newsFeed(WINDOW_MIN);
    const items = feed.items.slice(0, MAX_ITEMS);

    const out: TriagePick[] = [];
    for (const p of picks) {
      const n = Number(p.번호);
      const it = Number.isInteger(n) && n >= 1 && n <= items.length ? items[n - 1] : null;
      if (!it) continue; // 창이 흘러갔거나 지어낸 번호 — 조용히 버린다
      const score = Number(p.중요도);
      out.push({
        번호: n,
        중요도: Number.isFinite(score) ? Math.max(1, Math.min(10, Math.round(score))) : 5,
        이유: String(p.이유 ?? "").slice(0, 120),
        종목: Array.isArray(p.종목) ? p.종목.slice(0, 4).map(String) : undefined,
        제목: it.title,
        출처: it.from,
        링크: it.link,
        시각: it.at,
        종류: it.fromId ? "채널" : "뉴스",
      });
    }
    if (out.length === 0) return null;
    out.sort((a, b) => b.중요도 - a.중요도);
    return {
      기준: raw.기준 ?? new Date(st.mtimeMs).toISOString(),
      낡음분: Math.round(ageMin),
      고른것: out.slice(0, 12),
    };
  } catch {
    /* 아직 아무도 안 썼거나 반쯤 쓰인 파일 — 띠만 빠진다 */
    return null;
  }
}

/* ── 기동 ─────────────────────────────────────────────────────────────── */

/** KST 지금 — `sessionOf` 가 날짜와 분을 따로 받는다 */
function kstNow(): { date: string; minute: number } {
  const d = new Date(Date.now() + 9 * 3600_000);
  return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/**
 * **장중 5분 · 그 밖 20분.** 읽는 쪽(클로드)은 20분마다 돌지만 떨구는 쪽은 더 자주 해도
 * 싸다 — 로컬 파일 쓰기뿐이고 피드는 캐시에서 나온다. 창이 늘 신선해야 클로드가 집었을 때
 * 「이미 흘러간 기사」를 고르는 일이 줄어든다.
 */
export function startAskNews(): void {
  let tick = 0;
  const run = () => {
    const now = kstNow();
    const s = sessionOf(now.date, now.minute);
    const busy = s === "정규장" || s === "프리" || s === "공백" || s === "애프터";
    tick += 1;
    if (busy || tick % 4 === 0) void writeAskNews();
  };
  void writeAskNews();
  setInterval(run, 5 * 60_000);
  console.log("[물어보기] vntg-deploy\\ask\\news.json — 장중 5분 · 그 밖 20분 (답은 ask\\out\\triage.json)");
}
