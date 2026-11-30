import { recent as recentChannel } from "./channelStore.js";
import { naverNews, type MainNewsItem, type NaverCat } from "./naverMainNews.js";

/**
 * **지금 — 뉴스와 채널을 한 줄로 섞는다** (2026-11-26 — 벤티지: "뉴스랑 텔레그램 동향이랑
 * 합쳐가지고 재구성 해보자. 두개가 따로 있을 필요가 없네").
 *
 * ## 따로 있으면 못 보는 것
 *
 * 둘은 **같은 사건을 다른 속도로** 말한다. 채널이 먼저 떠들고 뉴스가 받아 적는 날이 있고,
 * 공시가 먼저 뜨고 채널이 해석하는 날이 있다. 그런데 화면이 갈려 있으면 **어느 쪽이 먼저
 * 말했는지**를 볼 수가 없다 — 메뉴를 오가는 사이 시각이 머릿속에서 섞인다.
 *
 * 한 줄로 세우면 그게 **눈에 보인다.** 「22:03 채널 → 22:11 뉴스」면 채널이 빨랐던 것이고,
 * 그 간격이 곧 그 소식의 성격이다.
 *
 * ## 섞되 **출처를 지운 적이 없다**
 *
 * 채널은 빠르고 투기적이며, 뉴스는 느리고 공식적이다 — `topicPulse` 가 같은 이유로
 * 둘을 갈라 세는 것처럼, 여기서도 줄마다 어디서 온 것인지 달고 간다. 섞는 것은 **시각**
 * 하나뿐이고, 판단은 읽는 사람이 한다.
 *
 * ## 뉴스는 **네이버 증권 주요뉴스**다 (2026-11-27 고침)
 *
 * 벤티지: "이거 뉴스는 왜 1건 밖에 안 잡히지? 주요뉴스 위주로 잡아줬으면 좋겠는데"
 *
 * 처음엔 `breakingNews()` 를 썼는데, 그것은 **제목이 속보 머리표로 시작하는 기사만**
 * 남긴다(`/^[[「(]?(속보|단독|긴급)[]」)]/`). 밤사이 그런 제목은 한 건뿐이라 뉴스 칸이
 * 비었다. 거르는 자리를 잘못 고른 것이다 — 「속보라고 **써 붙인** 기사」와 「지금 중요한
 * 기사」는 같지 않다.
 *
 * 그래서 **사람이 고른 목록**으로 바꾼다. 네이버 증권 주요뉴스는 편집자가 추려 올리는
 * 자리라, 거르는 일을 이미 해 둔 것이다 — 먼저 거르고 본다는 순서 그대로다.
 *
 * ### 왜 「실시간 속보」는 안 쓰나 — 세어 보고 뺐다
 *
 * 2026-11-27 08:0x 실측(쪽당 20건):
 *
 *     주요 1쪽   1시간 7건 · 3시간 20건 · 6시간 20건 (가장 오래된 것 06:01)
 *     주요 2쪽   1시간 0건 · 3시간  4건 · 6시간  5건 (어제 19:36 까지)
 *     속보 1쪽   1시간 20건 — **한 쪽이 33분치다**
 *
 * 속보는 증권 기사가 들어오는 족족 쌓이는 소방호스다. 3시간 창을 덮으려면 여섯 쪽을
 * 긁어야 하고(120건), 그러면 정작 주요뉴스가 그 속에 묻힌다. 두 쪽만 긁으면 더 나쁘다 —
 * **창의 앞 두 시간은 속보가 없는 것처럼** 보이는데, 조용한 것이 아니라 안 가져온 것이다.
 *
 * 주요 1·2쪽은 어제 저녁까지 닿으므로 **6시간 창도 끝까지 덮는다.** 빠지는 구간이 없다.
 * 속보 전체를 훑고 싶으면 「뉴스·공시」 탭이 그대로 있다.
 *
 * ## 조회를 안 늘린다
 *
 * 주요뉴스는 `naverNews("main", 쪽)`(5분 캐시, 시황·AI 요약이 이미 쓰는 길)을, 채널은
 * `channelStore.recent`(파일)를 쓴다. 새로 긁는 것이 없다.
 */

export type FeedKind = "news" | "channel";

