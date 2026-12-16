import { useEffect, useRef, useState } from "react";
import type { PointerEvent as RPointerEvent } from "react";
import { api } from "../api";
import type { JournalBoardNote } from "../api";

/**
 * **시황보드** (2026-12-17 — 벤티지: "매매일지에 시황보드 하나넣자").
 *
 * 그날 시장을 움직인 것을 **긍정(위) / 부정(아래)** 두 판에 포스트잇으로 붙인다.
 * 입력창이 아니라 **메모판**이다 — 붙이고, 색을 바꾸고, 끌어서 옮기고(판 사이로도), 눌러서 고친다.
 * 맨 아래 한 줄이 그날 시황의 요약이다.
 *
 * 날짜는 매매일지 위의 달력이 고른 날을 그대로 쓴다. 고치면 0.7초 뒤 서버에 그날 판을 통째로 저장한다.
 *
 * 끌기는 **핀(맨 위 손잡이)** 으로만 한다 — 폰에서 메모 아무 데나 잡으면 화면 스크롤과 싸운다.
 */

type Side = "pos" | "neg";
const COLORS: { key: string; label: string }[] = [
  { key: "yellow", label: "노랑" },
  { key: "green", label: "초록" },
  { key: "blue", label: "파랑" },
  { key: "pink", label: "분홍" },
  { key: "purple", label: "보라" },
  { key: "orange", label: "주황" },
];
const CATS = ["시장지표", "경제이슈", "섹터/테마", "기타"] as const;
const CAT_ICON: Record<string, string> = { 시장지표: "📊", 경제이슈: "🌐", "섹터/테마": "🧩", 기타: "📌" };

/** 메모마다 살짝 다른 기울기 — id 로 정해 두어 다시 그려도 안 흔들린다 */
function tilt(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((Math.abs(h) % 5) - 2) * 0.8;
}

