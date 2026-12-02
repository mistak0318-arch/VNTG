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
 * ## ⚠️ 폰에서 「누르기」와 「끌기」는 6px 로 안 갈라진다 (2026-12-02 저녁에 고침)
 *
 * 벤티지: "새로 고친 버튼 눌렀더니 막 움직이고 난리다."
 *
 * 처음엔 시스가 쓰던 6px 문턱을 그대로 베꼈다. 마우스에는 맞지만 **터치에는
 * 턱없이 낮다** — 손가락은 그냥 톡 눌러도 10~15px 은 흔들린다. 그래서 누를 때마다
 * 끌기로 먹혔고, 끌기로 먹히면 누른 일(새로고침)은 아예 일어나지 않는다.
 *
 * 게다가 `touch-action: none` 이라 **버튼 위에서 시작한 스와이프가 전부 끌기였다.**
 * 이 단추는 표 위에 떠 있어서 스크롤하려다 잡기 쉽다.
 *
 * 그래서 입력 장치마다 다르게 센다:
 *
 *     마우스  누르면 곧바로 끌 수 있다 — 포인터는 떨리지 않는다
 *     터치    **꾹 눌러야**(350ms) 끌기가 열린다. 그 전에 손가락이 움직이면
 *             「스크롤하려던 것」으로 보고 **끌기를 포기한다**
 *
 * 폰에서 「꾹 누르고 끌기」는 홈 화면 아이콘을 옮기는 그 동작이라 설명이 필요 없다.
 * 끌기가 열리는 순간에만 포인터를 붙잡으므로(`setPointerCapture`), 그 전까지는
 * 브라우저가 스크롤을 정상으로 처리한다.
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

/** 마우스는 이만큼 움직이면 끈 것이다 — 포인터는 떨리지 않는다 */
const MOUSE_SLOP = 6;
/** 터치는 꾹 누르기 전에 이만큼 움직이면 **스크롤하려던 것**이다 — 끌기를 포기한다 */
const TOUCH_GIVE_UP = 12;
/** 터치로 끌기가 열리기까지 (홈 화면 아이콘 옮기기와 같은 감각) */
const HOLD_MS = 350;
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
  /** 지금 끌고 있다 (터치는 꾹 누르기가 끝난 뒤부터) */
  dragging: boolean;
  /** 자리를 옮겨 둔 상태인가 — 「제자리로」를 보일지 정하는 데 쓴다 */
  moved: boolean;
  /** 자리를 CSS 기본값으로 되돌린다 */
  reset: () => void;
  handlers: {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => void;
    onContextMenu: (e: React.MouseEvent) => void;
  };
}

/** 한 번의 누름이 어디까지 왔나 */
type Phase =
  /** 눌렀고 아직 정해지지 않았다 (터치: 꾹 누르기를 기다리는 중) */
  | "pending"
  /** 끌기가 열렸다 */
  | "armed"
  /** 스크롤하려던 것으로 보고 포기했다 — 손을 뗄 때 아무 일도 하지 않는다 */
  | "gaveup";

export function useFabDrag(key: string, onTap: () => void): FabDrag {
  const [pos, setPos] = useState<FabPos | null>(() => readPos(key));
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);

  const start = useRef<{ x: number; y: number; touch: boolean; id: number } | null>(null);
  const phase = useRef<Phase>("pending");
  /** 끌기가 실제로 자리를 바꿨나 — 꾹 누르기만 하고 안 움직였으면 「누른 것」으로 친다 */
  const dragMoved = useRef(false);
  const holdTimer = useRef<number | null>(null);
  const ref = useRef<HTMLButtonElement>(null);

  /* 누를 때 할 일은 매 렌더 새 함수다 — ref 로 잡아 두지 않으면 옛 것을 부른다 */
  const tapRef = useRef(onTap);
  useEffect(() => {
    tapRef.current = onTap;
  }, [onTap]);

  const clearHold = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  const arm = useCallback(() => {
    const s = start.current;
    if (!s || phase.current !== "pending") return;
    phase.current = "armed";
    dragMoved.current = false;
    /* **이 순간에만** 포인터를 붙잡는다 — 그 전까지는 브라우저가 스크롤을 처리해야 한다 */
    try {
      ref.current?.setPointerCapture(s.id);
    } catch {
      /* 이미 놓인 포인터면 무시 */
    }
    setDrag(clampPx(s.x, s.y));
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const touch = e.pointerType !== "mouse";
      start.current = { x: e.clientX, y: e.clientY, touch, id: e.pointerId };
      phase.current = "pending";
      dragMoved.current = false;
      clearHold();
      if (touch) {
        /* 꾹 누르면 열린다 */
        holdTimer.current = window.setTimeout(arm, HOLD_MS);
      } else {
        /* 마우스는 곧바로 — 다만 실제로 움직여야 「끈 것」이 된다(아래 MOUSE_SLOP) */
        arm();
      }
    },
    [arm],
  );

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    if (!s) return;
    const dist = Math.hypot(e.clientX - s.x, e.clientY - s.y);

    if (phase.current === "pending") {
      /* 터치: 꾹 누르기가 끝나기 전에 움직였다 = 스크롤하려던 것 */
      if (s.touch && dist >= TOUCH_GIVE_UP) {
        phase.current = "gaveup";
        clearHold();
        setDrag(null);
      }
      return;
    }
    if (phase.current !== "armed") return;
    /* 마우스는 문턱을 넘어야 자리를 옮긴다 — 클릭 중 미세한 떨림으로 움직이지 않게 */
    if (!dragMoved.current && !s.touch && dist < MOUSE_SLOP) return;
    dragMoved.current = true;
    setDrag(clampPx(e.clientX, e.clientY));
  }, []);

  const finish = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
      const s = start.current;
      const ph = phase.current;
      const movedNow = dragMoved.current;
      start.current = null;
      phase.current = "pending";
      dragMoved.current = false;
      clearHold();
      setDrag(null);
      if (!s || cancelled || ph === "gaveup") return;

      /*
       * 끌기가 열렸어도 **자리를 안 바꿨으면 누른 것이다.** 폰에서 꾹 누르기만 하고
       * 손을 떼는 일은 흔하다 — 그걸 「아무 일도 안 일어남」으로 두면 고장으로 보인다.
       */
      if (ph !== "armed" || !movedNow) {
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

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLButtonElement>) => finish(e, false), [finish]);
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLButtonElement>) => finish(e, true), [finish]);

  const reset = useCallback(() => {
    setPos(null);
    try {
      localStorage.removeItem(key);
    } catch {
      /* 못 지워도 이번 화면은 돌아간다 */
    }
  }, [key]);

  /* 끄는 동안에만 화면을 붙든다 — 평소에는 버튼 위에서도 스크롤이 돼야 한다 */
  useEffect(() => {
    if (!drag) return;
    const prev = document.body.style.touchAction;
    document.body.style.touchAction = "none";
    return () => {
      document.body.style.touchAction = prev;
    };
  }, [drag]);

  useEffect(() => clearHold, []);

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

  return {
    ref,
    style,
    dragging: drag !== null,
    moved: pos !== null,
    reset,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      /* 폰에서 꾹 누르면 컨텍스트 메뉴가 끼어들어 끌기가 끊긴다 */
      onContextMenu: (e) => e.preventDefault(),
    },
  };
}
