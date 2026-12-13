/**
 * 전광판 레이블 띠 색 (2026-12-14 — 벤티지: "레이블 색깔도 좀 바꿀 수 있게 해줘라").
 *
 * 키만 서버(`server/src/signboard.ts` LABEL_COLORS)에 남는다 — 키를 늘리면 거기도 같이.
 * 띠 글자는 늘 검정이라 바탕은 밝은 쪽으로만 고른다. 노랑은 예전 띠 색 그대로(기본).
 */
export const SB_COLORS: { key: string; name: string; bg: string; edge: string }[] = [
  { key: "yellow", name: "노랑", bg: "color-mix(in srgb, #d6c94a 88%, transparent)", edge: "#d6c94a" },
  { key: "orange", name: "주황", bg: "#f0b067", edge: "#e8892b" },
  { key: "red", name: "빨강", bg: "#f2948f", edge: "#e0524b" },
  { key: "pink", name: "분홍", bg: "#f3a6c8", edge: "#e06aa0" },
  { key: "purple", name: "보라", bg: "#c3a8ef", edge: "#9468dc" },
  { key: "blue", name: "파랑", bg: "#94b8f2", edge: "#4f86e0" },
  { key: "sky", name: "하늘", bg: "#9fdcec", edge: "#3fb5d3" },
  { key: "green", name: "초록", bg: "#a6dc9c", edge: "#58b548" },
  { key: "gray", name: "회색", bg: "#c3c6cc", edge: "#8d929b" },
];

const BY_KEY = new Map(SB_COLORS.map((c) => [c.key, c] as const));
export const sbColor = (key: string | undefined) => BY_KEY.get(key ?? "yellow") ?? SB_COLORS[0];
