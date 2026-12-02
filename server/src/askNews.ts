import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deployOutDir } from "./healthFile.js";
import { newsFeed, type FeedItem } from "./newsFeed.js";
import { sessionOf } from "./marketHours.js";
import { evaluateBuzz } from "./buzzRadar.js";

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

/** 한 창에 몇 건까지 떨구나 */
const MAX_ITEMS = 150;
/** 몇 분 창을 보여주나 — 화면 기본과 같다 */
const WINDOW_MIN = 180;
/**
 * **아침 첫 판만 창을 넓힌다** (2026-12-02, 미니PC 클로드 제보: "아침 첫 판엔 3시간이면
 * 05~08시만 잡힌다 … 22~05시 채널 글은 빠진다"). 맞는 말이다 — 밤사이 미국장이 도는
 * 시간이고, 장 서기 전 한 번은 그걸 다 훑어야 한다.
 */
const MORNING_WINDOW_MIN = 600;
function windowMinutes(): number {
  const h = new Date(Date.now() + 9 * 3600_000).getUTCHours();
  return h === 7 ? MORNING_WINDOW_MIN : WINDOW_MIN;
}

/**
 * **같은 사건을 묶는 열쇠** (미니PC 클로드 제보: "150건 중 뉴욕증시·나스닥이 16건,
 * 11월 물가가 11건 … 묶고 「몇 개 언론사가 썼나」를 붙여 주면 ① 토큰이 크게 줄고
 * ② 그 수가 바로 중요도 신호가 된다").
 *
 * 제목에서 **꾸밈을 걷고 긴 낱말 넷**만 남겨 열쇠로 쓴다. 완벽한 군집화가 아니다 —
 * 「뉴욕증시」 기사 열여섯 개를 한 줄로 만드는 정도면 값을 한다. 틀려도 두 줄로
 * 보일 뿐이라 값을 왜곡하지 않는다(`etfFlow` 의 테마 자동 발견과 같은 태도).
 */
/**
 * **제목에서 뜻 있는 낱말만** — 묶음의 재료.
 *
 * 꾸밈(대괄호·괄호)과 기호를 걷고, 「속보·종합·특징주」처럼 **어느 기사에나 붙는 말**을
 * 뺀다. 이것들을 남겨 두면 서로 다른 사건이 그 말 하나로 묶이거나, 반대로 한쪽에만
 * 붙어서 같은 사건이 안 묶인다.
 */
const STOP = new Set([
  "속보", "종합", "특징주", "단독", "긴급", "마감", "개장", "장중", "오늘", "내일", "어제",
  "지금", "현재", "관련", "전망", "분석", "예상", "가능", "기자", "이슈", "소식", "상황",
  "2보", "3보", "1보", "영상", "포토", "표", "주요", "뉴스", "증시", "주가", "시황",
]);

function tokensOf(title: string): Set<string> {
  return new Set(
    title
      .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
      .replace(/[^가-힣A-Za-z0-9 ]/g, " ")
      .split(/\s+/)
      .map((x) => x.replace(/(이|가|을|를|은|는|에|의|로|와|과|도|만)$/, ""))
      .filter((x) => x.length >= 2 && !STOP.has(x))
      .map((x) => x.toLowerCase()),
  );
}

/** 겹치는 비율 — 둘 중 작은 쪽 기준. 제목 길이가 크게 달라도 같은 사건을 잡는다 */
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit += 1;
  return hit / Math.min(a.size, b.size);
}

/**
 * **떨군 스냅샷의 항목을 기억해 둔다** (2026-12-02 — 번호가 어긋난 걸 실측으로 잡았다).
 *
 * 판정은 20분마다인데 `news.json` 은 5분마다 덮어쓴다. 그런데 되찾는 쪽이 **요청 시점에
 * 피드를 다시 떠서** 번호를 맞추고 있었다 — 창이 굴러가면 56번이 다른 기사가 된다.
 * 실제로 그랬다: 판정은 「코스피 상승폭 축소」인데 56번 자리에 「미래에셋 런던법인」이 있었다.
 * **틀린 제목에 AI 의 이유를 붙여 내보내고 있었던 셈이다.**
 *
 * 그래서 떨굴 때의 항목을 `기준` 시각을 열쇠로 들고 있다가, 판정의 `뉴스기준` 으로 찾는다.
 * 미니PC 클로드가 **제 양식에 없는 그 칸을 스스로 넣어 온** 덕에 맞출 수 있다.
 *
 * 메모리에만 둔다 — 서버가 다시 뜨면 비고, 그동안은 띠가 안 뜰 뿐이다. 틀린 제목을
 * 보여주느니 **안 보여주는 편**이 낫다.
 */
