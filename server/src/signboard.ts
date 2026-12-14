import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { KiwoomClient } from "./kiwoomClient.js";
import { getStockIndex } from "./stockListCache.js";

/**
 * **시세분석 › 전광판** (2026-12-10 — 벤티지: 키움 관심종목 「주요섹터정리」 화면 영상을 보내며
 * "레이블 하나 위에 노란색 놓고 반도체다 … 이 레이블 밑에 있는 애들 평균을 레이블 오른쪽에 등락률 …
 * 상승 몇 개, 하락 몇 개 … 내가 수동으로도 추가하고 뺄 수 있는").
 *
 * ## 왜 관심종목 그룹 + 구분선이 아닌가
 * 관심종목은 **종목 한 줄이 그룹 안에서 한 번**이다(`order[group]` 이 하나). 그런데 벤티지의 판은
 * 같은 종목이 여러 레이블에 겹친다 — LG씨엔에스가 로봇·SW·SI 에, 삼성SDI 가 2차전지·전고체에.
 * 그래서 따로 둔다: 쪽(page) → 레이블(section) → 종목 코드 목록. 겹침이 그대로 산다.
 *
 * ## 쪽
 * 키움 그룹 하나가 한 쪽이다(주요섹터정리_1·2·3·5·테마1·2). 쪽 하나가 50~60 종목이라
 * 시세는 쪽 단위로 한 번에 받는다(ka10095 50개씩 — 쪽마다 두 번).
 *
 * 시세분석의 「관심종목」과 별개 파일이라 거기를 고쳐도 여기는 안 흔들린다.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_FILE = resolve(__dirname, "..", "data", "signboard.json");

export interface SignSection {
  id: string;
  label: string;
  codes: string[];
  /** 띠 색 (2026-12-14 — 벤티지: "레이블 색깔도 좀 바꿀 수 있게"). 없으면 노랑. 화면 팔레트 키만 받는다 */
  color?: string;
}
/** 화면 `signboardColors.ts` 의 키와 같아야 한다 — 모르는 값은 버린다(노랑) */
const LABEL_COLORS = new Set(["yellow", "orange", "red", "pink", "purple", "blue", "sky", "green", "gray"]);
export interface SignPage {
  id: string;
  name: string;
  sections: SignSection[];
}
export interface Signboard {
  pages: SignPage[];
  /** 처음 채울 때 이름으로 코드를 못 찾은 종목 — 화면이 「못 찾음」으로 알린다 */
  missing?: { page: string; label: string; name: string }[];
  updatedAt?: string;
  /** 쪽을 몇 종목 단위로 다시 묶었나 — 한 번 묶고 나면 다시 손대지 않는다(벤티지가 옮긴 것을 흔들지 않게) */
  packed?: number;
  /** 한 번만 붙이는 레이블 묶음 중 이미 붙인 것 — 지워도 다시 안 생기게 (2026-12-15) */
  addOns?: string[];
}

/**
 * **서버가 한 번만 붙이는 레이블** (2026-12-15 — 벤티지: MTN 「보안 영역의 순환」 표를 보고
 * "보안이나 SI 각 영역들 … 섹터 전광판에 레이블 추가해서 넣어줘. 3쪽에").
 * 그날 미니PC 로그인이 Cloudflare 에서 막혀 화면으로 못 넣었다. 그래서 서버가 판을 읽을 때 붙인다.
 * `addOns` 에 id 를 남기므로 **한 번뿐**이다 — 벤티지가 나중에 지우거나 옮겨도 다시 안 생긴다.
 * 코드는 이름으로 찾아 둔 것(LG CNS=LG씨엔에스 064400, 파수=파수AI 150900).
 */
const ADD_ONS: { id: string; page: number; sections: { label: string; color?: string; codes: string[] }[] }[] = [
  {
    id: "mtn-security-20261215",
    page: 2,
    sections: [
      { label: "양자내성암호", codes: ["356680", "456010", "203650", "192250", "158430", "115500", "115440", "046970", "056360", "062970", "317770"] },
      {
        label: "보안",
        codes: ["263860", "053800", "150900", "443670", "331740", "411080", "430690", "488280", "184230", "067920", "434480", "042510", "203650", "053300", "041460", "170790", "038680", "131090", "356890", "290270", "236200"],
      },
      { label: "SI", codes: ["018260", "064400", "286940", "307950", "035420", "035720"] },
    ],
  },
];

