import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSheetBack } from "../useSheetBack";
import { api, type RoutineDay, type RoutineDaySummary, type RoutineItem, type RoutineSlot, type RoutineVerdict } from "../api";

/**
 * 하루 루틴 (2026-11-30 — 벤티지: "내가 매일 해야하는 일들을 예전엔 매일 했었는데
 * 지금은 안하고 있거든?").
 *
 * 화면 순서가 곧 설계다:
 *   ① 오늘의 명언 — 달력 **위**에. 열자마자 눈에 드는 것이 꾸짖음이 아니라 한마디여야 한다
 *   ② 달력 — 한 달이 한눈에. 빈칸이 보여야 다시 하게 된다
 *   ③ 그날의 목록 — 오전·오후·저녁
 *
 * 「빠뜨린 날」을 빨갛게 칠하지 않는다. 다 한 날만 **차오르게** 그린다 — 벌이 아니라
 * 쌓임으로 보여야 달력을 계속 열게 된다.
 */

const SLOTS: RoutineSlot[] = ["오전", "오후", "저녁"];
const SLOT_ICON: Record<RoutineSlot, string> = { 오전: "🌅", 오후: "☀️", 저녁: "🌙" };
const DOW = ["일", "월", "화", "수", "목", "금", "토"];

/** 아이콘 고르개 — 갈래로 묶어 두면 찾기 쉽다 */
const ICONS: { group: string; items: string[] }[] = [
  { group: "기본", items: ["✅", "⭐", "🔥", "💪", "🎯", "📌", "🏁", "🔔"] },
  { group: "읽기·공부", items: ["📰", "📑", "📖", "📚", "✍️", "🔍", "🧠", "📝"] },
  { group: "방송·소리", items: ["🎙️", "📺", "📻", "🎧", "📣", "💬"] },
  { group: "시장", items: ["📈", "📉", "💰", "💵", "🪙", "🏦", "🧾", "📊", "🚦", "🌊", "🤝", "👀"] },
  { group: "생활", items: ["☕", "🍚", "🏃", "🧘", "🚶", "😴", "🚿", "💊", "🧹", "🌿"] },
  { group: "시간", items: ["🌅", "☀️", "🌆", "🌙", "⏰", "📅"] },
  { group: "마음", items: ["😊", "🙏", "❤️", "🫡", "🧊", "🕯️"] },
];

/**
 * 건너뛸 수 있는 메뉴 — 체크 항목에서 **바로 그 화면으로** 간다.
 *
 * `App.tsx` 의 `MENU_ITEMS` 를 가져오지 않는 이유는 **순환 참조** 때문이다
 * (App 이 이 페이지를 import 한다). 자주 쓰는 것만 손으로 추렸고, 모자라면
 * 여기 한 줄 더하면 된다.
 */
const LINKS: { key: string; label: string }[] = [
  { key: "", label: "연결 안 함" },
  { key: "morning", label: "장전 브리핑룸" },
  { key: "report", label: "데일리 리포트" },
  { key: "briefing", label: "돈의 흐름" },
  { key: "overview", label: "시황 대시보드" },
  { key: "marketBoard", label: "전광판" },
  { key: "topic", label: "지금의 화제" },
  { key: "leaders", label: "주도주" },
  { key: "research", label: "리서치" },
  { key: "screener", label: "시세분석" },
  { key: "volume", label: "거래상위" },
  { key: "sameNet", label: "동일순매매순위" },
  { key: "continuous", label: "연속매매현황" },
  { key: "condSearch", label: "조건 검색" },
  { key: "scope", label: "매수직전" },
  { key: "discovery", label: "종목발굴" },
  { key: "watchAi", label: "관심종목 (VNTG)" },
  { key: "superSignal", label: "슈퍼신호등" },
  { key: "cis", label: "항해일지" },
  { key: "journal", label: "복기 노트" },
  { key: "memo", label: "메모장" },
  { key: "calendar", label: "캘린더" },
  { key: "paper", label: "모의투자" },
  { key: "account", label: "연동 계좌 (키움)" },
];

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

