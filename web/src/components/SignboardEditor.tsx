import { useState } from "react";
import { useDragOrder } from "../useDragOrder";
import { SB_COLORS, sbColor } from "../signboardColors";
import type { SignboardDto } from "../api";
import { StockSearchBox } from "./StockSearchBox";

type Page = SignboardDto["pages"][number];
const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * **전광판 편집** (2026-12-10 — 벤티지: "내가 추가로 레이블도 추가하고 레이블 밑에 종목까지 추가해가지고
 * … 수동으로도 추가하고 뺄 수 있는").
 *
 * 고치는 동안은 **초안**만 바꾼다. 「저장」을 눌러야 서버로 간다 — 레이블 하나 이름 바꾸다 말았는데
 * 그 반쪽짜리가 다른 기기에 퍼지면 안 된다. 같은 종목을 여러 레이블에 넣어도 된다(키움 판이 그렇다).
 */
export function SignboardEditor({
  board,
  pageIdx,
  nameOf,
  onSave,
  onClose,
}: {
  board: SignboardDto;
  pageIdx: number;
  nameOf: (code: string) => string;
  onSave: (b: SignboardDto, pageIdx: number) => Promise<void>;
  onClose: () => void;
}) {
  const [pages, setPages] = useState<Page[]>(() => JSON.parse(JSON.stringify(board.pages)) as Page[]);
  const [at, setAt] = useState(Math.min(pageIdx, Math.max(0, board.pages.length - 1)));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* 이번에 새로 넣은 종목의 이름 — 아직 조회 전이라 표에서 못 꺼낸다 */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const nm = (c: string) => picked[c] ?? nameOf(c);
  /** 색 고르개가 열린 레이블 */
  const [colorOpen, setColorOpen] = useState<string | null>(null);
  /* 레이블을 다른 쪽 맨 끝으로 (2026-12-14 — 벤티지: "레이블 쪽 이동도 가능하게") */
  const moveToPage = (si: number, to: number) =>
    setPages((ps) => {
      const sec = ps[at]?.sections[si];
      if (!sec || to === at || !ps[to]) return ps;
      return ps.map((p, i) =>
        i === at ? { ...p, sections: p.sections.filter((_, k) => k !== si) } : i === to ? { ...p, sections: [...p.sections, sec] } : p,
      );
    });
  const page = pages[at];

  const setPage = (fn: (p: Page) => Page) => setPages((ps) => ps.map((p, i) => (i === at ? fn(p) : p)));
  const setSec = (si: number, fn: (s: Page["sections"][number]) => Page["sections"][number]) =>
    setPage((p) => ({ ...p, sections: p.sections.map((s, i) => (i === si ? fn(s) : s)) }));
  const moveSec = (si: number, d: number) =>
    setPage((p) => {
      const to = si + d;
      if (to < 0 || to >= p.sections.length) return p;
      const s = [...p.sections];
      [s[si], s[to]] = [s[to], s[si]];
      return { ...p, sections: s };
    });
  const moveCode = (si: number, ci: number, d: number) =>
    setSec(si, (s) => {
      const to = ci + d;
      if (to < 0 || to >= s.codes.length) return s;
      const c = [...s.codes];
      [c[ci], c[to]] = [c[to], c[ci]];
      return { ...s, codes: c };
    });
  /* 레이블 끌어 옮기기 (2026-12-14 — 벤티지: "각 레이블 별로 드래그 해서 이동할 수 있게"). 손잡이 ⠿ 로만 — 이름칸에서 끌면 글자 고르기와 싸운다 */
  const secDrag = useDragOrder(
    page ? page.sections.map((x) => x.id) : [],
    (next) => setPage((p) => ({ ...p, sections: next.map((id) => p.sections.find((x) => x.id === id)!).filter(Boolean) })),
  );
  const total = page ? new Set(page.sections.flatMap((s) => s.codes)).size : 0;

  return (
    <div className="sb-edit">
      <div className="filter-row sb-edit-pages">
        {pages.map((p, i) => (
          <button key={p.id} className={`filter-btn${i === at ? " active" : ""}`} onClick={() => setAt(i)}>
            {p.name}
          </button>
        ))}
        <button
          className="filter-btn"
          onClick={() => {
            setPages((ps) => [...ps, { id: newId(), name: `새 쪽 ${ps.length + 1}`, sections: [] }]);
            setAt(pages.length);
          }}
        >
          + 쪽
        </button>
      </div>
      {page && (
        <>
          <div className="filter-row sb-edit-row">
            <span className="pt-n">쪽 이름</span>
            <input className="sb-edit-in" value={page.name} onChange={(e) => setPage((p) => ({ ...p, name: e.target.value }))} />
            <button className="filter-btn" disabled={at === 0} onClick={() => { setPages((ps) => { const n = [...ps]; [n[at - 1], n[at]] = [n[at], n[at - 1]]; return n; }); setAt(at - 1); }}>◀</button>
            <button className="filter-btn" disabled={at === pages.length - 1} onClick={() => { setPages((ps) => { const n = [...ps]; [n[at + 1], n[at]] = [n[at], n[at + 1]]; return n; }); setAt(at + 1); }}>▶</button>
            <button
              className="filter-btn sb-del"
              onClick={() => {
                if (!window.confirm(`「${page.name}」 쪽을 통째로 지울까? (레이블 ${page.sections.length}개)`)) return;
                setPages((ps) => ps.filter((_, i) => i !== at));
                setAt(Math.max(0, at - 1));
              }}
            >
              쪽 삭제
            </button>
            <span className="pt-n">
              종목 {total}/100개{total > 100 ? " — 한 쪽은 100개까지로 정했어요. 레이블을 다른 쪽으로 옮기거나 새 쪽을 만드세요" : ""}
            </span>
          </div>
          {page.sections.map((s, si) => (
            <div key={s.id} className={`sb-edit-sec${secDrag.cls(s.id)}`} data-drag-key={s.id}>
              <div className="sb-edit-head">
                <span className="sb-edit-grip" {...secDrag.props(s.id)} title="끌어서 레이블 순서 바꾸기 (폰은 길게 누른 뒤)">
                  ⠿
                </span>
                <input
                  className="sb-edit-in sb-edit-label"
                  style={{ background: sbColor(s.color).bg }}
                  value={s.label}
                  onChange={(e) => setSec(si, (x) => ({ ...x, label: e.target.value }))}
                />
                <button
                  className={`filter-btn sb-color-btn${colorOpen === s.id ? " active" : ""}`}
                  onClick={() => setColorOpen(colorOpen === s.id ? null : s.id)}
                  title="띠 색 바꾸기"
                >
                  <i style={{ background: sbColor(s.color).edge }} /> 색
                </button>
                {pages.length > 1 && (
                  <select
                    className="group-select sb-move-page"
                    value=""
                    onChange={(e) => {
                      const to = Number(e.target.value);
                      if (Number.isFinite(to)) moveToPage(si, to);
                    }}
                    title="이 레이블을 다른 쪽 맨 끝으로 옮깁니다"
                  >
                    <option value="">쪽 이동…</option>
                    {pages.map((p, pi) =>
                      pi === at ? null : (
                        <option key={p.id} value={pi}>
                          → {p.name}
                        </option>
                      ),
                    )}
                  </select>
                )}
                <button className="filter-btn" disabled={si === 0} onClick={() => moveSec(si, -1)} title="위로">▲</button>
                <button className="filter-btn" disabled={si === page.sections.length - 1} onClick={() => moveSec(si, 1)} title="아래로">▼</button>
                <button
                  className="filter-btn sb-del"
                  onClick={() => {
                    if (s.codes.length > 0 && !window.confirm(`「${s.label}」 레이블과 종목 ${s.codes.length}개를 뺄까?`)) return;
                    setPage((p) => ({ ...p, sections: p.sections.filter((_, i) => i !== si) }));
                  }}
                >
                  레이블 삭제
                </button>
              </div>
              {colorOpen === s.id && (
                <div className="sb-color-row">
                  {SB_COLORS.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      className={`sb-swatch${(s.color ?? "yellow") === c.key ? " on" : ""}`}
                      style={{ background: c.bg }}
                      onClick={() => {
                        setSec(si, (x) => ({ ...x, color: c.key === "yellow" ? undefined : c.key }));
                        setColorOpen(null);
                      }}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
              )}
              <div className="sb-edit-chips">
                {s.codes.map((c, ci) => (
                  <span key={c} className="sb-chip">
                    <button className="sb-chip-mv" disabled={ci === 0} onClick={() => moveCode(si, ci, -1)} title="앞으로">‹</button>
                    {nm(c)}
                    <button className="sb-chip-mv" disabled={ci === s.codes.length - 1} onClick={() => moveCode(si, ci, 1)} title="뒤로">›</button>
                    <button className="sb-chip-x" onClick={() => setSec(si, (x) => ({ ...x, codes: x.codes.filter((y) => y !== c) }))} title="빼기">
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="sb-edit-add">
                <StockSearchBox
                  placeholder="종목 추가 — 이름 또는 코드"
                  note={(code) => (s.codes.includes(code) ? "이미 있음" : null)}
                  onPick={(code, name) => {
                    setPicked((p) => ({ ...p, [code]: name }));
                    setSec(si, (x) => (x.codes.includes(code) ? x : { ...x, codes: [...x.codes, code] }));
                  }}
                />
              </div>
            </div>
          ))}
          <div className="filter-row">
            <button
              className="filter-btn"
              onClick={() => setPage((p) => ({ ...p, sections: [...p.sections, { id: newId(), label: "새 레이블", codes: [] }] }))}
            >
              + 레이블
            </button>
          </div>
        </>
      )}
      <div className="filter-row sb-edit-foot">
        <button
          className="filter-btn active"
          disabled={saving}
          onClick={() => {
            setSaving(true);
            setErr(null);
            onSave({ ...board, pages }, at)
              .then(onClose)
              .catch((e: Error) => setErr(e.message))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "저장 중…" : "저장"}
        </button>
        <button className="filter-btn" onClick={onClose}>
          취소
        </button>
        {err && <span className="pt-n">저장 못 함 — {err}</span>}
      </div>
    </div>
  );
}
