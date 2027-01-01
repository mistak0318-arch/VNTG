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

/** 금액 하나 — 「1조 5,237억」「2.9조」「677억」 */
const AMT = /\d+(?:\.\d+)?조(?:\s*\d[\d,]*억|\s*\d천억)?|\d[\d,]*(?:\.\d+)?억/g;
/** 억으로 바꾼 값과 어림 폭 — 「2.9조」는 ±1,000억까지(버림도 반올림도 있다) 같은 수로 본다 */
function toNum(s: string): { v: number; tol: number } {
  const t = s.replace(/[\s,]/g, "").replace(/(\d)천억$/, "$1000억");
  const jo = /^(\d+)(?:\.(\d+))?조(?:(\d+)억)?$/.exec(t);
  if (jo) {
    const v = Number(jo[2] ? `${jo[1]}.${jo[2]}` : jo[1]) * 10_000 + Number(jo[3] ?? 0);
    return { v, tol: jo[3] ? (Number(jo[3]) % 1000 === 0 ? 1000 : roundTol(Number(jo[3]))) : 10_000 / 10 ** (jo[2]?.length ?? 0) };
  }
  const v = Number(t.replace("억", ""));
  return { v, tol: roundTol(v) };
}
const roundTol = (v: number) => (v >= 1000 && v % 100 === 0 ? 50 : v >= 100 && v % 10 === 0 ? 5 : 0.5);

interface Material {
  /** 재료의 모든 금액(억) — 정렬 */
  all: number[];
  /** 그 금액이 **한 곳의 것일 때만** 주인 이름 */
  owner: Map<number, { label: string; words: string[] }>;
}
/** 재료에서 금액과 그 주인(업종·종목)을 뽑는다 */
function readMaterial(digest: string): Material {
  const all: number[] = [];
  const seen = new Map<number, number>();
  const own = new Map<number, { n: number; labels: Set<string>; words: string[] }>();
  const add = (v: number, label: string, words: string[]) => {
    const o = own.get(v) ?? { n: 0, labels: new Set<string>(), words: [] };
    o.n += 1;
    o.labels.add(label);
    o.words = words;
    own.set(v, o);
  };
  for (const line of digest.split("\n")) {
    const mine = [...line.matchAll(AMT)].map((m) => toNum(m[0]).v);
    for (const v of mine) seen.set(v, (seen.get(v) ?? 0) + 1);
    all.push(...mine);
    /* 한 줄 안의 둘을 더한 값(투신+사모 같은 것)은 재료에서 나온 셈으로 친다 */
    for (let i = 0; i < mine.length && mine.length <= 12; i += 1) for (let j = i + 1; j < mine.length; j += 1) all.push(mine[i] + mine[j], Math.abs(mine[i] - mine[j]));
    for (const m of line.matchAll(/((?:코스피|코스닥) ([가-힣A-Za-z/·]+(?: [가-힣A-Za-z/·]+)?)) (?:\d개 주체 |\d+일 연속 순매[수도]\()?[+\-−]?((?:\d+조(?:\s*[\d,]+억)?|\d[\d,]*억))/g)) {
      if (/외국인|기관|개인/.test(m[2])) continue;
      add(toNum(m[3]).v, `${m[1]} 업종`, m[2].split(/[/·]/).map((w) => w.replace(/\s/g, "")).filter((w) => w.length >= 2));
    }
    const st = /^([^\s(:][^(:]{1,20})\(([0-9A-Z]{6})\)/.exec(line);
    if (st) for (const v of mine) add(v, st[1], [st[1].replace(/\s/g, "")]);
  }
  const owner = new Map<number, { label: string; words: string[] }>();
  for (const [v, o] of own) if (o.labels.size === 1 && o.n === seen.get(v)) owner.set(v, { label: [...o.labels][0], words: o.words });
  return { all: all.sort((a, b) => a - b), owner };
}

/** @param day 오늘과 다음 거래일 — 주면 「내일 개장」을 바로잡는다. @param subject 글 밖에 적힌 대상(체크포인트 이름) */
export function checkReport(raw: string, digest: string, codeName: Map<string, string>, day?: { now: Date; trading: boolean; next: string }, subject = ""): ReportCheck {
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

  /* ④ 금액 — 재료에 없는 수, 남의 수 (2027-01-01 석간: LG씨엔에스 「-18억」은 지어낸 것, 반도체 테마 「-7,940억」은 전기/전자 업종 값) */
  const mat = readMaterial(digest);
  text = text
    .split("\n")
    .map((line) => {
      const flat = `${subject} ${line}`.replace(/[\s·/*]/g, "");
      return line.replace(new RegExp(`(${AMT.source})(\\s?원)?(?!대)`, "g"), (all, amt: string) => {
        const { v, tol } = toNum(amt);
        if (v < 1) return all;
        if (!mat.all.some((x) => Math.abs(x - v) <= tol)) {
          fixes.push(`재료에 없는 금액 — ${amt}`);
          return `${all}(확인 안 됨)`;
        }
        const o = mat.owner.get(v);
        if (!o || o.words.some((w) => flat.includes(w))) return all;
        fixes.push(`다른 곳의 금액 — ${amt} 은 ${o.label} 값`);
        return `${all}(${o.label} 값)`;
      });
    })
    .join("\n");

  /* ⑤ 내일 장이 안 서는데 「내일 개장」 */
  if (day) {
    const tomorrow = new Date(day.now.getTime() + 33 * 3600_000).toISOString().slice(0, 10);
    if (day.next !== tomorrow) {
      const md = `${Number(day.next.slice(5, 7))}/${Number(day.next.slice(8))}`;
      text = text
        .split(/(?<=[.!?。]\s|\n)/)
        .map((s) => {
          if (!/내일/.test(s) || /휴장|쉬|쉰|내일\s?\(\d+월/.test(s) || !/개장|장\s|장이|장에|거래|수급|시초|증시|코스피|코스닥|외국인|기관|순매|반등|시장/.test(s)) return s;
          fixes.push(`「내일」 → 「다음 거래일(${md})」`);
          return s.replace(/내일(?:\(\d+[/.]\d+\))?/g, `다음 거래일(${md})`);
        })
        .join("");
    }
  }

  return { text, fixes };
}
