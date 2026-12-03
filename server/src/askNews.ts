import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deployOutDir } from "./healthFile.js";
import { newsFeed, type FeedItem } from "./newsFeed.js";
import { sessionOf } from "./marketHours.js";
import { evaluateBuzz } from "./buzzRadar.js";
import { listWatchlist, isDivider, SUPER_GROUP, CROSS_GROUP, FROM_SIGNAL_GROUP } from "./watchlist.js";
import { logTriage, writeAskReview, readReview } from "./triageLog.js";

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

/**
 * **홍보성 보도자료인가** (2026-12-02 3차 — 실측으로 잡았다).
 *
 * 벤티지: "뉴스의 품질이 좋아져야지.. 단순히 중복만 거르는 게 아니라"
 *
 * 오늘 원장의 실제 제목 2,984건으로 묶음 상위를 재 보니 **전부 보도자료**였다:
 *
 *     11곳이 썼다  HD현대, 연말 이웃사랑 성금 30억 기탁
 *     11곳이 썼다  최윤범 회장, 암참 '대미 투자 리더십상' 수상
 *     10곳이 썼다  나태준 대표, 취임 첫날 당진 LNG 발전소 점검
 *      1곳이 썼다  메모리 재고 10일 미만
 *
 * `묶인수 × 2` 로 고르고 있었으니 앞의 셋은 20점대, 알짜는 2점이었다. **「여러 곳이
 * 쓰면 신호」라고 적어 뒀는데, 여러 곳이 쓰는 건 보도자료다** — 150칸을 홍보로 채우고
 * 한 곳만 쓴 알짜를 버리고 있었다. 중복 제거의 문제가 아니라 **고르는 자의 문제**다.
 *
 * ⚠️ **계약·수주·공급은 넣지 않았다.** 「OCI, SK실트론과 폴리실리콘 공급 계약」은
 * 여러 곳이 쓰는 게 맞고 실제로 중요하다. 걸러 낼 것은 **행사·의례**뿐이다.
 */
const PR_WORDS = [
  "성금", "기탁", "기부", "후원", "봉사", "수상", "위촉", "임명", "취임", "간담회",
  "협약", "mou", "캠페인", "동참", "출범", "기념식", "사회공헌", "상생", "나눔",
  "장학", "헌혈", "공로", "표창", "감사패", "선정", "위원장에", "창립",
];

function prLike(title: string): boolean {
  const t = title.toLowerCase();
  return PR_WORDS.some((w) => t.includes(w));
}

/**
 * **걔는 네가 누군지 몰랐다** (2026-12-02 3차).
 *
 * `news.json` 에 들어가던 건 뉴스·채널·버즈뿐이라, 미니PC 클로드는 「시장 일반에
 * 중요한가」로밖에 판정할 수 없었다. 그런데 **네게 중요한 뉴스는 네 종목에 닿는
 * 뉴스**다. 「대원전선 신고가」는 시장에 작은 일이지만 그걸 들고 있으면 제일 큰 일이다.
 *
 * 관심종목 파일 하나만 읽는다 — **새 TR 도, API 도 쓰지 않는다.** 그리고 신호등 상태도
 * 여기 이미 있다: `슈퍼신호등`·`90점대` 같은 자동 그룹이 그 종목의 점수대다.
 *
 * 이름으로 제목을 맞춘다. **앞 글자가 한글이면 버린다** — 실측에서 「**디**와이씨, 차세대
 * 경량 감속기」가 관심종목 「와이씨」로 걸렸다. 다른 회사다. 뒤는 안 막는다: 「삼성전자**가**」
 * 처럼 조사가 붙고, 「현대차**그룹**」은 실제로 그 종목에 닿는 얘기다.
 *
 * 맞은 것은 **후보**다 — 판정은 걔가 제목을 보고 한다.
 */
type MineKind = "보유" | "대기" | "신호등" | "관찰";
const MINE_ORDER: MineKind[] = ["보유", "대기", "신호등", "관찰"];
const MINE_CAP = 220;

interface MineEntry { 이름: string; 코드: string; 갈래: MineKind }