function applyAddOns(b: Signboard): boolean {
  const done = new Set(b.addOns ?? []);
  let changed = false;
  for (const a of ADD_ONS) {
    if (done.has(a.id) || b.pages.length === 0) continue;
    const page = b.pages[Math.min(a.page, b.pages.length - 1)];
    for (const s of a.sections) page.sections.push({ id: newId(), label: s.label, codes: s.codes, ...(s.color ? { color: s.color } : {}) });
    done.add(a.id);
    changed = true;
  }
  b.addOns = [...done];
  return changed;
}

/**
 * **한 쪽에 100종목까지** (2026-12-10 — 벤티지: "하나의 섹터에 최대 100개까지 모아서 넣자 … 지금은 너무 여러개로
 * 해놨네"). 키움 그룹 그대로(쪽 여섯, 쪽마다 30~60)는 넘겨 볼 게 많았다. 레이블 차례를 지키며 겹치지 않는 종목이
 * 100 을 넘기 직전에 쪽을 끊는다 — 레이블은 쪼개지 않는다. 조회는 쪽마다 ka10095 두 번(50개씩)이라 부담은 같다.
 */
export const PAGE_MAX = 100;
function pack(b: Signboard): Signboard {
  const all = b.pages.flatMap((p) => p.sections);
  const pages: SignPage[] = [];
  let cur: SignSection[] = [];
  let seen = new Set<string>();
  for (const s of all) {
    const add = s.codes.filter((c) => !seen.has(c)).length;
    if (cur.length > 0 && seen.size + add > PAGE_MAX) {
      pages.push({ id: newId(), name: `${pages.length + 1}쪽`, sections: cur });
      cur = [];
      seen = new Set();
    }
    cur.push(s);
    for (const c of s.codes) seen.add(c);
  }
  if (cur.length > 0) pages.push({ id: newId(), name: `${pages.length + 1}쪽`, sections: cur });
  return { ...b, pages, packed: PAGE_MAX };
}

/*
 * 첫 판 — 벤티지의 키움 관심종목 영상(2026-12-10 08:05)을 받아 적은 것. **이름**으로 적고
 * 처음 열 때 종목 목록(ka10099 캐시)으로 코드를 찾는다. 코드를 손으로 외워 적지 않는다.
 */
