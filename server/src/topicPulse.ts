import { buzzDictionary, matchTerms, stripSignature, tidy } from "./buzzRadar.js";
import { newsWordRates } from "./newsKeywords.js";
import { recent as recentChannel, textsOfDay } from "./channelStore.js";
import { newsFeed } from "./newsFeed.js";
import { clusterIssues, issueWords, type Background, type IssueDoc, type IssuePost } from "./issueCluster.js";
import type { KiwoomClient } from "./kiwoomClient.js";
import { getStockIndex } from "./stockListCache.js";

/**
 * 지금 시장의 화제 — **네 화면이 같은 말을 하게** (2026-08-30 요청).
 *
 * ## 왜 서버에서 만드나
 *
 * 장전 브리핑룸·마켓 브리핑·시황 대시보드·데일리 리포트가 각자 문장을 지으면
 * **같은 시각에 네 화면이 다른 말을 한다.** 「지금 관세로 시끄럽다」와 「조용하다」가
 * 나란히 떠 있으면 어느 쪽도 못 믿는다. 그래서 문장은 한 곳에서 만들고 화면은
 * 그걸 자기 크기에 맞게 잘라 쓴다.
 *
 * ## 두 귀를 하나로 합친다
 *
 * 채널(빠르다·투기적)과 뉴스(느리다·공식적)는 **편향 방향이 반대**라 따로 보면
 * 각자의 편향을 그대로 먹는다. 그래서 두 쪽 글을 한 자루에 넣고 **사건으로 묶어**
 * (`issueCluster`, 2026-12-29 — 그 전엔 낱말 순위였다) 양쪽에 다 있는 것을 앞세운다 —
 * 빠른 쪽이 먼저 말하고 느린 쪽이 확인해 준 것이라 질이 다르다.
 *
 * ## 화면마다 다르게 쓰라고 창을 나눈다
 *
 *   장전 브리핑룸 — 밤사이(12시간). 「자는 동안 무슨 일이 있었나」
 *   마켓 브리핑   — 지금(3시간).   「장중에 무엇이 도는가」
 *   시황 대시보드 — 지금(3시간).   카드 한 장이라 한 줄만
 *   데일리 리포트 — 발행 시점(6시간). 글로 읽는 것이라 근거를 더 붙인다
 */

export type PulseWindow = "overnight" | "now" | "today";

export interface PulseItem {
  term: string;
  kind: string;
  /** 어디서 떴나 */
  where: "both" | "channel" | "news";
  /** 채널 언급 수 (없으면 0) */
  buzzCount: number;
  /** 뉴스 건수 */
  newsCount: number;
  /** 몇 개 방 / 몇 개 매체 */
  sources: number;
  /** 두 귀를 합친 뜻밖의 정도 */
  score: number;
  /** 채널 쪽 평소 대비 배율 */
  buzzRatio: number;
  newsRatio: number;
  /** 처음 나온 말인가 (뉴스 쪽 판정) */
  fresh: boolean;
  codes: string[];
  /** 한 줄 근거 — 실제 문장이나 기사 제목 */
  quote: string | null;
  quoteFrom: string | null;
  /** 같이 묶인 말들 (2026-12-29) */
  terms: string[];
  /** 언론사 수 · 방 수 */
  presses: number;
  rooms: number;
  /** 대표 글 — 뉴스 셋, 채널 셋까지 */
  posts: IssuePost[];
}

