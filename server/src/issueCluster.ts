import { STOP, stripJosa } from "./newsWords.js";

/**
 * **낱말이 아니라 사건으로 묶는다** (2026-12-29 — 벤티지·리버 점검).
 *
 * 여태 「시장 이슈」는 **낱말 순위**였다. 그래서 세 가지가 한꺼번에 틀렸다:
 *
 *   · 「아파트」·「새해」·「발행」처럼 흔한 말이 이슈 자리에 올랐다
 *   · 기사 하나(11월 주식·회사채 발행)가 「발행」·「육박」·「삼성바이오로직스」로 갈라져 여러 자리를 먹었다
 *   · 밤새 제일 컸던 쿠바 공습이 텔레그램 0건이었다 — 채널 쪽은 **사전에 있는 말만** 셌고(「쿠바」는 없다),
 *     「트럼프」는 평소에도 백 건이 넘어 급증으로 안 잡혔다
 *
 * 그래서 글을 직접 읽는다. 뉴스 제목과 채널 글을 한 자루에 넣고 **같은 글에 같이 나오는 말들**을 한 사건으로
 * 묶는다. 묶인 글은 자루에서 빼고 나머지로 다시 찾는다 — 글 하나는 이슈 하나에만 들어가므로 같은 기사가
 * 두 자리를 못 먹는다.
 *
 * 순서는 **몇 군데서 말했나**다(건수가 아니라 언론사 수·방 수). 뉴스와 채널 양쪽에 있으면 앞세운다.
 * AI 를 안 쓴다 — 셈뿐이라 돈도 조회도 안 든다.
 */

export interface IssueDoc {
  kind: "news" | "channel";
  at: string;
  title: string;
  /** 낱말을 뽑을 글 — 뉴스는 제목, 채널은 앞부분 */
  text: string;
  from: string;
  link: string;
  major?: boolean;
}

export interface IssuePost {
  kind: "news" | "channel";
  title: string;
  from: string;
  link: string;
  at: string;
}

export interface Issue {
  /** 「쿠바 공습」 — 사건을 가리키는 말 한두 개 */
  label: string;
  /** 같이 묶인 말들 */
  terms: string[];
  newsCount: number;
  channelCount: number;
  /** 언론사 수 · 방 수 */
  presses: number;
  rooms: number;
  score: number;
  /** 씨앗 말과 그 튀는 정도 — 묶기에만 쓴다 */
  seed: string;
  /** 평소엔 거의 안 나오던 말인가 */
  fresh: boolean;
  /** 평소의 몇 배 */
  ratio: number;
  codes: string[];
  posts: IssuePost[];
}

/** 낱말 → 평소 글 한 건에 나올 확률 (0~1). 뉴스와 채널은 말버릇이 달라 따로 잰다 */
export interface Background {
  news: Map<string, number>;
  channel: Map<string, number>;
}

/**
 * **혼자서는 사건이 못 되는 말** — 나라·인물·업종처럼 늘 나오는 말. 짝말로는 쓴다(「쿠바」에 「트럼프」가 붙는다)
 * 하지만 씨앗이나 이름표 첫 자리에는 안 세운다. 「미국」을 씨앗으로 두면 밤사이 글 절반이 한 사건이 된다(실측).
 */
const WEAK = new Set([
  "미국", "중국", "일본", "한국", "대만", "유럽", "러시아", "인도", "독일", "영국", "서울", "트럼프", "대통령", "장관", "의회",
  "반도체", "바이오", "증권", "금융", "은행", "자동차", "조선", "방산", "원전", "로봇", "배터리", "이차전지", "에너지", "전력", "보안", "플랫폼",
  "기술", "첨단", "공정", "제조업", "달러", "금리", "유가", "환율", "채권", "펀드", "섹터", "테마", "업종", "제품", "서비스", "데이터", "센터",
  "필라델피아", "러셀", "수혜", "인프라", "전환", "연임", "수출", "제친", "전방위", "부자", "주식", "명단", "기각", "개미들",
  "가능성", "대규모", "실제", "경쟁", "강력", "주장", "발언", "요구", "요청", "승인", "규제", "완화", "계약", "수주", "인수", "합병", "개발", "생산",
  "성장", "개선", "부족", "이전", "시점", "근거", "원인", "방식", "해법", "의문", "국가", "국제", "시간", "이날", "현지", "신규", "대형", "최종",
  "AI", "US", "CEO", "ETF", "IPO", "EPS", "PER", "YoY", "QoQ", "GPU", "HBM", "LLM", "SK", "LG", "Buy", "The", "BUY",
  "삼성전자", "하이닉스", "엔비디아", "테슬라", "애플", "구글", "메타", "마이크론", "빠른속보", "속보단독",
]);