const SEED: { name: string; sections: [string, string[]][] }[] = [
  {
    name: "섹터 1",
    sections: [
      ["반도체 (TIGER 반도체TOP10)", ["삼성전자", "SK하이닉스", "삼성전기", "원익IPS", "주성엔지니어링", "피에스케이", "한미반도체", "이수페타시스", "대덕전자", "한화비전"]],
      ["전력기기 (KODEX AI전력핵심설비)", ["LS ELECTRIC", "효성중공업", "HD현대일렉트릭", "가온전선", "산일전기", "대한전선", "LS", "일진전기", "제룡전기"]],
      ["로봇 (KODEX 로봇액티브)", ["현대차", "현대모비스", "로보티즈", "현대오토에버", "LG전자", "LG씨엔에스", "레인보우로보틱스", "현대무벡스", "두산로보틱스", "HL만도", "에스피지"]],
      ["신재생에너지 (KODEX 신재생에너지액티브)", ["OCI홀딩스", "한화솔루션", "씨에스윈드", "두산퓨얼셀", "SK이터닉스", "비나텍", "HD현대에너지솔루션", "SK오션플랜트", "서진시스템"]],
      ["2차전지 (KODEX 2차전지산업)", ["삼성SDI", "LG에너지솔루션", "POSCO홀딩스", "엘앤에프", "에코프로", "에코프로비엠", "LG화학", "포스코퓨처엠", "SK이노베이션", "에코프로머티", "SKC"]],
      ["전고체배터리·실리콘음극재 (SOL)", ["삼성SDI", "이수스페셜티케미컬", "대주전자재료", "롯데에너지머티리얼즈", "포스코퓨처엠"]],
    ],
  },
  {
    name: "섹터 2",
    sections: [
      ["조선 (TIGER 조선TOP10)", ["삼성중공업", "한화오션", "HD현대중공업", "HD한국조선해양", "한화엔진", "대한조선", "HD현대마린엔진"]],
      ["원전 (TIGER 코리아원자력)", ["두산에너빌리티", "한국전력", "비에이치아이", "한전기술", "대우건설", "우진", "현대건설", "DL이앤씨", "우리기술", "SNT에너지", "한전KPS", "한전산업", "오르비텍", "우진엔텍"]],
      ["방산 (TIGER 방산TOP10)", ["한화에어로스페이스", "LIG디펜스앤에어로스페이스", "현대로템", "한화시스템", "한국항공우주", "풍산", "STX엔진", "아이쓰리시스템"]],
      ["우주 (PLUS 우주항공&UAM)", ["에이치브이엠", "스피어", "켄코아에어로스페이스", "미래에셋벤처투자", "쎄트렉아이", "인텔리안테크"]],
      ["게임", ["펄어비스", "NC", "넷마블", "크래프톤"]],
      ["통신", ["대한광통신", "RFHIC", "SK텔레콤", "KT", "LG유플러스"]],
      ["건설주 (재건)", ["DL이앤씨", "현대건설", "GS건설", "삼성E&A"]],
    ],
  },
  {
    name: "섹터 3",
    sections: [
      ["바이오 (KoAct 바이오헬스케어액티브)", ["알테오젠", "셀트리온", "한미약품", "리가켐바이오", "삼성에피스홀딩스", "삼성바이오로직스", "디앤디파마텍", "엘앤씨바이오", "에이비엘바이오", "유한양행", "올릭스", "삼천당제약", "코오롱티슈진", "펩트론", "에스티팜", "보로노이"]],
      ["지주사 (TIGER 지주회사)", ["SK", "두산", "한진칼", "HD현대", "LG", "POSCO홀딩스", "삼성물산", "한화", "GS"]],
      ["금융 (KODEX 금융고배당TOP10)", ["KB금융", "하나금융지주", "신한지주", "우리금융지주", "기업은행", "DB손해보험", "삼성화재", "NH투자증권", "삼성증권", "키움증권"]],
      ["자동차 (SOL 자동차TOP3플러스)", ["현대차", "현대모비스", "기아", "현대오토에버", "한온시스템", "HL만도", "고영", "현대위아", "에스엘"]],
      ["SW 업체", ["NAVER", "삼성에스디에스", "LG씨엔에스", "카카오"]],
      ["화장품", ["에이피알", "달바글로벌", "한국콜마", "LG생활건강", "실리콘투", "아모레퍼시픽"]],
    ],
  },
  {
    name: "섹터 5",
    sections: [
      ["증권 (TIGER 증권)", ["한국금융지주", "미래에셋증권", "삼성증권", "키움증권", "NH투자증권", "대신증권", "신영증권", "한화투자증권", "SK증권", "유안타증권"]],
      ["반도체 소부장 · 전공정", ["주성엔지니어링", "원익IPS", "피에스케이", "HPSP", "한솔케미칼", "유진테크", "브이엠", "테스", "솔브레인", "티씨케이"]],
      ["반도체 소부장 · 후공정", ["한미반도체", "이수페타시스", "대덕전자", "리노공업", "이오테크닉스", "하나마이크론", "테크윙", "티에스이", "피에스케이홀딩스", "해성디에스"]],
      ["철강 (종합철강 · 업종주도주)", ["POSCO홀딩스", "현대제철"]],
      ["철강 (강관 · 파이프)", ["넥스틸", "세아제강", "휴스틸"]],
    ],
  },
  {
    name: "테마 1",
    sections: [
      ["로봇 (테마 수급 집중)", ["현대차", "현대모비스", "현대오토에버", "LG전자", "LG씨엔에스", "LG", "두산로보틱스", "포스코DX"]],
      ["SOFC (블룸에너지 관련)", ["두산퓨얼셀", "비나텍", "산일전기", "SK이터닉스", "한선엔지니어링", "아모센스"]],
      ["원자력 (뉴스케일·오클로)", ["두산에너빌리티", "삼성물산", "현대건설", "비에이치아이", "한국전력", "한전기술"]],
      ["리튬/ESS/2차전지 (LIT·알버말·리오틴토·에너시스·테슬라·플루언스)", ["POSCO홀딩스", "삼성SDI", "LG에너지솔루션", "엘앤에프"]],
      ["광통신 (루멘텀·어플라이드 옵토일렉)", ["대한광통신", "오이솔루션", "옵티코어"]],
    ],
  },
  {
    name: "테마 2",
    sections: [
      ["MLCC & 기판", ["삼성전기", "이수페타시스", "심텍", "삼화콘덴서", "LG이노텍", "대덕전자", "코리아써키트", "해성디에스", "대주전자재료", "아모텍", "코스모신소재"]],
      ["우주항공 (SPACE X)", ["미래에셋증권", "스피어", "미래에셋벤처투자", "에이치브이엠", "아주IB투자", "켄코아에어로스페이스", "비츠로넥스텍", "센서뷰"]],
      ["양자", ["아이씨티케이"]],
      ["SI 업체", ["삼성에스디에스", "현대오토에버", "LG씨엔에스", "SK네트웍스"]],
    ],
  },
];