export interface TopicPulse {
  /**
   * 코드 → 종목명 (2026-09-09 — 벤티지 "종목코드가 보이네. 종목명이 보여야지.
   * 코드로는 무슨 종목인지 모르잖어").
   *
   * 여태 코드만 보냈다. 화면은 그걸 그대로 찍었고, 누를 때 종목명 자리에 **낱말**(term)을
   * 넘겨서 「관세」 같은 게 종목 이름으로 들어가기도 했다. 이름은 서버가 이미 전종목
   * 캐시로 알고 있으므로(`getStockIndex`) 여기서 붙여 보낸다 — 화면이 종목마다 따로
   * 물어보면 카드 하나에 조회가 여덟 번 난다.
   */
  names?: Record<string, string>;
  window: PulseWindow;
  /** 창 길이(시간) */
  hours: number;
  /** 「지금 무슨 일인가」 한 문장. 조용하면 조용하다고 말한다 */
  headline: string;
  /** 그 문장의 근거 한 줄 */
  detail: string;
  /** 뜨거운가 — 화면이 강조 여부를 정하는 데 쓴다 */
  hot: boolean;
  items: PulseItem[];
  /** 믿어도 되나 */
  health: {
    channelReady: boolean;
    newsReady: boolean;
    baselineDays: number;
    /** 창 안 채널 언급 수 */
    channelTotal: number;
    /** 창 안 기사 수 */
    newsArticles: number;
  };
  at: string;
}

const HOURS: Record<PulseWindow, number> = { overnight: 12, now: 3, today: 6 };

const KIND_LABEL: Record<string, string> = {
  myTheme: "내 테마",
  theme: "테마",
  stock: "종목",
  event: "사건",
  entity: "인물·국가",
  new: "새 낱말",
};

/** 평소를 재는 날 수 */
const BG_DAYS = 6;
let bgMem: { key: string; bg: Background; days: number } | null = null;

/**
 * 평소 말버릇 — 어제까지 며칠 치 글에서 말마다 「글 한 건에 나올 확률」. 하루에 한 번만 잰다(파일만 읽는다).
 * 이게 있어야 「트럼프」는 평소에도 많고 「쿠바」는 오늘만 많다는 걸 안다.
 */
async function background(beforeMs: number): Promise<{ bg: Background; days: number }> {
  const key = new Date(beforeMs).toISOString().slice(0, 10);
  if (bgMem && bgMem.key === key) return bgMem;
  const days: string[] = [];
  for (let i = 1; i <= BG_DAYS; i += 1) days.push(new Date(beforeMs - i * 86_400_000).toISOString().slice(0, 10));
  const news = await newsWordRates(days);
  const channel = new Map<string, number>();
  let n = 0;
  let chDays = 0;
  for (const d of days) {
    const texts = await textsOfDay(d);
    if (texts.length > 0) chDays += 1;
    for (const t of texts) {
      n += 1;
      if (n % 200 === 0) await new Promise((r) => setImmediate(r)); // 다른 응답을 세우지 않게
      for (const w of issueWords(t.slice(0, 220))) channel.set(w, (channel.get(w) ?? 0) + 1);
    }
  }
  for (const [w, k] of channel) {
    if (k < 2) channel.delete(w); // 한 번 나온 말은 「처음 보는 말」과 같다 — 기억을 아낀다
    else channel.set(w, k / n);
  }
  const out = { key, bg: { news: news.rates, channel }, days: Math.max(news.days, chDays) };
  if (out.days > 0) bgMem = out;
  return out;
}

const headOf = (text: string): string => {
  const l = text.split("\n").map((x) => x.replace(/https?:\/\/\S+/g, "").trim()).find((x) => x.length >= 6) ?? text.trim();
  return l.length > 110 ? `${l.slice(0, 110)}…` : l;
};

/**
 * 화면에 실을 **코드 → 종목명**. 조회는 안 는다 — 전종목 캐시를 읽을 뿐이다.
 * 못 읽으면 빈 지도다(화면이 코드를 그대로 보여 준다 — 없는 것보다 낫다).
 */
async function nameMapOf(items: PulseItem[], client?: KiwoomClient): Promise<Record<string, string>> {
  const codes = new Set<string>();
  for (const it of items) for (const c of it.codes) codes.add(c);
  if (codes.size === 0 || !client) return {};
  try {
    const idx = await getStockIndex(client);
    const out: Record<string, string> = {};
    for (const c of codes) {
      const hit = idx.get(c);
      if (hit?.name) out[c] = hit.name;
    }
    return out;
  } catch {
    return {};
  }
}

const memo = new Map<PulseWindow, { at: number; job: Promise<TopicPulse> }>();