function parseKey(k: string): { y: number; m: number; d: number } {
  return { y: Number(k.slice(0, 4)), m: Number(k.slice(4, 6)), d: Number(k.slice(6, 8)) };
}

function keyOf(y: number, m: number, d: number): string {
  return `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`;
}

/** 빈 항목 하나 — 「추가」를 누르면 이 모양으로 시작한다 */
function blank(slot: RoutineSlot): Partial<RoutineItem> & { label: string } {
  return { slot, label: "", icon: "✅", at: null, memo: "", days: [1, 2, 3, 4, 5], link: null };
}

export function RoutinePage() {
  const [date, setDate] = useState(todayKey);
  const [day, setDay] = useState<RoutineDay | null>(null);
  const [month, setMonth] = useState<{ year: number; month: number; days: RoutineDaySummary[] } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  /** 편집 중인 항목. `"new:오전"` 이면 새로 만드는 중 */
  const [editing, setEditing] = useState<string | null>(null);
  useSheetBack(editing !== null, () => setEditing(null));
  const [draft, setDraft] = useState<Partial<RoutineItem> & { label: string }>(blank("오전"));
  /** 메모를 펼친 항목들 */
  const [openNote, setOpenNote] = useState<Set<string>>(new Set());

  const view = useMemo(() => parseKey(date), [date]);

  const load = useCallback(async (d: string) => {
    try {
      setErr("");
      const got = await api.routineDay(d);
      setDay(got);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "불러오지 못했습니다");
    }
  }, []);

  const loadMonth = useCallback(async (y: number, m: number) => {
    try {
      setMonth(await api.routineMonth(y, m));
    } catch {
      /* 달력은 곁가지다 — 못 받아도 목록은 돌아가야 한다 */
    }
  }, []);

  useEffect(() => {
    void load(date);
  }, [date, load]);

  useEffect(() => {
    void loadMonth(view.y, view.m);
  }, [view.y, view.m, loadMonth]);

  /* ---------------- 독한 한마디 (2026-12-23) ---------------- */

  const [verdict, setVerdict] = useState<RoutineVerdict | null>(null);
  /**
   * 체크·항목이 바뀐 **서버 답이 온 뒤에** 다시 묻는다(`day` 가 그때 바뀐다). 체크를 누르는 순간의
   * 낙관적 갱신에도 한 번 부르지만, 뒤따르는 답이 덮는다. 늦게 온 옛 답은 버린다.
   */
  useEffect(() => {
    let dead = false;
    const t = setTimeout(() => {
      api.routineVerdict(date).then(
        (v) => !dead && setVerdict(v),
        /* 곁가지다 — 못 받으면 안 보일 뿐 */
        () => !dead && setVerdict(null),
      );
    }, 250);
    return () => {
      dead = true;
      clearTimeout(t);
    };
  }, [date, day]);

  /* ---------------- 체크 ---------------- */

  async function toggle(item: RoutineItem) {
    if (busy) return;
    setBusy(true);
    const was = day?.checks[item.id]?.done ?? false;
    /* 눈이 먼저 움직여야 한다 — 서버를 기다리면 체크가 굼뜨게 느껴진다 */
    setDay((p) =>
      p ? { ...p, checks: { ...p.checks, [item.id]: { done: !was, at: new Date().toISOString(), note: p.checks[item.id]?.note ?? "" } } } : p,
    );
    try {
      const got = await api.routineCheck(date, item.id, { done: !was });
      setDay((p) => (p ? { ...p, checks: got.checks, streak: got.streak } : p));
      void loadMonth(view.y, view.m);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "저장하지 못했습니다");
      void load(date);
    } finally {
      setBusy(false);
    }
  }

  /** 그날의 한 줄 — 타자가 멈춘 뒤에 보낸다 */
  const noteTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  function note(item: RoutineItem, text: string) {
    setDay((p) =>
      p ? { ...p, checks: { ...p.checks, [item.id]: { done: p.checks[item.id]?.done ?? false, at: p.checks[item.id]?.at ?? "", note: text } } } : p,
    );
    clearTimeout(noteTimer.current[item.id]);
    noteTimer.current[item.id] = setTimeout(() => {
      void api.routineCheck(date, item.id, { note: text }).catch(() => undefined);
    }, 600);
  }

  /* ---------------- 항목 편집 ---------------- */

  function startEdit(item: RoutineItem) {
    setEditing(item.id);
    setDraft({ ...item });
  }

  function startNew(slot: RoutineSlot) {
    setEditing(`new:${slot}`);
    setDraft(blank(slot));
  }

  async function save() {
    if (!draft.label.trim()) {
      setErr("할 일 이름은 비울 수 없습니다.");
      return;
    }
    setBusy(true);
    try {
      setErr("");
      if (editing?.startsWith("new:")) await api.routineItemAdd(draft);
      else if (editing) await api.routineItemUpdate(editing, draft);
      setEditing(null);
      await load(date);
      void loadMonth(view.y, view.m);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "저장하지 못했습니다");
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: RoutineItem) {
    /*
     * 지우기는 **보관**이 기본이다 — 지난 달 기록에서 이 항목이 사라지면 그 달의
     * 성적이 거짓이 된다. 기록째로 지우는 건 한 번 더 묻는다.
     */
    if (!confirm(`「${item.label}」을(를) 목록에서 뺄까요?\n\n지난 기록은 그대로 남습니다.`)) return;
    setBusy(true);
    try {
      await api.routineItemRemove(item.id, false);
      setEditing(null);
      await load(date);
      void loadMonth(view.y, view.m);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "지우지 못했습니다");
    } finally {
      setBusy(false);
    }
  }

  async function move(item: RoutineItem, dir: -1 | 1) {
    const sib = (day?.items ?? []).filter((i) => i.slot === item.slot);
    const i = sib.findIndex((x) => x.id === item.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= sib.length) return;
    const ids = sib.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setBusy(true);
    try {
      const got = await api.routineReorder(item.slot, ids);
      setDay((p) => (p ? { ...p, items: got.items } : p));
    } catch {
      void load(date);
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- 달력 ---------------- */

  const cells = useMemo(() => {
    const first = new Date(view.y, view.m - 1, 1);
    const pad = first.getDay();
    const last = new Date(view.y, view.m, 0).getDate();
    const byDate = new Map((month?.days ?? []).map((d) => [d.date, d]));
    const out: ({ d: number; key: string; due: number; done: number } | null)[] = [];
    for (let i = 0; i < pad; i++) out.push(null);
    for (let d = 1; d <= last; d++) {
      const key = keyOf(view.y, view.m, d);
      const row = byDate.get(key);
      out.push({ d, key, due: row?.due ?? 0, done: row?.done ?? 0 });
    }
    return out;
  }, [view.y, view.m, month]);

  function shiftMonth(delta: number) {
    const d = new Date(view.y, view.m - 1 + delta, 1);
    /* 그 달의 1일로 옮긴다 — 31일에서 2월로 가면 날짜가 튄다 */
    setDate(keyOf(d.getFullYear(), d.getMonth() + 1, 1));
  }

  const isToday = date === todayKey();
  const dow = new Date(view.y, view.m - 1, view.d).getDay();
  /** 그날 해야 하는 것만 — 요일 한정을 따진다 */
  /**
   * **한 칸의 등급** — 지나간 날만 매긴다.
   *
   *     full    100%        꽉 찬 초록
   *     most    60~99%      옅은 초록
   *     half    1~59%       노랑
   *     none    0%          **빨강** — 벤티지가 고른 채찍
   *     (없음)  할 일 0 · 아직 안 온 날 → 색 없음. 잴 수 없는 날을 벌하면 거짓말이다
   */
  const gradeOf = (c: { key: string; due: number; done: number }): string => {
    if (c.due === 0 || c.key > todayKey()) return "";
    const r = c.done / c.due;
    if (r >= 1) return "g-full";
    if (r >= 0.6) return "g-most";
    if (r > 0) return "g-half";
    return "g-none";
  };

  const dueItems = (day?.items ?? []).filter((i) => i.days.length === 0 || i.days.includes(dow));
  const doneCount = dueItems.filter((i) => day?.checks[i.id]?.done).length;

  return (
    <div className="rt-page">
      {/* ① 오늘의 한마디 — 달력 위 */}
      {day?.quote && (
        <div className="rt-quote">
          <div className="rt-quote-text">{day.quote.t}</div>
          <div className="rt-quote-by">
            — {day.quote.a}
            <span className="rt-quote-tag">{day.quote.c}</span>
            <span className="rt-quote-n">{day.quoteTotal.toLocaleString("ko-KR")}개 중 오늘의 한 줄</span>
          </div>
        </div>
      )}

      {err && <div className="error-banner">{err}</div>}

      <div className="rt-grid">
        {/* ② 달력 */}
        <section className="card rt-cal">
          <div className="rt-cal-head">
            <button className="rt-btn-g" onClick={() => shiftMonth(-1)} aria-label="이전 달">‹</button>
            <strong>
              {view.y}년 {view.m}월
            </strong>
            <button className="rt-btn-g" onClick={() => shiftMonth(1)} aria-label="다음 달">›</button>
            <button className="rt-btn-g rt-today" onClick={() => setDate(todayKey())}>오늘</button>
          </div>
          <div className="rt-cal-dow">
            {DOW.map((d, i) => (
              <span key={d} className={i === 0 ? "sun" : i === 6 ? "sat" : ""}>{d}</span>
            ))}
          </div>
          <div className="rt-cal-body">
            {cells.map((c, i) =>
              c === null ? (
                <span key={`p${i}`} className="rt-cell empty" />
              ) : (
                <button
                  key={c.key}
                  className={`rt-cell ${gradeOf(c)}${c.key === date ? " on" : ""}${c.key === todayKey() ? " today" : ""}`}
                  onClick={() => setDate(c.key)}
                  title={
                    c.due === 0
                      ? "할 일 없는 날"
                      : c.key > todayKey()
                        ? "아직 안 온 날"
                        : `${c.due}개 중 ${c.done}개 (${Math.round((c.done / c.due) * 100)}%)`
                  }
                >
                  <span className="rt-cell-d">{c.d}</span>
                  {/*
                    **지나간 날은 한 칸이 곧 성적표다** (2026-12-02 — 벤티지: "하지 않은날은
                    빨간색으로 … 100프로 한날이랑 50프로 한날이랑은 다르게 … 내가 한달을
                    야무지게 보냈는지 어땟는지 알 수 있도록").

                    ⚠️ 11/30 에 내가 「달력은 벌하지 않는다」로 지어 놓고 작은 점만 찍었는데,
                    벤티지가 **채찍질하는 쪽**을 골랐다. 그건 그의 몫이라 바꾼다.

                    다만 **거짓으로 벌하지는 않는다**: 아직 안 온 날과 할 일이 없던 날은
                    빨갛게 칠하지 않는다. 안 한 게 아니라 **잴 수 없는 날**이다.
                  */}
                  {c.due > 0 && c.key <= todayKey() && (
                    <span className="rt-pct">{Math.round((c.done / c.due) * 100)}</span>
                  )}
                </button>
              ),
            )}
          </div>
          {day && (
            <div className="rt-streak">
              <span>
                이어서 <b>{day.streak.current}</b>일째
              </span>
              <span className="rt-muted">최고 {day.streak.best}일</span>
            </div>
          )}
        </section>

        {/* ③ 그날의 목록 */}
        <section className="card rt-list">
          <div className="rt-list-head">
            <strong>
              {view.m}월 {view.d}일 ({DOW[dow]}){isToday && <span className="rt-badge">오늘</span>}
            </strong>
            <span className="rt-progress">
              {doneCount} / {dueItems.length}
              {dueItems.length > 0 && doneCount >= dueItems.length && <b className="rt-clear"> 다 했다</b>}
            </span>
          </div>

          {SLOTS.map((slot) => {
            const rows = (day?.items ?? []).filter((i) => i.slot === slot);
            return (
              <div key={slot} className="rt-slot">
                <div className="rt-slot-head">
                  <span>{SLOT_ICON[slot]} {slot}</span>
                  <button className="rt-btn-g rt-add" onClick={() => startNew(slot)}>+ 추가</button>
                </div>

                {rows.length === 0 && <div className="rt-none">아직 없습니다. 「+ 추가」로 넣어 보세요.</div>}

                {rows.map((item, idx) => {
                  const check = day?.checks[item.id];
                  const due = item.days.length === 0 || item.days.includes(dow);
                  const noteOpen = openNote.has(item.id) || Boolean(check?.note);
                  return (
                    <div key={item.id} className={`rt-item${check?.done ? " done" : ""}${due ? "" : " off"}`}>
                      <label className="rt-check">
                        <input type="checkbox" checked={Boolean(check?.done)} onChange={() => toggle(item)} disabled={!due} />
                        <span className="rt-icon">{item.icon}</span>
                        <span className="rt-label">{item.label}</span>
                      </label>

                      <div className="rt-meta">
                        {item.at && <span className="rt-at">{item.at}</span>}
                        {!due && <span className="rt-off-tag">{item.days.map((d) => DOW[d]).join("")}만</span>}
                        {check?.done && check.at && (
                          <span className="rt-at-done">{new Date(check.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
                        )}
                        {item.link && (
                          <button
                            className="rt-go"
                            onClick={() => {
                              window.location.hash = `#/${item.link}`;
                            }}
                            title={`${LINKS.find((l) => l.key === item.link)?.label ?? item.link} 열기`}
                          >
                            바로가기 ↗
                          </button>
                        )}
                        <button
                          className="rt-tiny"
                          onClick={() =>
                            setOpenNote((p) => {
                              const n = new Set(p);
                              if (n.has(item.id)) n.delete(item.id);
                              else n.add(item.id);
                              return n;
                            })
                          }
                          title="그날의 한 줄"
                        >
                          ✎
                        </button>
                        <button className="rt-tiny" onClick={() => move(item, -1)} disabled={idx === 0} title="위로">↑</button>
                        <button className="rt-tiny" onClick={() => move(item, 1)} disabled={idx === rows.length - 1} title="아래로">↓</button>
                        <button className="rt-tiny" onClick={() => startEdit(item)} title="고치기">⚙</button>
                      </div>

                      {item.memo && <div className="rt-item-memo">{item.memo}</div>}

                      {noteOpen && (
                        <input
                          className="rt-note"
                          placeholder="오늘 이 일에 남길 한 줄 (비워도 됩니다)"
                          value={check?.note ?? ""}
                          onChange={(e) => note(item, e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </section>

        {/* ④ 독한 한마디 — PC 는 달력 밑(벤티지: "밑에 있으니깐 임팩트 떨어진다"), 폰은 명언보다 위 맨 꼭대기("폰에서도 맨위에"). 날짜를 바꿀 때 지웠다 그리면 폰 화면이 출렁여서 새 답이 올 때까지 흐리게 둔다 */}
        {verdict && (
          <section className={`card rt-verdict${verdict.date === date ? "" : " stale"}`}>
            <div className="rt-v-title">{verdict.title}</div>
            <p className="rt-v-body">{verdict.body}</p>
            {verdict.facts.map((f) => (
              <p key={f} className="rt-v-fact">{f}</p>
            ))}
            {verdict.scenarios.length > 0 && (
              <dl className="rt-v-sc">
                {verdict.scenarios.map((s) => (
                  <div key={s.name}>
                    <dt>{s.name}</dt>
                    <dd>{s.text}</dd>
                  </div>
                ))}
              </dl>
            )}
            {verdict.next && <div className="rt-v-next">{verdict.next}</div>}
          </section>
        )}
      </div>

      {/* 편집 시트 */}
      {editing && (
        <div className="rt-sheet-back" onClick={() => setEditing(null)}>
          <div className="rt-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="rt-sheet-head">
              <strong>{editing.startsWith("new:") ? "할 일 추가" : "할 일 고치기"}</strong>
              <button className="rt-btn-g" onClick={() => setEditing(null)}>✕</button>
            </div>

            <div className="rt-sheet-body">
              <label className="rt-f">
                <span>이름</span>
                <input
                  autoFocus
                  value={draft.label}
                  onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                  placeholder="예: 데일리 리포트 읽기"
                />
              </label>

              <label className="rt-f">
                <span>언제</span>
                <select value={draft.slot ?? "오전"} onChange={(e) => setDraft((d) => ({ ...d, slot: e.target.value as RoutineSlot }))}>
                  {SLOTS.map((s) => (
                    <option key={s} value={s}>{SLOT_ICON[s]} {s}</option>
                  ))}
                </select>
              </label>

              <label className="rt-f">
                <span>시각</span>
                <span className="rt-f-row">
                  <input
                    type="time"
                    value={draft.at ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, at: e.target.value || null }))}
                  />
                  {draft.at && (
                    <button className="rt-btn-g rt-tiny" onClick={() => setDraft((d) => ({ ...d, at: null }))}>지우기</button>
                  )}
                  <span className="rt-hint">알림이 아니라 눈으로 보는 기준입니다</span>
                </span>
              </label>

              <div className="rt-f">
                <span>아이콘</span>
                <div className="rt-icons">
                  {ICONS.map((g) => (
                    <div key={g.group} className="rt-icon-group">
                      <div className="rt-icon-g">{g.group}</div>
                      <div className="rt-icon-row">
                        {g.items.map((ic) => (
                          <button
                            key={ic}
                            className={`rt-icon-pick${draft.icon === ic ? " on" : ""}`}
                            onClick={() => setDraft((d) => ({ ...d, icon: ic }))}
                          >
                            {ic}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rt-f">
                <span>요일</span>
                <div className="rt-days">
                  {DOW.map((d, i) => {
                    const on = (draft.days ?? []).includes(i);
                    return (
                      <button
                        key={d}
                        className={`rt-day${on ? " on" : ""}${i === 0 ? " sun" : i === 6 ? " sat" : ""}`}
                        onClick={() =>
                          setDraft((p) => {
                            const cur = new Set(p.days ?? []);
                            if (cur.has(i)) cur.delete(i);
                            else cur.add(i);
                            return { ...p, days: [...cur].sort() };
                          })
                        }
                      >
                        {d}
                      </button>
                    );
                  })}
                  <button className="rt-btn-g rt-tiny" onClick={() => setDraft((d) => ({ ...d, days: [1, 2, 3, 4, 5] }))}>평일만</button>
                  <button className="rt-btn-g rt-tiny" onClick={() => setDraft((d) => ({ ...d, days: [] }))}>매일</button>
                </div>
                <div className="rt-hint">비우면 매일입니다. 장이 서는 날만 하는 일은 「평일만」으로.</div>
              </div>

              <label className="rt-f">
                <span>바로가기</span>
                <select value={draft.link ?? ""} onChange={(e) => setDraft((d) => ({ ...d, link: e.target.value || null }))}>
                  {LINKS.map((l) => (
                    <option key={l.key} value={l.key}>{l.label}</option>
                  ))}
                </select>
              </label>

              <label className="rt-f">
                <span>메모</span>
                <textarea
                  rows={2}
                  value={draft.memo ?? ""}
                  onChange={(e) => setDraft((d) => ({ ...d, memo: e.target.value }))}
                  placeholder="왜 하는지, 무엇을 볼지 한 줄 (비워도 됩니다)"
                />
              </label>
            </div>

            <div className="rt-sheet-foot">
              {!editing.startsWith("new:") && (
                <button
                  className="rt-btn-g rt-del"
                  onClick={() => {
                    const it = (day?.items ?? []).find((i) => i.id === editing);
                    if (it) void remove(it);
                  }}
                >
                  목록에서 빼기
                </button>
              )}
              <span className="rt-spacer" />
              <button className="rt-btn-g" onClick={() => setEditing(null)}>취소</button>
              <button className="rt-btn" onClick={() => void save()} disabled={busy || !draft.label.trim()}>저장</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