const snapshots = new Map<string, FeedItem[]>();
const SNAP_KEEP = 10;

export const askNewsState = {
  dir: "",
  wrote: 0,
  bytes: 0,
  lastOk: null as string | null,
  lastError: null as string | null,
  /** 돌아온 결과를 마지막으로 읽은 때 — 「클로드가 돌고 있나」가 이 칸으로 보인다 */
  triageAt: null as string | null,
  triageAge: null as number | null,
  /** 판정이 가리킨 스냅샷을 못 찾았나 — 「조용함」과 「어긋남」을 가른다 */
  triageMiss: null as string | null,
};

/** KST 오늘 — 원장 파일 이름이 이 모양이다 */
function kstToday(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 시각을 **한 가지로** — 뉴스는 `+09:00`, 채널은 `Z` 로 섞여 왔다 (미니PC 클로드 제보) */
function kstIso(at: string): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return at;
  return new Date(t + 9 * 3600_000).toISOString().replace("Z", "+09:00");
}

/**
 * **같은 사건을 묶는다.** 대표 하나만 남기고 나머지는 수로 적는다.
 *
 * ⚠️ **떨구는 쪽과 되찾는 쪽이 반드시 같은 함수를 써야 한다.** 번호가 이 묶음의
 * 차례이기 때문이다 — 한쪽만 묶으면 3번이 서로 다른 기사를 가리킨다. 묶음을 넣으면서
 * 하마터면 그렇게 둘 뻔했다.
 */
function grouped(items: FeedItem[]): { rep: FeedItem; n: number; 출처들: Set<string>; 주요: boolean }[] {
  const out: { rep: FeedItem; n: number; 출처들: Set<string>; 주요: boolean; tok: Set<string> }[] = [];
  for (const it of items) {
    const tok = tokensOf(it.title);
    /*
     * **열쇠가 같아야만 묶던 것을 겹침 비율로 바꿨다** (2026-12-02 2차).
     *
     * 첫 판 실측: 687건 → 563묶음. **18% 밖에 안 줄었다.** 「코스피, 5거래일 연속 올라
     * 5430선 회복」과 「코스피 5430선 회복(2보)」이 낱말 넷이 안 맞아 따로 섰다.
     * 그래서 150 으로 자를 때 **413건이 잘려 나갔다** — 그 안에 중요한 게 있어도 못 본다.
     *
     * 겹침 **60%** 면 같은 사건으로 본다. 틀려도 한 줄이 둘로 보일 뿐이고, 제대로
     * 묶이면 잘려 나가는 수가 그만큼 준다.
     */
    const hit = out.find((g) => overlap(tok, g.tok) >= 0.6);
    if (hit) {
      hit.n += 1;
      hit.출처들.add(it.from);
      if (it.major) hit.주요 = true;
      /* 대표는 **먼저 온 것** 그대로 — 바꾸면 「언제부터 돌던 얘기인가」가 흐려진다 */
    } else {
      out.push({ rep: it, n: 1, 출처들: new Set([it.from]), 주요: it.major === true, tok });
    }
  }
  return out.map(({ rep, n, 출처들, 주요 }) => ({ rep, n, 출처들, 주요 }));
}

/**
 * **무엇을 남기고 무엇을 자르나** (2026-12-02 2차).
 *
 * 전에는 `slice(0, 150)` 으로 **앞에서부터** 잘랐다. 그건 「시각 순으로 앞쪽」이라는
 * 뜻일 뿐, 중요한 것이 뒤에 있으면 그냥 버려진다. 점수로 고른다:
 *
 *     묶인수 × 2   여러 곳이 같은 말을 하면 그게 신호다
 *     주요 +3      사람이 추린 주요뉴스 갈래
 *     최신 +2      최근 30분
 *
 * 고른 뒤 **다시 시각 순**으로 세운다 — 읽는 쪽은 시간 흐름으로 보는 게 편하고,
 * 번호는 그 차례다.
 */