/** 화면 여럿이 분마다 묻는다 — 90초는 같은 답을 나눠 쓴다. 실패는 기억하지 않는다 */
export function topicPulse(window: PulseWindow = "now", client?: KiwoomClient): Promise<TopicPulse> {
  const hit = memo.get(window);
  if (hit && Date.now() - hit.at < 90_000) return hit.job;
  const job = build(window, client);
  memo.set(window, { at: Date.now(), job });
  job.catch(() => memo.delete(window));
  return job;
}

async function build(window: PulseWindow, client?: KiwoomClient): Promise<TopicPulse> {
  const hours = HOURS[window];
  const [feed, ch, dict, base] = await Promise.all([
    newsFeed(hours * 60).catch(() => null),
    recentChannel(hours * 60).catch(() => null),
    buzzDictionary().catch(() => []),
    background(Date.now() - hours * 3600_000).catch(() => ({ bg: { news: new Map(), channel: new Map() } as Background, days: 0 })),
  ]);
  const news = (feed?.items ?? []).filter((x) => x.kind === "news");
  const messages = ch?.messages ?? [];
  const docs: IssueDoc[] = [
    ...news.map((x) => ({ kind: "news" as const, at: x.at, title: x.title, text: x.title, from: x.from, link: x.link, major: x.major })),
    ...messages.map((m) => {
      const text = tidy(stripSignature(m.text.slice(0, 700), m.channelName));
      return { kind: "channel" as const, at: m.at, title: headOf(text), text: text.slice(0, 220), from: m.channelName, link: m.link };
    }),
  ];
  /* 종목 이름은 종목표에서 — 버즈 사전은 시세 스냅샷에서 이름을 얻어, 재시작 직후 장 전엔 종목이 비어 있다(12/29) */
  const idx = client ? await getStockIndex(client).catch(() => null) : null;
  const stocks = idx
    ? [...idx].filter(([c, e]) => e.name.length >= 3 && /거래소|코스닥/.test(e.marketName) && c.endsWith("0")).map(([c, e]) => ({ term: e.name, kind: "stock" as const, codes: [c] }))
    : dict.filter((t) => t.kind === "stock");
  const issues = clusterIssues(docs, base.bg, { max: 14, codesOf: (t) => matchTerms(t, stocks).flatMap((x) => x.codes ?? []) });

  const items: PulseItem[] = issues.map((x) => ({
    term: x.label,
    kind: "event",
    where: x.presses > 0 && x.rooms > 0 ? "both" : x.presses > 0 ? "news" : "channel",
    buzzCount: x.channelCount,
    newsCount: x.newsCount,
    sources: x.presses + x.rooms,
    score: x.score,
    buzzRatio: x.ratio,
    newsRatio: x.ratio,
    fresh: x.fresh,
    codes: x.codes,
    quote: x.posts[0]?.title ?? null,
    quoteFrom: x.posts[0]?.from ?? null,
    terms: x.terms,
    presses: x.presses,
    rooms: x.rooms,
    posts: x.posts,
  }));
  /* 다섯 군데는 말해야 「시끄럽다」고 한다 */
  const strong = items.filter((i) => i.sources >= 5);
  const baselineDays = base.days;

  const health = {
    channelReady: ch !== null,
    newsReady: news.length > 0,
    baselineDays,
    channelTotal: messages.length,
    newsArticles: news.length,
  };

  const when = window === "overnight" ? "밤사이" : window === "today" ? "오늘" : `최근 ${hours}시간`;

  /* ── 문장 ────────────────────────────────────────────────────────────
   * 「조용하다」도 문장으로 말한다. 「없음」이라고만 하면 고장인지 조용한 건지
   * 모르고, 그러면 사람이 화면을 안 믿게 된다.
   */
  if (baselineDays < 2) {
    return {
      window,
      hours,
      headline: `${when} 화제를 아직 가늠할 수 없습니다`,
      detail:
        `평소를 알아야 「갑자기 커졌다」를 말할 수 있는데 기준선이 ${baselineDays}일뿐입니다. ` +
        `며칠 쌓이면 이 자리에서 알려 드립니다.`,
      hot: false,
      items,
      names: await nameMapOf(items, client),
      health,
      at: new Date().toISOString(),
    };
  }

  if (strong.length === 0) {
    const near = items[0];
    return {
      window,
      hours,
      headline: `${when}, 특별히 커진 화제는 없습니다`,
      detail: near
        ? `가장 눈에 띈 것은 「${near.term}」(${describeCounts(near)})이지만 평소 범위 안입니다.`
        : "채널도 뉴스도 조용합니다.",
      hot: false,
      items,
      names: await nameMapOf(items, client),
      health,
      at: new Date().toISOString(),
    };
  }

  const lead = strong[0];
  const rest = strong.slice(1, 3);
  const both = strong.filter((i) => i.where === "both");

  const headline =
    `${when} 시장은 「${lead.term}」` +
    (lead.fresh ? " 얘기가 처음 올라왔습니다" : `${josa(lead.term, "로")} 시끄럽습니다`) +
    (rest.length > 0 ? ` — ${rest.map((r) => `「${r.term}」`).join("·")}도 같이 커졌습니다` : "");

  const bits: string[] = [describeCounts(lead)];
  if (lead.where === "both") {
    bits.push("**채널과 뉴스 양쪽**에서 같이 떴습니다");
  } else if (lead.where === "channel") {
    bits.push("아직 채널에서만 도는 얘기입니다");
  } else {
    bits.push("뉴스에만 나온 얘기입니다");
  }
  if (both.length > 1) bits.push(`양쪽에서 뜬 사건이 ${both.length}건`);

  return {
    window,
    hours,
    headline,
    detail: bits.join(" · "),
    hot: true,
    items,
    names: await nameMapOf(items, client),
    health,
    at: new Date().toISOString(),
  };
}

