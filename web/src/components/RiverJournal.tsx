import { useEffect, useState } from "react";
import { api, type JournalEntry, type RiverDay } from "../api";
import { JournalText } from "./JournalText";

/**
 * **리버 일지** (2026-12-30) — 리버가 따로 쓴 그날 일지를 내 일지와 짝지어 보여 준다.
 * 벤티지가 「전부 먼저 보기」를 골라서 내 칸이 비어 있어도 다 보인다. 여기서 고치지는 않는다.
 */
const PAIRS: { river: string; mine?: keyof JournalEntry & string; name?: string }[] = [
  { river: "시장상황", mine: "watchSector", name: "관심 섹터" },
  { river: "매매기록", mine: "what", name: "한 일" },
  { river: "패턴", mine: "why", name: "까닭" },
  { river: "잘한점" },
  { river: "고칠점", mine: "lesson", name: "배운 점" },
  { river: "내일", mine: "tomorrow", name: "내일" },
];

const TONE: Record<string, string> = { 잘한점: "jt-good", 고칠점: "jt-fix", 패턴: "jt-pattern" };

export function RiverJournal({ date, form }: { date: string; form: Partial<JournalEntry> }) {
  const [day, setDay] = useState<RiverDay | null>(null);
  useEffect(() => {
    let alive = true;
    setDay(null);
    api.riverJournal(date).then((d) => alive && setDay(d.day)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [date]);
  if (!day || day.date !== date) return null;
  const at = new Date(day.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <details className="river river-jn" open>
      <summary>
        리버 일지 <small>{at}</small>
      </summary>
      {day.trades.length > 0 && (
        <p className="river-trades">
          {day.trades.map((t, i) => (
            <span key={i}>
              {t.시각} {t.종목} <b className={t.구분 === "매수" ? "positive" : "negative"}>{t.구분}</b>
              {t.수익률퍼센트 !== undefined && ` ${t.수익률퍼센트 > 0 ? "+" : ""}${t.수익률퍼센트}%`}
            </span>
          ))}
        </p>
      )}
      {PAIRS.filter((p) => day.fields[p.river]).map((p) => {
        const mine = p.mine ? String(form[p.mine] ?? "").trim() : "";
        return (
          <div className={`river-pair${mine ? " two" : ""}`} key={p.river}>
            <div>
              <h5 className={TONE[p.river]}>리버 · {p.river}</h5>
              <JournalText key={date} text={day.fields[p.river] ?? ""} />
            </div>
            {mine && (
              <div className="me">
                <h5>나 · {p.name}</h5>
                <JournalText key={date} text={mine} />
              </div>
            )}
          </div>
        );
      })}
    </details>
  );
}
