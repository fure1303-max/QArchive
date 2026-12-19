import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Crown,
  Flame,
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  ChevronRight,
  AlertCircle,
  CalendarDays,
  PieChart,
  Moon,
  HeartHandshake,
  ArrowLeftRight,
  CalendarRange,
} from 'lucide-react';
import { api } from '../../api/client';
import type { AnalyticsResponse, SearchPreset } from '../../types/api';
import { formatCount } from '../../utils/format';
import { Avatar } from '../../components/common/Avatar';
import { InfoTip } from '../../components/common/InfoTip';
import { CalendarHeatmap } from './CalendarHeatmap';

export interface AnalyticsViewProps {
  archiveId: string;
  onJumpToDate: (dateDay: string) => void;
  onOpenMember: (uin: number) => void;
  onJumpToSearch: (preset: Omit<SearchPreset, 'nonce'>) => void;
  onOpenMemberGallery: (uin: number) => void;
}

const MSG_TYPE_META: Record<string, { label: string; color: string }> = {
  text: { label: '文本', color: '#0099FF' },
  image: { label: '图片', color: '#10B981' },
  emoji: { label: '表情包', color: '#F59E0B' },
  reply: { label: '回复', color: '#6366F1' },
  video: { label: '视频', color: '#EC4899' },
  voice: { label: '语音', color: '#14B8A6' },
  file: { label: '文件', color: '#8B5CF6' },
  forward: { label: '合并转发', color: '#3B82F6' },
  card: { label: '卡片', color: '#F97316' },
  redpacket: { label: '红包', color: '#EF4444' },
  system: { label: '系统提示', color: '#64748B' },
  mixed: { label: '混合', color: '#06B6D4' },
};