function newId(): string {
  return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

type SaveState = "idle" | "saving" | "saved" | "error";

export function JournalMarketBoard({ date }: { date: string }) {
  const [notes, setNotes] = useState<JournalBoardNote[]>([]);
  const [summary, setSummary] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [cat, setCat] = useState<string>("전체");
  const [editId, setEditId] = useState<string | null>(null);
  const [sumEdit, setSumEdit] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>("idle");
  /* AI 초안 (2026-12-17) — 석간 리포트가 나오면 서버가 한 번 붙인다. 버튼으로 다시 붙일 수도 */
  const [summaryAi, setSummaryAi] = useState(false);
  const [aiAt, setAiAt] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState<string | null>(null);

  /* ── 불러오기 — 날짜를 빨리 넘길 때 늦게 온 옛 응답이 새 판을 덮지 않게 번호를 단다 ── */
  const seq = useRef(0);
  /* 저장 대기: 날짜를 넘기기 전에 옛 날짜 것을 먼저 보낸다 */
  const pending = useRef<{ date: string; notes: JournalBoardNote[]; summary: string; summaryAi: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = (): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    if (!p) return Promise.resolve();
    pending.current = null;
    setSave("saving");
    return api
      .journalBoardSave(p.date, { notes: p.notes, summary: p.summary, summaryAi: p.summaryAi })
      .then(() => setSave(pending.current ? "saving" : "saved"))
      .catch(() => setSave("error"));
  };

  useEffect(() => {
    const my = ++seq.current;
    setLoaded(false);
    setLoadErr(null);
    setEditId(null);
    setSumEdit(null);
    setAiErr(null);
    api
      .journalBoard(date)
      .then((b) => {
        if (my !== seq.current) return;
        setNotes(b.notes);
        setSummary(b.summary);
        setSummaryAi(Boolean(b.summaryAi));
        setAiAt(b.aiAt ?? null);
        setLoaded(true);
        setSave("idle");
      })
      .catch((e: unknown) => {
        if (my !== seq.current) return;
        setLoadErr(e instanceof Error ? e.message : "불러오지 못했습니다");
        setLoaded(true);
      });
    return () => void flush(); // 날짜가 바뀌거나 화면을 떠나면 밀린 저장을 바로 보낸다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  /** 사람이 바꾼 것만 저장한다 — 불러온 값을 다시 써 넣지 않게 */
  const commit = (nextNotes: JournalBoardNote[], nextSummary: string, nextSummaryAi = summaryAi) => {
    setNotes(nextNotes);
    setSummary(nextSummary);
    setSummaryAi(nextSummaryAi);
    if (loadErr) return; // 못 읽은 판에 쓰면 서버의 원래 기록을 지운다
    pending.current = { date, notes: nextNotes, summary: nextSummary, summaryAi: nextSummaryAi };
    setSave("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
  };

  const patch = (id: string, p: Partial<JournalBoardNote>) =>
    commit(
      notes.map((n) => (n.id === id ? { ...n, ...p } : n)),
      summary,
    );

  const add = (side: Side) => {
    const n: JournalBoardNote = {
      id: newId(),
      side,
      text: "",
      color: side === "pos" ? "green" : "pink",
      category: cat === "전체" ? "기타" : cat,
    };
    commit([...notes, n], summary);
    setEditId(n.id);
  };

  const remove = (id: string) => {
    commit(
      notes.filter((n) => n.id !== id),
      summary,
    );
    if (editId === id) setEditId(null);
  };

  /* 빈 메모로 편집을 끝내면 지운다 — 「추가하기」만 누르고 나간 빈 종이가 쌓이지 않게 */
  const finishEdit = (id: string) => {
    const n = notes.find((x) => x.id === id);
    setEditId(null);
    if (n && n.text.trim() === "") remove(id);
  };

  /* ── 끌어서 옮기기 (핀을 잡고) ── */
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [dropAt, setDropAt] = useState<{ side: Side; before: string | null } | null>(null);

  const targetAt = (x: number, y: number): { side: Side; before: string | null } | null => {
    /* 끌고 있는 메모 자신은 건너뛴다(손가락 바로 밑에 있으니까) */
    const el = (document.elementsFromPoint(x, y) as HTMLElement[]).find(
      (e) => !e.closest(`[data-nid="${drag?.id ?? ""}"]`),
    );
    if (!el) return null;
    const noteEl = el.closest<HTMLElement>("[data-nid]");
    const zoneEl = el.closest<HTMLElement>("[data-zone]");
    if (!zoneEl) return null;
    const side = zoneEl.dataset.zone as Side;
    if (noteEl && noteEl.dataset.nid && noteEl.dataset.nid !== drag?.id) {
      const r = noteEl.getBoundingClientRect();
      const after = x > r.left + r.width / 2;
      if (!after) return { side, before: noteEl.dataset.nid };
      /* 오른쪽 절반이면 그 다음 메모 앞 */
      const list = notes.filter((n) => n.side === side && n.id !== drag?.id);
      const i = list.findIndex((n) => n.id === noteEl.dataset.nid);
      return { side, before: list[i + 1]?.id ?? null };
    }
    return { side, before: null };
  };

  const onGrabDown = (id: string) => (e: RPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStart.current = { x: e.clientX, y: e.clientY };
    setDrag({ id, dx: 0, dy: 0 });
    setEditId(null);
  };
  const onGrabMove = (e: RPointerEvent<HTMLElement>) => {
    if (!drag || !dragStart.current) return;
    setDrag({ ...drag, dx: e.clientX - dragStart.current.x, dy: e.clientY - dragStart.current.y });
    setDropAt(targetAt(e.clientX, e.clientY));
  };
  const onGrabUp = (e: RPointerEvent<HTMLElement>) => {
    if (!drag) return;
    const t = targetAt(e.clientX, e.clientY);
    const moved = Math.abs(drag.dx) + Math.abs(drag.dy) > 6;
    const id = drag.id;
    setDrag(null);
    setDropAt(null);
    dragStart.current = null;
    if (!t || !moved) return;
    const me = notes.find((n) => n.id === id);
    if (!me) return;
    const rest = notes.filter((n) => n.id !== id);
    const moving = { ...me, side: t.side };
    let at = t.before ? rest.findIndex((n) => n.id === t.before) : -1;
    if (at < 0) {
      /* 그 판의 맨 끝 — 판의 마지막 메모 바로 뒤 */
      let last = -1;
      rest.forEach((n, i) => {
        if (n.side === t.side) last = i;
      });
      at = last + 1;
    }
    rest.splice(at, 0, moving);
    commit(rest, summary);
  };

  const runAi = async () => {
    setAiBusy(true);
    setAiErr(null);
    setEditId(null);
    const my = seq.current;
    try {
      /* 밀린 내 수정부터 저장을 **끝낸다** — 서버는 저장된 판을 보고 내 메모를 지킨다 */
      await flush();
      const b = await api.journalBoardAi(date);
      if (my !== seq.current) return;
      setNotes(b.notes);
      setSummary(b.summary);
      setSummaryAi(Boolean(b.summaryAi));
      setAiAt(b.aiAt ?? null);
      setSave("saved");
    } catch (e) {
      if (my === seq.current) setAiErr(e instanceof Error ? e.message : "AI 초안 실패");
    } finally {
      setAiBusy(false);
    }
  };

  const shown = (side: Side) => notes.filter((n) => n.side === side && (cat === "전체" || n.category === cat));
  const countOf = (c: string) => (c === "전체" ? notes.length : notes.filter((n) => n.category === c).length);

  const noteEl = (n: JournalBoardNote) => {
    const editing = editId === n.id;
    const dragging = drag?.id === n.id;
    const dropHere = dropAt && dropAt.before === n.id && drag && drag.id !== n.id;
    return (
      <div
        key={n.id}
        data-nid={n.id}
        className={`jmb-note c-${n.color}${editing ? " editing" : ""}${dragging ? " dragging" : ""}${dropHere ? " drop-before" : ""}`}
        style={{
          transform: dragging
            ? `translate(${drag.dx}px, ${drag.dy}px) rotate(${tilt(n.id) * 2}deg) scale(1.04)`
            : editing
              ? undefined
              : `rotate(${tilt(n.id)}deg)`,
        }}
      >
        <span
          className="jmb-pin"
          title="잡고 끌어서 옮기기 (긍정·부정 판 사이로도)"
          onPointerDown={onGrabDown(n.id)}
          onPointerMove={onGrabMove}
          onPointerUp={onGrabUp}
          onPointerCancel={() => {
            setDrag(null);
            setDropAt(null);
          }}
        />
        <span className="jmb-cat">
          {CAT_ICON[n.category] ?? "📌"} {n.category}
          {n.ai && (
            <span className="jmb-ai" title="AI 가 그날 데일리 리포트에서 뽑아 붙인 메모 — 고치면 내 메모가 됩니다">
              AI
            </span>
          )}
        </span>
        {editing ? (
          <>
            <textarea
              className="jmb-text-in"
              autoFocus
              value={n.text}
              placeholder="무슨 일이 있었나 — 예) 미국 증시 강세 마감 (S&P +1.2%)"
              maxLength={500}
              onChange={(e) => patch(n.id, { text: e.target.value, ai: false })}
              onKeyDown={(e) => {
                if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) finishEdit(n.id);
              }}
            />
            <div className="jmb-tools">
              <span className="jmb-colors">
                {COLORS.map((c) => (
                  <button
                    key={c.key}
                    className={`jmb-dot c-${c.key}${n.color === c.key ? " on" : ""}`}
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => patch(n.id, { color: c.key })}
                  />
                ))}
              </span>
              <select
                className="jmb-cat-in"
                value={n.category}
                onChange={(e) => patch(n.id, { category: e.target.value })}
                aria-label="분류"
              >
                {CATS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <span className="jmb-tool-gap" />
              <button className="jmb-del" title="이 메모 떼기" onClick={() => remove(n.id)}>
                떼기
              </button>
              <button className="jmb-done" onClick={() => finishEdit(n.id)}>
                완료
              </button>
            </div>
          </>
        ) : (
          <div className="jmb-text" onClick={() => setEditId(n.id)} title="눌러서 고치기">
            {n.text || <span className="jmb-empty">(빈 메모 — 눌러서 적기)</span>}
          </div>
        )}
      </div>
    );
  };

  const zone = (side: Side) => {
    const list = shown(side);
    const pos = side === "pos";
    const dropEnd = dropAt && dropAt.side === side && dropAt.before === null && drag;
    return (
      <div className={`jmb-zone ${side}${dropAt?.side === side && drag ? " over" : ""}`} data-zone={side}>
        <div className="jmb-zone-h">
          <span className="jmb-zone-ic">{pos ? "📈" : "📉"}</span>
          <b>{pos ? "긍정적 요소" : "부정적 요소"}</b>
          <span className="jmb-count">{list.length}개</span>
          <span className="jmb-gap" />
          <button className="jmb-add" onClick={() => add(side)} disabled={!loaded || Boolean(loadErr)}>
            ＋ 추가하기
          </button>
        </div>
        <div className="jmb-notes">
          {list.map(noteEl)}
          {list.length === 0 && (
            <div className="jmb-hint">
              {pos ? "시장을 받쳐 준 것 — 지수 강세, 수급 유입, 호재…" : "시장을 누른 것 — 악재, 매물, 불안 요인…"}
              <br />
              <b>＋ 추가하기</b>로 붙이세요.
            </div>
          )}
          {dropEnd && <div className="jmb-drop-end" />}
        </div>
      </div>
    );
  };

  const saveTxt =
    save === "saving" ? "저장 중…" : save === "saved" ? "저장됨" : save === "error" ? "⚠ 저장 실패 — 다시 고치면 다시 보냅니다" : "";

  return (
    <section className="jmb">
      <div className="jmb-head">
        <h3 className="jmb-title">🗒 시황보드</h3>
        <span className="jmb-date">{date}</span>
        <span className="jmb-gap" />
        <button
          className="jmb-aibtn"
          disabled={!loaded || Boolean(loadErr) || aiBusy}
          onClick={() => void runAi()}
          title={
            aiAt
              ? `다시 붙이기 — 안 고친 AI 메모만 새로 갈아 끼웁니다(고친 메모·내 메모는 그대로). 마지막: ${new Date(aiAt).toLocaleString("ko-KR", { hour12: false })}`
              : "그날 데일리 리포트(석간)를 나눠 긍정·부정 메모로 붙입니다. 평일 석간 발행 때 저절로도 한 번 붙어요"
          }
        >
          {aiBusy ? "🤖 붙이는 중…" : aiAt ? "🤖 AI 다시" : "🤖 AI 초안"}
        </button>
        <span className={`jmb-save${save === "error" ? " err" : ""}`}>{saveTxt}</span>
      </div>
      <div className="jmb-tabs" role="tablist" aria-label="분류">
        {["전체", ...CATS].map((c) => (
          <button key={c} role="tab" aria-selected={cat === c} className={`jmb-tab${cat === c ? " on" : ""}`} onClick={() => setCat(c)}>
            {c}
            {countOf(c) > 0 && <span className="jmb-tab-n">{countOf(c)}</span>}
          </button>
        ))}
      </div>
      {aiErr && <div className="error-banner">{aiErr}</div>}
      {loadErr && <div className="error-banner">시황보드를 못 읽었습니다 — {loadErr}. 지금은 고칠 수 없게 막아 둡니다(기록이 지워지지 않게).</div>}
      {!loaded ? (
        <div className="page-note">불러오는 중…</div>
      ) : (
        <>
          {zone("pos")}
          {zone("neg")}
          <div className="jmb-sum">
            <span className="jmb-sum-ic">💡</span>
            <div className="jmb-sum-body">
              <div className="jmb-sum-h">
                시황 한 줄 요약
                {summaryAi && sumEdit === null && <span className="jmb-ai">AI</span>}
              </div>
              {sumEdit !== null ? (
                <input
                  className="jmb-sum-in"
                  autoFocus
                  value={sumEdit}
                  maxLength={300}
                  placeholder="예) AI·반도체 강세 속, 무역갈등과 인플레이션 우려로 변동성 확대"
                  onChange={(e) => setSumEdit(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      commit(notes, sumEdit.trim(), sumEdit.trim() === summary ? summaryAi : false);
                      setSumEdit(null);
                    }
                    if (e.key === "Escape") setSumEdit(null);
                  }}
                  onBlur={() => {
                    commit(notes, sumEdit.trim(), sumEdit.trim() === summary ? summaryAi : false);
                    setSumEdit(null);
                  }}
                />
              ) : (
                <div className={`jmb-sum-t${summary ? "" : " empty"}`} onClick={() => !loadErr && setSumEdit(summary)}>
                  {summary || "오늘 시장을 한 줄로 — 눌러서 적기"}
                </div>
              )}
            </div>
            {sumEdit === null && (
              <button className="jmb-sum-btn" onClick={() => setSumEdit(summary)} disabled={Boolean(loadErr)}>
                ✏ 수정하기
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
