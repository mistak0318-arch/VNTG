import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * **일지 글 보여 주기** (2026-12-30) — 벤티지 일지와 리버 일지가 같이 쓴다.
 *
 * 저장된 원문은 그대로 두고 **보일 때만** 꾸민다. 알아보는 것은 줄바꿈, `- ` 목록, `**굵게**`, `==형광==` 뿐이다.
 * HTML 은 해석하지 않는다 — 조각으로 쪼개 React 가 글자로 넣으므로 태그가 와도 글자로만 보인다.
 */

/** 부호 있는 수(단위·쉼표·소수점 중 하나는 있어야 한다 — 날짜 12-30 을 안 건드리려고) | 가격 */
const NUM =
  /((?<![0-9A-Za-z.,)\]/-])[+\-−](?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s?(?:%p|%|조원|조|억원|억|백만원|백만|만원|만주|만|원|주|계약|p\b|배)?)|((?<![0-9,.+\-−])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:원(?!칙))?|\d+원(?!칙))(?![0-9]|\s?(?:조|억|백만|천만|만|주(?!가)|종목|건|계약|명|개|%)))/g;

function numbers(s: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(NUM)) {
    if (m[1] && !/[^\d+\-−\s]/.test(m[1])) continue; // 「-5」처럼 단위도 쉼표도 없는 것은 뜻을 모른다
    out.push(s.slice(at, m.index));
    out.push(
      <b key={`${key}n${m.index}`} className={m[1] ? (m[1][0] === "+" ? "positive" : "negative") : undefined}>
        {m[0]}
      </b>,
    );
    at = m.index + m[0].length;
  }
  out.push(s.slice(at));
  return out;
}

function inline(s: string, key = ""): ReactNode[] {
  return s.split(/(\*\*.+?\*\*|==.+?==)/g).flatMap((p, i): ReactNode[] => {
    const k = `${key}${i}.`;
    if (p.length > 4 && p.startsWith("**") && p.endsWith("**")) return [<b key={k}>{inline(p.slice(2, -2), k)}</b>];
    if (p.length > 4 && p.startsWith("==") && p.endsWith("==")) return [<mark key={k}>{inline(p.slice(2, -2), k)}</mark>];
    return numbers(p, k);
  });
}

/** 한 줄 미리보기용 — 표시 글자만 뺀다 */
export const plainText = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/==(.+?)==/g, "$1");

const STAMP = /^\[리버 \d{2}-\d{2} \d{2}:\d{2}\]\s*/;

/** 첫 줄은 결론. 한 문단으로 길게 쓴 글은 첫 문장만 — 통째로 굵으면 아무것도 안 굵은 것과 같다 */
function firstLine(line: string): ReactNode {
  const stamp = STAMP.exec(line)?.[0] ?? "";
  const body = line.slice(stamp.length);
  let lead = body;
  if (body.length > 60) {
    lead = /^.{4,80}?[.!?](?=\s)/.exec(body)?.[0] ?? "";
    if (lead.split("**").length % 2 === 0 || lead.split("==").length % 2 === 0) lead = "";
  }
  return (
    <>
      {stamp && <small>{stamp.trim()} </small>}
      {lead && <strong className="jt-lead">{inline(lead, "l")}</strong>}
      {inline(body.slice(lead.length), "r")}
    </>
  );
}

export function JournalText({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    /* 열 줄이 넘을 때만 접는다 — 폭이 바뀌면 다시 잰다 */
    const measure = () => setLong(el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 10.5);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  const lines = text.trim().split(/\r?\n/);
  return (
    <div className="jt">
      <div ref={box} className={`jt-body${long && !open ? " cut" : ""}`}>
        {lines.map((raw, i) => {
          if (!raw.trim()) return <div key={i} className="jt-gap" />;
          const li = /^(\s*)- +(.*)$/.exec(raw);
          const body = i === 0 ? firstLine(li ? li[2] : raw) : inline(li ? li[2] : raw);
          return li ? (
            <div key={i} className="jt-li" style={{ marginLeft: `${Math.min(3, li[1].length / 2)}em` }}>
              {body}
            </div>
          ) : (
            <div key={i}>{body}</div>
          );
        })}
      </div>
      {long && (
        <button type="button" className="jt-more" onClick={() => setOpen((v) => !v)}>
          {open ? "접기" : "펼치기"}
        </button>
      )}
    </div>
  );
}
