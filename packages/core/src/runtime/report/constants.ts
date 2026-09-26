import type { ReportSeverity } from './types';
import { chartTypesWhere } from '../../spec/chartDefinitions';

/** Below this, a filled mark is effectively invisible against its background. */
export const MARK_CONTRAST_MIN = 1.5;
/** WCAG AA text contrast minimum (axis/legend labels vs background). */
export const TEXT_CONTRAST_MIN = 4.5;
/** Distinct series beyond this are hard to tell apart by color alone. */
export const MAX_DISTINGUISHABLE_SERIES = 8;
export const DEFAULT_POINT_MARKER_RADIUS = 3.5;
/** Categories beyond this on one axis stop being individually readable. */
export const MAX_READABLE_CATEGORIES = 30;
/** A label that lost more than this share of its characters is no longer useful. */
export const SEVERE_TRUNCATION = 0.5;

export const SEVERITY_RANK: Record<ReportSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Charts that show a single value (literal or aggregate) rather than a data series. */
export const VALUE_CHART_TYPES = chartTypesWhere((definition) => definition.valueChart);
/** Charts that color marks through a continuous (sequential) ramp, not discrete series. */
export const CONTINUOUS_COLOR_TYPES = chartTypesWhere((definition) => definition.continuousColor);
