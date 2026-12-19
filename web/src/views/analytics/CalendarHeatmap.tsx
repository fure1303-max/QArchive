import React, { useMemo, useState, useRef } from 'react';
import { Calendar, Flame } from 'lucide-react';
import type { DailyStat } from '../../types/api';
import { formatCount } from '../../utils/format';
import { InfoTip } from '../../components/common/InfoTip';

interface CalendarHeatmapProps {
  daily: DailyStat[];
  onJumpToDate: (dateDay: string) => void;
}

interface DayCell {
  dateDay: string;
  dayOfWeek: number; // 0 = Mon ... 6 = Sun
  stat: DailyStat | null;
  inYear: boolean;
}

interface MonthMarker {
  weekIndex: number;
  label: string;
}

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const MONTH_LABELS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function buildYearGrid(year: number, statMap: Map<string, DailyStat>) {
  const jan1 = new Date(Date.UTC(year, 0, 1));
  const dec31 = new Date(Date.UTC(year, 11, 31));
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const startDow = (jan1.getUTCDay() + 6) % 7;
  const endDow = (dec31.getUTCDay() + 6) % 7;

  const gridStart = new Date(Date.UTC(year, 0, 1 - startDow));
  const gridEnd = new Date(Date.UTC(year, 11, 31 + (6 - endDow)));

  const weeks: DayCell[][] = [];
  const monthMarkers: MonthMarker[] = [];
  const seenMonths = new Set<number>();

  let cur = new Date(gridStart.getTime());
  let weekIdx = 0;

  while (cur.getTime() <= gridEnd.getTime()) {
    const col: DayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const y = cur.getUTCFullYear();
      const m = cur.getUTCMonth();
      const day = cur.getUTCDate();
      const inYear = y === year;
      const dateDay = `${y}-${pad2(m + 1)}-${pad2(day)}`;

      if (inYear && day <= 7 && !seenMonths.has(m)) {
        seenMonths.add(m);
        monthMarkers.push({ weekIndex: weekIdx, label: MONTH_LABELS[m] });
      }

      col.push({
        dateDay,
        dayOfWeek: d,
        stat: inYear ? statMap.get(dateDay) ?? null : null,
        inYear,
      });
      cur = new Date(cur.getTime() + 86400000);
    }
    weeks.push(col);
    weekIdx++;
  }

  return { weeks, monthMarkers };
}

function computeThresholds(counts: number[]): [number, number, number, number] {
  const nonZero = counts.filter((c) => c > 0).sort((a, b) => a - b);
  if (nonZero.length === 0) return [1, 2, 3, 4];
  const at = (p: number) => nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * p))];
  const q1 = Math.max(1, at(0.25));
  const q2 = Math.max(q1 + 1, at(0.55));
  const q3 = Math.max(q2 + 1, at(0.8));
  const q4 = Math.max(q3 + 1, at(0.93));
  return [q1, q2, q3, q4];
}

function getLevel(count: number, thresholds: [number, number, number, number]): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count <= thresholds[0]) return 1;
  if (count <= thresholds[1]) return 2;
  if (count <= thresholds[2]) return 3;
  return 4;
}

const LEVEL_STYLES: Record<0 | 1 | 2 | 3 | 4, React.CSSProperties> = {
  0: { backgroundColor: 'var(--qa-surface-2)' },
  1: { backgroundColor: 'rgba(0, 153, 255, 0.22)' },
  2: { backgroundColor: 'rgba(0, 153, 255, 0.46)' },
  3: { backgroundColor: 'rgba(0, 153, 255, 0.74)' },
  4: { backgroundColor: '#0099FF' },
};

interface TooltipState {
  dateDay: string;
  weekday: string;
  stat: DailyStat | null;
  x: number;
  y: number;
}

