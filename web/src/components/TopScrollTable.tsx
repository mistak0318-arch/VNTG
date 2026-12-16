import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * 옆으로 긴 표 **위에** 가로 스크롤 바 하나.
 *
 * 벤티지(2026-09-08): "표가 너무 길어서 기타법인 보려면 옆으로 밀어야 되는데 PC에서는
 * 마우스로 하기가 쉽지가 않네" — 표의 스크롤 바는 표 **바닥**에만 붙어서, 열두 줄짜리
 * 표는 바닥까지 내려가야 잡을 수 있었다. 위에 같은 폭의 바를 하나 더 두고 둘을 묶는다.
 *
 * 표가 화면에 다 들어오면 바를 감춘다. 폰은 손가락으로 밀면 되니 바가 애초에 안 보인다
 * (overflow 스크롤 바 자체가 안 그려진다).
 */
export function TopScrollTable({ className, children }: { className?: string; children: ReactNode }) {
  const top = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0); // 표 실제 폭 — 0 이면 바가 필요 없다
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(el.scrollWidth > el.clientWidth + 1 ? el.scrollWidth : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const table = el.firstElementChild;
    if (table) ro.observe(table);
    return () => ro.disconnect();
  }, []);

  /*
   * **누가 끌고 있나** (2026-12-16 — 벤티지 폰 영상: "옆으로 스크롤 할 때 드드득 끌림").
   * 예전엔 양쪽 scroll 이 서로를 따라가게 하고 rAF 한 번 동안만 되돌이 이벤트를 막았다. 그런데 맞춘 쪽의
   * scroll 이벤트는 **다음 프레임**에 오고 그땐 막이 이미 풀려 있어서, 한 프레임 늦은 값으로 손으로 밀던 표를
   * 도로 끌어당겼다 — 관성으로 미끄러지는 중이면 매 프레임 뒤로 당겨져 드드득, 관성도 끊긴다.
   * 이제 손(터치·마우스·휠)이 닿은 쪽만 「끄는 쪽」이고, 따라가는 쪽은 절대 되받아 움직이지 않는다.
   */
  const driver = useRef<"top" | "wrap">("wrap");
  const follow = (src: "top" | "wrap") => {
    if (driver.current !== src) return;
    const from = src === "top" ? top.current : wrap.current;
    const to = src === "top" ? wrap.current : top.current;
    if (!from || !to || Math.abs(to.scrollLeft - from.scrollLeft) < 1) return;
    to.scrollLeft = from.scrollLeft;
  };
  const grab = (who: "top" | "wrap") => () => {
    driver.current = who;
  };

  return (
    <>
      {width > 0 && (
        <div
          className="tscroll"
          ref={top}
          onScroll={() => follow("top")}
          onPointerDown={grab("top")}
          onTouchStart={grab("top")}
          onWheel={grab("top")}
        >
          <div style={{ width }} />
        </div>
      )}
      <div
        className={`data-table-wrap ${className ?? ""}`}
        ref={wrap}
        onScroll={() => follow("wrap")}
        onPointerDown={grab("wrap")}
        onTouchStart={grab("wrap")}
        onWheel={grab("wrap")}
      >
        {children}
      </div>
    </>
  );
}
