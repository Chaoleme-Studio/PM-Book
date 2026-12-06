import type Highcharts from 'highcharts';

export const PM_PALETTE_LIGHT = [
  '#3B5BDB', // Royal Indigo (--accent)
  '#6366F1', // Soft Periwinkle Indigo
  '#7C3AED', // Calm Iris Violet (--violet)
  '#2563EB', // Clear Cobalt Blue
  '#64748B', // Architectural Cool Slate (--slate)
  '#0284C7', // Mist Sky Blue
  '#8B5CF6', // Muted Lavender
  '#94A3B8', // Soft Silver-Slate
];

export const PM_PALETTE_DARK = [
  '#6384FF', // Royal Indigo (--accent dark)
  '#818CF8', // Soft Periwinkle Indigo
  '#A78BFA', // Calm Iris Violet (--violet dark)
  '#60A5FA', // Clear Cobalt Blue
  '#94A3B8', // Architectural Cool Slate (--slate dark)
  '#38BDF8', // Mist Sky Blue
  '#C4B5FD', // Muted Lavender
  '#64748B', // Muted Slate
];

/**
 * Low-glare tonal surface palette for Treemap tiles, matching InboxView & MeetingsView's
 * soft indigo / violet / slate pill & card surfaces with uniform readable ink.
 */
export const PM_TREEMAP_LIGHT = [
  '#D6E0FF', // Soft Royal Indigo surface
  '#E5DEFF', // Soft Iris Violet surface
  '#D4E8FF', // Soft Cobalt Sky surface
  '#E2E8F0', // Cool Slate surface
  '#E0E7FF', // Soft Periwinkle surface
  '#CFE9FA', // Soft Mist Blue surface
  '#EDE9FE', // Soft Lavender surface
  '#CBD5E1', // Muted Silver-Slate surface
];

export const PM_TREEMAP_DARK = [
  '#243366', // Deep Indigo surface
  '#33275B', // Deep Iris Violet surface
  '#1F395C', // Deep Cobalt Sky surface
  '#273142', // Deep Slate surface
  '#2B3463', // Deep Periwinkle surface
  '#1D3B52', // Deep Mist Blue surface
  '#3A2D60', // Deep Lavender surface
  '#334155', // Muted Slate surface
];

export function getChartPalette(theme: 'light' | 'dark'): string[] {
  return theme === 'dark' ? PM_PALETTE_DARK : PM_PALETTE_LIGHT;
}

export function getTreemapPalette(theme: 'light' | 'dark'): string[] {
  return theme === 'dark' ? PM_TREEMAP_DARK : PM_TREEMAP_LIGHT;
}

export function getChartTokens(theme: 'light' | 'dark') {
  const isDark = theme === 'dark';
  return {
    isDark,
    palette: getChartPalette(theme),
    treemapPalette: getTreemapPalette(theme),
    treemapNeutral: isDark ? '#232833' : '#ECEFF4',
    textPrimary: isDark ? '#EEF1F6' : '#111827',
    textSecondary: isDark ? '#A8B0BE' : '#4B5563',
    textMuted: isDark ? '#7C8493' : '#6B7280',
    gridLine: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
    border: isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(15, 23, 42, 0.11)',
    tooltipBg: isDark ? '#171A21' : '#FFFFFF',
    accent: isDark ? '#6384FF' : '#3B5BDB',
    ok: isDark ? '#2DD4BF' : '#0D9488',
    warn: isDark ? '#FBBF24' : '#D97706',
    danger: isDark ? '#F87171' : '#DC2626',
    neutral: isDark ? '#64748B' : '#94A3B8',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  };
}

/**
 * Base Highcharts options enforcing PM Book's unified restrained aesthetic
 * across Light & Dark themes (zero rainbow clutter, crisp hairlines, no watermark).
 */
export function createBaseChartOptions(theme: 'light' | 'dark', height = 240): Highcharts.Options {
  const t = getChartTokens(theme);
  return {
    credits: { enabled: false },
    accessibility: { enabled: false },
    colors: t.palette,
    chart: {
      backgroundColor: 'transparent',
      height,
      spacing: [10, 10, 10, 10],
      style: {
        fontFamily: t.fontFamily,
        fontSize: '12px',
      },
      animation: { duration: 220 },
    },
    title: { text: undefined },
    subtitle: { text: undefined },
    legend: {
      itemStyle: {
        color: t.textSecondary,
        fontSize: '11.5px',
        fontWeight: '500',
      },
      itemHoverStyle: {
        color: t.textPrimary,
      },
      symbolRadius: 3,
      symbolHeight: 9,
      symbolWidth: 9,
    },
    tooltip: {
      backgroundColor: t.tooltipBg,
      borderColor: t.border,
      borderRadius: 6,
      borderWidth: 1,
      shadow: false,
      style: {
        color: t.textPrimary,
        fontSize: '12px',
      },
    },
    xAxis: {
      lineColor: t.gridLine,
      tickColor: t.gridLine,
      labels: {
        style: {
          color: t.textMuted,
          fontSize: '11px',
        },
      },
    },
    yAxis: {
      gridLineColor: t.gridLine,
      gridLineDashStyle: 'Dash',
      title: { text: undefined },
      labels: {
        style: {
          color: t.textMuted,
          fontSize: '11px',
        },
      },
    },
  };
}

/**
 * Unified restrained status colors aligned to PM Book semantic tokens.
 */
export function getStatusChartColor(status: string, theme: 'light' | 'dark'): string {
  const t = getChartTokens(theme);
  const map: Record<string, string> = {
    进行中: t.accent,
    已完成: t.ok,
    已阻塞: t.danger,
    待反馈: t.warn,
    待确认: theme === 'dark' ? '#A78BFA' : '#7C3AED',
    待梳理: t.neutral,
    未开始: theme === 'dark' ? '#475569' : '#CBD5E1',
    已搁置: theme === 'dark' ? '#64748B' : '#94A3B8',
    已终止: theme === 'dark' ? '#B91C1C' : '#991B1B',
  };
  return map[status] ?? t.neutral;
}
