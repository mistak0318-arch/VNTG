import { mkdir, readFile, writeFile, rename, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deployOutDir } from "./healthFile.js";

/**
 * **채점판** (2026-12-02 — 벤티지가 고른 다음 일).
 *
 * ## 왜 이게 먼저인가
 *
 * 오늘 화제 솎기를 세 번 고쳤고 세 번 다 「고치고 보니 거꾸로였다」로 끝났다 — 묶음이
 * 안 묶이고, 보도자료가 위로 올라가고, 채널이 잘려 나갔다. **전부 실측으로 잡았지,
 * 판정을 보고 잡은 게 아니다.** 「AI 가 고른 열 건이 값을 했나」는 아직 아무도 모른다.
 *
 * 그걸 모르는 까닭은 하나다 — **기록이 없다.** `triage.json` 은 20분마다 덮이고, 90분
 * 지나면 서버가 아예 안 읽는다. 어제 10시에 걔가 무엇을 중요하다고 했는지 지금 알 수가
 * 없다. 가격은 나중에 붙일 수 있지만 **그때 그 판정은 지나가면 영원히 없다.**
 *
 * ## 길 — 떨구는 길이 이미 있으니 되돌아보는 길만 더 낸다
 *
 *     서버  → data/triageLog/<날짜>.json   받아들인 판정을 그대로 보관 (여기)
 *     서버  → ask/review.json              지난 24시간 판정 + 「돌아보라」
 *     클로드 → out/review.json             건별 값함 1~5 · 놓친 것 · 총평
 *     서버  → health.json 의 askNews.채점   쌓이는 게 보인다
 *
 * **채점은 걔가 한다.** 「그 뒤 그 사건이 더 커졌나」는 원장(`byMinute`)을 봐야 알고,
 * 원장은 그 기계에 있다. 서버가 할 수 있는 건 기록과 질문뿐이다.
 *
 * ⚠️ **화면에는 아직 안 붙인다.** 하루치 채점으로 할 말은 없다 — 숫자가 쌓이고 나서
 * 「어떤 판정이 값을 하는가」에 답할 때 붙인다.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, "..", "data", "triageLog");

/** 하루에 이보다 많은 판이 돌 수는 없다 — 20분마다 07~20시면 마흔 판 */
const ROUNDS_PER_DAY = 80;
/** 돌아보라고 떨구는 창 — 어제 아침까지 본다 */
const REVIEW_HOURS = 24;
/** 한 판에서 보관하는 건수 */
const PICKS_PER_ROUND = 12;

export interface LoggedPick {
  번호: number;
  중요도: number;
  이유: string;
  종목?: string[];
  확인필요?: boolean;
  제목: string;
  출처: string;
  종류: string;
  시각: string;
}

export interface LoggedRound {
  뉴스기준: string;
  판정시각: string;
  고른것: LoggedPick[];
  /** 꼭볼것인데 안 고른 줄과 그 까닭 (2026-12-03) */
  안고름?: { 제목: string; 종류: string; 까닭: string }[];
}

export const triageLogState = {
  /** 오늘 보관한 판 수 */
  오늘판수: 0,
  마지막: null as string | null,
  오류: null as string | null,
  /** 걔가 돌려준 채점 — 쌓이는 게 보여야 멈춘 걸 안다 */
  채점있음: false,
  채점한건: 0,
  채점평균: null as number | null,
  채점때: null as string | null,
  /** 눈금을 재 왔나 — 「측정도 걔가」의 결과가 왔는지 (2026-12-02) */
  점검답: null as string | null,
  놓친것수: 0,
};

function kstToday(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

function kstDateOf(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
}

async function readDay(date: string): Promise<LoggedRound[]> {
  try {
    const raw = JSON.parse(await readFile(join(DIR, `${date}.json`), "utf-8")) as {
      판정들?: LoggedRound[];
    };
    return Array.isArray(raw.판정들) ? raw.판정들 : [];
  } catch {
    return [];
  }
}

async function writeDay(date: string, rounds: LoggedRound[]): Promise<void> {
  await mkdir(DIR, { recursive: true });
  const path = join(DIR, `${date}.json`);
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify({ 날짜: date, 판정들: rounds }, null, 1), "utf-8");
  await rename(tmp, path);
}

/**
 * **받아들인 판정을 그대로 보관한다.**
 *
 * `뉴스기준` 으로 같은 판인지 가린다 — 화면을 열 때마다 `readTriage` 가 돌므로 같은 판이
 * 여러 번 들어온다. 20분에 한 번만 새 판이다.
 */
