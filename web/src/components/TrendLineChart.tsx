import { createChart, ColorType, LineStyle, type BusinessDay, type IChartApi, type ISeriesApi } from "lightweight-charts";
import { useEffect, useRef } from "react";
import { chartColors, useAppearance } from "../useAppearance";

export interface TrendSeries {
  label: string;
  color: string;
  /** 오름차순(과거→현재) 정렬된 데이터. 히스토그램은 점마다 `color` 를 줄 수 있다(오른 날 붉게) */
  data: { time: BusinessDay; value: number; color?: string }[];
  /** 별도 축을 쓸지 (예: 주가와 지분율처럼 단위가 다를 때) */
  axis?: "left" | "right";
  type?: "line" | "histogram";
}

/**
 * 추이 비교용 라인/히스토그램 차트.
 * 외국인 지분율, 공매도량, 대차잔고처럼 "주가와 함께 보는 보조지표"에 쓴다.
 *
 * **여기는 봉으로 안 바꾼다.** 다른 차트는 전부 봉으로 통일했지만(2026-08-20),
 * 이 값들은 하루에 숫자가 **하나뿐**이다 — 지분율에 시가·고가·저가가 없다.
 * OHLC 가 없는 걸 봉으로 그리려면 없는 값을 지어내야 한다. 확인하고 선으로 남겼다.
 */
export function TrendLineChart({ series, height = 240 }: { series: TrendSeries[]; height?: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { theme } = useAppearance();
  const chartRef = useRef<IChartApi | null>(null);
  /** 그려 둔 선들 — `sig` 는 마지막으로 넣은 데이터의 지문, `range` 는 기간의 지문 */
  const linesRef = useRef<Map<number, { api: ISeriesApi<"Line"> | ISeriesApi<"Histogram">; sig: string; range: string }>>(new Map());

  /**
   * **차트는 모양이 바뀔 때만 새로 만든다** (2026-12-24). 부모가 실시간 시세마다 새 배열을 넘기는데,
   * 배열이 새것이라는 이유로 차트를 통째로 지웠다 다시 그렸다 — 장중 종목상세에서 넷이 1초마다.
   * 폰이 뜨거워지고, 확대해 둔 자리도 매초 풀렸다. 값은 아래 effect 가 **달라졌을 때만** 넣는다.
   */
  const shape = JSON.stringify(series.map((s) => [s.label, s.color, s.axis ?? "right", s.type ?? "line", s.data.length > 0]));
  const seriesRef = useRef(series);
  seriesRef.current = series;

  useEffect(() => {
    const series = seriesRef.current;
    const c = chartColors(theme);
    const el = containerRef.current;
    if (!el || series.every((s) => s.data.length === 0)) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: c.text },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.border },
      leftPriceScale: { borderColor: c.border, visible: series.some((s) => s.axis === "left") },
      timeScale: { borderColor: c.border },
      crosshair: { horzLine: { style: LineStyle.Dotted }, vertLine: { style: LineStyle.Dotted } },
      // 세로 조작 잠금 — 캔들 차트와 같은 이유다 (CandleChart 주석 참고)
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, pressedMouseMove: true, mouseWheel: true },
      handleScale: {
        pinch: true,
        mouseWheel: true,
        axisDoubleClickReset: true,
        axisPressedMouseMove: { time: true, price: false },
      },
    });

    const lines = linesRef.current;
    lines.clear();
    series.forEach((s, i) => {
      if (s.data.length === 0) return;
      const options = {
        color: s.color,
        priceScaleId: s.axis === "left" ? "left" : "right",
        lineWidth: 2 as const,
        priceLineVisible: false,
        lastValueVisible: true,
      };
      const line =
        s.type === "histogram"
          ? chart.addHistogramSeries({ color: s.color, priceScaleId: options.priceScaleId, priceLineVisible: false })
          : chart.addLineSeries(options);
      lines.set(i, { api: line, sig: "", range: "" });
    });
    chartRef.current = chart;

    /* 접힌 칸에서 폭 0 으로 태어날 수 있다. 예전엔 매초 새로 만들어 저절로 나았으니, 이제는 폭을 지켜본다 */
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w === 0 || w === width) return;
      /* 폭이 크게 바뀌면(창 크기·돌리기·펴기) 다시 맞춘다. 스크롤바 몇 px 로는 확대를 안 푼다 */
      const refit = Math.abs(w - width) > 40;
      width = w;
      chart.applyOptions({ width: w });
      if (refit) chart.timeScale().fitContent();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chartRef.current = null;
      lines.clear();
      chart.remove();
    };
  }, [shape, height, theme]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    let refit = false;
    series.forEach((s, i) => {
      const line = linesRef.current.get(i);
      if (!line) return;
      const sig = JSON.stringify(s.data);
      if (sig === line.sig) return;
      line.api.setData(s.data);
      line.sig = sig;
      /* 기간이 바뀌었을 때만 화면을 다시 맞춘다 — 오늘 값만 움직인 거면 확대해 둔 자리를 지킨다 */
      const range = JSON.stringify([s.data[0]?.time, s.data.length]);
      if (range !== line.range) refit = true;
      line.range = range;
    });
    if (refit) chart.timeScale().fitContent();
  }, [series, shape, height, theme]);

  if (series.every((s) => s.data.length === 0)) {
    return <div className="empty">데이터 없음</div>;
  }

  return (
    <div>
      <div className="chart-legend">
        {series.map((s) => (
          <span className="legend-item" key={s.label}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <div ref={containerRef} style={{ width: "100%" }} />
    </div>
  );
}

/** YYYYMMDD -> BusinessDay */
export function toBusinessDay(dt: string): BusinessDay | null {
  if (!/^\d{8}$/.test(dt)) return null;
  return { year: Number(dt.slice(0, 4)), month: Number(dt.slice(4, 6)), day: Number(dt.slice(6, 8)) };
}