const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function formatAxisTick(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(n % 10000 === 0 ? 0 : 1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k`;
  return String(n);
}

function getMonthDateRange(monthStr: string): { dateFrom: string; dateTo: string } {
  const [yStr, mStr] = monthStr.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) {
    return { dateFrom: `${monthStr}-01`, dateTo: `${monthStr}-31` };
  }
  const lastDay = new Date(y, m, 0).getDate();
  const dd = lastDay < 10 ? `0${lastDay}` : String(lastDay);
  return {
    dateFrom: `${monthStr}-01`,
    dateTo: `${monthStr}-${dd}`,
  };
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  archiveId,
  onJumpToDate,
  onOpenMember,
  onJumpToSearch,
  onOpenMemberGallery,
}) => {
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);
  const [hoveredHourIdx, setHoveredHourIdx] = useState<number | null>(null);
  const [hoveredWeekdayIdx, setHoveredWeekdayIdx] = useState<number | null>(null);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAnalytics(archiveId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载群聊统计数据失败');
    } finally {
      setLoading(false);
    }
  }, [archiveId]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const kpis = useMemo(() => {
    if (!data) return null;
    const summary = data.summary;
    const activeDays =
      summary?.active_days ?? data.daily_heatmap.filter((d) => d.msg_count > 0).length;
    const totalMessages =
      summary?.total_messages ?? data.daily_heatmap.reduce((acc, d) => acc + d.msg_count, 0);
    const totalMedia =
      summary?.total_media ?? data.monthly.reduce((acc, m) => acc + (m.media_count || 0), 0);
    const avgDaily =
      summary?.avg_daily_messages ??
      (activeDays > 0 ? Math.round(totalMessages / activeDays) : 0);
    const longestStreak = summary?.longest_streak_days ?? 0;
    const longestStreakRange =
      summary?.longest_streak_start && summary?.longest_streak_end
        ? `${summary.longest_streak_start} ~ ${summary.longest_streak_end}`
        : '';
    const activeMembers = summary?.active_members ?? 0;
    const totalMembers = summary?.total_members ?? 0;
    const peakDay = data.peak_days[0] ?? null;
    const topSpeaker = data.top_speakers[0] ?? null;
    const firstDay = summary?.first_date || data.daily_heatmap[0]?.date_day || '';
    const lastDay =
      summary?.last_date || data.daily_heatmap[data.daily_heatmap.length - 1]?.date_day || '';

    return {
      activeDays,
      totalMessages,
      totalMedia,
      avgDaily,
      longestStreak,
      longestStreakRange,
      activeMembers,
      totalMembers,
      peakDay,
      topSpeaker,
      firstDay,
      lastDay,
    };
  }, [data]);

  const typeBreakdown = useMemo(() => {
    if (!data) return [];
    const entries = Object.entries(data.type_counts || {})
      .filter(([, cnt]) => cnt > 0)
      .sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((sum, [, c]) => sum + c, 0) || 1;
    return entries.map(([key, count]) => {
      const meta = MSG_TYPE_META[key] ?? { label: key, color: '#94A3B8' };
      return {
        key,
        label: meta.label,
        color: meta.color,
        count,
        percent: (count / total) * 100,
      };
    });
  }, [data]);

  const hourlyStats = useMemo(() => {
    const arr =
      data?.hourly_distribution?.length === 24
        ? data.hourly_distribution
        : new Array(24).fill(0);
    const maxVal = Math.max(1, ...arr);
    const totalVal = arr.reduce((s, v) => s + v, 0) || 1;
    let peakHour = 0;
    for (let i = 1; i < 24; i++) {
      if (arr[i] > arr[peakHour]) peakHour = i;
    }
    return { arr, maxVal, totalVal, peakHour };
  }, [data]);

  const weekdayStats = useMemo(() => {
    const arr =
      data?.weekday_distribution?.length === 7
        ? data.weekday_distribution
        : new Array(7).fill(0);
    const maxVal = Math.max(1, ...arr);
    const totalVal = arr.reduce((s, v) => s + v, 0) || 1;
    let peakDayIdx = 0;
    for (let i = 1; i < 7; i++) {
      if (arr[i] > arr[peakDayIdx]) peakDayIdx = i;
    }
    const weekendCount = (arr[5] || 0) + (arr[6] || 0);
    const weekendPct = (weekendCount / totalVal) * 100;
    return { arr, maxVal, totalVal, peakDayIdx, weekendPct };
  }, [data]);

  if (loading) {
    return (
      <div className="h-full overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-5 animate-pulse">
          <div className="h-8 w-48 rounded-lg bg-[var(--qa-surface)]" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-28 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)]"
              />
            ))}
          </div>
          <div className="h-64 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)]" />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="h-72 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)]" />
            <div className="h-72 rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)]" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !data || !kpis) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-md rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-6 text-center shadow-sm">
          <AlertCircle className="mx-auto h-10 w-10 text-rose-500" />
          <h3 className="mt-3 text-base font-semibold text-[var(--qa-text)]">无法加载数据时光机</h3>
          <p className="mt-1 text-sm text-[var(--qa-text-secondary)]">{error ?? '未知错误'}</p>
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--qa-accent)] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[var(--qa-accent-hover)]"
          >
            <RefreshCw className="h-4 w-4" />
            重新加载
          </button>
        </div>
      </div>
    );
  }

  // Monthly SVG chart geometry
  const monthly = data.monthly || [];
  const monthlyMax = Math.max(1, ...monthly.map((m) => m.msg_count));
  const mChartW = 560;
  const mChartH = 210;
  const mPadL = 44;
  const mPadR = 14;
  const mPadT = 16;
  const mPadB = 34;
  const mInnerW = mChartW - mPadL - mPadR;
  const mInnerH = mChartH - mPadT - mPadB;
  const mLabelStep = monthly.length > 0 ? Math.max(1, Math.ceil(monthly.length / 7)) : 1;

  // Hourly SVG chart geometry
  const hChartW = 560;
  const hChartH = 210;
  const hPadL = 44;
  const hPadR = 14;
  const hPadT = 16;
  const hPadB = 34;
  const hInnerW = hChartW - hPadL - hPadR;
  const hInnerH = hChartH - hPadT - hPadB;

  // Weekday SVG chart geometry
  const wChartW = 560;
  const wChartH = 190;
  const wPadL = 44;
  const wPadR = 16;
  const wPadT = 16;
  const wPadB = 32;
  const wInnerW = wChartW - wPadL - wPadR;
  const wInnerH = wChartH - wPadT - wPadB;

  const topSpeakerMax = Math.max(1, data.top_speakers[0]?.msg_count ?? 1);
  const peakDayMax = Math.max(1, data.peak_days[0]?.msg_count ?? 1);
  const nightOwls = data.night_owls ?? [];
  const nightOwlMax = Math.max(1, nightOwls[0]?.night_msg_count ?? 1);
  const mediaKings = data.media_kings ?? [];
  const mediaKingMax = Math.max(1, mediaKings[0]?.media_count ?? 1);
  const replyPairs = data.top_reply_pairs ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-6">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--qa-text)]">
              <Activity className="h-5 w-5 text-[var(--qa-accent)]" />
              数据时光机
            </h1>
            <p className="mt-0.5 text-xs text-[var(--qa-text-muted)]">
              {kpis.firstDay && kpis.lastDay
                ? `跨越 ${kpis.firstDay} 至 ${kpis.lastDay} · 共收录 ${kpis.totalMessages.toLocaleString()} 条群聊记忆`
                : '全方位回顾群聊活跃脉搏与高能时刻'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text-secondary)] transition-colors hover:bg-[var(--qa-surface-2)] hover:text-[var(--qa-text)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新统计
          </button>
        </div>

        {/* Top KPI Summary Strip */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--qa-text-secondary)]">活跃天数</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                <CalendarDays className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-[var(--qa-text)]">
                {kpis.activeDays.toLocaleString()}
              </span>
              <span className="text-xs text-[var(--qa-text-muted)]">天</span>
              {kpis.longestStreak > 1 && (
                <span
                  title={kpis.longestStreakRange ? `最长连续：${kpis.longestStreakRange}` : undefined}
                  className="ml-auto rounded-full bg-[var(--qa-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--qa-accent)]"
                >
                  最长连聊 {kpis.longestStreak} 天
                </span>
              )}
            </div>
            <div className="mt-1 text-xs text-[var(--qa-text-muted)]">
              日均 {Math.round(kpis.avgDaily).toLocaleString()} 条消息
            </div>
          </div>

          <button
            type="button"
            disabled={!kpis.peakDay}
            onClick={() => kpis.peakDay && onJumpToDate(kpis.peakDay.date_day)}
            className="group rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 text-left shadow-sm transition-colors hover:border-[var(--qa-accent)]/60 disabled:cursor-default"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--qa-text-secondary)]">单日最高峰</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                <Flame className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-[var(--qa-text)]">
                {kpis.peakDay ? kpis.peakDay.msg_count.toLocaleString() : '0'}
              </span>
              <span className="text-xs text-[var(--qa-text-muted)]">条</span>
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs text-[var(--qa-accent)]">
              <span>{kpis.peakDay ? `${kpis.peakDay.date_day} · 点击回溯` : '暂无数据'}</span>
              {kpis.peakDay && (
                <ChevronRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              )}
            </div>
          </button>

          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--qa-text-secondary)]">累计媒体</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
                <ImageIcon className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-[var(--qa-text)]">
                {kpis.totalMedia.toLocaleString()}
              </span>
              <span className="text-xs text-[var(--qa-text-muted)]">条</span>
            </div>
            <div className="mt-1 text-xs text-[var(--qa-text-muted)]">
              占全部消息{' '}
              {kpis.totalMessages > 0
                ? ((kpis.totalMedia / kpis.totalMessages) * 100).toFixed(1)
                : '0.0'}
              %
            </div>
          </div>

          <button
            type="button"
            disabled={!kpis.topSpeaker}
            onClick={() => kpis.topSpeaker && onOpenMember(kpis.topSpeaker.uin)}
            className="group rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-4 text-left shadow-sm transition-colors hover:border-[var(--qa-accent)]/60 disabled:cursor-default"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--qa-text-secondary)]">群龙王</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                <Crown className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-2 truncate text-xl font-bold text-[var(--qa-text)]">
              {kpis.topSpeaker ? kpis.topSpeaker.display_name : '暂无'}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs text-[var(--qa-text-muted)]">
              <span className="truncate">
                {kpis.topSpeaker
                  ? `发言 ${formatCount(kpis.topSpeaker.msg_count)}${
                      kpis.totalMembers > 0
                        ? ` · 活跃 ${kpis.activeMembers}/${kpis.totalMembers} 人`
                        : ''
                    }`
                  : '暂无发言统计'}
              </span>
              {kpis.topSpeaker && (
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--qa-accent)] transition-transform group-hover:translate-x-0.5" />
              )}
            </div>
          </button>
        </div>

        {/* Full Calendar Heatmap */}
        <CalendarHeatmap daily={data.daily_heatmap} onJumpToDate={onJumpToDate} />

        {/* Monthly Trend & 24h Distribution Charts */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Monthly Trend Bar Chart */}
          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                  <BarChart3 className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    月度消息趋势
                    <InfoTip text="按月统计累计消息与媒体数，点击任意月份柱条可筛选该月消息。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    共 {monthly.length} 个活跃月份 · 点击柱条筛选当月
                  </p>
                </div>
              </div>
              {hoveredMonthIdx !== null && monthly[hoveredMonthIdx] && (
                <div className="rounded-lg bg-[var(--qa-surface-2)] px-2.5 py-1 text-right text-xs">
                  <span className="font-semibold text-[var(--qa-text)]">
                    {monthly[hoveredMonthIdx].month}
                  </span>
                  <span className="ml-2 font-medium text-[var(--qa-accent)]">
                    {monthly[hoveredMonthIdx].msg_count.toLocaleString()} 条
                  </span>
                  <span className="ml-1.5 text-[var(--qa-text-muted)]">
                    (媒体 {monthly[hoveredMonthIdx].media_count} · {monthly[hoveredMonthIdx].active_days}天)
                  </span>
                </div>
              )}
            </div>

            {monthly.length === 0 ? (
              <div className="flex h-52 items-center justify-center text-sm text-[var(--qa-text-muted)]">
                暂无月度统计数据
              </div>
            ) : (
              <div className="w-full overflow-hidden">
                <svg
                  viewBox={`0 0 ${mChartW} ${mChartH}`}
                  className="h-52 w-full select-none"
                  role="img"
                  aria-label="月度消息趋势柱状图"
                >
                  {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = mPadT + mInnerH * (1 - ratio);
                    const val = Math.round(monthlyMax * ratio);
                    return (
                      <g key={ratio}>
                        <line
                          x1={mPadL}
                          y1={y}
                          x2={mChartW - mPadR}
                          y2={y}
                          stroke="var(--qa-border)"
                          strokeDasharray={ratio === 0 ? undefined : '3 3'}
                          strokeWidth={1}
                        />
                        <text
                          x={mPadL - 6}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize={10}
                          fill="var(--qa-text-muted)"
                        >
                          {formatAxisTick(val)}
                        </text>
                      </g>
                    );
                  })}

                  {monthly.map((m, idx) => {
                    const slotW = mInnerW / monthly.length;
                    const barW = Math.max(3, Math.min(24, slotW * 0.68));
                    const x = mPadL + idx * slotW + (slotW - barW) / 2;
                    const barH = Math.max(2, (m.msg_count / monthlyMax) * mInnerH);
                    const y = mPadT + mInnerH - barH;
                    const isHovered = hoveredMonthIdx === idx;
                    const showLabel =
                      idx % mLabelStep === 0 || idx === monthly.length - 1;

                    return (
                      <g
                        key={m.month}
                        onMouseEnter={() => setHoveredMonthIdx(idx)}
                        onMouseLeave={() => setHoveredMonthIdx(null)}
                        onClick={() => onJumpToSearch(getMonthDateRange(m.month))}
                        className="cursor-pointer"
                      >
                        <rect
                          x={mPadL + idx * slotW}
                          y={mPadT}
                          width={slotW}
                          height={mInnerH}
                          fill={isHovered ? 'var(--qa-accent-soft)' : 'transparent'}
                          rx={3}
                        />
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={barH}
                          rx={Math.min(4, barW / 2)}
                          fill={isHovered ? 'var(--qa-accent)' : 'rgba(0, 153, 255, 0.78)'}
                        />
                        {showLabel && (
                          <text
                            x={mPadL + idx * slotW + slotW / 2}
                            y={mChartH - 12}
                            textAnchor="middle"
                            fontSize={10}
                            fill="var(--qa-text-muted)"
                          >
                            {m.month.slice(2)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </div>

          {/* 24-Hour Activity Distribution */}
          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                  <Clock className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    24小时群聊作息
                    <InfoTip text="按北京时间统计全群各小时段累计发言量，紫色柱表示深夜时段（01:00–05:00）。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    最高峰时段：{String(hourlyStats.peakHour).padStart(2, '0')}:00 -{' '}
                    {String(hourlyStats.peakHour).padStart(2, '0')}:59
                  </p>
                </div>
              </div>
              {hoveredHourIdx !== null && (
                <div className="rounded-lg bg-[var(--qa-surface-2)] px-2.5 py-1 text-right text-xs">
                  <span className="font-semibold text-[var(--qa-text)]">
                    {String(hoveredHourIdx).padStart(2, '0')}:00
                  </span>
                  <span className="ml-2 font-medium text-[var(--qa-accent)]">
                    {hourlyStats.arr[hoveredHourIdx].toLocaleString()} 条
                  </span>
                  <span className="ml-1.5 text-[var(--qa-text-muted)]">
                    ({((hourlyStats.arr[hoveredHourIdx] / hourlyStats.totalVal) * 100).toFixed(1)}%)
                  </span>
                </div>
              )}
            </div>

            <div className="w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${hChartW} ${hChartH}`}
                className="h-52 w-full select-none"
                role="img"
                aria-label="24小时群聊作息柱状图"
              >
                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = hPadT + hInnerH * (1 - ratio);
                  const val = Math.round(hourlyStats.maxVal * ratio);
                  return (
                    <g key={ratio}>
                      <line
                        x1={hPadL}
                        y1={y}
                        x2={hChartW - hPadR}
                        y2={y}
                        stroke="var(--qa-border)"
                        strokeDasharray={ratio === 0 ? undefined : '3 3'}
                        strokeWidth={1}
                      />
                      <text
                        x={hPadL - 6}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={10}
                        fill="var(--qa-text-muted)"
                      >
                        {formatAxisTick(val)}
                      </text>
                    </g>
                  );
                })}

                {hourlyStats.arr.map((cnt, hr) => {
                  const slotW = hInnerW / 24;
                  const barW = slotW * 0.65;
                  const x = hPadL + hr * slotW + (slotW - barW) / 2;
                  const barH = cnt > 0 ? Math.max(2, (cnt / hourlyStats.maxVal) * hInnerH) : 0;
                  const y = hPadT + hInnerH - barH;
                  const isHovered = hoveredHourIdx === hr;
                  const isPeak = hr === hourlyStats.peakHour;
                  const isNight = hr >= 1 && hr <= 5;
                  const showLabel = hr % 3 === 0 || hr === 23;

                  return (
                    <g
                      key={hr}
                      onMouseEnter={() => setHoveredHourIdx(hr)}
                      onMouseLeave={() => setHoveredHourIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={hPadL + hr * slotW}
                        y={hPadT}
                        width={slotW}
                        height={hInnerH}
                        fill={isHovered ? 'var(--qa-accent-soft)' : 'transparent'}
                        rx={3}
                      />
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={barH}
                        rx={3}
                        fill={
                          isHovered || isPeak
                            ? 'var(--qa-accent)'
                            : isNight
                            ? 'rgba(139, 92, 246, 0.75)'
                            : 'rgba(0, 153, 255, 0.62)'
                        }
                      />
                      {showLabel && (
                        <text
                          x={hPadL + hr * slotW + slotW / 2}
                          y={hChartH - 12}
                          textAnchor="middle"
                          fontSize={10}
                          fill={isPeak ? 'var(--qa-accent)' : 'var(--qa-text-muted)'}
                          fontWeight={isPeak ? 600 : 400}
                        >
                          {String(hr).padStart(2, '0')}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        </div>

        {/* Weekday Distribution + Message Type Breakdown */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Weekday Activity Distribution */}
          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                  <CalendarRange className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    星期活跃分布
                    <InfoTip text="按周一至周日汇总历史消息总量，看看大家更喜欢工作日摸鱼还是周末畅聊。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    最热闹：{WEEKDAY_NAMES[weekdayStats.peakDayIdx]} · 周末占比{' '}
                    {weekdayStats.weekendPct.toFixed(1)}%
                  </p>
                </div>
              </div>
              {hoveredWeekdayIdx !== null && (
                <div className="rounded-lg bg-[var(--qa-surface-2)] px-2.5 py-1 text-right text-xs">
                  <span className="font-semibold text-[var(--qa-text)]">
                    {WEEKDAY_NAMES[hoveredWeekdayIdx]}
                  </span>
                  <span className="ml-2 font-medium text-[var(--qa-accent)]">
                    {weekdayStats.arr[hoveredWeekdayIdx].toLocaleString()} 条
                  </span>
                  <span className="ml-1.5 text-[var(--qa-text-muted)]">
                    ({((weekdayStats.arr[hoveredWeekdayIdx] / weekdayStats.totalVal) * 100).toFixed(1)}%)
                  </span>
                </div>
              )}
            </div>

            <div className="w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${wChartW} ${wChartH}`}
                className="h-48 w-full select-none"
                role="img"
                aria-label="星期活跃分布柱状图"
              >
                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = wPadT + wInnerH * (1 - ratio);
                  const val = Math.round(weekdayStats.maxVal * ratio);
                  return (
                    <g key={ratio}>
                      <line
                        x1={wPadL}
                        y1={y}
                        x2={wChartW - wPadR}
                        y2={y}
                        stroke="var(--qa-border)"
                        strokeDasharray={ratio === 0 ? undefined : '3 3'}
                        strokeWidth={1}
                      />
                      <text
                        x={wPadL - 6}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={10}
                        fill="var(--qa-text-muted)"
                      >
                        {formatAxisTick(val)}
                      </text>
                    </g>
                  );
                })}

                {weekdayStats.arr.map((cnt, idx) => {
                  const slotW = wInnerW / 7;
                  const barW = Math.min(40, slotW * 0.54);
                  const x = wPadL + idx * slotW + (slotW - barW) / 2;
                  const barH = cnt > 0 ? Math.max(3, (cnt / weekdayStats.maxVal) * wInnerH) : 0;
                  const y = wPadT + wInnerH - barH;
                  const isHovered = hoveredWeekdayIdx === idx;
                  const isPeak = idx === weekdayStats.peakDayIdx;
                  const isWeekend = idx >= 5;

                  return (
                    <g
                      key={WEEKDAY_NAMES[idx]}
                      onMouseEnter={() => setHoveredWeekdayIdx(idx)}
                      onMouseLeave={() => setHoveredWeekdayIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={wPadL + idx * slotW}
                        y={wPadT}
                        width={slotW}
                        height={wInnerH}
                        fill={isHovered ? 'var(--qa-accent-soft)' : 'transparent'}
                        rx={4}
                      />
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={barH}
                        rx={5}
                        fill={
                          isHovered || isPeak
                            ? 'var(--qa-accent)'
                            : isWeekend
                            ? 'rgba(16, 185, 129, 0.72)'
                            : 'rgba(0, 153, 255, 0.62)'
                        }
                      />
                      <text
                        x={wPadL + idx * slotW + slotW / 2}
                        y={wChartH - 10}
                        textAnchor="middle"
                        fontSize={11}
                        fill={isPeak ? 'var(--qa-accent)' : 'var(--qa-text-muted)'}
                        fontWeight={isPeak ? 600 : 400}
                      >
                        {WEEKDAY_NAMES[idx]}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Message Type Distribution */}
          <div className="flex flex-col rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
            <div className="mb-4 flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qa-accent-soft)] text-[var(--qa-accent)]">
                <PieChart className="h-4 w-4" />
              </div>
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                  消息类型分布
                  <InfoTip text="按消息主要内容归类；同时含文字与图片等元素的归为混合消息。点击任意类型可直达筛选结果。" />
                </h3>
                <p className="text-xs text-[var(--qa-text-muted)]">
                  点击任意类型查看对应消息
                </p>
              </div>
            </div>

            {typeBreakdown.length === 0 ? (
              <div className="py-10 text-center text-sm text-[var(--qa-text-muted)]">暂无类型统计</div>
            ) : (
              <div className="space-y-3">
                {/* Stacked mini bar */}
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                  {typeBreakdown.map((item) => (
                    <div
                      key={item.key}
                      title={`${item.label}: ${item.count.toLocaleString()} (${item.percent.toFixed(1)}%)`}
                      style={{
                        width: `${Math.max(item.percent, 0.4)}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  ))}
                </div>

                {/* Clickable detailed rows */}
                <div className="max-h-[220px] space-y-1.5 overflow-y-auto pr-1 pt-1">
                  {typeBreakdown.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onJumpToSearch({ msgTypes: [item.key] })}
                      className="group block w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--qa-surface-2)]"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          <span className="font-medium text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                            {item.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[var(--qa-text-secondary)]">
                          <span className="font-semibold text-[var(--qa-text)]">
                            {item.count.toLocaleString()}
                          </span>
                          <span className="w-12 text-right text-[var(--qa-text-muted)]">
                            {item.percent.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(1, item.percent)}%`,
                            backgroundColor: item.color,
                          }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Hot Reply Pairs ("热聊互动搭档") */}
        {replyPairs.length > 0 && (
          <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-500/15 text-rose-500">
                  <HeartHandshake className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    热聊互动搭档
                    <InfoTip text="双向统计任意两位成员之间互相引用回复的总次数（包含 A 回复 B 与 B 回复 A），点击可查看两人的聊天记录。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    点击卡片查看两人互动记录，点击头像打开成员档案
                  </p>
                </div>
              </div>
              <span className="text-xs text-[var(--qa-text-muted)]">Top {replyPairs.length}</span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {replyPairs.map((pair, idx) => (
                <div
                  key={`${pair.uin_a}-${pair.uin_b}`}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    onJumpToSearch({ senderUins: [pair.uin_a, pair.uin_b] })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onJumpToSearch({ senderUins: [pair.uin_a, pair.uin_b] });
                    }
                  }}
                  className="group flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--qa-border)]/70 bg-[var(--qa-surface-2)]/50 px-3.5 py-2.5 transition-all hover:border-[var(--qa-accent)]/60 hover:bg-[var(--qa-surface-2)]"
                >
                  {/* Member A */}
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="w-4 shrink-0 text-center text-[11px] font-bold text-[var(--qa-text-muted)]">
                      {idx + 1}
                    </span>
                    <Avatar
                      src={pair.avatar_a}
                      name={pair.name_a}
                      size={32}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMember(pair.uin_a);
                      }}
                    />
                    <span className="truncate text-xs font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                      {pair.name_a}
                    </span>
                  </div>

                  {/* Center Exchange Count */}
                  <div className="flex shrink-0 flex-col items-center px-2">
                    <div className="inline-flex items-center gap-1 rounded-full bg-[var(--qa-accent-soft)] px-2.5 py-0.5 text-xs font-bold text-[var(--qa-accent)]">
                      <ArrowLeftRight className="h-3 w-3" />
                      {pair.total_replies.toLocaleString()}
                    </div>
                    <span className="mt-0.5 text-[10px] text-[var(--qa-text-muted)]">
                      {pair.a_to_b} → · ← {pair.b_to_a}
                    </span>
                  </div>

                  {/* Member B */}
                  <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                    <span className="truncate text-right text-xs font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                      {pair.name_b}
                    </span>
                    <Avatar
                      src={pair.avatar_b}
                      name={pair.name_b}
                      size={32}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMember(pair.uin_b);
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Night Owls & Media Kings Side-by-Side */}
        {(nightOwls.length > 0 || mediaKings.length > 0) && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Night Owls ("深夜活跃榜") */}
            <div className="flex flex-col rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
              <div className="mb-3 flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-500">
                  <Moon className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    深夜活跃榜
                    <InfoTip text="统计北京时间凌晨 00:00–05:00 发言最多的成员及深夜发言占比。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    凌晨 00:00 – 05:00 最常出没的夜猫子
                  </p>
                </div>
              </div>

              {nightOwls.length === 0 ? (
                <div className="py-8 text-center text-sm text-[var(--qa-text-muted)]">
                  暂无深夜发言记录
                </div>
              ) : (
                <div className="space-y-2">
                  {nightOwls.map((item, idx) => {
                    const pct = Math.max(4, (item.night_msg_count / nightOwlMax) * 100);
                    return (
                      <button
                        key={item.uin}
                        type="button"
                        onClick={() => onOpenMember(item.uin)}
                        className="group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--qa-surface-2)]"
                      >
                        <span className="w-5 shrink-0 text-center text-xs font-bold text-[var(--qa-text-muted)]">
                          {idx + 1}
                        </span>
                        <Avatar src={item.avatar_url} name={item.display_name} size={34} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                              {item.display_name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="font-semibold text-violet-500">
                                {item.night_msg_count.toLocaleString()} 条
                              </span>
                              <span className="rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-400">
                                {item.night_ratio.toFixed(1)}%
                              </span>
                            </div>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                            <div
                              className="h-full rounded-full bg-violet-500 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Media Kings ("斗图 / 媒体达人榜") */}
            <div className="flex flex-col rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
              <div className="mb-3 flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
                  <ImageIcon className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                    斗图 / 媒体达人榜
                    <InfoTip text="按发送的图片、表情包与视频总数排序，点击数字可直接浏览 TA 的媒体墙。" />
                  </h3>
                  <p className="text-xs text-[var(--qa-text-muted)]">
                    点击右侧数字直达 TA 的专属相册
                  </p>
                </div>
              </div>

              {mediaKings.length === 0 ? (
                <div className="py-8 text-center text-sm text-[var(--qa-text-muted)]">
                  暂无媒体统计数据
                </div>
              ) : (
                <div className="space-y-2">
                  {mediaKings.map((item, idx) => {
                    const pct = Math.max(4, (item.media_count / mediaKingMax) * 100);
                    return (
                      <div
                        key={item.uin}
                        role="button"
                        tabIndex={0}
                        onClick={() => onOpenMember(item.uin)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onOpenMember(item.uin);
                          }
                        }}
                        className="group flex cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--qa-surface-2)]"
                      >
                        <span className="w-5 shrink-0 text-center text-xs font-bold text-[var(--qa-text-muted)]">
                          {idx + 1}
                        </span>
                        <Avatar src={item.avatar_url} name={item.display_name} size={34} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                              {item.display_name}
                            </span>
                            <button
                              type="button"
                              title={`查看 ${item.display_name} 的全部媒体`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenMemberGallery(item.uin);
                              }}
                              className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-600 transition-colors hover:bg-emerald-500/25 dark:text-emerald-400"
                            >
                              {item.media_count.toLocaleString()}
                              <ChevronRight className="h-3 w-3" />
                            </button>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="mt-1 flex items-center gap-3 text-[11px] text-[var(--qa-text-muted)]">
                            <span>图 {item.image_count.toLocaleString()}</span>
                            <span>表情 {item.emoji_count.toLocaleString()}</span>
                            <span>视频 {item.video_count.toLocaleString()}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Top 20 Peak Days */}
        <div className="flex flex-col rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                <Flame className="h-4 w-4" />
              </div>
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                  高能大事件日榜
                  <InfoTip text="历史单日消息数最高的前 20 天，点击任意一天即可直达当天现场。" />
                </h3>
                <p className="text-xs text-[var(--qa-text-muted)]">
                  历史消息量 Top 20 · 点击直达当日现场
                </p>
              </div>
            </div>
          </div>

          {data.peak_days.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--qa-text-muted)]">暂无排行数据</div>
          ) : (
            <div className="grid max-h-[380px] grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-2">
              {data.peak_days.map((day, index) => {
                const rank = index + 1;
                const pct = Math.max(4, (day.msg_count / peakDayMax) * 100);
                const badgeStyle =
                  rank === 1
                    ? 'bg-amber-500 text-white'
                    : rank === 2
                    ? 'bg-slate-400 text-white'
                    : rank === 3
                    ? 'bg-orange-500 text-white'
                    : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)]';

                return (
                  <button
                    key={day.date_day}
                    type="button"
                    onClick={() => onJumpToDate(day.date_day)}
                    className="group flex w-full items-center gap-3 rounded-xl border border-[var(--qa-border)]/60 bg-[var(--qa-surface-2)]/40 px-3 py-2.5 text-left transition-colors hover:border-[var(--qa-accent)]/50 hover:bg-[var(--qa-surface-2)]"
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${badgeStyle}`}
                    >
                      {rank}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                          {day.date_day}
                        </span>
                        <span className="font-semibold text-[var(--qa-accent)]">
                          {day.msg_count.toLocaleString()} 条
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--qa-surface-2)]">
                        <div
                          className="h-full rounded-full bg-[var(--qa-accent)] transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-[11px] text-[var(--qa-text-muted)]">
                        <span>活跃 {day.active_senders} 人</span>
                        <span>媒体 {day.media_count.toLocaleString()}</span>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--qa-text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--qa-accent)]" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Top 30 Speakers ("群龙王榜") */}
        <div className="rounded-2xl border border-[var(--qa-border)] bg-[var(--qa-surface)] p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-500">
                <Crown className="h-4 w-4" />
              </div>
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--qa-text)]">
                  群龙王榜 (Top 30)
                  <InfoTip text="按历史累计发言条数排序，点击任意成员可打开个人档案。" />
                </h3>
                <p className="text-xs text-[var(--qa-text-muted)]">
                  点击任意群友查看个人档案、历史名片与互动搭子
                </p>
              </div>
            </div>
            <span className="text-xs text-[var(--qa-text-muted)]">
              共展示 {data.top_speakers.length} 位活跃成员
            </span>
          </div>

          {data.top_speakers.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--qa-text-muted)]">暂无发言成员统计</div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {data.top_speakers.map((member, idx) => {
                const rank = idx + 1;
                const pct = Math.max(3, (member.msg_count / topSpeakerMax) * 100);
                const rankBadge =
                  rank === 1
                    ? 'bg-amber-500 text-white'
                    : rank === 2
                    ? 'bg-slate-400 text-white'
                    : rank === 3
                    ? 'bg-orange-500 text-white'
                    : 'bg-[var(--qa-surface-2)] text-[var(--qa-text-secondary)]';

                return (
                  <button
                    key={member.uin}
                    type="button"
                    onClick={() => onOpenMember(member.uin)}
                    className="group flex items-center gap-3 rounded-xl border border-[var(--qa-border)]/70 bg-[var(--qa-surface-2)]/50 p-3 text-left transition-all hover:border-[var(--qa-accent)]/60 hover:bg-[var(--qa-surface-2)]"
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${rankBadge}`}
                    >
                      {rank}
                    </span>
                    <Avatar src={member.avatar_url} name={member.display_name} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-[var(--qa-text)] group-hover:text-[var(--qa-accent)]">
                          {member.display_name}
                        </span>
                        <span className="shrink-0 text-xs font-semibold text-[var(--qa-accent)]">
                          {formatCount(member.msg_count)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--qa-border)]/60">
                        <div
                          className="h-full rounded-full bg-[var(--qa-accent)] transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--qa-text-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="h-3 w-3" />
                          {member.msg_count.toLocaleString()} 条
                        </span>
                        <span>媒体 {member.media_count.toLocaleString()}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