export async function logTriage(round: LoggedRound): Promise<void> {
  if (!round.뉴스기준 || round.고른것.length === 0) return;
  const date = kstToday();
  try {
    const rounds = await readDay(date);
    if (rounds.some((r) => r.뉴스기준 === round.뉴스기준)) {
      triageLogState.오늘판수 = rounds.length;
      return; // 같은 판 — 이미 적었다
    }
    rounds.push({ ...round, 고른것: round.고른것.slice(0, PICKS_PER_ROUND) });
    while (rounds.length > ROUNDS_PER_DAY) rounds.shift();
    await writeDay(date, rounds);
    triageLogState.오늘판수 = rounds.length;
    triageLogState.마지막 = round.판정시각;
    triageLogState.오류 = null;
  } catch (err) {
    triageLogState.오류 = err instanceof Error ? err.message.slice(0, 120) : "알 수 없는 오류";
  }
}

/**
 * **같은 사건을 여러 판에서 골랐으면 한 줄로 합친다.**
 *
 * 20분마다 도는데 창은 3시간이다 — 중요한 건은 **여러 판 연속으로** 뽑힌다. 그걸 그대로
 * 떨구면 같은 제목이 아홉 번 실린다. 합치면 토큰이 줄고, **`판수` 그 자체가 신호**가 된다:
 * 아홉 판 연속 고른 건은 걔가 계속 중요하다고 본 것이다.
 */
interface ReviewRow {
  제목: string;
  종류: string;
  출처: string;
  첫판정: string;
  끝판정: string;
  판수: number;
  중요도최고: number;
  이유: string;
  종목?: string[];
  확인필요?: boolean;
}

function fold(rounds: LoggedRound[], sinceMs: number): ReviewRow[] {
  const by = new Map<string, ReviewRow>();
  for (const r of rounds) {
    const t = Date.parse(r.판정시각);
    if (Number.isFinite(t) && t < sinceMs) continue;
    for (const p of r.고른것) {
      const key = p.제목;
      const got = by.get(key);
      if (got) {
        got.판수 += 1;
        got.끝판정 = r.판정시각;
        if (p.중요도 > got.중요도최고) {
          got.중요도최고 = p.중요도;
          got.이유 = p.이유; // 가장 높게 본 판의 이유를 남긴다
        }
      } else {
        by.set(key, {
          제목: p.제목,
          종류: p.종류,
          출처: p.출처,
          첫판정: r.판정시각,
          끝판정: r.판정시각,
          판수: 1,
          중요도최고: p.중요도,
          이유: p.이유,
          종목: p.종목,
          확인필요: p.확인필요,
        });
      }
    }
  }
  return [...by.values()].sort((a, b) => Date.parse(a.첫판정) - Date.parse(b.첫판정));
}

/** 지난 24시간의 판정 — 어제 파일까지 두 개만 읽는다 */
async function recentRows(): Promise<{ rows: ReviewRow[]; 판수: number; 안고름: { 제목: string; 종류: string; 까닭: string; 판정: string }[] }> {
  const sinceMs = Date.now() - REVIEW_HOURS * 3600_000;
  const today = kstToday();
  const yday = kstDateOf(Date.now() - 24 * 3600_000);
  const rounds = [...(yday !== today ? await readDay(yday) : []), ...(await readDay(today))];
  /* 안 고른 꼭볼것 — 같은 제목은 마지막 까닭만 */
  const skip = new Map<string, { 제목: string; 종류: string; 까닭: string; 판정: string }>();
  for (const r of rounds) {
    const t = Date.parse(r.판정시각);
    if (Number.isFinite(t) && t < sinceMs) continue;
    for (const x of r.안고름 ?? []) skip.set(x.제목, { ...x, 판정: r.판정시각 });
  }
  return { rows: fold(rounds, sinceMs), 판수: rounds.length, 안고름: [...skip.values()].slice(-120) };
}

/**
 * **돌아보라고 떨군다.**
 *
 * 가격은 안 붙인다 — 그걸 서버가 재려면 종목마다 TR 을 또 써야 하고, 그 전에 **「그 사건이
 * 커졌나」만으로도 쓸 만한 채점이 된다.** 원장의 `byMinute` 로 공짜로 알 수 있다.
 */
