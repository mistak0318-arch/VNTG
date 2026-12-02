import { useCallback, useEffect, useRef, useState } from "react";

/**
 * **플로팅 단추를 끌어 옮긴다** (2026-12-02 — 벤티지: "드래그 해서 위치 변경 가능하게도
 * 해저ㅝ").
 *
 * 같은 일을 하는 자리가 이미 둘 있었다 — 시스 도우미(`SysAssist`)와 메뉴 버튼
 * (`CornerToggle`). 셋째가 생겼으므로 여기로 뽑는다. 다만 **기존 둘은 건드리지
 * 않았다**: 돌고 있는 것을 바꾸는 값보다 베껴 두는 값이 싸다(둘 다 자기 나름의
 * 사정이 있다 — 시스는 패널 방향을 자리에서 끌어내고, 메뉴 버튼은 네 모서리에 붙는다).
 * 나중에 합칠 때 이 훅이 받는 쪽이 된다.
 *
 * ## 왜 비율로 저장하나
 *
 * 화면 크기가 바뀌어도 비슷한 자리에 서야 한다. 폰과 27인치가 같은 px 을 쓰면
 * 한쪽에서는 화면 밖이다. 그래서 `0~1` 비율로 적고 `vw`·`vh` 로 되돌린다
 * (2026-09-03 에 시스가 정한 방식 그대로).
 *
 * ## 이 기기만의 값이다
 *
 * `setPref` 를 안 거치고 `localStorage` 에 둔다. 27인치에서 둔 자리가 폰까지
 * 따라오면 안 된다.
 */

/** 이만큼 넘게 움직였으면 「끈 것」이다 — 손가락은 가만히 있어도 몇 px 씩 떨린다 */
const DRAG_SLOP = 6;
/** 화면 가장자리에서 이만큼은 남긴다 — 반쯤 걸쳐 두면 누를 수가 없다 */
const EDGE_MARGIN = 26;

export interface FabPos {
  /** 단추 가운데의 화면 비율 0~1 */
  fx: number;
  fy: number;
}

function readPos(key: string): FabPos | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as FabPos | null;
    return v && Number.isFinite(v.fx) && Number.isFinite(v.fy) ? v : null;
  } catch {
    return null;
  }
}

function clampPx(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.min(Math.max(x, EDGE_MARGIN), window.innerWidth - EDGE_MARGIN),
    y: Math.min(Math.max(y, EDGE_MARGIN), window.innerHeight - EDGE_MARGIN),
  };
}

export interface FabDrag {
  ref: React.RefObject<HTMLButtonElement>;
  /** 끌고 있거나 옮겨 둔 자리가 있으면 그 자리 — 없으면 CSS 가 정한 기본 자리 */
  style: React.CSSProperties | undefined;
  dragging: boolean;
  /** 자리를 CSS 기본값으로 되돌린다 */
  reset: () => void;
  moved: boolean;
  handlers: {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onContextMenu: (e: React.MouseEvent) => void;
  };
}

export function useFabDrag(key: string, onTap: () => void): FabDrag {
  const [pos, setPos] = useState<FabPos | null>(() => readPos(key));
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  const ref = useRef<HTMLButtonElement>(null);

  /* 누를 때 할 일은 매 렌더 새 함수다 — ref 로 잡아 두지 않으면 옛 것을 부른다 */
  const tapRef = useRef(onTap);
  useEffect(() => {
    tapRef.current = onTap;
  }, [onTap]);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    dragStart.current = { x: e.clientX, y: e.clientY };
    moved.current = false;
    ref.current?.setPointerCapture(e.pointerId);
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const s = dragStart.current;
    if (!s) return;
    if (!moved.current && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_SLOP) return;
    moved.current = true;
    setDrag(clampPx(e.clientX, e.clientY));
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const s = dragStart.current;
      dragStart.current = null;
      setDrag(null);
      if (!s) return;
      /* 안 움직였으면 끈 것이 아니라 **누른 것**이다 */
      if (!moved.current) {
        tapRef.current();
        return;
      }
      const p = clampPx(e.clientX, e.clientY);
      const next: FabPos = { fx: p.x / window.innerWidth, fy: p.y / window.innerHeight };
      setPos(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* 저장 못 해도 이번 화면은 옮겨진다 */
      }
    },
    [key],
  );

  const reset = useCallback(() => {
    setPos(null);
    try {
      localStorage.removeItem(key);
    } catch {
      /* 못 지워도 이번 화면은 돌아간다 */
    }
  }, [key]);

  /* 끄는 동안 화면이 같이 스크롤되면 손가락을 뺏긴다 */
  useEffect(() => {
    if (!drag) return;
    const prev = document.body.style.touchAction;
    document.body.style.touchAction = "none";
    return () => {
      document.body.style.touchAction = prev;
    };
  }, [drag]);

  /*
   * 창이 작아지면 옮겨 둔 자리가 **화면 밖이 될 수 있다** — 비율로 저장하므로 보통은
   * 따라오지만, 세로·가로를 뒤집으면 가장자리 여백이 모자랄 수 있다. 그때는 가장자리로
   * 끌어당긴다.
   */
  useEffect(() => {
    if (!pos) return;
    const onResize = () => {
      const p = clampPx(pos.fx * window.innerWidth, pos.fy * window.innerHeight);
      const next = { fx: p.x / window.innerWidth, fy: p.y / window.innerHeight };
      if (Math.abs(next.fx - pos.fx) > 0.001 || Math.abs(next.fy - pos.fy) > 0.001) setPos(next);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [pos]);

  const style: React.CSSProperties | undefined = drag
    ? { left: drag.x, top: drag.y, right: "auto", bottom: "auto", transform: "translate(-50%, -50%)" }
    : pos
      ? {
          left: `${(pos.fx * 100).toFixed(2)}vw`,
          top: `${(pos.fy * 100).toFixed(2)}vh`,
          right: "auto",
          bottom: "auto",
          transform: "translate(-50%, -50%)",
        }
      : undefined;

  return { ref, style, dragging: drag !== null, reset, moved: pos !== null, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onContextMenu: (e) => e.preventDefault() } };
}
