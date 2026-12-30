import { useMemo, useState, type ReactNode } from "react";
import type { JournalData, JournalEntry, JournalTrade, SellFill } from "../api";
import { JournalText, plainText } from "./JournalText";
import { RiverJournal } from "./RiverJournal";
import { hasShot, INDEX_SHOTS, ShotImg, ShotRow, ShotViewer, type ShotRef } from "./JournalShots";

/**
 * **매매일지 — 돌려보기** (2026-12-23 — 벤티지: "쓰기도 좋고 복기하기도 좋게").
 *
 * 적는 화면은 빈 칸이 많아 다시 읽기에 나쁘다. 여기는 **적은 것만** 한 장으로 편다:
 * 그날 지수 → 매매(차트·까닭·결과) → 판단 → 배운 것. 아래는 날짜별 앨범이다.
 */

const WD = ["일", "월", "화", "수", "목", "금", "토"];
const dayLabel = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return `${y}.${m}.${dd} (${WD[new Date(y, m - 1, dd).getDay()]})`;
};
const won = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n).toLocaleString("ko-KR")}원`;
const sign = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "");

/** 그날 매매 종목 — 같은 종목을 여러 번 적었어도 차트는 한 장 */
export function tradeShots(e: { date: string; trades?: JournalTrade[]; updatedAt?: string }): ShotRef[] {
  const m = new Map<string, ShotRef>();
  for (const t of e.trades ?? []) {
    if (hasShot(t.code) && !m.has(t.code)) m.set(t.code, { date: e.date, code: t.code, name: t.name, ver: e.updatedAt });
  }
  return [...m.values()];
}
export const indexShots = (date: string, ver?: string): ShotRef[] => INDEX_SHOTS.map((s) => ({ ...s, date, ver }));

type Filter = "all" | "trade" | "broke";

export function JournalReview({
  data,
  date,
  sells,
  market,
  onDate,
  onEdit,
}: {
  data: JournalData;
  date: string;
  sells: SellFill[];
  /** 그날 [지수 현황] 카드 — 적기 화면과 같은 부품을 그대로 받는다 */
  market: ReactNode;
  onDate: (d: string) => void;
  onEdit: () => void;
}) {
  const [after, setAfter] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<number | null>(null);

  const entries = data.entries; // 최신순
  const e = entries.find((x) => x.date === date);
  /* 이웃한 기록일 — 기록이 없는 날에 서 있어도 앞뒤로 갈 수 있다 */
  const older = entries.find((x) => x.date < date);
  const newer = [...entries].reverse().find((x) => x.date > date);

  const label = (tags: { key: string; label: string }[], keys?: string[]) =>
    (keys ?? []).map((k) => tags.find((t) => t.key === k)?.label ?? k);

  const album = useMemo(
    () =>
      entries.filter((x) =>
        filter === "trade" ? x.trades.length > 0 : filter === "broke" ? x.followedRules === false || x.mistakes.length > 0 : true,
      ),
    [entries, filter],
  );
  /** 앨범의 종목 차트를 한 줄로 — 크게 본 채로 다음 날 매매까지 넘어간다 */
  const reel = useMemo(() => album.flatMap(tradeShots), [album]);

  const realized = sells.reduce((a, b) => a + b.pnl, 0);
  const shots = e ? tradeShots(e) : [];

  return (
    <div className="jn-rv">
      <section className="jn-rv-day">
        <div className="jn-rv-h">
          <button className="filter-btn" disabled={!older} onClick={() => older && onDate(older.date)} title="이전 기록">
            ‹
          </button>
          <b className="jn-rv-date">{dayLabel(date)}</b>
          <button className="filter-btn" disabled={!newer} onClick={() => newer && onDate(newer.date)} title="다음 기록">
            ›
          </button>
          {e && (
            <>
              {(e.stance || e.trades.length > 0) && (
                <span className="jn-rv-b">{e.stance === "watch" ? "관망" : `매매 ${e.trades.length}건`}</span>
              )}
              {e.followedRules !== null && (
                <span className={`jn-rv-b ${e.followedRules ? "ok" : "bad"}`}>{e.followedRules ? "규칙 지킴" : "규칙 어김"}</span>
              )}
              {e.mood && <span className="jn-rv-b">{label(data.moodTags, [e.mood])[0]}</span>}
              {realized !== 0 && <b className={`num ${sign(realized)}`}>실현 {won(realized)}</b>}
            </>
          )}
          <span className="jn-view-sp" />
          <button
            className={`filter-btn ${after ? "active" : ""}`}
            onClick={() => setAfter((v) => !v)}
            title="차트를 그날 뒤까지 이어 그립니다 — 내 판단이 어떻게 됐는지"
          >
            그 뒤까지
          </button>
          <button className="filter-btn" onClick={onEdit}>
            {e ? "고치기" : "이 날 적기"}
          </button>
        </div>

        <ShotRow shots={indexShots(date, e?.updatedAt)} after={after} />
        {market}
        {/* 여기선 내 글이 바로 아래에 다 있으니 리버 것만 */}
        <RiverJournal date={date} form={{}} />

        {!e && <div className="page-note">이 날은 적은 것이 없습니다.</div>}
        {e && (
          <>
            {e.stance === "watch" && (e.watchReasons ?? []).length > 0 && (
              <Block title="왜 쉬었나">
                <Chips items={label(data.watchTags ?? [], e.watchReasons)} />
              </Block>
            )}
            <Text title="본 섹터" text={e.watchSector} />
            <Text title="본 종목" text={e.watchStocks} />

            {e.trades.length > 0 && (
              <div className="jn-rv-trades">
                {shots.map((s) => (
                  <TradeCard
                    key={s.code}
                    shot={s}
                    after={after}
                    onOpen={() => {
                      /* 앨범 거르개에 이 날이 빠져 있으면 전체로 풀고 연다 */
                      const same = (r: ShotRef) => r.date === s.date && r.code === s.code;
                      const at = reel.findIndex(same);
                      if (at < 0) setFilter("all");
                      setView(at >= 0 ? at : entries.flatMap(tradeShots).findIndex(same));
                    }}
                    trades={e.trades.filter((t) => t.code === s.code)}
                    sells={sells}
                    label={(t) => label((t.kind === "buy" ? data.reasonTags : data.sellTags) ?? [], t.kind === "buy" ? t.reasons : t.sellReasons)}
                  />
                ))}
                {e.trades.some((t) => !hasShot(t.code)) && (
                  <TradeCard
                    trades={e.trades.filter((t) => !hasShot(t.code))}
                    sells={sells}
                    label={(t) => label((t.kind === "buy" ? data.reasonTags : data.sellTags) ?? [], t.kind === "buy" ? t.reasons : t.sellReasons)}
                  />
                )}
              </div>
            )}

            <div className="jn-rv-texts">
              <Text title="무엇을 했나" text={e.what} />
              <Text title="왜 그렇게 판단했나" text={e.why} />
              {(e.mistakes.length > 0 || e.brokenRule) && (
                <Block title="실수">
                  <Chips items={label(data.mistakeTags, e.mistakes)} bad />
                  {e.brokenRule && <JournalText key={date} text={e.brokenRule} />}
                </Block>
              )}
              <Text title="배운 것" text={e.lesson} strong />
              <Text title="내일 할 것" text={e.tomorrow} />
              {(e.picks ?? []).length > 0 && (
                <Block title="내일 예측">
                  {(e.picks ?? []).map((p) => (
                    <p key={p.id}>
                      <b className={p.dir === "up" ? "positive" : "negative"}>{p.dir === "up" ? "▲" : "▼"}</b> {p.name}
                      {p.result && (
                        <b className={sign(p.result.rate)}>
                          {" "}
                          {p.result.hit ? "적중" : "빗나감"} {p.result.rate > 0 ? "+" : ""}
                          {p.result.rate.toFixed(2)}%
                        </b>
                      )}
                      {p.note ? ` — ${p.note}` : ""}
                    </p>
                  ))}
                </Block>
              )}
              <Text title="전일 매매 고찰" text={e.prevReview} />
            </div>
            <Text title="시스 복기" text={e.aiReview} />
          </>
        )}
      </section>

      <div className="jn-rv-ah">
        <h3 className="section-heading">앨범 {album.length}일</h3>
        {(
          [
            ["all", "전체"],
            ["trade", "매매한 날"],
            ["broke", "실수한 날"],
          ] as [Filter, string][]
        ).map(([k, t]) => (
          <button key={k} className={`filter-btn ${filter === k ? "active" : ""}`} onClick={() => setFilter(k)}>
            {t}
          </button>
        ))}
      </div>
      {album.length === 0 && <div className="page-note">해당하는 날이 없습니다.</div>}
      <div className="jn-album">
        {album.map((x) => (
          <AlbumCard key={x.date} e={x} on={x.date === date} onDate={onDate} />
        ))}
      </div>

      {view !== null && reel.length > 0 && view >= 0 && (
        <ShotViewer shots={reel} at={view} after={after} onAt={setView} onClose={() => setView(null)} />
      )}
    </div>
  );
}

function AlbumCard({ e, on, onDate }: { e: JournalEntry; on: boolean; onDate: (d: string) => void }) {
  const shots = tradeShots(e);
  const line = [e.lesson, e.why, e.what, e.tomorrow].find((t) => t?.trim());
  const go = () => {
    onDate(e.date);
    window.scrollTo({ top: 0 });
    document.querySelector(".jn-rv")?.scrollIntoView({ block: "start" });
  };
  const idx = e.context?.indices?.slice(0, 2) ?? [];
  return (
    <div className={`jn-al${on ? " on" : ""}`}>
      <button type="button" className="jn-al-h" onClick={go}>
        <b>{dayLabel(e.date)}</b>
        <span className="pt-n">{e.trades.length > 0 ? `매매 ${e.trades.length}` : e.stance === "watch" ? "관망" : ""}</span>
        {e.followedRules === false && <span className="jn-rv-b bad">어김</span>}
      </button>
      {idx.length > 0 && (
        <div className="jn-al-i">
          {idx.map((i) => (
            <span key={i.name}>
              {i.name}{" "}
              <b className={`num ${sign(i.rate)}`}>
                {i.rate > 0 ? "+" : ""}
                {i.rate.toFixed(2)}%
              </b>
            </span>
          ))}
        </div>
      )}
      {/* 쉰 날은 코스피를 건다 — 어떤 장에서 쉬었는지가 그날의 그림이다 */}
      <ShotImg shot={shots[0] ?? indexShots(e.date, e.updatedAt)[0]} onOpen={go} />
      {shots.length > 1 && <span className="pt-n">{shots.map((s) => s.name).join(" · ")}</span>}
      {line && <p className="jn-al-t">{plainText(line)}</p>}
    </div>
  );
}

function TradeCard({
  shot,
  after,
  onOpen,
  trades,
  sells,
  label,
}: {
  shot?: ShotRef;
  after?: boolean;
  onOpen?: () => void;
  trades: JournalTrade[];
  sells: SellFill[];
  label: (t: JournalTrade) => string[];
}) {
  return (
    <div className="jn-rv-t">
      {shot && <ShotImg shot={shot} after={after} onOpen={onOpen} />}
      {trades.map((t) => {
        const f = sells.find((x) => x.tradeId === t.id);
        const tags = label(t);
        return (
          <div className="jn-rv-tl" key={t.id}>
            <div>
              <b className={t.kind === "buy" ? "positive" : "negative"}>{t.kind === "buy" ? "매수" : "매도"}</b> {t.name}
              {t.price > 0 && <span className="num"> {t.price.toLocaleString("ko-KR")}</span>}
              {t.qty > 0 && <span className="num"> × {t.qty.toLocaleString("ko-KR")}주</span>}
              {f && (
                <b className={`num ${sign(f.pnl)}`}>
                  {" "}
                  {won(f.pnl)} ({f.rate > 0 ? "+" : ""}
                  {f.rate.toFixed(1)}%)
                </b>
              )}
              {t.stop ? <span className="pt-n"> 손절 {t.stop.toLocaleString("ko-KR")}</span> : null}
              {t.target ? <span className="pt-n"> 목표 {t.target.toLocaleString("ko-KR")}</span> : null}
            </div>
            {t.note && <p>{t.note}</p>}
            {tags.length > 0 && <Chips items={tags} />}
          </div>
        );
      })}
    </div>
  );
}

function Chips({ items, bad }: { items: string[]; bad?: boolean }) {
  return (
    <div className="jn-rv-c">
      {items.map((t) => (
        <span className={`jn-rv-b${bad ? " bad" : ""}`} key={t}>
          {t}
        </span>
      ))}
    </div>
  );
}
function Block({ title, children, strong }: { title: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`jn-rv-x${strong ? " strong" : ""}`}>
      <em>{title}</em>
      {children}
    </div>
  );
}
function Text({ title, text, strong }: { title: string; text?: string; strong?: boolean }) {
  if (!text?.trim()) return null;
  return (
    <Block title={title} strong={strong}>
      <JournalText key={text} text={text} />
    </Block>
  );
}
