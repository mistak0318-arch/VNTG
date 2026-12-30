import { useEffect, useState } from "react";
import { api, type RiverPlan, type RiverRow, type RiverState } from "../api";

/**
 * **리버 쓰기** (2026-12-30) — 갈래별 스위치(기본 꺼짐) · 고친 이력과 되돌리기 · 계획표.
 * 스위치는 여기서만 바뀐다. 계획표는 보기와 지우기뿐이고 **주문창으로 가는 단추를 두지 않는다.**
 */
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const won = (v: number) => v.toLocaleString("ko-KR");
function text(v: unknown): string {
  if (v === null || v === undefined || v === "") return "없음";
  if (typeof v === "boolean") return v ? "켬" : "끔";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "없음";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

function PlanRow({ p, onDelete }: { p: RiverPlan; onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <li className="river-row">
      <div className="river-row-h">
        <b>
          {p.name} <span className={p.side === "매수" ? "up" : "down"}>{p.side}</span> {won(p.qty)}주
        </b>
        <button onClick={() => (sure ? onDelete() : setSure(true))}>{sure ? "정말 지우기" : "지우기"}</button>
      </div>
      <div>
        {won(p.price)}원 · 손절 {won(p.stop)}원
      </div>
      <div className="river-why">{p.reason}</div>
      <small>
        {p.by} · {when(p.at)}
      </small>
    </li>
  );
}

function HistoryRow({ r, busy, ask, onUndo }: { r: RiverRow; busy: boolean; ask: string[] | null; onUndo: () => void }) {
  return (
    <li className={`river-row${r.undoneAt ? " off" : ""}`}>
      <div className="river-row-h">
        <b>{r.what}</b>
        {r.undoneAt ? <small>되돌림</small> : (
          <button disabled={busy} onClick={onUndo}>{ask ? "그래도 되돌리기" : "되돌리기"}</button>
        )}
      </div>
      <small>
        {r.by} · {when(r.at)} · {r.area}
      </small>
      {ask && <p className="river-ask">그 뒤에 값이 또 바뀌었습니다({ask.join(", ")}). 되돌리면 나중에 고친 것도 사라집니다.</p>}
      <details>
        <summary>전 / 후 보기</summary>
        {r.cells.map((c, i) => (
          <dl key={i}>
            <dt>{c.label}</dt>
            <dd><i>전</i> {text(c.before)}</dd>
            <dd><i>후</i> {text(c.after)}</dd>
          </dl>
        ))}
      </details>
    </li>
  );
}

export function RiverWritePanel() {
  const [st, setSt] = useState<RiverState | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<{ id: string; changed: string[] } | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    api.river().then(setSt).catch((e: Error) => setMsg(e.message));
  }, []);
  const run = async (fn: () => Promise<RiverState>, then?: (s: RiverState) => void) => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const s = await fn();
      setSt(s);
      then?.(s);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "하지 못했습니다");
    } finally {
      setBusy(false);
    }
  };
  if (!st) return <div className="empty">{msg ?? "불러오는 중…"}</div>;
  const rows = all ? st.rows : st.rows.slice(0, 10);

  return (
    <div className="river">
      <div className="river-switches">
        {st.areas.map((a) => (
          <label key={a.key} className={a.on ? "on" : ""}>
            <input type="checkbox" checked={a.on} disabled={busy} onChange={(e) => void run(() => api.riverSwitch(a.key, e.target.checked))} />
            <span>
              {a.label}
              {a.hint && <small className="river-hint">{a.hint}</small>}
            </span>
            <small>{a.on ? "허용" : "꺼짐"}</small>
          </label>
        ))}
      </div>
      <p className="river-note">주문·정정·취소, 자동매매, 계좌, 열쇠·비밀번호는 스위치와 상관없이 못 건드립니다.</p>
      {msg && <p className="river-ask">{msg}</p>}

      {st.plans.length > 0 && (
        <>
          <h4>매매 계획표</h4>
          <ul>{st.plans.map((p) => <PlanRow key={p.id} p={p} onDelete={() => void run(() => api.riverPlanDelete(p.id))} />)}</ul>
        </>
      )}

      <h4>리버가 고친 것</h4>
      {rows.length === 0 && <p className="river-note">아직 없습니다.</p>}
      <ul>
        {rows.map((r) => (
          <HistoryRow
            key={r.id}
            r={r}
            busy={busy}
            ask={ask?.id === r.id ? ask.changed : null}
            onUndo={() =>
              void run(
                () => api.riverUndo(r.id, ask?.id === r.id),
                (s) => setAsk(s.undo && !s.undo.ok ? { id: r.id, changed: s.undo.changed ?? [] } : null),
              )
            }
          />
        ))}
      </ul>
      {!all && st.rows.length > 10 && <button onClick={() => setAll(true)}>더 보기 ({st.rows.length - 10})</button>}
    </div>
  );
}

/** 매매일지 위 — 계획이 있을 때만 한 줄로 접혀 나온다 */
export function RiverPlans() {
  const [plans, setPlans] = useState<RiverPlan[]>([]);
  useEffect(() => {
    api.river().then((s) => setPlans(s.plans)).catch(() => undefined);
  }, []);
  if (plans.length === 0) return null;
  return (
    <details className="river river-plans">
      <summary>매매 계획표 {plans.length}건 — 적어 둔 것이고 주문은 아닙니다</summary>
      <ul>
        {plans.map((p) => (
          <PlanRow key={p.id} p={p} onDelete={() => void api.riverPlanDelete(p.id).then((s) => setPlans(s.plans)).catch(() => undefined)} />
        ))}
      </ul>
    </details>
  );
}
