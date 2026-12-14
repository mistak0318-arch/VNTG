/**
 * **DART 부르기 — 연결 실패를 사람 말로** (2026-12-15 — 벤티지: "대한항공은 왜 재무랑 공시부분 못 받아올까?" → "알수있게 오류 좀").
 *
 * 그날 밤 OpenDART 가 접속을 끊고 있었다(우리 집·바깥망 둘 다 ECONNRESET — 금감원 쪽 장애/점검).
 * Node `fetch` 는 그때 「fetch failed」 한 마디만 던져서 화면엔 그 글자만 떴다 — 우리 버그인지 종목 탓인지 알 수 없었다.
 * DART 를 부르는 자리는 모두 여기를 지나 같은 문구를 쓴다. 응답이 온 뒤의 오류(키·한도)는 각 자리가 그대로 다룬다.
 */
export async function dartFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(60_000) });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } })?.cause?.code;
    const name = (e as Error)?.name;
    const why =
      name === "TimeoutError" || name === "AbortError"
        ? "60초 안에 답이 없음"
        : cause === "ECONNRESET"
          ? "서버가 접속을 끊음"
          : cause === "ENOTFOUND" || cause === "EAI_AGAIN"
            ? "주소를 못 찾음(인터넷·DNS)"
            : cause === "ECONNREFUSED"
              ? "서버가 접속을 거부함"
              : cause
                ? cause
                : "연결 실패";
    throw new Error(`DART(금감원 OpenDART) 서버 연결 안 됨 — ${why}. 금감원 쪽 장애·점검일 수 있어요. 잠시 뒤 다시 열어 보세요`);
  }
}
