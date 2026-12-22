import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAppearance } from "../useAppearance";

/**
 * **매매일지 차트 이미지** (2026-12-23) — 서버가 얼려 둔 일봉으로 그린 그림을 건다.
 * 얼리는 규칙은 `server/src/journalShots.ts` 머리말.
 */

export interface ShotRef {
  date: string;
  /** KOSPI · KOSDAQ · 여섯 자리 종목코드 */
  code: string;
  name: string;
  /** 노트를 저장하면 표시가 바뀐다 — 저장 시각을 붙여 브라우저가 새로 받게 한다 */
  ver?: string;
}

export const INDEX_SHOTS = [
  { code: "KOSPI", name: "코스피" },
  { code: "KOSDAQ", name: "코스닥" },
];

/** 차트를 받을 수 있는 코드인가 — 「직접 입력」 줄은 코드가 비어 있다 */
export const hasShot = (code: string) => /^[0-9A-Z]{6}$/i.test(code);

function useShotUrl() {
  const { theme } = useAppearance();
  const light = theme !== "dark";
  return (s: ShotRef, o: { narrow?: boolean; after?: boolean } = {}) => {
    const q = new URLSearchParams({ name: s.name, theme: light ? "light" : "dark" });
    if (o.narrow) q.set("w", "s");
    if (o.after) q.set("after", "1");
    if (s.ver) q.set("v", s.ver);
    return `/api/journal/shot/${s.date}/${encodeURIComponent(s.code)}?${q}`;
  };
}

/** 한 장. 자기 폭을 재서 좁으면 좁은 판을 받는다(글자가 안 작아진다) */
export function ShotImg({ shot, after, onOpen }: { shot: ShotRef; after?: boolean; onOpen?: () => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [bad, setBad] = useState(false);
  const url = useShotUrl();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => el.clientWidth > 0 && setNarrow(el.clientWidth < 420);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const src = narrow === null ? null : url(shot, { narrow, after });
  useEffect(() => setBad(false), [src]);
  return (
    <button
      ref={box}
      type="button"
      className={`jn-shot${narrow ? " s" : ""}`}
      onClick={onOpen}
      title={`${shot.name} — 눌러서 크게`}
    >
      {src && !bad && <img src={src} alt={`${shot.name} 일봉 6개월`} loading="lazy" onError={() => setBad(true)} />}
      {bad && <span className="pt-n">{shot.name} 차트를 못 받았습니다</span>}
    </button>
  );
}

/** 여러 장 나란히 — 누르면 크게 보고 좌우로 넘긴다 */
export function ShotRow({ shots, after }: { shots: ShotRef[]; after?: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  if (shots.length === 0) return null;
  return (
    <>
      <div className="jn-shots">
        {shots.map((s, i) => (
          <ShotImg key={s.code} shot={s} after={after} onOpen={() => setAt(i)} />
        ))}
      </div>
      {at !== null && <ShotViewer shots={shots} at={at} after={after} onAt={setAt} onClose={() => setAt(null)} />}
    </>
  );
}

/** 크게 보기. 조상의 container-type 에 갇히지 않게 body 로 뺀다 */
export function ShotViewer({
  shots,
  at,
  after: after0 = false,
  onAt,
  onClose,
}: {
  shots: ShotRef[];
  at: number;
  after?: boolean;
  onAt: (i: number) => void;
  onClose: () => void;
}) {
  const [after, setAfter] = useState(after0);
  const [err, setErr] = useState(false);
  const url = useShotUrl();
  const i = Math.min(at, shots.length - 1);
  const s = shots[i];
  const narrow = window.innerWidth < 600;
  const src = url(s, { after, narrow });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && i > 0) onAt(i - 1);
      else if (e.key === "ArrowRight" && i < shots.length - 1) onAt(i + 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [i, shots.length, onAt, onClose]);

  /** PNG 로 내려받기 — 블로그·업노트에 붙일 때 */
  async function png() {
    setErr(false);
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error();
      const blobUrl = URL.createObjectURL(new Blob([await res.text()], { type: "image/svg+xml" }));
      const img = new Image();
      img.src = blobUrl;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth * 2;
      c.height = img.naturalHeight * 2;
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(blobUrl);
      const a = document.createElement("a");
      a.href = c.toDataURL("image/png");
      a.download = `${s.date}_${s.name}${after ? "_그뒤" : ""}.png`;
      a.click();
    } catch {
      setErr(true);
    }
  }

  return createPortal(
    <div className="jn-view" role="dialog" aria-label={`${s.name} 차트`} onClick={onClose}>
      <div className="jn-view-in" onClick={(e) => e.stopPropagation()}>
        <div className="jn-view-h">
          <b>{s.name}</b>
          <span className="pt-n">
            {s.date} · {i + 1}/{shots.length}
          </span>
          <span className="jn-view-sp" />
          <button className={`filter-btn ${after ? "active" : ""}`} onClick={() => setAfter((v) => !v)}>
            그 뒤까지
          </button>
          <button className="filter-btn" onClick={() => void png()}>
            {err ? "저장 실패" : "PNG 저장"}
          </button>
          <button className="filter-btn" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        <img key={src} src={src} alt={`${s.name} 일봉`} />
        <div className="jn-view-f">
          <button className="filter-btn" disabled={i === 0} onClick={() => onAt(i - 1)}>
            ‹ 이전
          </button>
          <button className="filter-btn" disabled={i >= shots.length - 1} onClick={() => onAt(i + 1)}>
            다음 ›
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