function pickTop<T extends { rep: FeedItem; n: number; 주요: boolean }>(all: T[], max: number): T[] {
  if (all.length <= max) return all;
  const now = Date.now();
  const score = (g: T) => {
    const t = Date.parse(g.rep.at);
    const fresh = Number.isFinite(t) && now - t < 30 * 60_000 ? 2 : 0;
    return g.n * 2 + (g.주요 ? 3 : 0) + fresh;
  };
  return [...all]
    .sort((a, b) => score(b) - score(a))
    .slice(0, max)
    .sort((a, b) => Date.parse(b.rep.at) - Date.parse(a.rep.at));
}

async function build(): Promise<Record<string, unknown>> {
  const win = windowMinutes();
  const feed = await newsFeed(win);

  const all = grouped(feed.items);
  const picked = pickTop(all, MAX_ITEMS);
  const items = picked.map((g, i) => ({
    번호: i + 1,
    시각: kstIso(g.rep.at),
    종류: g.rep.fromId ? "채널" : "뉴스",
    출처: g.rep.from,
    제목: g.rep.title,
    /* 80자 — 제목으로 판정이 거의 다 된다는 제보를 받고 120 에서 줄였다 */
    머리: g.rep.body.slice(0, 80),
    주요: g.rep.major === true ? true : undefined,
    갈래: g.rep.category,
    링크: g.rep.link,
    /* 같은 사건을 쓴 곳 수 — 1 이면 안 적는다 */
    쓴곳: g.n > 1 ? g.출처들.size : undefined,
    묶인수: g.n > 1 ? g.n : undefined,
  }));

  /*
   * **「평소 대비 몇 배」를 서버가 붙인다** (미니PC 클로드 제보: "지난 며칠 파일(하루
   * 5MB)을 다 읽어야 해서 사실상 못 쓴다 … 미리 계산해 붙여 주는 게 낫다").
   *
   * 맞는 말이고, **이미 재고 있었다** — `buzzRadar.evaluateBuzz()` 가 최근 12시간 건수와
   * 지난 7일 평균, 그 배수와 종목코드까지 낸다. 원장을 읽을 까닭이 없었다.
   */
  let 버즈: { 말: string; 지금: number; 평소: number; 배수: number; 종목: string[] }[] = [];
  try {
    const b = await evaluateBuzz(12);
    버즈 = b.hits
      .slice(0, 25)
      .map((h) => ({
        말: h.term,
        지금: h.recent,
        평소: Math.round(h.baseline * 10) / 10,
        배수: Math.round(h.ratio * 10) / 10,
        종목: h.codes.slice(0, 4),
      }));
  } catch {
    /* 버즈를 못 받아도 항목은 그대로 간다 */
  }

  const today = kstToday();
  const 기준 = kstIso(new Date().toISOString());
  /* 이 번호가 무엇을 가리켰는지 들고 있는다 — 되찾는 쪽이 같은 것을 봐야 한다 */
  snapshots.set(기준, picked.map((g) => g.rep));
  while (snapshots.size > SNAP_KEEP) {
    const first = snapshots.keys().next().value;
    if (first === undefined) break;
    snapshots.delete(first);
  }

  return {
    기준,
    창분: win,
    설명:
      "최근 " +
      win +
      "분의 뉴스와 텔레그램 채널 글입니다. **같은 사건은 묶어서** 대표 하나만 실었고" +
      "(`쓴곳`·`묶인수`), 중요도는 매기지 않았습니다 — 그걸 골라 달라고 떨구는 파일입니다. " +
      "시각은 전부 KST(+09:00)입니다.",
    뉴스건수: feed.newsCount,
    주요건수: feed.majorCount,
    채널건수: feed.channelCount,
    /*
     * ⚠️ **여기를 틀리게 적고 있었다** (미니PC 클로드 제보: "`잘린수`가 0 인데 450 중
     * 150 만 들어왔다"). 맞다 — `feed.dropped` 는 **피드가** 자기 상한에서 버린 수이고,
     * 그 뒤에 **내가 또 150 으로 잘랐는데** 그 수를 안 셌다. 읽는 쪽은 「다 왔다」고
     * 믿었을 것이다. 「조용한 것」과 「잘린 것」을 가르려고 둔 칸이 거꾸로 거짓말을 했다.
     */
    잘린수: {
      피드: feed.dropped,
      묶은뒤: Math.max(0, all.length - items.length),
      원본건수: feed.items.length,
      묶음수: all.length,
    },
    버즈: {
      설명:
        "최근 12시간 동안 채널에서 **평소보다 몇 배** 많이 나온 말입니다(지난 7일 평균 대비). " +
        "원장을 뒤지지 않아도 되도록 서버가 미리 쟀습니다 — 배수가 큰 말이 제목에 있으면 그 줄을 눈여겨보세요.",
      말들: 버즈,
    },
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
        뉴스기준:
          "⚠️ **반드시** 이 파일의 `기준` 을 그대로 옮겨 적어라. 번호는 이 스냅샷의 차례이고, " +
          "창은 5분마다 굴러간다. 이 칸이 없거나 틀리면 서버가 번호를 못 맞춰 **그 판정을 통째로 버린다**.",
        창분: WINDOW_MIN,
        고른것: [
          {
            번호: "위 항목의 번호",
            중요도: "1~10 정수. 10 이 장을 움직일 사건",
            이유: "한 줄. 왜 중요한지만. 매수·매도 추천 금지, 목표주가 금지",
            종목: ["관련 종목코드 (알면)"],
            확인필요: "true 면 **채널에서만 돌고 뉴스로 확인되지 않은** 건. 이유 줄을 아끼라고 둔 칸이다",
          },
        ],
      },
      규칙: [
        "열 건 안팎으로 골라라. 서른 건을 고르면 안 고른 것과 같다.",
        "번호는 위 항목에 있는 것만 써라. 없는 번호를 지어내면 그 줄은 버려진다.",
        "이유는 **한 줄**이다. 길게 쓰면 비용이 늘고 화면에서 잘린다.",
        "할 말이 없으면 적게 골라라. 억지로 채우면 지어내게 된다.",
        "`뉴스기준` 에 이 파일의 `기준` 을 그대로 옮겨라 — 없으면 판정이 통째로 버려진다.",
        "같은 사건은 이미 묶여 있다(`쓴곳`·`묶인수`). 그래도 따로 올라온 게 보이면 하나만 골라라.",
        "`버즈.말들` 의 배수가 큰 말이 제목에 있으면 중요도를 올려라 — 평소보다 시끄럽다는 뜻이다.",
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
  /** 채널에서만 돌고 뉴스로 확인되지 않은 건 — 화면이 꼬리표를 단다 */
  확인필요?: boolean;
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
      뉴스기준?: string;
      고른것?: TriagePick[];
    };
    const picks = Array.isArray(raw.고른것) ? raw.고른것 : [];
    if (picks.length === 0) return null;

    /*
     * ⚠️ **번호는 「그때 떨군 스냅샷」의 차례다.**
     *
     * 전에는 여기서 피드를 **다시 떠서** 번호를 맞췄다. 창이 5분마다 굴러가므로 20분 전
     * 판정의 56번과 지금의 56번이 **다른 기사**가 된다 — 실측으로 그랬다(판정은 「코스피
     * 상승폭 축소」인데 지금 56번 자리는 「미래에셋 런던법인」). **틀린 제목에 AI 의 이유를
     * 붙여 내보내고 있었다.**
     *
     * 이제 판정이 적어 온 `뉴스기준` 으로 **그때 그 스냅샷**을 찾는다. 못 찾으면
     * **아무것도 안 준다** — 틀린 제목을 보여주느니 띠가 없는 편이 낫다.
     */
    const key = String(raw.뉴스기준 ?? "");
    const items = snapshots.get(key);
    if (!items) {
      askNewsState.triageMiss = key
        ? `그 스냅샷(${key})을 못 찾았습니다 — 서버가 다시 떴거나 너무 오래됐습니다`
        : "판정에 `뉴스기준` 이 없습니다 — 어느 스냅샷을 본 것인지 알 수 없습니다";
      return null;
    }
    askNewsState.triageMiss = null;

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
        확인필요: p.확인필요 === true ? true : undefined,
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
