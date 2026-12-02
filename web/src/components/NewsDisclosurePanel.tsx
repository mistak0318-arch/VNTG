import { useEffect, useRef, useState } from "react";
/* 텔레그램 목록은 조회순위 시트가 쓰던 것을 그대로 — 두 군데서 그리면 갈린다 (2026-11-30) */
import { BuzzTgList } from "./BuzzSheet";
import { api, type BuzzDetail, type DisclosureItem, type NewsItem, type KrxNotice, type KrxNoticeKind, KRX_KIND_LABEL, krxViewerUrl, type NoticeCategory, NOTICE_CATEGORY_LABEL, noticeCategory } from "../api";

/**
 * 뉴스 + 공시 패널.
 * 뉴스 탭과 종목 상세가 이 컴포넌트를 공유해서 같은 조회 로직·같은 서버 캐시를 쓴다.
 */

function fmtDateTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = Date.now();
  const diffMin = Math.floor((now - d.getTime()) / 60000);
  if (diffMin < 60) return `${Math.max(diffMin, 0)}분 전`;
  if (diffMin < 60 * 24) return `${Math.floor(diffMin / 60)}시간 전`;
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

function fmtYmd(ymd: string): string {
  if (!/^\d{8}$/.test(ymd)) return ymd;
  return `${ymd.slice(4, 6)}/${ymd.slice(6, 8)}`;
}

/*
 * ── 기간 (2026-12-03) ──
 *
 * 벤티지: "뉴스랑 텔레그램 보는 이 메뉴에서 기간 설정 좀 할 수 있게 해줘. 텔레는 24시간 한정이네."
 *
 * 텔레그램은 여태 버즈 배지와 **공용 설정**(`useBuzzDays`, 기본 1일)을 따라가서 이 화면에선 바꿀
 * 길이 없었다. 뉴스는 기간이라는 게 아예 없고 「최신 100건」이었다. 둘이 **같은 값**을 쓰게 해서
 * 탭을 오가도 기간이 그대로다. 마지막에 고른 것을 기기에 남긴다(보드·뉴스 메뉴도 같은 값).
 */
const ND_DAYS_KEY = "vntg.nd.days";
const ND_DAYS = [1, 3, 7, 30] as const;
const ND_DAYS_EVENT = "vntg-nd-days";
function readNdDays(): number {
  try {
    const v = Number(localStorage.getItem(ND_DAYS_KEY));
    return (ND_DAYS as readonly number[]).includes(v) ? v : 7;
  } catch {
    return 7;
  }
}
function useNdDays(): [number, (d: number) => void] {
  const [days, setDays] = useState(readNdDays);
  useEffect(() => {
    const sync = () => setDays(readNdDays());
    window.addEventListener(ND_DAYS_EVENT, sync);
    return () => window.removeEventListener(ND_DAYS_EVENT, sync);
  }, []);
  const set = (d: number) => {
    try {
      localStorage.setItem(ND_DAYS_KEY, String(d));
    } catch {
      /* 못 적어도 이번 화면엔 적용된다 */
    }
    setDays(d);
    window.dispatchEvent(new CustomEvent(ND_DAYS_EVENT));
  };
  return [days, set];
}
const daysLabel = (d: number) => (d === 1 ? "24시간" : `${d}일`);
function DaysRow({ days, onPick }: { days: number; onPick: (d: number) => void }) {
  return (
    <div className="filter-row nd-days" role="group" aria-label="기간">
      {ND_DAYS.map((d) => (
        <button key={d} type="button" className={`filter-btn ${days === d ? "active" : ""}`} onClick={() => onPick(d)}>
          {daysLabel(d)}
        </button>
      ))}
    </div>
  );
}