/**
 * 이름이 **낱말로** 들어 있나. 앞 글자가 한글·영숫자면 다른 회사다 —
 * 「디와이씨」는 「와이씨」가 아니다(실측으로 걸렸다).
 */
function hasName(text: string, name: string): boolean {
  let from = 0;
  for (;;) {
    const i = text.indexOf(name, from);
    if (i < 0) return false;
    const prev = i > 0 ? text[i - 1] : "";
    if (!/[가-힣A-Za-z0-9]/.test(prev)) return true;
    from = i + 1;
  }
}

async function mine(): Promise<{ list: MineEntry[]; match: (text: string) => MineEntry[] }> {
  let items: Awaited<ReturnType<typeof listWatchlist>> = [];
  try {
    items = await listWatchlist();
  } catch {
    /* 관심종목을 못 읽어도 나머지는 그대로 간다 */
  }
  /* 점수대 넷은 2026-12-03 에 「신호등」 한 그룹으로 이사했다 — 갈래는 그대로 신호등 */
  const signalGroups = new Set<string>([SUPER_GROUP, CROSS_GROUP, FROM_SIGNAL_GROUP]);
  const seen = new Set<string>();
  const list: MineEntry[] = [];
  for (const kind of MINE_ORDER) {
    for (const it of items) {
      if (isDivider(it.code) || seen.has(it.code)) continue;
      const g = Array.isArray(it.groups) ? it.groups : [];
      const k: MineKind =
        it.status === "holding" ? "보유"
          : it.status === "ready" ? "대기"
            : g.some((x) => signalGroups.has(x)) ? "신호등"
              : "관찰";
      if (k !== kind) continue;
      if (!it.name || it.name.length < 2) continue;
      seen.add(it.code);
      list.push({ 이름: it.name, 코드: it.code, 갈래: k });
      if (list.length >= MINE_CAP) break;
    }
    if (list.length >= MINE_CAP) break;
  }
  /* 긴 이름부터 맞춘다 — 「삼성전자」가 「삼성」보다 먼저 걸려야 한다 */
  const byLen = [...list].sort((a, b) => b.이름.length - a.이름.length);
  const match = (text: string): MineEntry[] => {
    const hit: MineEntry[] = [];
    for (const e of byLen) {
      /* 관찰(가장 약한 갈래)만 두 글자를 막는다 — 흔한 말에 걸릴 값이 가장 적다 */
      if (e.이름.length < (e.갈래 === "관찰" ? 3 : 2)) continue;
      if (hasName(text, e.이름)) hit.push(e);
      if (hit.length >= 3) break;
    }
    return hit;
  };
  return { list, match };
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
     *
     * **그 60% 가 약했다** (2026-12-02 3차, 오늘 원장 제목 2,984건 실측):
     *
     *     0.60 (그때)  묶음 2,198   26% 줄어듦
     *     0.50         묶음 1,888   37%
     *     0.40         묶음 1,741   42%
     *
     * 0.6 에서 묶인 큰 것은 **제목이 거의 같은 재발행**뿐이었고, 정작 같은 사건인
     * 「하나은행장 강성묵」 22건·「코스피 5거래일 연속」 20건·「M&A 미공개정보」 16건은
     * 따로 서 있었다. 제목 중앙값이 8낱말이라 **60%면 5낱말이 같아야 한다** — 같은
     * 사건을 다르게 쓴 제목은 2~3낱말만 겹친다. **0.45 로 내린다.**
     */
    const hit = out.find((g) => overlap(tok, g.tok) >= 0.45);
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
 * **무엇을 남기고 무엇을 자르나** (2026-12-02 2차, 3차에 다시 짰다).
 *
 * 전에는 `slice(0, 150)` 으로 **앞에서부터** 잘랐다. 그건 「시각 순으로 앞쪽」이라는
 * 뜻일 뿐, 중요한 것이 뒤에 있으면 그냥 버려진다. 그래서 점수로 골랐는데, 그 점수가
 * `묶인수 × 2` 였다 — **그게 두 가지를 거꾸로 했다.**
 *
 * ## ① 보도자료가 위로 올라갔다
 *
 * 열한 곳이 쓴 「성금 30억 기탁」이 22점, 한 곳만 쓴 「메모리 재고 10일 미만」이 2점.
 * `prLike` 로 행사·의례를 끌어내리고, **묶인수 가중에 상한(넷)을 둔다** — 열한 곳이
 * 썼다고 네 곳보다 더 중요한 건 아니다.
 *
 * ## ② 텔레그램을 체계적으로 버리고 있었다
 *
 * 벤티지: "뉴스뿐만 아니라 텔레그램에서도 가져와야 되. 양질이고 더 빠른 정보는
 * 텔레그램이거든"
 *
 * **같이 떨구고는 있었지만 자를 때 같은 저울에 올렸다.** 채널 글은 한 곳이 쓰니 거의
 * `묶인수 1`(2점)이고 `주요`(+3)는 뉴스에만 붙는 갈래다 — 둘 다 뉴스에 유리한 눈금이라,
 * 150칸 다툼에서 채널이 먼저 잘려 나갔다. 13:21 실측에서 **채널 409건이 뉴스 216건보다
 * 많았는데** 판정에 오른 건 절반이었다.
 *
 * 그래서 **몫을 따로 둔다** — 채널 90칸·뉴스 60칸. 한쪽이 모자라면 남는 칸은 다른 쪽이
 * 쓴다. 점수로만 하면 눈금이 아무리 공평해도 「많이 쓴 쪽」이 이긴다.
 *
 *     내것 보유·대기 +9 · 신호등 +7 · 관찰 +5   네 종목에 닿는 뉴스가 네게 중요한 뉴스다
 *     묶인수 min(n,4) × 2                       넷에서 멈춘다 (홍보성이면 0)
 *     주요 +3                                   사람이 추린 주요뉴스 갈래
 *     최신 +2                                   최근 30분
 *     버즈 +2                                   평소보다 시끄러운 말이 제목에 있다
 *     홍보 -5                                   행사·의례
 *
 * 고른 뒤 **다시 시각 순**으로 세운다 — 읽는 쪽은 시간 흐름으로 보는 게 편하고,
 * 번호는 그 차례다.
 */
const CHANNEL_SLOTS = 90;

interface Pickable { rep: FeedItem; n: number; 주요: boolean; 내것: MineEntry[]; 홍보: boolean }

function scoreOf(g: Pickable, buzz: string[], now: number): number {
  const t = Date.parse(g.rep.at);
  const fresh = Number.isFinite(t) && now - t < 30 * 60_000 ? 2 : 0;
  const k = g.내것[0]?.갈래;
  const mineBonus = k === "보유" || k === "대기" ? 9 : k === "신호등" ? 7 : k === "관찰" ? 5 : 0;
  const dup = g.홍보 ? 0 : Math.min(g.n, 4) * 2;
  const hot = buzz.some((w) => g.rep.title.includes(w)) ? 2 : 0;
  return mineBonus + dup + (g.주요 ? 3 : 0) + fresh + hot - (g.홍보 ? 5 : 0);
}

function pickTop<T extends Pickable>(all: T[], max: number, buzzWords: string[]): T[] {
  if (all.length <= max) return all;
  const now = Date.now();
  const buzz = buzzWords.filter((w) => w.length >= 2);
  const score = (g: T) => scoreOf(g, buzz, now);
  const byScore = (xs: T[]) => [...xs].sort((a, b) => score(b) - score(a));
  const ch = byScore(all.filter((g) => g.rep.fromId));
  const nw = byScore(all.filter((g) => !g.rep.fromId));
  /* 몫을 쓰지 못한 쪽의 남은 칸은 다른 쪽에 준다 — 밤에는 채널만 돈다 */
  const chTake = Math.min(ch.length, Math.max(CHANNEL_SLOTS, max - nw.length));
  const nwTake = Math.min(nw.length, max - chTake);
  const out = [...ch.slice(0, chTake), ...nw.slice(0, nwTake)];
  return out.sort((a, b) => Date.parse(b.rep.at) - Date.parse(a.rep.at));
}

async function build(): Promise<Record<string, unknown>> {
  const win = windowMinutes();
  const feed = await newsFeed(win);

  /*
   * **버즈를 먼저 잰다** — 고르는 점수가 이걸 쓴다(평소보다 시끄러운 말이 제목에 있으면
   * 그 줄은 남긴다). 전에는 고른 뒤에 쟀다.
   */
  let 버즈: { 말: string; 지금: number; 평소: number; 배수: number; 종목: string[] }[] = [];
  try {
    const b = await evaluateBuzz(12);
    버즈 = b.hits.slice(0, 25).map((h) => ({
      말: h.term,
      지금: h.recent,
      평소: Math.round(h.baseline * 10) / 10,
      배수: Math.round(h.ratio * 10) / 10,
      종목: h.codes.slice(0, 4),
    }));
  } catch {
    /* 버즈를 못 받아도 항목은 그대로 간다 */
  }

  const my = await mine();
  const all = grouped(feed.items).map((g) => ({
    ...g,
    내것: my.match(`${g.rep.title} ${g.rep.body.slice(0, 80)}`),
    홍보: prLike(g.rep.title),
  }));
  const picked = pickTop(
    all,
    MAX_ITEMS,
    버즈.map((b) => b.말),
  );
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
    /* **벤티지의 종목에 닿았나** — 이름이 제목·머리에 보였다는 뜻, 후보다 */
    내것: g.내것.length > 0 ? g.내것.map((e) => `${e.이름}(${e.갈래})`) : undefined,
    /* 행사·의례로 보인다 — 서버가 점수를 깎은 것이고, 판정은 네가 한다 */
    홍보성: g.홍보 ? true : undefined,
  }));

  /*
   * **꼭 볼 것** (2026-12-03 — 벤티지: "어제 미니pc랑 작업해서 뉴스 품질이 좋아졌는지 체크해봐").
   *
   * 걔의 첫 채점(12-03 16:39)은 **고른 것 평균 3.9/5** 로 괜찮았는데, 낮에 크게 번진 넷을
   * 한 번도 안 골랐다 — SK그룹 인사 51건 · DL이앤씨 회장 논란 46건 · 현대차 울산 신공장 35건 ·
   * 서울 아파트값 하락 전환 31건. **SK·현대차는 내것이었다.**
   *
   * 내 탓이 크다: 12-02 에 「여러 곳이 쓴 건 보도자료일 수 있으니 `묶인수` 를 중요도로 읽지
   * 마라」를 넣었다. 성금·수상을 거르려던 말이 **진짜 큰 사건까지** 밀어냈다.
   *
   * 그래서 **고르진 않아도 반드시 보고 지나가야 할 줄**을 서버가 집어 준다. 셋 중 하나면 든다:
   *   · 홍보성이 아닌데 네 곳 이상이 썼다
   *   · 내것(보유·대기·신호등)에 닿는다
   *   · 이 창의 뉴스에서 **다섯 곳 이상**이 쓴 말이 제목에 있다 — 인사·준공처럼 제목이 제각각이라
   *     한 묶음으로 안 묶이는 사건을 이걸로 잡는다(말마다 가장 많이 쓴 줄 하나만)
   * 그리고 안 골랐으면 **까닭을 한 줄** 적게 한다. 채점 때 「봤는데 버렸나 / 아예 안 올라왔나」가 갈린다.
   */
  const pressOf = new Map<string, Set<string>>();
  for (const it of feed.items) {
    if (it.fromId) continue;
    for (const w of tokensOf(it.title)) {
      if (/^\d+$/.test(w)) continue;
      const set = pressOf.get(w) ?? new Set<string>();
      set.add(it.from);
      pressOf.set(w, set);
    }
  }
  const 뉴스화제 = [...pressOf.entries()]
    .filter(([, v]) => v.size >= 5)
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 15)
    .map(([w, v]) => ({ 말: w, 곳: v.size }));
  const 꼭볼것: { 번호: number; 왜: string }[] = [];
  const whyOf = new Map<number, string[]>();
  const add = (no: number, why: string) => {
    const l = whyOf.get(no) ?? [];
    if (!l.includes(why)) l.push(why);
    whyOf.set(no, l);
  };
  picked.forEach((g, i) => {
    if (!g.홍보 && g.출처들.size >= 4) add(i + 1, `${g.출처들.size}곳이 씀`);
    const k = g.내것.find((e) => e.갈래 === "보유" || e.갈래 === "대기" || e.갈래 === "신호등");
    if (k) add(i + 1, `내것 ${k.이름}(${k.갈래})`);
  });
  for (const { 말, 곳 } of 뉴스화제) {
    let best = -1;
    picked.forEach((g, i) => {
      if (g.홍보 || g.rep.fromId) return;
      if (!tokensOf(g.rep.title).has(말)) return;
      if (best < 0 || g.출처들.size > picked[best].출처들.size) best = i;
    });
    if (best >= 0) add(best + 1, `뉴스 ${곳}곳이 쓴 말 「${말}」`);
  }
  for (const [no, why] of [...whyOf.entries()].sort((a, b) => a[0] - b[0])) 꼭볼것.push({ 번호: no, 왜: why.join(" · ") });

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
      "시각은 전부 KST(+09:00)입니다. **`내것` 이 붙은 항목은 벤티지가 보고 있는 종목에 " +
      "닿습니다 — 그게 이 화면에서 가장 중요한 신호입니다.**",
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
      /* 채널에 90칸을 떼어 둔다 — 「양질이고 더 빠른 정보는 텔레그램」(벤티지) */
      실린채널: items.filter((x) => x.종류 === "채널").length,
      실린뉴스: items.filter((x) => x.종류 === "뉴스").length,
    },
    내것: {
      설명:
        "**벤티지가 보고 있는 종목입니다.** 관심종목 파일에서 그대로 가져왔습니다 — " +
        "`보유`는 들고 있는 것, `대기`는 조건이 오면 사려는 것, `신호등`은 슈퍼신호등·점수대 " +
        "그룹에 든 것, `관찰`은 담아 두고 보는 것입니다. **중요도는 시장 일반이 아니라 " +
        "이 목록을 기준으로 매기세요** — 「대원전선 신고가」는 시장에 작은 일이지만 " +
        "벤티지가 들고 있으면 그에게는 제일 큰 일입니다. " +
        "항목의 `내것` 칸은 서버가 **이름으로 맞춰 본 후보**입니다(엉뚱하게 걸릴 수 있으니 " +
        "제목을 보고 판단하세요). 반대로 `내것` 이 없어도 그 종목 얘기일 수 있습니다 — " +
        "종목코드나 자회사·제품 이름으로 나오는 경우입니다.",
      수: my.list.length,
      보유: my.list.filter((e) => e.갈래 === "보유").map((e) => `${e.이름}(${e.코드})`),
      대기: my.list.filter((e) => e.갈래 === "대기").map((e) => `${e.이름}(${e.코드})`),
      신호등: my.list.filter((e) => e.갈래 === "신호등").map((e) => `${e.이름}(${e.코드})`),
      관찰: my.list.filter((e) => e.갈래 === "관찰").map((e) => e.이름),
    },
    버즈: {
      설명:
        "최근 12시간 동안 채널에서 **평소보다 몇 배** 많이 나온 말입니다(지난 7일 평균 대비). " +
        "원장을 뒤지지 않아도 되도록 서버가 미리 쟀습니다 — 배수가 큰 말이 제목에 있으면 그 줄을 눈여겨보세요.",
      말들: 버즈,
    },
    꼭볼것: {
      설명:
        "**고르든 안 고르든 하나씩 보고 지나가야 할 줄**입니다. 여러 곳이 썼거나(홍보성 제외), " +
        "내것에 닿거나, 이 창의 뉴스에서 다섯 곳 이상이 쓴 말이 제목에 있는 줄입니다. " +
        "**안 골랐으면 `안고른꼭볼것` 에 까닭을 한 줄** 적으세요. 12-03 에 SK그룹 인사(51건)·" +
        "DL이앤씨 논란(46건)·현대차 울산 신공장(35건)·아파트값 하락 전환(31건)을 한 번도 안 골랐습니다.",
      뉴스화제: 뉴스화제,
      줄: 꼭볼것.slice(0, 40),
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
        안고른꼭볼것: [{ 번호: "`꼭볼것.줄` 의 번호", 까닭: "한 줄 — 예: 「행사」「어제 이미 고름」「장과 무관한 사회 뉴스」" }],
      },
      규칙: [
        "열 건 안팎으로 골라라. 서른 건을 고르면 안 고른 것과 같다.",
        "**`내것` 에 닿는 건을 먼저 본다.** 시장 일반에 10 인 사건보다 그의 보유 종목에 7 인 " +
          "사건이 그에게는 크다. 보유·대기 > 신호등 > 관찰 순이다.",
        "**행사·의례는 고르지 마라.** 성금·기탁·수상·취임·협약식·캠페인은 열 곳이 써도 " +
          "장을 움직이지 않는다(`홍보성: true` 가 붙어 있다). **그러나 홍보성이 아닌데 여러 곳이 " +
          "썼으면 큰 사건일 가능성이 높다** — 그룹 인사·공장 준공·지배구조 논란·부동산 통계 같은 것. " +
          "12-03 에 이걸 통째로 놓쳤다.",
        "**`꼭볼것.줄` 은 하나씩 봐라.** 고르지 않았으면 `안고른꼭볼것` 에 까닭 한 줄. 반도체·지수만 " +
          "거듭 고르다 다른 큰 사건을 놓치는 게 지금 가장 큰 구멍이다.",
        "**채널(텔레그램) 글을 홀대하지 마라.** 한 곳만 썼다고 작은 일이 아니다 — 빠르고 " +
          "질 좋은 정보가 거기서 먼저 온다. 뉴스에 아직 없는 건이면 그게 값이다(`확인필요` 를 쓴다).",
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
  /** "서버" 면 AI 가 아니라 서버 점수로 고른 것 (2026-12-03~) */
  방식?: "AI" | "서버";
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
      안고른꼭볼것?: { 번호?: unknown; 까닭?: unknown }[];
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
    /*
     * **채점판에 보관한다** (2026-12-02). `triage.json` 은 20분마다 덮이고 90분이면 안 읽는다 —
     * 적어 두지 않으면 어제 10시에 걔가 무엇을 중요하다고 했는지 **영원히 알 수 없다.**
     * 같은 판은 `뉴스기준` 으로 걸러지므로 화면을 몇 번 열어도 한 번만 적힌다.
     */
    const 안고름 = (Array.isArray(raw.안고른꼭볼것) ? raw.안고른꼭볼것 : [])
      .map((x) => {
        const no = Number(x?.번호);
        const it = Number.isInteger(no) && no >= 1 && no <= items.length ? items[no - 1] : null;
        return it ? { 제목: it.title, 종류: it.fromId ? "채널" : "뉴스", 까닭: String(x?.까닭 ?? "").slice(0, 80) } : null;
      })
      .filter((x): x is { 제목: string; 종류: string; 까닭: string } => x !== null)
      .slice(0, 40);
    void logTriage({
      뉴스기준: key,
      판정시각: raw.기준 ?? new Date(st.mtimeMs).toISOString(),
      안고름: 안고름.length ? 안고름 : undefined,
      고른것: out.map((p) => ({
        번호: p.번호,
        중요도: p.중요도,
        이유: p.이유,
        종목: p.종목,
        확인필요: p.확인필요,
        제목: p.제목 ?? "",
        출처: p.출처 ?? "",
        종류: p.종류 ?? "",
        시각: p.시각 ?? "",
      })),
    });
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

/* ── 서버가 고른다 (2026-12-03) ─────────────────────────────────────────── */

/**
 * **미니PC 클로드를 뺐다** (2026-12-03 — 벤티지: "미니pc가 토큰만 먹는거고 제값못하면
 * 빼는게 나을거 같다서" → 「지금 뺀다」).
 *
 * 걔의 첫 채점은 고른 것 3.9/5 였지만 **서버 점수보다 낫다는 증거는 없었다**(비교한 적이
 * 없다). 그리고 크게 번진 넷을 놓쳤는데, 그건 서버 점수가 이미 위로 올리는 종류였다.
 * 하루 25판 × 3만 토큰을 Pro 한도에서 나눠 쓸 까닭이 없다.
 *
 * 띠는 남긴다 — 대신 **서버가 같은 재료로 고른다**. 점수는 `scoreOf`(내것·여러 곳·주요·
 * 버즈·최신) 그대로에 **「이 창 뉴스에서 다섯 곳 이상이 쓴 말」** +3(12-03 에 놓친 넷을
 * 잡으려고 만든 기준). 홍보성은 뺀다. 같은 사건이 셋으로 갈라져 있으면(신한은행장 ×3)
 * 띠가 한 사건으로 차니 **화제 말이 겹치는 줄은 하나만**. 채널은 최대 3칸을 먼저 준다.
 *
 * 「이유」는 지어내지 않는다 — 왜 올라왔는지(몇 곳이 썼나·내것·많이 나온 말)만 적는다.
 * AI 코드는 지우지 않았다: `VNTG_ASK_AI=1` 이면 예전처럼 미니PC 에 떨구고 읽는다.
 */
let serverCache: { at: number; v: TriageResult } | null = null;

/** health.json 「화제띠」 — 폰에서 띠가 안 보였을 때(12-03 23:04) 밖에서 갈라 볼 길이 없었다 */
export const serverPicksState = {
  때: null as string | null,
  건수: null as number | null,
  후보: null as number | null,
  기사: null as number | null,
  오류: null as string | null,
  오류때: null as string | null,
};

export async function serverPicks(): Promise<TriageResult | null> {
  if (serverCache && Date.now() - serverCache.at < 5 * 60_000) return serverCache.v;
  try {
    const v = await serverPicksRaw();
    serverPicksState.때 = new Date().toISOString();
    serverPicksState.건수 = v.고른것.length;
    return v;
  } catch (e) {
    serverPicksState.오류 = String((e as Error)?.stack ?? e).slice(0, 300);
    serverPicksState.오류때 = new Date().toISOString();
    throw e;
  }
}

async function serverPicksRaw(): Promise<TriageResult> {
  const feed = await newsFeed(windowMinutes());
  let buzz: string[] = [];
  try {
    buzz = (await evaluateBuzz(12)).hits.slice(0, 25).map((h) => h.term).filter((w) => w.length >= 2);
  } catch {
    /* 버즈 없이도 고른다 */
  }
  const my = await mine();
  const all = grouped(feed.items)
    .map((g) => ({ ...g, 내것: my.match(`${g.rep.title} ${g.rep.body.slice(0, 80)}`), 홍보: prLike(g.rep.title) }))
    .filter((g) => !g.홍보);

  const pressOf = new Map<string, Set<string>>();
  for (const it of feed.items) {
    if (it.fromId) continue;
    for (const w of tokensOf(it.title)) {
      if (/^\d+$/.test(w)) continue;
      const set = pressOf.get(w) ?? new Set<string>();
      set.add(it.from);
      pressOf.set(w, set);
    }
  }
  const topicWords = new Map([...pressOf.entries()].filter(([, v]) => v.size >= 5).map(([w, v]) => [w, v.size]));

  serverPicksState.기사 = feed.items.length;
  serverPicksState.후보 = all.length;
  const now = Date.now();
  const rated = all.map((g) => {
    const tok = tokensOf(g.rep.title);
    const words = [...tok].filter((w) => topicWords.has(w)).sort((a, b) => (topicWords.get(b) ?? 0) - (topicWords.get(a) ?? 0));
    const why: string[] = [];
    if (g.출처들.size >= 2) why.push(`${g.출처들.size}곳이 씀`);
    const k = g.내것[0];
    if (k) why.push(`내것 ${k.이름}(${k.갈래})`);
    if (words.length) why.push(`많이 나온 말 「${words[0]}」(${topicWords.get(words[0])}곳)`);
    if (g.주요) why.push("주요 뉴스");
    if (buzz.some((w) => g.rep.title.includes(w))) why.push("채널에서 평소보다 시끄러움");
    return { g, words: new Set(words), score: scoreOf(g, buzz, now) + (words.length ? 3 : 0), why };
  });
  rated.sort((a, b) => b.score - a.score || Date.parse(b.g.rep.at) - Date.parse(a.g.rep.at));

  const out: typeof rated = [];
  const usedWords = new Set<string>();
  const take = (r: (typeof rated)[number]) => {
    if (out.includes(r)) return false;
    if ([...r.words].some((w) => usedWords.has(w))) return false;
    out.push(r);
    r.words.forEach((w) => usedWords.add(w));
    return true;
  };
  /* 채널 먼저 최대 3칸 — 여러 곳·주요 가중이 뉴스 편이라 점수만으로는 채널이 안 오른다 */
  let ch = 0;
  for (const r of rated) if (ch < 3 && r.g.rep.fromId && r.score >= 4 && take(r)) ch += 1;
  for (const r of rated) {
    if (out.length >= 10) break;
    if (r.score < 4) break;
    take(r);
  }
  out.sort((a, b) => b.score - a.score);
  const v: TriageResult = {
    기준: new Date().toISOString(),
    낡음분: 0,
    방식: "서버",
    고른것: out.map((r, i) => ({
      번호: i + 1,
      중요도: Math.round(r.score),
      이유: r.why.join(" · ") || "최신",
      종목: r.g.내것.length ? r.g.내것.slice(0, 3).map((e) => e.코드).filter(Boolean) : undefined,
      제목: r.g.rep.title,
      출처: r.g.rep.from,
      링크: r.g.rep.link,
      시각: r.g.rep.at,
      종류: r.g.rep.fromId ? "채널" : "뉴스",
    })),
  };
  serverCache = { at: Date.now(), v };
  return v;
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
  /* 미니PC 클로드를 뺐다 (2026-12-03) — 다시 켜려면 VNTG_ASK_AI=1 */
  if (process.env.VNTG_ASK_AI !== "1") {
    console.log("[물어보기] 화제 솎기는 서버 점수로 (미니PC AI 꺼짐 · VNTG_ASK_AI=1 이면 켬)");
    return;
  }
  let tick = 0;
  const run = () => {
    const now = kstNow();
    const s = sessionOf(now.date, now.minute);
    const busy = s === "정규장" || s === "프리" || s === "공백" || s === "애프터";
    tick += 1;
    if (busy || tick % 4 === 0) void writeAskNews();
    /*
     * **화면이 안 열려 있어도 판정을 보관한다** (채점판, 2026-12-02).
     *
     * `readTriage` 는 여태 화면이 물어볼 때만 돌았다 — 벤티지가 그 화면을 안 열고 지나간
     * 판정은 보관될 길이 없었다. 싸다(파일 하나 stat + 작은 JSON 읽기).
     *
     * **시간 제한을 걷어냈다** (같은 날 저녁, 벤티지: "24시간 돌아가라니깐 왜 자꾸 정규장
     * 시간에만 맞춰놔"). 밤 판정을 안 보관하면 **밤에 고른 것은 채점을 못 받는다** —
     * 미국장 시간대가 통째로 채점판에서 빠진다.
     */
    void readTriage();
    /* 한 시간에 한 번 — 돌아보라고 떨구고, 돌아온 채점을 읽는다 */
    if (tick % 12 === 0) {
      void writeAskReview();
      void readReview();
    }
  };
  void writeAskNews();
  void writeAskReview();
  void readReview();
  setInterval(run, 5 * 60_000);
  console.log("[물어보기] vntg-deploy\\ask\\news.json — 장중 5분 · 그 밖 20분 (답은 ask\\out\\triage.json)");
  console.log("[채점판] data\\triageLog\\<날짜>.json 보관 · ask\\review.json 떨굼 (답은 ask\\out\\review.json)");
}
