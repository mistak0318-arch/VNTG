/**
 * **AI 가 쓴 리포트를 재료와 다시 맞춰 본다** (2026-12-29 — 벤티지·리버 점검).
 *
 * 12/29 조간은 재료가 맞았는데 글이 틀렸다:
 *   · 재료 「VIX 15.63 (+5.47%)」 → 글 「+5.47p 급등」
 *   · 재료 「외국인 5일 누적 … 전기/전자 -1조 5,237억」 → 글 「직전 거래일 … -1조 5,237억」
 *   · 재료에 코드가 없는데 「LG씨엔에스(053210)」 — AI 가 지어냈다 (064400 이 맞다)
 *
 * 규칙을 더 적어도 또 틀린다(단위 때 두 번 당했다). 그래서 글이 나온 뒤에 **기계가 고친다.**
 * 확실한 것만 손대고, 무엇을 고쳤는지 남긴다.
 */
export interface ReportCheck {
  text: string;
  fixes: string[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const amountsOf = (s: string): string[] =>
  [...s.matchAll(/(?:\d+조(?:\s*[\d,]+억)?|\d[\d,]*억)/g)].map((m) => m[0].replace(/[\s,]/g, ""));

export function checkReport(raw: string, digest: string, codeName: Map<string, string>): ReportCheck {
  const fixes: string[] = [];
  let text = raw;

  /* ① 종목코드 — 앞에 적힌 이름으로 종목표를 찾아 채운다. 못 찾으면 코드를 지운다 */
  const byName = new Map<string, string>();
  for (const [c, n] of codeName) if (n && !byName.has(n)) byName.set(n, c);
  text = text.replace(/([^\n(（]{0,24})\s?[(（](\d[0-9A-Z]{5})([^)）\n]{0,12})[)）]/g, (all, before: string, code: string, rest: string) => {
    const b = before.replace(/[*_`「」"'\s]+$/g, "");
    let hit = "";
    for (let i = 0; i < b.length; i += 1) {
      const tail = b.slice(i);
      if (tail.length >= 2 && byName.has(tail)) {
        hit = tail;
        break;
      }
    }
    if (hit) {
      const right = byName.get(hit)!;
      if (right === code) return all;
      fixes.push(`종목코드 ${hit} ${code} → ${right}`);
      return `${before}(${right}${rest})`;
    }
    const real = codeName.get(code);
    if (real && b.replace(/\s/g, "").endsWith(real.replace(/\s/g, ""))) return all;
    if (!real && !/[가-힣A-Za-z]$/.test(b)) return all; // 종목 자리가 아니다(날짜 같은 것)
    fixes.push(`확인 안 되는 종목코드 삭제 (${code})`);
    return before;
  });

  /* ② %를 p 로 적은 것 — 재료에 % 로만 있는 숫자 */
  text = text.replace(/([+\-−]?)(\d+\.\d+)\s?(p(?![a-zA-Z%])|pt|포인트)/g, (all, sign: string, num: string, unit: string) => {
    const e = esc(num);
    if (!new RegExp(`(?<![\\d.])${e}%`).test(digest) || new RegExp(`(?<![\\d.])${e}\\s?(?:p|포인트)`).test(digest)) return all;
    fixes.push(`단위 ${sign}${num}${unit} → ${sign}${num}%`);
    return `${sign}${num}%`;
  });

  /* ③ 문장마다 — VIX 과장, 5일 누적을 하루로 */
  const vix = /VIX\s+([\d.]+)[^\n]*?([+\-]\d+(?:\.\d+)?)%/.exec(digest);
  const calm = vix !== null && Number(vix[1]) < 20 && Math.abs(Number(vix[2])) < 10;
  const five = new Set<string>();
  const other = new Set<string>();
  for (const line of digest.split("\n")) for (const a of amountsOf(line)) (/5일/.test(line) ? five : other).add(a);

  text = text
    .split(/(?<=[.!?。]\s|\n)/)
    .map((s) => {
      let out = s;
      if (calm && /VIX|변동성지수|공포지수/.test(out)) {
        const next = out.replace(/((?:VIX|변동성지수|공포지수)[^,\n]{0,40}?)(급등|폭등|치솟|급락|폭락)/g, (_a, head: string, w: string) =>
          `${head}${w === "치솟" ? "오르" : w === "급등" || w === "폭등" ? "상승" : "하락"}`);
        if (next !== out && !/치솟/.test(s)) {
          fixes.push("VIX 과장 표현 완화");
          out = next;
        }
      }
      if (/전일|직전 거래일|어제|전 거래일|하루/.test(out) && !/5일|누적/.test(out)) {
        const mine = [...out.matchAll(/(?:\d+조(?:\s*[\d,]+억)?|\d[\d,]*억)(?:\s?원)?/g)].map((m) => m[0]);
        const wrong = mine.filter((m) => {
          const k = m.replace(/[\s,원]/g, "");
          return five.has(k) && !other.has(k);
        });
        if (wrong.length > 0) {
          for (const w of new Set(wrong)) out = out.replace(w, `${w}(5일 누적)`);
          if (wrong.length === mine.length) out = out.replace(/전일|직전 거래일|어제|전 거래일/, "최근 5일간");
          fixes.push(`5일 누적을 하루치로 적음 — ${wrong.join(", ")}`);
        }
      }
      return out;
    })
    .join("");

  return { text, fixes };
}