export function NewsList({ query, gen = 0 }: { query: string; /** 새로고침 세대 — 바뀌면 다시 받는다 */ gen?: number }) {
  const [items, setItems] = useState<NewsItem[]>([]);
  const [counts, setCounts] = useState<{ major: number; all: number } | null>(null);
  const [scope, setScope] = useState<"major" | "all">("major");
  const [days, setDays] = useNdDays();
  const [span, setSpan] = useState<{ capped: boolean; oldest: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
   * 종목에 **덧붙이는 말.**
   *
   * 종목 뉴스를 먼저 보여주는 건 맞다 — 그게 열었을 때 궁금한 것이다.
   * 그런데 파고들 때는 「이 종목 + 수주」처럼 좁히고 싶어진다. 그때마다 뉴스 메뉴로
   * 옮겨 다니면 보드에 뉴스를 띄운 뜻이 없다.
   *
   * 종목이 바뀌면 지운다. 다른 종목에 남아 있으면 왜 안 나오는지 알 수가 없다.
   */
  const [extra, setExtra] = useState("");
  const lastQuery = useRef(query);

  useEffect(() => {
    if (lastQuery.current !== query) {
      lastQuery.current = query;
      setExtra("");
    }
  }, [query]);

  const asked = extra.trim() ? `${query} ${extra.trim()}` : query;

  useEffect(() => {
    if (!query) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .news(asked, { scope, days })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setCounts(res.counts);
        setSpan(res.span ?? null);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [asked, query, scope, gen, days]);

  // 필터 토글은 로딩 중에도 계속 보여야 화면이 덜컹거리지 않는다
  const filterRow = (
    <div className="filter-row news-filter">
      <button
        className={`filter-btn ${scope === "major" ? "active" : ""}`}
        onClick={() => setScope("major")}
      >
        주요 언론사{counts ? ` (${counts.major})` : ""}
      </button>
      <button className={`filter-btn ${scope === "all" ? "active" : ""}`} onClick={() => setScope("all")}>
        전체{counts ? ` (${counts.all})` : ""}
      </button>
    </div>
  );

  return (
    <div>
      <DaysRow days={days} onPick={setDays} />
      {filterRow}
      {/* 네이버 상한(1,000건)에 걸려 기간을 다 못 덮었으면 숨기지 않고 적는다 */}
      {span?.capped && (
        <div className="table-note">
          기사가 많아 최신 1,000건까지만 받았습니다 —{" "}
          <b>{span.oldest ? fmtDateTime(span.oldest) : "?"}</b> 이후만 보입니다.
        </div>
      )}
      {/* 종목에 말을 덧붙여 좁힌다 — 보드에서 뉴스를 띄워 두고 파고들 때 쓴다 */}
      <input
        className="search-input news-extra"
        placeholder={query ? `${query} + 키워드 (예: 수주, 실적)` : "키워드"}
        value={extra}
        onChange={(e) => setExtra(e.target.value)}
      />
      {extra.trim() && (
        <div className="table-note">
          <b>{asked}</b> 로 찾는 중입니다. 비우면 종목 뉴스 전체가 나옵니다.
        </div>
      )}
      {loading && <div className="empty">뉴스 불러오는 중...</div>}
      {error && <div className="error-banner">{error}</div>}
      {!loading && !error && items.length === 0 && (
        <div className="empty">
          {scope === "major"
            ? `${daysLabel(days)} 안에 주요 언론사 기사가 없습니다. '전체'로 바꾸거나 기간을 늘려 보세요.`
            : `${daysLabel(days)} 안에 관련 뉴스가 없습니다. 기간을 늘려 보세요.`}
        </div>
      )}
      {!loading && !error && items.length > 0 && (
        <div className="feed-list">
          {items.map((n, i) => (
            <a
              key={`${n.link}-${i}`}
              className="feed-item"
              href={n.link}
              target="_blank"
              rel="noreferrer noopener"
            >
              <div className="feed-title">{n.title}</div>
              {n.summary && <div className="news-summary">{n.summary}</div>}
              <div className="feed-meta">
                {n.press && <span className={n.major ? "press-major" : ""}>{n.press}</span>}
                <span>{fmtDateTime(n.publishedAt)}</span>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * KRX(KIND) 공시 — DART 위에 (2026-09-10 — 벤티지 "우리 KRX 공시는 안 받아오나?"). 시장조치
 * (공매도 과열·투자경고…)는 여기만 있다. 종류 꼬리표를 달고, 시장조치는 붉게.
 */
function KrxList({ code, cat, gen = 0 }: { code: string; cat: NoticeCategory | "all"; gen?: number }) {
  const [items, setItems] = useState<KrxNotice[] | null>(null);
  useEffect(() => {
    let alive = true;
    setItems(null);
    api
      .krxNotices(code, 30)
      .then((r) => alive && setItems(r.items))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [code, gen]);
  if (!items || items.length === 0) return null;
  const measure = (k: KrxNoticeKind) => !["company", "market", "release"].includes(k);
  const shown = items.filter((n) => cat === "all" || noticeCategory(n.title, n.by) === cat);
  if (shown.length === 0) return null;
  return (
    <>
      <div className="feed-sub-h">KRX 공시 (KIND) · 최근 30일</div>
      <div className="feed-list">
        {shown.map((n, i) => (
          <a
            key={`${n.acptNo ?? i}`}
            className="feed-item"
            href={n.acptNo ? krxViewerUrl(n.acptNo) : "https://kind.krx.co.kr/"}
            target="_blank"
            rel="noreferrer noopener"
          >
            <div className="feed-title">
              <em className={`krx-kind${measure(n.kind) ? " hot" : n.kind === "release" ? " ok" : ""}`}>{KRX_KIND_LABEL[n.kind]}</em>
              {n.title}
            </div>
            <div className="feed-meta">
              <span>{n.by}</span>
              <span>
                {n.date.slice(5)} {n.time}
              </span>
            </div>
          </a>
        ))}
      </div>
    </>
  );
}

export function DisclosureList({ code, gen = 0 }: { code: string; /** 새로고침 세대 */ gen?: number }) {
  const [items, setItems] = useState<DisclosureItem[]>([]);
  /* 분류 칩 (2026-09-10 — 벤티지 "종류별로 나와 있는 카테고리 … 실적이랑 시장조치랑") */
  const [cat, setCat] = useState<NoticeCategory | "all">("all");
  const CATS: (NoticeCategory | "all")[] = ["all", "measure", "earnings", "bond", "contract", "equity", "other"];
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .disclosures(code)
      .then((res) => {
        if (!cancelled) setItems(res.items);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [code, gen]);

  if (loading) return <div className="empty">공시 불러오는 중...</div>;
  if (error) return <div className="error-banner">{error}</div>;

  const dartShown = items.filter((d) => cat === "all" || noticeCategory(d.reportName, d.filerName) === cat);
  return (
    <>
    <div className="filter-row feed-cats">
      {CATS.map((c) => (
        <button key={c} className={`filter-btn ${cat === c ? "active" : ""}`} onClick={() => setCat(c)}>
          {c === "all" ? "전체" : NOTICE_CATEGORY_LABEL[c]}
        </button>
      ))}
    </div>
    <KrxList code={code} cat={cat} gen={gen} />
    {items.length === 0 && <div className="empty">최근 DART 공시가 없습니다. (ETF·ETN 등은 DART 대상이 아닙니다)</div>}
    {dartShown.length > 0 && <div className="feed-sub-h">DART 공시</div>}
    <div className="feed-list">
      {dartShown.map((d) => (
        <a key={d.receiptNo} className="feed-item" href={d.url} target="_blank" rel="noreferrer noopener">
          <div className="feed-title">{d.reportName}</div>
          <div className="feed-meta">
            <span>{d.filerName}</span>
            <span>{fmtYmd(d.receiptDate)}</span>
          </div>
        </a>
      ))}
    </div>
    </>
  );
}

/**
 * 종목 상세의 「뉴스·공시」 탭 — **뉴스 · 텔레그램 · 공시** 한 줄 (2026-11-30).
 *
 * 벤티지: "뉴스, 텔레그램, 공지 이 순서대로 나열하게 해주고, 뭐 텔레그램 찾아보기 저거는
 * 없어도 되지 않을까 … 새로고침 하나 둔 다음에 갱신해서 볼 수 있는 구조로 가자고"
 *
 * 텔레그램은 **따로 띄우는 시트**였다(「텔레그램에서 「○○」 찾아보기」 단추). 같은 물음
 * (「이 종목에 무슨 말이 도나」)인데 한 겹을 더 띄워야 했고, 띄운 시트 안에도 뉴스 탭이
 * 있어서 **같은 목록이 두 군데**였다. 단추를 걷고 칩 하나로 들인다. 목록 자체는 시트가
 * 쓰던 `BuzzTgList` 그대로다 — 새로 그리면 접기·시각 표기가 갈린다.
 *
 * ⚠️ **PC 좌우 두 칸(뉴스 | 공시)을 걷었다.** 셋이 되면 세 칸은 좁고, 무엇보다 폭에 따라
 * 구조가 갈리면 「텔레그램 칩이 PC 에만 없다」가 된다. 한 줄로 두 폭을 같이 쓴다.
 *
 * 새로고침은 **세대 번호**(`gen`)를 올린다 — 세 목록이 각자 자기 조회를 다시 한다.
 */
export function NewsDisclosurePanel({ code, name }: { code: string; name: string }) {
  const [sub, setSub] = useState<"news" | "tg" | "disclosure">("news");
  /** 누를 때마다 +1 — 아래 세 목록의 조회 의존성에 들어간다 */
  const [gen, setGen] = useState(0);

  return (
    <div>
      <div className="filter-row nd-subs">
        {([
          { k: "news" as const, label: "뉴스" },
          { k: "tg" as const, label: "텔레그램" },
          { k: "disclosure" as const, label: "공시" },
        ]).map((b) => (
          <button
            key={b.k}
            className={`filter-btn ${sub === b.k ? "active" : ""}`}
            onClick={() => setSub(b.k)}
          >
            {b.label}
          </button>
        ))}
        <button
          type="button"
          className="filter-btn nd-reload"
          onClick={() => setGen((g) => g + 1)}
          title="지금 보고 있는 목록을 다시 받습니다"
        >
          ↻ 새로고침
        </button>
      </div>
      {sub === "news" && <NewsList query={name} gen={gen} />}
      {sub === "tg" && <StockTelegram code={code} gen={gen} />}
      {sub === "disclosure" && <DisclosureList code={code} gen={gen} />}
    </div>
  );
}

/**
 * 이 종목을 말한 **채널 글** — 조회순위 시트와 **같은 목록**을 그린다.
 *
 * ~~되짚는 기간은 사람이 정해 둔 값(`useBuzzDays`)을 그대로 쓴다~~ → 2026-12-03 부터 **이 화면의
 * 기간 칩**을 따른다(뉴스와 같은 값). 벤티지: "텔레는 24시간 한정이네" — 버즈 배지 설정(기본 1일)을
 * 따라가니 여기서는 바꿀 길이 없었다. 서버는 창고(파일)에서 최대 30일까지 읽는다 — 텔레그램 호출 0.
 */
function StockTelegram({ code, gen }: { code: string; gen: number }) {
  const [days, setDays] = useNdDays();
  const [data, setData] = useState<BuzzDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let alive = true;
    setData(null);
    setError(null);
    api
      .rankBuzzDetail(code, days)
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [code, days, gen]);

  return (
    <div>
      <DaysRow days={days} onPick={setDays} />
      {error && <div className="error">{error}</div>}
      {!error && !data && <div className="empty">채널 글 불러오는 중…</div>}
      {data && data.words.length > 0 && (
        <div className="table-note">
          「{data.words.join("」「")}」 가 들어간 글을 <b>{daysLabel(days)}</b> 안에서 찾았습니다
          {data.tg.length >= 150 ? " — 많아서 최신 150건만 보입니다" : ""}.
        </div>
      )}
      {data && <BuzzTgList rows={data.tg} days={days} />}
    </div>
  );
}