export async function writeAskReview(): Promise<void> {
  const base = await deployOutDir();
  if (!base) return; // 배포 폴더가 없는 기계(개발 PC)에서는 아무 일도 안 한다
  const { rows, 판수, 안고름 } = await recentRows();
  if (rows.length === 0) return;
  const today = kstToday();
  const body = {
    기준: new Date(Date.now() + 9 * 3600_000).toISOString().replace("Z", "+09:00"),
    설명:
      "**네가 지난 24시간에 고른 것들이다.** 같은 사건을 여러 판에서 골랐으면 한 줄로 " +
      "합쳤고(`판수`), `중요도최고` 는 그중 가장 높게 매긴 값이다. " +
      "**지금 돌아보면 그 판정이 값을 했는지**를 적어 달라 — 이게 없으면 화제 솎기를 " +
      "고칠 때마다 짐작으로 고치게 된다.",
    판수,
    건수: rows.length,
    보는법: [
      "**그 뒤 그 사건이 커졌나.** 원장 `byMinute` 로 그 낱말이 판정 뒤에 더 나왔는지 본다. " +
        "커졌으면 네가 **먼저** 본 것이고, 조용했으면 헛짚은 것이다.",
      "**열 건에 넣을 만했나.** 지금 와서 보면 시시한 것, 그때는 알 수 없었던 것을 가린다.",
      "**놓친 게 있나.** 그 24시간에 컸던 사건인데 네가 한 번도 안 고른 것 — 원장에서 " +
        "급증한 낱말과 네 목록을 맞대 보면 보인다. 이게 가장 값진 칸이다.",
      "모르면 비워라. **지어내면 채점판이 쓰레기가 된다** — 틀린 채점은 없는 것보다 나쁘다.",
      "**놓친것마다 갈래를 붙여라** (12-03~): 아래 `안고른꼭볼것` 에 그 제목이 있으면 「봤는데 버림 — 까닭이 틀렸다/맞았다」, " +
        "없으면 「안 올라옴」. 앞은 네 판단을, 뒤는 서버 눈금을 고칠 일이다.",
    ],
    안고른꼭볼것: 안고름,
    원장: {
      폴더: "C:\\vntg-hts\\server\\data\\newsKeywords",
      오늘: `${today}.json`,
      주의: "폴더를 통째로 열지 말고 **날짜 파일 하나씩** 읽어라(하루 4MB).",
    },
    /*
     * **측정도 걔한테 넘긴다** (2026-12-02 — 벤티지: "그 품질 증명을 미니PC CLI가
     * 해줄 수는 없냐는 거지").
     *
     * 오늘 묶음 문턱·홍보 비율을 **내가** 제목 2,959건으로 쟀는데, 그건 메인PC 가 몇 시간
     * 돈 동안 모은 **로컬 사본**이었다 — 하루치가 온전하지 않다. 걔는 24시간 돈 진짜
     * 원장을 갖고 있고 입력 토큰이 0원이다. **잴 자격이 걔한테 있다.**
     *
     * ⚠️ 숙제를 `CLAUDE.md` 가 아니라 **이 파일에** 둔 까닭: 이건 데이터라 매 판 새로
     * 읽힌다. 지침을 고치면 세션을 다시 띄워야 하지만 이건 안 그렇다.
     */
    점검: {
      설명:
        "**서버가 쓰고 있는 눈금이 네 원장 기준으로 맞는지 재 달라.** 아래 숫자는 " +
        "2026-12-02 에 메인PC 의 **로컬 사본**(그날 몇 시간치)으로 잰 것이라 믿을 게 못 된다. " +
        "네 원장으로 다시 재서 다르면 그 숫자를 돌려줘라. **의견이 아니라 숫자로.** " +
        "매일 할 필요는 없다 — 눈금을 바꾼 다음 날과 한 주에 한 번이면 된다.",
      지금쓰는눈금: {
        묶음겹침: "0.45 (제목 낱말 겹침이 이 비율 이상이면 같은 사건)",
        묶인수상한: "4 (열한 곳이 써도 네 곳과 같은 가중)",
        홍보감점: "-5 · 묶인수 가중 0",
        채널몫: "150칸 중 90",
        내것가중: "보유·대기 +9 · 신호등 +7 · 관찰 +5",
      },
      재볼것: [
        "**묶음 문턱.** 하루 제목 전부로 0.40·0.45·0.50·0.60 에서 묶음 수를 세라. " +
          "그리고 **틀리게 묶인 짝**이 있나 봐라 — 다른 사건이 한 줄로 합쳐지면 그게 더 나쁘다.",
        "**홍보 낱말.** `홍보성` 으로 걸린 것 중 **실제로는 중요했던 것**이 있나(놓친 쪽). " +
          "반대로 홍보인데 안 걸린 낱말이 있으면 그 낱말을 알려 줘라.",
        "**채널 몫 90칸.** 네가 고른 것에서 채널 대 뉴스 비율이 얼마였나. " +
          "90칸이 남아돌면 뉴스에 더 줘야 하고, 모자라면 늘려야 한다.",
      ],
      규칙: [
        "**세어 보고 말해라.** 「그런 것 같다」는 쓸모없다 — 몇 건 중 몇 건인지 적어라.",
        "원장은 **날짜 파일 하나씩**. 여러 날을 한꺼번에 들지 마라(2026-10-07 에 서버가 OOM 으로 죽었다).",
        "눈금을 **네가 고치지 마라.** 코드는 메인PC 에서만 고친다 — 숫자만 돌려주면 된다.",
      ],
    },
    고른것: rows,
    돌려주는법: {
      자리: "out\\review.json",
      때: "하루 한 번이면 된다 — **장 끝난 뒤(16시 이후)**가 가장 좋다. 그 하루가 다 보인다.",
      양식: {
        기준: "ISO 시각 — 네가 채점한 때",
        채점: [
          {
            제목: "위 `고른것` 의 제목을 그대로",
            값함: "1~5 정수. 5 = 먼저 짚었고 실제로 커졌다 · 3 = 틀리진 않았다 · 1 = 헛짚었다",
            한줄: "왜 그 점수인지 한 줄",
          },
        ],
        놓친것: ["그 24시간에 컸는데 내가 안 고른 사건 — 한 줄씩, 다섯 개 안팎"],
        총평: "한 줄. 「무엇을 자꾸 놓치나」가 보이면 그걸 적어라",
        점검답: {
          잰날: "원장 어느 날짜로 쟀나 (안 쟀으면 이 칸 통째로 빼라)",
          묶음: "예: 0.40→1741 · 0.45→1893 · 0.50→2010 · 0.60→2198 (제목 2959건 기준)",
          잘못묶인짝: ["다른 사건인데 한 줄로 합쳐진 것 — 두 제목을 같이 적어라"],
          홍보오탐: ["`홍보성` 으로 걸렸는데 실제로 중요했던 제목"],
          홍보빠진낱말: ["홍보인데 안 걸린 낱말 — 예: 체결식"],
          채널비율: "네가 고른 것 중 채널 n건 / 뉴스 n건",
          한줄: "눈금을 어떻게 바꾸면 좋겠나 — 숫자로",
        },
      },
      규칙: [
        "제목은 위 목록에 있는 것을 **그대로** 옮겨라 — 서버가 제목으로 맞춘다.",
        "`놓친것` 을 비워 두지 마라. 다 맞혔다고 적는 채점은 쓸모가 없다.",
        "매수·매도 추천과 목표주가는 여기도 쓰지 마라.",
        "`점검답` 은 **잰 날만** 쓴다. 안 쟀으면 그 칸을 통째로 빼라 — 빈 칸이 있으면 " +
          "읽는 쪽이 「쟀는데 결과가 없다」로 읽는다.",
      ],
    },
  };
  try {
    const dir = join(base, "ask");
    await mkdir(dir, { recursive: true });
    const path = join(dir, "review.json");
    const tmp = `${path}.tmp`;
    await writeFile(tmp, JSON.stringify(body, null, 1), "utf-8");
    await rename(tmp, path);
  } catch (err) {
    triageLogState.오류 = err instanceof Error ? err.message.slice(0, 120) : "알 수 없는 오류";
  }
}

