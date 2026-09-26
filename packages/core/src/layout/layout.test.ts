import { describe, expect, it } from 'vitest';
import { computeFrame, MIN_VIABLE_PLOT_SIZE } from './frame';
import { lightTheme } from '../theme';
import type { Insets } from '../types';

const padding: Insets = { top: 8, right: 8, bottom: 8, left: 8 };

describe('layout/computeFrame', () => {
  it('returns the padded rect when nothing is reserved', () => {
    const f = computeFrame({ width: 400, height: 300, padding, font: lightTheme.font });
    expect(f.plot).toEqual({ x: 8, y: 8, width: 384, height: 284 });
  });

  it('reserves space for a title above the plot', () => {
    const f = computeFrame({
      width: 400,
      height: 300,
      padding,
      font: lightTheme.font,
      title: { text: 'Revenue' },
    });
    expect(f.titleRect).toBeDefined();
    expect(f.plot.y).toBeGreaterThan(8);
    expect(f.plot.height).toBeLessThan(284);
  });

  it('reserves left gutter for the y axis and bottom for the x axis', () => {
    const f = computeFrame({
      width: 400,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar'] },
      yAxis: { show: true, labels: ['0', '5,000', '10,000'] },
    });
    expect(f.plot.x).toBeGreaterThan(8); // y-axis gutter
    expect(f.plot.y + f.plot.height).toBeLessThan(292); // x-axis gutter
  });

  it('positions legend items and reserves a band', () => {
    const f = computeFrame({
      width: 500,
      height: 300,
      padding,
      font: lightTheme.font,
      legend: {
        position: 'bottom',
        items: [
          { label: 'West', color: '#f00' },
          { label: 'East', color: '#0f0' },
        ],
      },
    });
    expect(f.legendRect).toBeDefined();
    expect(f.legendItems).toHaveLength(2);
    expect(f.plot.height).toBeLessThan(284); // band reserved at the bottom
  });

  it('never produces a negative plot size when crowded', () => {
    const f = computeFrame({
      width: 60,
      height: 50,
      padding,
      font: lightTheme.font,
      title: { text: 'Tiny', subtitle: 'really small' },
      xAxis: { show: true, labels: ['a'], title: 'x' },
      yAxis: { show: true, labels: ['100000'], title: 'y' },
    });
    expect(f.plot.width).toBeGreaterThanOrEqual(0);
    expect(f.plot.height).toBeGreaterThanOrEqual(0);
  });

  it('keeps category labels flat when they fit', () => {
    const f = computeFrame({
      width: 800,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar', 'Apr'] },
    });
    expect(f.xLabelAngle).toBe(0);
  });

  it('auto-rotates categorical labels to 45° when they would not fit', () => {
    const cats = Array.from({ length: 12 }, (_, i) => `Quarterly region ${i}`);
    const f = computeFrame({
      width: 320,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels: cats },
    });
    expect(f.xLabelAngle).toBe(45);
    expect(f.plot.height).toBeGreaterThan(0); // diagonal gutter still leaves room
  });

  it('does not auto-rotate edge-anchored (time/linear) labels', () => {
    const cats = Array.from({ length: 12 }, (_, i) => `2024-0${i}`);
    const f = computeFrame({
      width: 320,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels: cats, edgeAnchored: true },
    });
    expect(f.xLabelAngle).toBe(0);
  });

  it('honors an explicit labelAngle and reserves a taller gutter than flat', () => {
    const labels = ['Northwest', 'Southwest', 'Northeast', 'Southeast'];
    const flat = computeFrame({
      width: 800,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels, labelAngle: 0 },
    });
    const vert = computeFrame({
      width: 800,
      height: 300,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels, labelAngle: 90 },
    });
    expect(vert.xLabelAngle).toBe(90);
    expect(vert.plot.height).toBeLessThan(flat.plot.height);
  });

  it('resolves comfortable density for large frames and keeps legacy geometry unchanged', () => {
    const f = computeFrame({
      width: 800,
      height: 400,
      padding,
      font: lightTheme.font,
      title: { text: 'Revenue', subtitle: 'By region' },
      legend: {
        position: 'right',
        items: [
          { label: 'West', color: '#f00' },
          { label: 'East', color: '#0f0' },
          { label: 'North', color: '#00f' },
        ],
      },
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar'], title: 'Month' },
      yAxis: { show: true, labels: ['0', '5,000', '10,000'], title: 'Revenue' },
    });

    expect(f.density).toBe('comfortable');
    expect(f.dropped).toEqual([]);
    expect({
      plot: f.plot,
      titleRect: f.titleRect,
      subtitleRect: f.subtitleRect,
      legendRect: f.legendRect,
      legendItems: f.legendItems,
      xLabelAngle: f.xLabelAngle,
      xLabelMaxWidth: f.xLabelMaxWidth,
      legendLabelMaxWidth: f.legendLabelMaxWidth,
    }).toEqual({
      plot: { x: 77, y: 65, width: 647, height: 272 },
      titleRect: { x: 8, y: 8, width: 784, height: 22 },
      subtitleRect: { x: 8, y: 30, width: 784, height: 15 },
      legendRect: { x: 736, y: 57, width: 56, height: 335 },
      legendItems: [
        { label: 'West', color: '#f00', x: 740, y: 61, width: 42 },
        { label: 'East', color: '#0f0', x: 740, y: 82, width: 42 },
        { label: 'North', color: '#00f', x: 740, y: 103, width: 48 },
      ],
      xLabelAngle: 0,
      xLabelMaxWidth: 647,
      legendLabelMaxWidth: 31,
    });
    // Derived from a float text measurement, so compare with tolerance.
    expect(f.yLabelMaxWidth).toBeCloseTo(36.3, 6);
  });

  it('resolves compact density for small frames', () => {
    const f = computeFrame({
      width: 240,
      height: 160,
      padding,
      font: lightTheme.font,
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar'] },
      yAxis: { show: true, labels: ['0', '5,000', '10,000'] },
    });

    expect(f.density).toBe('compact');
  });

  it('fits compact chrome without shrinking text', () => {
    const input = {
      width: 240,
      height: 160,
      padding,
      font: lightTheme.font,
      title: { text: 'Revenue' },
    };
    const frame = computeFrame(input);
    expect(frame.density).toBe('compact');
    expect(frame.titleRect?.height).toBe(Math.round(lightTheme.font.size.title * 1.35));
    expect(frame.plot.y - (frame.titleRect!.y + frame.titleRect!.height)).toBe(8);
  });

  it('bounds a crowded horizontal legend and accounts for every omitted entry', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      label: `Region ${i}`,
      color: '#000',
    }));
    const frame = computeFrame({
      width: 380,
      height: 260,
      padding,
      font: lightTheme.font,
      legend: { position: 'bottom', items },
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar'] },
      yAxis: { show: true, labels: ['0', '100'] },
    });
    expect(frame.legendRect).toBeDefined();
    expect(frame.dropped).not.toContain('legend');
    expect(frame.legendOverflow).toBeGreaterThan(0);
    expect(frame.legendItems!.length + frame.legendOverflow).toBe(items.length);
    expect(frame.legendOverflowRect!.width).toBeGreaterThan(0);
    expect(frame.plot.height).toBeGreaterThan(100);
    const chip = frame.legendOverflowRect!;
    expect(chip.x + chip.width).toBeLessThanOrEqual(frame.width - padding.right);
    for (const item of frame.legendItems!) {
      expect(item.x + item.width).toBeLessThanOrEqual(frame.width - padding.right);
    }
  });

  it('caps both value-axis gutters rather than collapsing a dual-axis plot', () => {
    const labels = ['An unusually long formatted currency value that should be shortened'];
    const frame = computeFrame({
      width: 380,
      height: 260,
      padding,
      font: lightTheme.font,
      yAxis: { show: true, labels },
      y2Axis: { show: true, labels },
    });
    expect(frame.plot.width).toBeGreaterThan(100);
    expect(frame.y2LabelMaxWidth).toBeGreaterThan(0);
    expect(frame.y2LabelMaxWidth).toBeLessThan(380 * 0.35);
  });

  it('drops subtitle before lower-priority chrome when that restores viability', () => {
    const f = computeFrame({
      width: 120,
      height: 120,
      padding,
      font: lightTheme.font,
      title: { text: 'T', subtitle: 'S' },
      xAxis: { show: true, labels: ['A', 'B', 'C'] },
      yAxis: { show: true, labels: ['0', '10000'] },
    });

    expect(f.dropped).toEqual(['subtitle']);
    expect(f.subtitleRect).toBeUndefined();
    expect(f.titleRect).toBeDefined();
    expect(f.plot.height).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
  });

  it('drops axis title reservations after subtitle when needed', () => {
    const f = computeFrame({
      width: 120,
      height: 120,
      padding,
      font: lightTheme.font,
      title: { text: 'T' },
      xAxis: { show: true, labels: ['A', 'B', 'C'], title: 'X' },
      yAxis: { show: true, labels: ['0', '10000'], title: 'Y' },
    });

    expect(f.dropped).toEqual(['axis-titles']);
    expect(f.titleRect).toBeDefined();
    expect(f.plot.height).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
  });

  it('drops the legend after axis titles and before title', () => {
    const f = computeFrame({
      width: 120,
      height: 120,
      padding,
      font: lightTheme.font,
      title: { text: 'T' },
      legend: {
        position: 'bottom',
        items: Array.from({ length: 10 }, (_, i) => ({
          label: `Very long series ${i}`,
          color: '#000',
        })),
      },
      xAxis: { show: true, labels: ['A', 'B', 'C'] },
      yAxis: { show: true, labels: ['0', '10000'] },
    });

    expect(f.dropped).toEqual(['legend']);
    expect(f.legendRect).toBeUndefined();
    expect(f.legendItems).toBeUndefined();
    expect(f.titleRect).toBeDefined();
    expect(f.plot.height).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
  });

  it('drops the title last when no lower-priority chrome remains', () => {
    const f = computeFrame({
      width: 120,
      height: 90,
      padding,
      font: lightTheme.font,
      title: { text: 'T' },
      xAxis: { show: true, labels: ['A', 'B', 'C'] },
      yAxis: { show: true, labels: ['0', '10000'] },
    });

    expect(f.dropped).toEqual(['title']);
    expect(f.titleRect).toBeUndefined();
    expect(f.plot.height).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
  });

  it('keeps marks alive at 240×160 with crowded chrome', () => {
    const f = computeFrame({
      width: 240,
      height: 160,
      padding,
      font: lightTheme.font,
      title: { text: 'Revenue', subtitle: 'By region' },
      legend: {
        position: 'bottom',
        items: Array.from({ length: 6 }, (_, i) => ({ label: `Series ${i}`, color: '#000' })),
      },
      xAxis: { show: true, labels: ['Jan', 'Feb', 'Mar', 'Apr'], title: 'Month' },
      yAxis: { show: true, labels: ['0', '5,000', '10,000'], title: 'Revenue' },
    });

    expect(f.plot.width).toBeGreaterThan(0);
    expect(f.plot.height).toBeGreaterThan(0);
    expect(f.plot.width).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
    expect(f.plot.height).toBeGreaterThanOrEqual(MIN_VIABLE_PLOT_SIZE);
  });
});
