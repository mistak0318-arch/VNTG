import { useEffect, useState } from "react";
import { api, type McpKeyState } from "../api";

/**
 * **클로드 연결** (2026-12-28 — 벤티지: "우리 vntg 를 mcp 로 만들어서 클로드 듀엣에 연결해서 쓸수도 있으려나?").
 *
 * 열쇠는 여기서만 만들고 **한 번만** 보인다(서버엔 해시만 남는다). 열쇠가 없으면 `/mcp` 는 닫혀 있다.
 */
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "아직 없음");

export function McpConnectPanel() {
  const [st, setSt] = useState<McpKeyState | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 되돌릴 수 없는 것은 두 번 눌러야 한다 — 옛 열쇠가 그 자리에서 죽는다 */
  const [sure, setSure] = useState<"make" | "del" | null>(null);

  const load = () => {
    api.mcpKey().then(setSt).catch((e: Error) => setMsg(e.message));
  };
  useEffect(load, []);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "실패했습니다");
    } finally {
      setBusy(false);
      setSure(null);
    }
  };
  const make = () => {
    if (st?.exists && sure !== "make") return setSure("make");
    void run(async () => setKey((await api.mcpKeyCreate()).key));
  };
  const del = () => {
    if (sure !== "del") return setSure("del");
    void run(async () => {
      await api.mcpKeyDelete();
      setKey(null);
    });
  };
  const copy = async (t: string) => {
    try {
      await navigator.clipboard.writeText(t);
      setMsg("복사했습니다");
    } catch {
      setMsg("복사가 막혀 있습니다 — 길게 눌러 직접 복사하세요");
    }
  };

  if (!st) return <div className="empty">{msg ?? "불러오는 중…"}</div>;
  const url = `https://${/^(localhost|[\d.]+)$/.test(location.hostname) ? "vntgts.com" : location.hostname}/mcp`;

  return (
    <div className="login-set">
      <div className="login-set-row">
        <div>
          <b>{st.exists ? "열려 있음" : "닫혀 있음"}</b>
          <span className="login-set-hint">
            클로드가 이 앱을 읽습니다. 고치는 것은 아래 <b>「리버 쓰기 허용」</b>에서 켠 갈래만 됩니다. 보유종목은 이름·수익률·비중까지만 보고, 금액·수량·주문은 못 봅니다.
            {st.exists && ` 만든 때 ${when(st.createdAt)} · 마지막 사용 ${when(st.lastUsedAt)}`}
          </span>
        </div>
        <button className="login-set-go" disabled={busy} onClick={make}>
          {st.exists ? (sure === "make" ? "정말요? 옛 열쇠는 끊깁니다" : "열쇠 새로 만들기") : "열쇠 만들기"}
        </button>
        {st.exists && (
          <button disabled={busy} onClick={del}>
            {sure === "del" ? "정말 끊기" : "연결 끊기"}
          </button>
        )}
      </div>

      {key && (
        <div className="login-set-warn">
          <b>지금만 보입니다.</b> 클로드에 붙여 넣고, 다른 데 적어 두거나 보내지 마세요.
          <code className="mcp-key">{key}</code>
          <button onClick={() => void copy(key)}>열쇠 복사</button> <button onClick={() => setKey(null)}>가리기</button>
        </div>
      )}
      {msg && <p className="login-set-note">{msg}</p>}

      <h4 className="login-set-h">붙이는 법</h4>
      <p className="login-set-note">
        <b>① Cloudflare</b> — Zero Trust → Access → Applications 에서 이 주소의 <code>/mcp</code> 경로만 따로 앱을 만들고, 정책은{" "}
        <b>Bypass</b>, 대상은 <b>IP ranges</b> <code>160.79.104.0/21</code> 와 <code>153.61.208.0/20</code>(앤트로픽 주소)만 넣습니다.
        「Everyone」은 넣지 마세요.
      </p>
      <p className="login-set-note">
        <b>② 클로드</b> — 설정의 커넥터 → 커스텀 커넥터 추가. 주소 <code>{url}</code>{" "}
        <button onClick={() => void copy(url)}>주소 복사</button> · 인증은 <b>API key</b>, 보내는 방식은 <b>Authorization: Bearer</b>, 값은 위에서 만든 열쇠.
      </p>
      <p className="login-set-note">읽을 수 있는 것: {st.tools.join(" · ")}</p>
      {st.writeTools && <p className="login-set-note">켜면 고칠 수 있는 것: {st.writeTools.join(" · ")}</p>}
    </div>
  );
}