/**
 * 받침에 맞는 조사를 고른다.
 *
 * 「관세(으)로」처럼 괄호로 얼버무리면 기계가 쓴 티가 난다. 한글은 마지막 글자의
 * **받침 유무**로 조사가 갈리고, 계산은 유니코드 자리만 보면 된다:
 *
 *     (코드 − 0xAC00) % 28 === 0  →  받침 없음
 *
 * 「으로/로」만 예외가 하나 있다 — 받침이 **ㄹ**이면 「로」다(전력으로 ✗ / 전기로 ✓,
 * 「서울로」). 그 받침의 번호가 8이다.
 *
 * 한글이 아닌 글자로 끝나면(ETF, HBM 같은 약어) 받침을 알 수 없으므로 **받침 없음**
 * 쪽을 쓴다 — 「ETF로」가 「ETF으로」보다 자연스럽다.
 */
function josa(word: string, kind: "로" | "이" | "은" | "을"): string {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0);
  const hangul = code >= 0xac00 && code <= 0xd7a3;
  const jong = hangul ? (code - 0xac00) % 28 : 0;

  switch (kind) {
    case "로":
      return jong === 0 || jong === 8 ? "로" : "으로";
    case "이":
      return jong === 0 ? "가" : "이";
    case "은":
      return jong === 0 ? "는" : "은";
    case "을":
      return jong === 0 ? "를" : "을";
  }
}

/** 「채널 16건(4개 방) · 뉴스 5건(3개 매체)」처럼 근거를 적는다 */
function describeCounts(i: PulseItem): string {
  const parts: string[] = [];
  if (i.buzzCount > 0) {
    parts.push(`채널 ${i.rooms}곳 ${i.buzzCount}건`);
  }
  if (i.newsCount > 0) parts.push(`뉴스 ${i.presses}곳 ${i.newsCount}건`);
  const ratio = Math.max(i.buzzRatio, i.newsRatio);
  if (ratio >= 2) parts.push(`평소의 ${ratio.toFixed(1)}배`);
  return parts.join(" · ") || `${KIND_LABEL[i.kind] ?? i.kind}`;
}