export interface FeedItem {
  kind: FeedKind;
  /** ISO 시각 — 섞는 유일한 기준 */
  at: string;
  title: string;
  /** 뉴스는 언론사, 채널은 방 이름 */
  from: string;
  /**
   * 채널만 — 방의 **id**. 고른 방을 이 기기에 적어 둘 때 이름이 아니라 이것으로 적는다
   * (2026-11-26 — 벤티지: "여기에 나오는 텔레그램 채널 내가 고를 수 있게").
   * 방 이름은 운영자가 바꾼다 — 이름으로 적어 두면 그날 고른 방이 **조용히** 풀린다.
   */
  fromId?: string;
  link: string;
  /** 뉴스 요약 · 채널 본문(잘라서) */
  body: string;
  /** 뉴스만 — 속보 갈래 */
  category?: string;
  /** 뉴스만 — 주요 언론사인가 */
  major?: boolean;
}

export interface NewsFeed {
  items: FeedItem[];
  /** 어디까지 훑었나 — 「조용하다」와 「못 봤다」를 가른다 */
  newsCount: number;
  /** 그중 **주요뉴스**(사람이 추린 목록)에 있던 건수 (2026-11-29) */
  majorCount: number;
  /**
   * 갈래마다 **몇 건 얻었고 막혔는지** (2026-11-29). 「조용한 밤」과 「네이버가 막혔다」를
   * 숫자만 보고는 못 가른다 — 화면이 이걸 읽어 꼬리말에 적는다.
   */
  sources: { cat: string; label: string; got: number; pages: number; error: string | null }[];
  channelCount: number;
  /** 상한에 걸려 못 보낸 수 — 「조용한 것」과 「잘린 것」을 가른다 */
  dropped: { news: number; channel: number };
  minutes: number;
  at: string;
}

/** 채널 글은 길다 — 한 줄에 들어갈 만큼만 자르고, 자른 사실을 말한다 */
function head(text: string, n: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/**
 * 채널 글의 **첫 줄을 제목으로** 쓴다. 텔레그램 글은 첫 줄이 제목 노릇을 하는 경우가
 * 많고(머리말·종목명), 아니면 그냥 본문 앞부분이라 어느 쪽이든 손해가 없다.
 */
function titleOf(text: string): string {
  const first = text.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  return head(first || text, 80);
}

/**
 * 한 갈래를 **창이 덮일 때까지** 넘긴다 (2026-11-29).
 *
 * 쪽수를 고정하면 안 된다. 뉴스가 쏟아지는 날엔 두 쪽이 한 시간밖에 못 덮고, 그러면
 * **창의 앞쪽이 「조용한 것」처럼 보인다** — 조용한 게 아니라 안 가져온 것이다
 * ([[silent-skip-find-shared-gate]] 와 같은 종류의 거짓말). 한가한 날엔 거꾸로 두 쪽이
 * 낭비다. 그 쪽의 **가장 오래된 기사가 창 밖으로 나가면** 멈춘다 — 그게 덮였다는 뜻이다.
 *
 * 윗선(`MAX_PAGES`)을 둔다. 네이버가 갑자기 같은 쪽을 돌려주거나 시각이 깨져도 여기서 끝난다.
 */
const MAX_PAGES = 6;

/**
 * 이 기사가 **창 안인가.**
 *
 * 섹션 기사는 `agoMin`(「몇 분 전」)으로 잰다 — `at` 은 긁은 순간에 굳은 값이라 캐시가
 * 묵는 동안 기준선만 움직여서, 경계에 걸린 한 칸이 통째로 들락거렸다(실측 2026-11-29:
 * 같은 3시간 창이 26건 ↔ 17건). 「3시간전」은 3시간 창에 든다 — 그 칸의 뜻이 그것이다.
 * 주요·속보는 정확한 시각이 오므로 그대로 잰다.
 */
function inWindow(it: MainNewsItem, minutes: number, cutoff: number): boolean {
  if (typeof it.agoMin === "number") return it.agoMin <= minutes;
  const t = Date.parse(it.at);
  return Number.isFinite(t) && t >= cutoff;
}

/**
 * 한 갈래의 결과 — **몇 건인지와 함께 「막혔는지」를 같이 들고 나온다.**
 *
 * ⚠️ 예전엔 `.catch(() => [])` 로 삼켰다. 그래서 증권 섹션이 한 번 막혔을 때 뉴스가
 * 26건에서 17건으로 줄었는데 **화면에도 로그에도 아무 말이 없었다** — 그냥 조용한 밤처럼
 * 보였다([[silent-skip-find-shared-gate]]). 실패는 숫자를 줄이는 게 아니라 **말해야** 한다.
 */
interface CatResult {
  cat: NaverCat;
  items: MainNewsItem[];
  pages: number;
  error: string | null;
}

async function catUntil(cat: NaverCat, minutes: number, cutoff: number): Promise<CatResult> {
  const out: MainNewsItem[] = [];
  let pages = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    let r;
    try {
      r = await naverNews(cat, page);
    } catch (err) {
      /* 한 갈래가 막혀도 나머지로 그린다 — 다만 **빈손인 채로 조용히** 넘어가진 않는다 */
      const msg = err instanceof Error ? err.message : "조회 실패";
      console.warn(`[newsFeed] ${cat} ${page}쪽 실패 — ${msg}`);
      return { cat, items: out, pages, error: msg };
    }
    pages++;
    if (r.items.length === 0) break;
    out.push(...r.items);
    /* 이 쪽에 창 밖 기사가 하나라도 있으면 창은 덮인 것이다 — 같은 자로 잰다 */
    if (r.items.some((x) => !inWindow(x, minutes, cutoff))) break;
    if (!r.hasMore) break;
  }
  return { cat, items: out, pages, error: null };
}

