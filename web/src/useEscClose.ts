import { useEffect, useRef } from "react";

/**
 * **ESC 로 맨 위 한 겹만 닫는다** (2026-12-28 — 벤티지: "미니 팝업으로 뜨는 것들 … esc 버튼 누르면
 * 닫히게 하자. 핸드폰에서는 뒤로가기 누르면 닫히듯이").
 *
 * 전엔 팝업마다 제 ESC 를 달거나(MiniPop·종·한눈에) 아예 없었다(종목상세·지수 시트). 저마다 창 전체를
 * 들으니 겹쳐 뜨면 한 번에 다 닫힌다. 그래서 듣는 귀는 하나, 열린 차례를 쌓아 두고 맨 위만 닫는다.
 * 시트는 `useSheetBack` 이 이걸 부르므로 따로 달 것이 없다. 작은 드롭다운은 이 훅만 단다.
 *
 * 먼저 쓴 쪽이 있으면(`preventDefault`) 안 닫는다 — 검색 목록 접기, 차트 그리기 취소가 그렇다.
 * 글을 쓰던 칸이면 첫 ESC 는 칸에서만 빠진다 — 한 번에 닫혀 쓰던 글을 잃지 않게.
 */
const stack: { close: () => void }[] = [];

function writing(t: EventTarget | null): HTMLElement | null {
  if (!(t instanceof HTMLElement)) return null;
  if (t.isContentEditable) return t;
  if (t instanceof HTMLTextAreaElement) return t.value ? t : null;
  if (t instanceof HTMLInputElement && !/^(checkbox|radio|range|button|submit|color|file)$/.test(t.type)) return t.value ? t : null;
  return null;
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.repeat || e.isComposing || e.keyCode === 229) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  const field = writing(e.target);
  /* 한 박자 뒤에 — 나중에 등록된 귀(차트 그리기 등)가 `preventDefault` 했는지까지 보고 정한다 */
  setTimeout(() => {
    if (e.defaultPrevented) return;
    if (field) field.blur();
    else if (stack[stack.length - 1] === top) top.close();
  }, 0);
}

export function useEscClose(open: boolean, close: () => void): void {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!open) return;
    const me = { close: () => ref.current() };
    if (stack.length === 0) window.addEventListener("keydown", onKey);
    stack.push(me);
    return () => {
      const i = stack.indexOf(me);
      if (i >= 0) stack.splice(i, 1);
      if (stack.length === 0) window.removeEventListener("keydown", onKey);
    };
  }, [open]);
}
