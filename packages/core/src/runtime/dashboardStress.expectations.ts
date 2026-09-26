import type { StressDiagnosticExpectation } from './stress.coverage';

/**
 * Deliberately fixed-height snapshots of scrollable BI pages. These exact view
 * IDs cannot all fit the chosen canvas; disclosure is required, not optional.
 * This inventory is independent of render/report output and is checked by tests.
 */
const STATIC_LIMITS: Record<string, { clipped: string; invisible?: string }> = {
  'one-view-auto/tile': { clipped: 'total' },
  'three-view-grid-long/tile': { clipped: 'region total mix', invisible: 'total mix' },
  'three-view-grid-long/card': { clipped: 'total mix', invisible: 'total mix' },
  'three-view-grid-long/page': { clipped: 'mix' },
  'six-view-sections-cjk/tile': { clipped: 'regions search sales-range dates trend scatter', invisible: 'search sales-range dates trend scatter' },
  'six-view-sections-cjk/card': { clipped: 'regions search sales-range dates trend scatter', invisible: 'search sales-range dates trend scatter' },
  'six-view-sections-cjk/page': { clipped: 'trend scatter', invisible: 'trend scatter' },
  'six-view-sections-cjk/wide': { clipped: 'trend scatter', invisible: 'scatter' },
  'thirteen-view-kpi-first-many/tile': { clipped: 'region-filter segment-filter revenue orders markets bar-a bar-b trend-a trend-b scatter-a scatter-b pie table', invisible: 'segment-filter revenue orders markets bar-a bar-b trend-a trend-b scatter-a scatter-b pie table' },
  'thirteen-view-kpi-first-many/card': { clipped: 'region-filter segment-filter revenue orders markets bar-a bar-b trend-a trend-b scatter-a scatter-b pie table', invisible: 'segment-filter revenue orders markets bar-a bar-b trend-a trend-b scatter-a scatter-b pie table' },
  'thirteen-view-kpi-first-many/page': { clipped: 'bar-a bar-b trend-a trend-b scatter-a scatter-b pie table', invisible: 'bar-a bar-b trend-a trend-b scatter-a scatter-b pie table' },
  'thirteen-view-kpi-first-many/wide': { clipped: 'bar-a bar-b trend-a trend-b scatter-a scatter-b pie table', invisible: 'bar-b trend-a trend-b scatter-a scatter-b pie table' },
  'six-view-sidebar-empty/tile': { clipped: 'search range dates total empty-bar empty-line', invisible: 'total' },
  'six-view-sidebar-empty/card': { clipped: 'range dates total empty-bar empty-line', invisible: 'total' },
  'six-view-sidebar-empty/page': { clipped: 'empty-bar empty-line' },
  'six-view-sidebar-empty/wide': { clipped: 'empty-line' },
  'twelve-view-auto-page-chrome/tile': { clipped: 'region search range dates k1 k2 b1 b2 l1 l2 s1 s2', invisible: 'search range dates k1 k2 b1 b2 l1 l2 s1 s2' },
  'twelve-view-auto-page-chrome/card': { clipped: 'region search range dates k1 k2 b1 b2 l1 l2 s1 s2', invisible: 'search range dates k1 k2 b1 b2 l1 l2 s1 s2' },
  'twelve-view-auto-page-chrome/page': { clipped: 'b1 b2 l1 l2 s1 s2', invisible: 'b1 b2 l1 l2 s1 s2' },
  'twelve-view-auto-page-chrome/wide': { clipped: 'b1 b2 l1 l2 s1 s2', invisible: 'b2 l1 l2 s1 s2' },
  'heterogeneous-partial/tile': { clipped: 'mix total detail', invisible: 'total detail' },
  'heterogeneous-partial/card': { clipped: 'mix total detail', invisible: 'total detail' },
  'heterogeneous-partial/page': { clipped: 'detail' },
  'heterogeneous-partial/wide': { clipped: 'detail' },
  'zero-match-filter/tile': { clipped: 'filtered literal region', invisible: 'literal region' },
  'zero-match-filter/card': { clipped: 'filtered literal region', invisible: 'literal region' },
  'all-unusable-measure/tile': { clipped: 'unusable total', invisible: 'unusable total' },
  'all-unusable-measure/card': { clipped: 'unusable total', invisible: 'unusable total' },
  'all-unusable-measure/page': { clipped: '', invisible: 'unusable total' },
  'all-unusable-measure/wide': { clipped: '', invisible: 'unusable total' },
};

const ids = (value?: string) => value?.split(' ').filter(Boolean) ?? [];