/**
 * **채점을 되읽는다.** 아직 화면에 안 붙인다 — `health.json` 에만 싣는다.
 *
 * 채점이 들어오는지 자체가 먼저 보여야 한다. 안 들어오면 지침이 안 읽힌 것이거나
 * 세션이 멈춘 것이다([[ask-folder-two-way]] 가 적어 둔 그 규칙).
 */
export async function readReview(): Promise<void> {
  const base = await deployOutDir();
  if (!base) return;
  const path = join(base, "ask", "out", "review.json");
  try {
    const st = await stat(path);
    const raw = JSON.parse(await readFile(path, "utf-8")) as {
      채점?: { 값함?: unknown }[];
      놓친것?: unknown[];
      점검답?: { 잰날?: unknown; 한줄?: unknown };
    };
    const rows = Array.isArray(raw.채점) ? raw.채점 : [];
    triageLogState.놓친것수 = Array.isArray(raw.놓친것) ? raw.놓친것.length : 0;
    /* 눈금을 재 왔나 — 안 쟀으면 칸을 통째로 빼라고 했으니 없는 게 정상이다 */
    triageLogState.점검답 = raw.점검답
      ? `${String(raw.점검답.잰날 ?? "?")} — ${String(raw.점검답.한줄 ?? "").slice(0, 80)}`
      : null;
    const vals = rows
      .map((r) => Number(r.값함))
      .filter((v) => Number.isFinite(v) && v >= 1 && v <= 5);
    triageLogState.채점있음 = rows.length > 0;
    triageLogState.채점한건 = rows.length;
    triageLogState.채점평균 =
      vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
    triageLogState.채점때 = new Date(st.mtimeMs).toISOString();
  } catch {
    /* 아직 아무도 안 썼다 — 조용히 둔다 */
  }
}