/** 같은 말의 줄임 — 안 맞추면 한 보도자료가 「유증」과 「유상증자」로 갈라진다(12/29 실측) */
const ALIAS: Record<string, string> = { 유증: "유상증자", 삼바: "삼성바이오로직스", 삼바로직스: "삼성바이오로직스", 삼전: "삼성전자", 하닉: "하이닉스", 하바나: "아바나", 창신메모리: "CXMT", 자사주: "자기주식" };

export function issueWords(text: string): Set<string> {
  const out = new Set<string>();
  const t = text.replace(/https?:\/\/\S+/g, " ").replace(/^\s*(?:[[［【(].{0,24}?[\]］】)]\s*){1,3}/u, "");
  for (const m of t.matchAll(/[가-힣]{2,11}/g)) {
    const w = stripJosa(m[0]);
    if (w.length < 2 || w.length > 9 || STOP.has(w)) continue;
    if (/(다|요|죠|까|네|음|함|됨|한|된|할|될|하는|되는|있는|없는|하고|하며|해서|했|됐|적인|하지|다고|하|으|것|년을|에도|이나|면서|지만|으며|들이|들의|들은)$/.test(w)) continue;
    out.add(ALIAS[w] ?? w);
  }
  for (const m of t.matchAll(/(?<![A-Za-z&])[A-Z][A-Za-z]{1,9}(?![A-Za-z가-힣])/g)) if (!STOP.has(m[0])) out.add(m[0]);
  return out;
}

interface Row extends IssueDoc {
  words: Set<string>;
  src: string;
}

/** 그 방만의 말인가 — 다른 데서도 많이 하는 말이면 서명이 아니라 진짜 화제다 */
function roomOnly(w: string, own: number, rows: Row[], all: Row[]): boolean {
  const src = rows[0].src;
  const others = new Set(all.filter((r) => r.src !== src && r.words.has(w)).map((r) => r.src)).size;
  return others < 5 || own < 6;
}

const srcCount = (rows: Row[]): number => new Set(rows.map((r) => r.src)).size;