let cache: Signboard | null = null;
const newId = (): string => Math.random().toString(36).slice(2, 10);
const norm = (s: string): string => s.replace(/\s+/g, "").toUpperCase();

async function seed(client: KiwoomClient): Promise<Signboard> {
  const index = await getStockIndex(client);
  const byName = new Map<string, string>();
  for (const [code, e] of index) {
    const nm = norm(String(e.name ?? ""));
    /* 같은 이름이 둘이면(우선주 등) 먼저 온 보통주를 둔다 */
    if (nm && !byName.has(nm)) byName.set(nm, code);
  }
  const missing: NonNullable<Signboard["missing"]> = [];
  const pages: SignPage[] = SEED.map((p) => ({
    id: newId(),
    name: p.name,
    sections: p.sections.map(([label, names]) => ({
      id: newId(),
      label,
      codes: names.flatMap((n) => {
        /* 엔씨소프트는 상장 이름이 이제 「NC」다 — 별칭 없이 그대로 맞는다 */
        const code = byName.get(norm(n));
        if (!code) {
          missing.push({ page: p.name, label, name: n });
          return [];
        }
        return [code];
      }),
    })),
  }));
  return { pages, missing, updatedAt: new Date().toISOString() };
}

export async function loadSignboard(client: KiwoomClient): Promise<Signboard> {
  if (cache) return cache;
  let read: Signboard | null = null;
  try {
    read = JSON.parse(await readFile(DATA_FILE, "utf-8")) as Signboard;
  } catch {
    /* 파일이 없을 때만 첫 판을 깐다 — 읽기 실패로 벤티지가 고친 판을 덮어쓰면 안 된다 */
  }
  if (read && read.packed === PAGE_MAX) {
    if (applyAddOns(read)) return saveSignboard(read);
    cache = read;
    return cache;
  }
  /* 처음이거나 100 단위로 묶기 전의 판 — 한 번만 다시 묶는다 (레이블·종목은 그대로, 쪽 경계만) */
  return saveSignboard(pack(read ?? (await seed(client))));
}

/** 화면이 고친 판을 통째로 받는다 — 값은 여기서 다듬는다(빈 이름·이상한 코드·과한 크기) */
export async function saveSignboard(input: Signboard): Promise<Signboard> {
  const pages = (Array.isArray(input?.pages) ? input.pages : []).slice(0, 30).map((p) => ({
    id: String(p?.id || newId()).slice(0, 20),
    name: String(p?.name ?? "").trim().slice(0, 30) || "새 쪽",
    sections: (Array.isArray(p?.sections) ? p.sections : []).slice(0, 60).map((s) => ({
      id: String(s?.id || newId()).slice(0, 20),
      label: String(s?.label ?? "").trim().slice(0, 80) || "새 레이블",
      ...(LABEL_COLORS.has(String(s?.color)) && s?.color !== "yellow" ? { color: String(s.color) } : {}),
      /* ETF 코드는 숫자만이 아니다(0091P0) — 여섯 자리 영숫자 */
      codes: [...new Set((Array.isArray(s?.codes) ? s.codes : []).map((c) => String(c).trim().toUpperCase()).filter((c) => /^[0-9A-Z]{6}$/.test(c)))].slice(0, 80),
    })),
  }));
  const next: Signboard = {
    pages,
    missing: input?.missing ?? cache?.missing ?? [],
    updatedAt: new Date().toISOString(),
    packed: input?.packed ?? cache?.packed,
    addOns: input?.addOns ?? cache?.addOns,
  };
  cache = next;
  await mkdir(dirname(DATA_FILE), { recursive: true });
  await writeFile(DATA_FILE, JSON.stringify(next, null, 2), "utf-8");
  return next;
}