/**
 * 긁는 갈래 셋 — **증권 범위 안에서만** 넓힌다.
 *
 * 벤티지: "근데 여전히 뉴스는 별로 못 긁어오는거 같네?" (2026-11-29, 3시간에 6건)
 *
 * 주요뉴스는 **사람이 추려 올리는 목록**이라 하루 60건이 전부다 — 3시간이면 일곱 건
 * 언저리고, 그게 바로 벤티지가 본 숫자다. 얇은 게 당연한 목록이라 쪽을 더 넘겨도 안 는다
 * (실측: 2쪽이나 3쪽이나 7건).
 *
 * 그래서 **속보(flashnews)와 증권 섹션(258)** 을 같이 긁어 링크로 겹침을 뺀다.
 * 실측(2026-11-29 22:2x, 3시간 창):
 *
 *     주요만          7건 · 매체 3      ← 지금
 *     +속보          17건 · 매체 9
 *     +속보+증권     27건 · 매체 13     ← 이걸로
 *     +금융(259)     45건 · 매체 16     ← 증권 밖이라 안 넣는다
 *
 * 금융·산업·부동산까지 넣으면 숫자는 커지지만 「사회연대경제 공로상」 같은 게 섞인다.
 * 벤티지가 앞서 "주요뉴스 위주로"라고 했으니 **범위는 증권에 두고 밀도만 올린다.**
 * 대신 주요뉴스에서 온 줄에는 `major` 를 달아 화면이 앞세우거나 가려낼 수 있게 한다.
 */
const NEWS_CATS: NaverCat[] = ["main", "flash", "market"];
/** 꼬리말에 적을 이름 — 네이버가 부르는 그대로 */
const CAT_LABEL: Partial<Record<NaverCat, string>> = { main: "주요뉴스", flash: "실시간 속보", market: "증권 섹션" };

/**
 * **종류별로 따로 자른다** (2026-11-30 — 벤티지: "텔레그램 추가해놓은게 로직이 이상한거
 * 같네", 1시간 34건 → 3시간 **0건**).
 *
 * 창을 넓혔는데 결과가 줄어드는 건 있을 수 없는 일이었다. 까닭은 **한 통에 담아 120건으로
 * 자른 것**이다:
 *
 *     1시간   뉴스 110 + 채널 107 = 217건 → 120 으로 자름 → 채널 34 남음
 *     3시간   뉴스 216 + 채널 343 = 559건 → 120 으로 자름 → 채널 **0** 남음
 *
 * 최신순 한 줄로 세워 놓고 앞에서 120개만 떼면, 창이 넓어질수록 **뒤에 선 종류가 통째로
 * 날아간다.** 그날 뉴스가 쏟아지면 텔레그램이 사라지고, 반대면 뉴스가 사라진다 — 어느
 * 쪽이 사라질지가 그날 운에 달린 셈이다.
 *
 * 그래서 **뉴스와 채널을 각각 자른다.** 한쪽이 많다고 다른 쪽을 밀어내지 못한다.
 * 창이 넓어지면 더 담는다(창 길이에 비례) — 6시간 창을 1시간 창과 같은 크기로 자르면
 * 「넓게 보려고 눌렀는데 더 안 보인다」가 그대로 남는다.
 */