export function dashboardExpectedLimits(id: string, sizeId: string, viewCount: number, sourceRows: number, theme: 'light' | 'dark') {
  const limits = STATIC_LIMITS[`${id}/${sizeId}`];
  const clippedViews = ids(limits?.clipped);
  const invisibleViews = ids(limits?.invisible);
  const diagnostics: StressDiagnosticExpectation[] = [
    ...clippedViews.map((viewId) => ({
      code: 'view-clipped', viewId, max: 1, required: true,
      reason: 'This exact fixed-height snapshot cannot show the declared scrollable page; a view-specific static-viewport warning is required.',
    })),
    ...clippedViews.map((viewId) => ({
      code: 'text-occluded', viewId, max: 1, maxAffected: sourceRows * 2 + 24,
      reason: 'Text in this explicitly clipped view shares its known page viewport limit; unrelated text overflow in unclipped views remains a failure.',
    })),
    ...invisibleViews.map((viewId) => ({
      code: 'no-visible-marks', viewId, max: 1,
      reason: id === 'all-unusable-measure' ? 'The named measure is deliberately unusable.' : 'The declared view lies below this static viewport; its input count must not masquerade as visible marks.',
    })),
  ];
  if (clippedViews.length) diagnostics.push({
    code: 'text-occluded', scope: 'dashboard-chrome', max: 1, maxAffected: clippedViews.length * 2 + 4,
    reason: 'Page/card chrome below the finite canvas is clipped together with its explicitly enumerated views. Child text does not inherit this allowance.',
  });
  if (!id.startsWith('catalog-') && id !== 'zero-match-filter' && id !== 'invalid-child') diagnostics.push({
    code: 'text-clipped', scope: 'dashboard-chrome', max: 1, maxAffected: viewCount * 2 + 4,
    reason: 'This fixture explicitly supplies long page/card chrome; bounded measured ellipsis is expected, with full text retained in diagnostics.',
  });
  if (id === 'twelve-view-auto-page-chrome' && theme === 'dark') diagnostics.push({
    code: 'low-contrast-text', scope: 'dashboard-chrome', max: 1, maxAffected: 3,
    reason: 'This fixture explicitly pins the light #f8fafc page background in both themes. Dark-theme page title/subtitle and the unframed Region header have insufficient contrast; preserve that explicit setting and require a caller decision.',
  });
  const longBars = id === 'three-view-grid-long' ? ['mix']
    : id === 'thirteen-view-kpi-first-many' ? ['bar-a', 'bar-b']
      : id === 'twelve-view-auto-page-chrome' ? ['b1', 'b2'] : [];
  for (const viewId of longBars) {
    const count = id === 'three-view-grid-long' ? 4 : 36;
    const reason = 'This exact view deliberately uses long category identifiers in a fixed dashboard span; omitted identifying ticks must remain a bounded warning.';
    diagnostics.push(
      { code: 'labels-suppressed', viewId, max: 1, maxAffected: count, details: { role: 'axis-label', reason: 'unreadable' }, reason },
      { code: 'labels-suppressed', viewId, max: 1, maxAffected: count, details: { role: 'axis-label', reason: 'collision' }, reason },
      { code: 'text-clipped', viewId, max: 1, maxAffected: count + 2, reason },
    );
    if (count === 36) diagnostics.push({
      code: 'axis-label-overlap', viewId, max: 1,
      reason: 'This exact 36-category card now retains a readable subset after rotation rather than discarding every label. The companion thinning diagnostic is expected; all source rows and counted omissions remain independently checked.',
    });
  }
  const crowdedLegends = id === 'thirteen-view-kpi-first-many' ? ['trend-a', 'trend-b']
    : id === 'twelve-view-auto-page-chrome' ? ['l1', 'l2'] : [];
  for (const viewId of crowdedLegends) {
    const reason = 'Thirty-six long region names exceed this fixed card’s legend capacity. The overflow cue and exact omitted-name count must be reported, never silently dropped.';
    diagnostics.push(
      { code: 'legend-overflow', viewId, max: 1, reason },
      { code: 'text-clipped', viewId, max: 1, maxAffected: 44, reason },
      { code: 'labels-suppressed', viewId, max: 1, maxAffected: 36, details: { role: 'legend', reason: 'space' }, reason },
    );
  }
  if (id === 'thirteen-view-kpi-first-many') {
    const reason = 'The detail card requests 36 long rows in a static three-row-height view. Unlike its browser counterpart, this snapshot cannot scroll to the omitted rows.';
    diagnostics.push(
      { code: 'unrepresented-data', viewId: 'table', max: 1, reason },
      { code: 'text-clipped', viewId: 'table', max: 1, maxAffected: 36, reason },
      { code: 'labels-suppressed', viewId: 'table', max: 1, maxAffected: 72, details: { role: 'data-label', reason: 'static-viewport' }, reason },
    );
  }
  if (id === 'all-unusable-measure' && sizeId === 'tile') {
    const reason = 'All numeric measures are deliberately unusable, while four known category slots and the series legend are retained. This empty tile may thin two category ticks; its no-visible-marks and unrepresented-data diagnostics remain required.';
    diagnostics.push(
      { code: 'axis-label-overlap', viewId: 'unusable', max: 1, reason },
      { code: 'labels-suppressed', viewId: 'unusable', max: 1, maxAffected: 2, details: { role: 'axis-label', reason: 'collision' }, reason },
    );
  }
  return { clippedViews, invisibleViews, diagnostics };
}
