import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PERIOD_CONFIG, type Period } from "./chartCandles";

/**
 * **차트 주기 고르기** — 증권플러스식 (2026-12-23 — 벤티지: "차트 주기 설정 바꾸는거 증권플러스 앱
 * 참고해서 저렇게 좀 바꾸자"). [일][3분][1틱] 세 칸이 나란히 서고, 칸마다 마지막에 고른 것을 기억한다.
 *
 *   꺼진 칸을 누르면 → 그 칸이 기억하던 주기로 **바로** 간다(일봉 ↔ 3분봉이 한 번에)
 *   켜진 칸을 또 누르면 → 그 칸의 목록이 아래로 펴진다
 */
const GROUPS: { key: "long" | "min" | "tick"; items: Period[] }[] = [
  { key: "long", items: ["day", "week", "month", "year"] },
  { key: "min", items: ["m1", "m3", "m5", "m10", "m15", "m30", "m60"] },
  { key: "tick", items: ["t1", "t3", "t5", "t10", "t30"] },
];
type GroupKey = (typeof GROUPS)[number]["key"];
const LAST = "vntg.chart.lastPeriod";
const short = (p: Period) => PERIOD_CONFIG[p].label.replace("봉", "");

function readLast(): Record<GroupKey, Period> {
  const base: Record<GroupKey, Period> = { long: "day", min: "m3", tick: "t1" };
  try {
    const v = JSON.parse(localStorage.getItem(LAST) ?? "{}") as Partial<Record<GroupKey, Period>>;
    for (const g of GROUPS) if (v[g.key] && g.items.includes(v[g.key]!)) base[g.key] = v[g.key]!;
  } catch {
    /* 못 읽으면 기본값 */
  }
  return base;
}

export function PeriodPicker({ period, onPick }: { period: Period; onPick: (p: Period) => void }) {
  const cur = GROUPS.find((g) => g.items.includes(period))!.key;
  const [last, setLast] = useState(readLast);
  const shown = { ...last, [cur]: period };
  const [open, setOpen] = useState<GroupKey | null>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const btns = useRef<Partial<Record<GroupKey, HTMLButtonElement | null>>>({});
  const menu = useRef<HTMLDivElement>(null);

  function pick(g: GroupKey, p: Period) {
    const next = { ...last, [cur]: period, [g]: p };
    setLast(next);
    try {
      localStorage.setItem(LAST, JSON.stringify(next));
    } catch {
      /* 사생활 모드 — 이번만 */
    }
    setOpen(null);
    if (p !== period) onPick(p);
  }

  /* 도구줄은 가로로 구르는 상자라 그 안에 펴면 잘린다 — 밖에 띄우고 단추 자리를 잰다 */
  useLayoutEffect(() => {
    if (!open) return setAt(null);
    const r = btns.current[open]?.getBoundingClientRect();
    if (!r) return;
    const width = Math.max(r.width, 76);
    setAt({
      left: Math.max(4, Math.min(r.left, window.innerWidth - width - 4)),
      top: r.bottom + 2,
      width,
      maxHeight: Math.max(120, window.innerHeight - r.bottom - 10),
    });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || btns.current[open]?.contains(t)) return;
      setOpen(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /* 목록만 닫는다 — 같은 ESC 로 시트나 큰 차트까지 닫히면 안 된다 */
      e.stopPropagation();
      e.preventDefault();
      setOpen(null);
    };
    const shut = () => setOpen(null);
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", shut);
    window.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  return (
    <span className="pp" role="group" aria-label="차트 주기">
      {GROUPS.map((g) => (
        <button
          key={g.key}
          type="button"
          ref={(el) => {
            btns.current[g.key] = el;
          }}
          className={`pp-b${g.key === cur ? " on" : ""}${open === g.key ? " open" : ""}`}
          aria-haspopup="listbox"
          aria-expanded={open === g.key}
          title={g.key === cur ? "한 번 더 누르면 목록이 펴집니다" : `${PERIOD_CONFIG[shown[g.key]].label}으로`}
          onClick={() => (g.key === cur ? setOpen(open === g.key ? null : g.key) : pick(g.key, shown[g.key]))}
        >
          {short(shown[g.key])}
        </button>
      ))}
      {open &&
        at &&
        createPortal(
          <div className="pp-menu" role="listbox" ref={menu} style={at}>
            {GROUPS.find((g) => g.key === open)!.items.map((p) => (
              <button key={p} type="button" role="option" aria-selected={p === period} className={p === period ? "on" : ""} onClick={() => pick(open, p)}>
                {short(p)}
              </button>
            ))}
          </div>,
          /* 크게 보기는 브라우저 전체화면이라 그 안에 든 것만 보인다 */
          document.fullscreenElement ?? document.body,
        )}
    </span>
  );
}