export const CalendarHeatmap: React.FC<CalendarHeatmapProps> = ({ daily, onJumpToDate }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const { statMap, years, thresholds } = useMemo(() => {
    const map = new Map<string, DailyStat>();
    const yearSet = new Set<number>();
    const counts: number[] = [];

    for (const d of daily) {
      if (!d.date_day || d.date_day.length < 4) continue;
      map.set(d.date_day, d);
      const yr = Number(d.date_day.slice(0, 4));
      if (!Number.isNaN(yr) && yr > 1990) yearSet.add(yr);
      counts.push(d.msg_count);
    }

    const sortedYears = Array.from(yearSet).sort((a, b) => b - a);
    return {
      statMap: map,
      years: sortedYears,
      thresholds: computeThresholds(counts),
    };
  }, [daily]);

  const [selectedYear, setSelectedYear] = useState<number | 'all'>(() =>
    years.length > 0 ? years[0] : 'all'
  );

  // Sync if archive changes and selectedYear no longer exists
  const activeSelection: number | 'all' = useMemo(() => {
    if (selectedYear === 'all') return 'all';
    if (years.includes(selectedYear)) return selectedYear;
    return years[0] ?? 'all';
  }, [selectedYear, years]);

  const renderedYears = useMemo(() => {
    if (activeSelection === 'all') return years;
    return [activeSelection];
  }, [activeSelection, years]);

  const yearStats = useMemo(() => {
    const map = new Map<number, { msgs: number; activeDays: number; media: number }>();
    for (const d of daily) {
      const yr = Number(d.date_day.slice(0, 4));
      const prev = map.get(yr) ?? { msgs: 0, activeDays: 0, media: 0 };
      prev.msgs += d.msg_count;
      if (d.msg_count > 0) prev.activeDays += 1;
      prev.media += d.media_count;
      map.set(yr, prev);
    }
    return map;
  }, [daily]);

  const handleCellEnter = (
    e: React.MouseEvent<HTMLButtonElement>,
    cell: DayCell
  ) => {
    if (!containerRef.current) return;
    const containerRect = containerRef.current.getBoundingClientRect();
    const cellRect = e.currentTarget.getBoundingClientRect();
    const rawX = cellRect.left - containerRect.left + cellRect.width / 2;
    const minX = 128;
    const maxX = Math.max(minX, containerRect.width - 128);
    const relX = Math.min(maxX, Math.max(minX, rawX));
    const relY = cellRect.top - containerRect.top;
    setTooltip({
      dateDay: cell.dateDay,
      weekday: `周${WEEKDAY_LABELS[cell.dayOfWeek]}`,
      stat: cell.stat,
      x: relX,
      y: relY,
    });
  };

  if (years.length === 0) {
    return (
      <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-6 text-center text-sm text-[var(--qa-text-muted)]">
        暂无每日消息统计数据
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="relative rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm"
    >
      {/* Header + Year selector */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
            <Calendar className="h-4 w-4" />
          </div>
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
              日历热力图
              <InfoTip text="按自然日统计全群消息量，颜色越深表示当天越热闹；点击任意格子即可穿越到当天聊天现场。" />
            </h3>
            <p className="text-xs text-[var(--qa-text-muted)]">
              点击任意有消息的日期，一键穿梭到当日聊天现场
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {years.length > 1 && (
            <button
              type="button"
              onClick={() => setSelectedYear('all')}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                activeSelection === 'all'
                  ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                  : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
              }`}
            >
              全部 ({years.length}年)
            </button>
          )}
          {years.map((yr) => (
            <button
              key={yr}
              type="button"
              onClick={() => setSelectedYear(yr)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                activeSelection === yr
                  ? 'bg-[var(--qa-accent)] text-white shadow-sm'
                  : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)] hover:text-[var(--qa-text)]'
              }`}
            >
              {yr}
            </button>
          ))}
        </div>
      </div>

      {/* Year Heatmaps */}
      <div className="space-y-6">
        {renderedYears.map((yr) => {
          const { weeks, monthMarkers } = buildYearGrid(yr, statMap);
          const summary = yearStats.get(yr);

          return (
            <div key={yr} className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--qa-text)]">{yr} 年</span>
                {summary && (
                  <span className="text-[var(--qa-text-muted)]">
                    活跃 {summary.activeDays} 天 · 共 {formatCount(summary.msgs)} 条消息 · 媒体{' '}
                    {formatCount(summary.media)}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto pb-2">
                <div className="inline-flex min-w-max flex-col">
                  {/* Month Labels */}
                  <div className="mb-1.5 ml-6 relative h-4">
                    {monthMarkers.map((mm) => (
                      <span
                        key={`${yr}-${mm.label}`}
                        style={{ left: `${mm.weekIndex * 15}px` }}
                        className="absolute top-0 text-[10px] text-[var(--qa-text-muted)] select-none"
                      >
                        {mm.label}
                      </span>
                    ))}
                  </div>

                  {/* Grid Body */}
                  <div className="flex items-start gap-1.5">
                    {/* Weekday Axis */}
                    <div className="flex flex-col gap-[3px] pr-1 pt-[1px] text-[10px] leading-[12px] text-[var(--qa-text-muted)] select-none">
                      <span className="h-[12px]">一</span>
                      <span className="h-[12px] opacity-0">二</span>
                      <span className="h-[12px]">三</span>
                      <span className="h-[12px] opacity-0">四</span>
                      <span className="h-[12px]">五</span>
                      <span className="h-[12px] opacity-0">六</span>
                      <span className="h-[12px]">日</span>
                    </div>

                    {/* Columns of weeks */}
                    <div className="flex gap-[3px]">
                      {weeks.map((week, wIdx) => (
                        <div key={wIdx} className="flex flex-col gap-[3px]">
                          {week.map((cell) => {
                            if (!cell.inYear) {
                              return (
                                <div
                                  key={cell.dateDay}
                                  className="h-[12px] w-[12px] rounded-[2.5px] opacity-0 pointer-events-none"
                                />
                              );
                            }
                            const count = cell.stat?.msg_count ?? 0;
                            const level = getLevel(count, thresholds);
                            const isActive = count > 0;

                            return (
                              <button
                                key={cell.dateDay}
                                type="button"
                                disabled={!isActive}
                                onClick={() => isActive && onJumpToDate(cell.dateDay)}
                                onMouseEnter={(e) => handleCellEnter(e, cell)}
                                onMouseLeave={() => setTooltip(null)}
                                style={LEVEL_STYLES[level]}
                                aria-label={`${cell.dateDay} ${count} 条消息`}
                                className={`h-[12px] w-[12px] rounded-[2.5px] transition-transform duration-100 ${
                                  level === 0
                                    ? 'border border-[var(--qa-border)]/60 cursor-default'
                                    : 'cursor-pointer hover:scale-125 hover:ring-2 hover:ring-[var(--qa-accent)]/50 focus:outline-none focus:ring-2 focus:ring-[var(--qa-accent)]'
                                }`}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Legend */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--qa-border)] pt-3 text-xs text-[var(--qa-text-muted)]">
        <div className="flex items-center gap-1.5">
          <Flame className="h-3.5 w-3.5 text-[var(--qa-accent)]" />
          <span>颜色越深代表当日群聊越热闹</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span>少</span>
          {([0, 1, 2, 3, 4] as const).map((lv) => (
            <span
              key={lv}
              style={LEVEL_STYLES[lv]}
              className={`inline-block h-3 w-3 rounded-[2.5px] ${
                lv === 0 ? 'border border-[var(--qa-border)]/70' : ''
              }`}
            />
          ))}
          <span>多</span>
        </div>
      </div>

      {/* Floating Tooltip */}
      {tooltip && (
        <div
          style={{
            left: `${Math.max(120, tooltip.x)}px`,
            top: `${Math.max(8, tooltip.y - 10)}px`,
            transform: 'translate(-50%, -100%)',
          }}
          className="pointer-events-none absolute z-30 w-max max-w-[260px] rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-2 text-xs shadow-lg"
        >
          <div className="font-semibold text-[var(--qa-text)]">
            {tooltip.dateDay}{' '}
            <span className="font-normal text-[var(--qa-text-muted)]">({tooltip.weekday})</span>
          </div>
          {tooltip.stat && tooltip.stat.msg_count > 0 ? (
            <>
              <div className="mt-1 flex items-center gap-2 text-[var(--qa-text-secondary)]">
                <span>
                  消息 <strong className="text-[var(--qa-accent)]">{tooltip.stat.msg_count.toLocaleString()}</strong>
                </span>
                <span>·</span>
                <span>
                  活跃 <strong className="text-[var(--qa-text)]">{tooltip.stat.active_senders}</strong> 人
                </span>
                <span>·</span>
                <span>
                  媒体 <strong className="text-[var(--qa-text)]">{tooltip.stat.media_count}</strong>
                </span>
              </div>
              <div className="mt-1 text-[10px] text-[var(--qa-accent)]">点击跳转到当日聊天 →</div>
            </>
          ) : (
            <div className="mt-0.5 text-[var(--qa-text-muted)]">当日无聊天记录</div>
          )}
        </div>
      )}
    </div>
  );
};