const PER_KIND_CAP = (minutes: number) => Math.min(600, Math.max(150, Math.round(minutes * 2.5)));

export async function newsFeed(minutes = 180, limit = 0): Promise<NewsFeed> {
  const cutoff = Date.now() - minutes * 60_000;

  const [cats, ch] = await Promise.all([
    Promise.all(
      NEWS_CATS.map((c) =>
        catUntil(c, minutes, cutoff).catch((err: Error) => ({ cat: c, items: [] as MainNewsItem[], pages: 0, error: err.message })),
      ),
    ),
    recentChannel(minutes).catch(() => ({ messages: [], scanned: 0, newest: null })),
  ]);

  const items: FeedItem[] = [];
  const seenLink = new Set<string>();
  /* 주요뉴스에 있던 링크 — 다른 갈래에서 같은 기사가 와도 「주요」를 잃지 않게 먼저 모은다 */
  const mainLinks = new Set(cats[0].items.map((x) => x.link).filter(Boolean));

  for (const it of cats.flatMap((c) => c.items)) {
    if (!inWindow(it, minutes, cutoff)) continue;
    /* 쪽이 겹치기도 하고(그 사이 새 기사가 올라오면 한 칸씩 밀린다) 갈래끼리도 겹친다 */
    if (!it.link || seenLink.has(it.link)) continue;
    seenLink.add(it.link);
    items.push({
      kind: "news",
      at: it.at,
      title: head(it.title, 120),
      from: it.press,
      link: it.link,
      body: head(it.summary ?? "", 160),
      /* 사람이 추려 올린 목록에 있던 것만 — 섞은 뒤로는 「전부 주요」가 아니다 */
      major: mainLinks.has(it.link),
    });
  }
  const newsCount = items.length;

  for (const m of ch.messages) {
    const t = Date.parse(m.at);
    if (!Number.isFinite(t) || t < cutoff) continue;
    items.push({
      kind: "channel",
      at: m.at,
      title: titleOf(m.text),
      from: m.channelName,
      fromId: m.channelId,
      link: m.link,
      body: head(m.text, 200),
    });
  }
  const channelCount = items.length - newsCount;

  /*
   * **종류별로 따로 최신순을 매겨 자른다.** 합쳐 자르면 한쪽이 통째로 날아간다(위 주석).
   * `limit` 을 넘겨 주면 그걸 **한 종류당** 상한으로 쓴다.
   */
  const cap = limit > 0 ? limit : PER_KIND_CAP(minutes);
  const newest = (xs: FeedItem[]) => xs.sort((a, b) => b.at.localeCompare(a.at)).slice(0, cap);
  const news = newest(items.filter((i) => i.kind === "news"));
  const channel = newest(items.filter((i) => i.kind === "channel"));
  const shown = [...news, ...channel].sort((a, b) => b.at.localeCompare(a.at));

  return {
    items: shown,
    /*
     * ⚠️ **보낸 것을 센다** (2026-11-30 고침). 여태 이 둘은 **자르기 전** 수였다.
     * 화면은 그걸 「온 건수」로 적는데 목록은 잘린 것이라, 「뉴스 110건」이라 써 놓고
     * 86건만 보여 주고 있었다. 숫자가 목록과 다르면 「조용한 것」과 「못 받은 것」을
     * 가르자던 그 숫자가 거꾸로 거짓말을 한다.
     */
    newsCount: news.length,
    majorCount: news.filter((x) => x.major).length,
    /** 자리가 모자라 떼어 낸 수 — 0 이 아니면 화면이 「더 있다」고 말한다 */
    dropped: { news: newsCount - news.length, channel: channelCount - channel.length },
    sources: cats.map((c) => ({
      cat: c.cat,
      label: CAT_LABEL[c.cat] ?? c.cat,
      got: c.items.length,
      pages: c.pages,
      error: c.error,
    })),
    channelCount: channel.length,
    minutes,
    at: new Date().toISOString(),
  };
}