export function clusterIssues(
  docs: IssueDoc[],
  bg: Background,
  opts: { max?: number; codesOf?: (text: string) => string[] } = {},
): Issue[] {
  const max = opts.max ?? 14;
  let pool: Row[] = docs.map((d) => ({ ...d, words: issueWords(d.text), src: `${d.kind}|${d.from}` }));
  /*
   * **방 서명을 뺀다** — 「#빠른속보 특파원김씨」처럼 그 방 글의 절반에 붙는 말은 사건이 아니라 버릇이다
   * (버즈 레이더의 `boilerplateDiscount` 와 같은 생각). 글이 여섯 개는 돼야 판정한다.
   */
  const roomRows = new Map<string, Row[]>();
  for (const x of pool) if (x.kind === "channel") (roomRows.get(x.src) ?? roomRows.set(x.src, []).get(x.src)!).push(x);
  for (const rows of roomRows.values()) {
    if (rows.length < 6) continue;
    const n = new Map<string, number>();
    for (const x of rows) for (const w of x.words) n.set(w, (n.get(w) ?? 0) + 1);
    for (const [w, c] of n) if (c / rows.length >= 0.5 && roomOnly(w, c, rows, pool)) for (const x of rows) x.words.delete(w);
  }
  pool = pool.filter((x) => x.words.size > 0);
  const total = Math.max(pool.length, 1);
  const minSrc = total >= 150 ? 3 : 2;
  const dead = new Set<string>();
  const out: Issue[] = [];
  const groups: { seed: string; best: number; terms: string[]; mates: { w: string; cover: number }[]; rows: Row[] }[] = [];

  /* 평소 기대 건수 — 처음 보는 말도 「글의 0.2%쯤은 나올 수 있었다」고 친다 */
  const nNews = pool.filter((r) => r.kind === "news").length;
  const usual = (w: string) => (bg.news.get(w) ?? 0) * nNews + (bg.channel.get(w) ?? 0) * (total - nNews);
  const expOf = (w: string) => Math.max(usual(w), 0.002 * total);
  const zOf = (w: string, n: number) => (n - expOf(w)) / Math.sqrt(expOf(w) + 1);

  for (let guard = 0; guard < 60 && groups.length < max * 2; guard += 1) {
    const by = new Map<string, Row[]>();
    for (const r of pool) for (const w of r.words) (by.get(w) ?? by.set(w, []).get(w)!).push(r);

    /* 씨앗 — 평소보다 튀면서 여러 군데서 말한 것 */
    let seed = "";
    let best = 0;
    for (const [w, rows] of by) {
      if (dead.has(w) || WEAK.has(w) || rows.length < minSrc) continue;
      const src = srcCount(rows);
      if (src < minSrc) continue;
      const z = zOf(w, src);
      if (z < (rows.length >= 4 ? 1.1 : 1.5)) continue;
      if (z > best) {
        best = z;
        seed = w;
      }
    }
    if (!seed) break;

    const seedRows = by.get(seed)!;
    /* 짝말 — 씨앗과 같은 글에 자주 붙어 나오는 말 */
    const mates = [...by.entries()]
      .filter(([w]) => w !== seed)
      .map(([w, rows]) => {
        const both = rows.filter((r) => r.words.has(seed)).length;
        return { w, both, own: rows.length, share: both / Math.min(rows.length, seedRows.length), cover: both / seedRows.length };
      })
      .filter((m) => m.both >= 2 && (m.cover >= 0.25 || (m.share >= 0.6 && m.both >= 3)))
      .sort((a, b) => b.both * zOf(b.w, b.own) - a.both * zOf(a.w, a.own))
      .slice(0, 10);

    /*
     * 글들이 서로 다른 얘기인데 흔한 말 하나만 같은 경우를 거른다. 사건이면 짝말이 있다 —
     * 제일 잘 붙는 짝말이 씨앗 글의 1/4 도 못 덮으면 그건 사건이 아니라 낱말이다.
     */
    if (mates.length === 0 || mates[0].cover < 0.25) {
      dead.add(seed);
      continue;
    }

    const terms = [seed, ...mates.map((m) => m.w)];
    const core = new Set(terms.slice(0, 6));
    const mine = pool.filter((r) => {
      let hit = 0;
      for (const w of core) if (r.words.has(w)) hit += 1;
      if (r.words.has(seed)) return hit >= 2 || best >= 6;
      let strong = 0;
      for (const w of core) if (!WEAK.has(w) && r.words.has(w)) strong += 1;
      return hit >= 3 && strong >= 2;
    });
    /* 한 얘기인가 — 묶인 글의 절반은 굵은 말을 둘 이상 같이 써야 한다. 아니면 낱말 하나만 같은 딴 얘기들이다 */
    const strongTerms = terms.filter((w) => !WEAK.has(w)).slice(0, 6);
    const tight = mine.filter((r) => strongTerms.filter((w) => r.words.has(w)).length >= 2).length / Math.max(mine.length, 1);
    if (srcCount(mine) < minSrc || (best < 8 && tight < (best >= 5 ? 0.35 : 0.6))) {
      dead.add(seed);
      continue;
    }
    const gone = new Set(mine);
    pool = pool.filter((r) => !gone.has(r));

    /*
     * **앞서 묶은 큰 사건의 곁가지면 거기 합친다** — 「쿠바 공습」 뒤에 「드론(쿠바)」·「경고(쿠바)」가 따로 서지 않게.
     * 앞 사건의 이름표 말(「쿠바」·「공습」)이 이 묶음 글의 40% 이상에 나오면 같은 사건이다.
     */
    const parent = groups.find((g) => [g.seed, ...g.mates.filter((m) => m.cover >= 0.3 && !WEAK.has(m.w)).slice(0, 1).map((m) => m.w)].some((w) => mine.filter((r) => r.words.has(w)).length >= mine.length * 0.4));
    if (parent) {
      parent.rows.push(...mine);
      continue;
    }
    groups.push({ seed, best, terms, mates, rows: mine });
  }

  for (const { seed, best, terms, mates, rows: mine } of groups) {
    const news = mine.filter((r) => r.kind === "news");
    const chan = mine.filter((r) => r.kind === "channel");
    const presses = srcCount(news);
    const rooms = srcCount(chan);
    /* 대표 글 — 묶인 말을 제일 많이 담은 것. 비슷하면 주요뉴스·새 글 */
    const fit = (r: Row) => terms.reduce((a, w) => a + (r.words.has(w) ? 1 : 0), 0) + (r.kind === "news" ? 1 : 0) + (r.major ? 1 : 0) + (r.title.includes(seed) ? 3 : 0) + (mates[0] && r.title.includes(mates[0].w) ? 1 : 0);
    const seenTitle = new Set<string>();
    const posts = [...mine]
      .sort((a, b) => fit(b) - fit(a) || Date.parse(b.at) - Date.parse(a.at))
      .filter((r) => {
        const k = r.title.replace(/[^가-힣A-Za-z0-9]/g, "").slice(0, 18);
        if (!k || seenTitle.has(k)) return false;
        seenTitle.add(k);
        return true;
      });
    /* 양쪽에 있으면 양쪽 다 보여 준다 */
    const top = [...posts.filter((p) => p.kind === "news").slice(0, 3), ...posts.filter((p) => p.kind === "channel").slice(0, 3)];

    const codeN = new Map<string, number>();
    if (opts.codesOf) for (const r of mine) for (const c of new Set(opts.codesOf(`${r.text} ${[...r.words].map((w) => (w === "하이닉스" ? "SK하이닉스" : w)).join(" ")}`))) codeN.set(c, (codeN.get(c) ?? 0) + 1);
    const codes = [...codeN.entries()].filter(([, n]) => n >= 2 && n >= mine.length * 0.1).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c);

    /*
     * 이름표 — 합치고 난 **전체 글**에서 가장 여러 군데가 쓴 굵은 말 둘. 씨앗을 그대로 쓰면 「확전 쿠바」처럼
     * 곁가지 말이 앞에 선다. 차례는 대표 글들에 나온 순서대로.
     */
    const reachOf = (w: string) => srcCount(mine.filter((r) => r.words.has(w)));
    const named = [...new Set([seed, ...terms, ...mine.flatMap((r) => [...r.words])])]
      .filter((w) => !WEAK.has(w))
      .map((w) => ({ w, n: reachOf(w) * Math.min(1, Math.max(0.2, zOf(w, mine.filter((r) => r.words.has(w)).length) / 3)) }))
      .sort((a, b) => b.n - a.n);
    const first = named[0]?.w ?? seed;
    const second = named.find((x) => x.w !== first && !x.w.includes(first) && !first.includes(x.w) && x.n >= named[0].n * 0.35)?.w;
    const pair = second ? [first, second] : [first];
    const order = top.map((t) => t.title).find((t) => pair.every((w) => t.includes(w)));
    if (order && pair.length === 2 && order.indexOf(pair[1]) < order.indexOf(pair[0])) pair.reverse();

    const both = presses > 0 && rooms > 0;
    const reach = Math.min(presses, 15) + Math.min(rooms, 15);
    out.push({
      label: pair.join(" "),
      seed,
      terms: named.filter((x) => reachOf(x.w) >= 2).slice(0, 8).map((x) => x.w),
      newsCount: news.length,
      channelCount: chan.length,
      presses,
      rooms,
      score: Math.round(reach * (both ? 1.5 : 1) * Math.min(1.3, Math.max(0.7, best / 5)) * 100) / 100,
      fresh: usual(seed) < 0.35,
      ratio: Math.round((mine.length / Math.max(expOf(seed), 0.5)) * 10) / 10,
      codes,
      posts: top.map((r) => ({ kind: r.kind, title: r.title, from: r.from, link: r.link, at: r.at })),
    });
  }
  /* 채널에만 있고 다섯 방이 안 되면 사건으로 안 친다 — 시황 양식·잡담이 서너 방에서 우연히 겹친 것이 대부분이었다 */
  return out.filter((x) => x.presses > 0 || x.rooms >= 5).sort((a, b) => b.score - a.score).slice(0, max);
}
