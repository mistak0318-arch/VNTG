import { Freshness } from "./Freshness";

/**
 * 페이지 공통 새로고침 바.
 *
 * 브라우저 새로고침(F5)은 화면 전체를 다시 그리므로, 여기서는 데이터만 다시 불러온다.
 * 마지막 갱신 시각을 함께 보여줘서 지금 보고 있는 값이 언제 것인지 알 수 있게 한다.
 */
export function RefreshBar({
  onRefresh,
  loading,
  updatedAt,
  children,
  auto,
  everyMs,
  failedAt,
}: {
  onRefresh: () => void;
  loading?: boolean;
  /** 갱신 시각 (없으면 버튼만 표시) */
  updatedAt?: number | Date | null;
  /** 좌측에 추가로 넣을 요소 (필터 등) */
  children?: React.ReactNode;
  /**
   * **스스로 갱신하는 화면**이면 그 스위치를 여기 붙인다.
   *
   * 새로고침 버튼 옆이 맞는 자리다 — 「이 값이 언제 바뀌나」를 묻는 사람이 보는 곳이
   * 거기이기 때문이다. 자동이 도는 중이면 버튼을 굳이 누를 이유도 없어진다.
   */
  auto?: { on: boolean; toggle: () => void; marketOpen: boolean };
  /** 원래 몇 ms 마다 새로 오나 — 주면 늦을 때 노랑·빨강 (2026-12-03) */
  everyMs?: number;
  /** 마지막 갱신이 실패한 시각 */
  failedAt?: number | null;
}) {
  const at = updatedAt instanceof Date ? updatedAt.getTime() : updatedAt ?? null;

  return (
    <div className="refresh-bar">
      <div className="refresh-bar-left">{children}</div>
      {/* 「12:24:31 기준」만 적던 자리 — 「n초 전」과 늦음·실패를 같이 (2026-12-03) */}
      {(at || failedAt) && (
        <span className="refresh-at">
          <Freshness at={at} everyMs={auto?.on ? everyMs : undefined} failedAt={failedAt} loading={loading} />
        </span>
      )}
      {auto && (
        <button
          className={`refresh-auto${auto.on ? " on" : ""}`}
          onClick={auto.toggle}
          title={
            auto.on
              ? auto.marketOpen
                ? "장중에는 스스로 다시 받습니다 — 눌러서 끄기"
                : "켜져 있지만 장이 닫혀 쉬는 중입니다"
              : "스스로 다시 받게 하기"
          }
        >
          {auto.on ? (auto.marketOpen ? "⟳ 자동" : "⟳ 자동(대기)") : "⟳ 자동 꺼짐"}
        </button>
      )}
      <button className="refresh-btn" onClick={onRefresh} disabled={loading} title="데이터만 다시 불러옵니다">
        {loading ? "갱신 중…" : "↻ 새로고침"}
      </button>
    </div>
  );
}
