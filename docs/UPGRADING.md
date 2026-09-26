# Upgrading

## Public API curation and `graphein/internal`

The root `graphein` entry point is now curated for chart authoring,
validation/repair, analysis, rendering, formatting, scales, colors, themes, and
selection state. Renderer plumbing moved to the unstable `graphein/internal`
subpath. That subpath is intended for Graphein leaf packages and advanced
integrations, and is not covered by semver.

Moved root names:

`aggregateDashboardReports`, `animate`, `AnimateOptions`, `AnimationHandle`, `applyA11y`,
`applyPick`, `arc`, `ArcOptions`, `area`, `AreaOptions`, `AreaPoint`,
`autoInsightAnnotations`, `AxisInput`, `BackingSize`, `backOut`, `BinLayout`, `bounceOut`,
`boxesOverlap`, `buildCartesianInteraction`, `buildCartesianModel`, `buildComboModel`,
`buildDataTableFallback`, `buildFacetModels`, `buildHistogramModel`, `BuildOptions`,
`CanvasLayer`, `CanvasPillStyle`, `CanvasTextCmd`, `CARTESIAN_TYPES`, `CartesianChartSpec`,
`CartesianInteractionBuilder`, `cartesianInteractionBuilders`, `CartesianModel`,
`CartesianRenderer`, `cartesianRenderers`, `ChartSummary`, `chartTitleText`,
`checkExpression`, `clamp01`, `ComboAxisModel`, `ComboLayerModel`, `ComboModel`,
`ComboSide`, `compileExpression`, `compilePredicate`, `computeBackingSize`, `computeBins`,
`computeFrame`, `ControllerSelect`, `createDiv`, `createInspector`, `createRoughPen`,
`cubicIn`, `cubicInOut`, `cubicOut`, `Curve`, `curveCatmullRom`, `curveLinear`,
`curveMonotoneX`, `curveStep`, `curveStepAfter`, `curveStepBefore`, `CustomRenderer`,
`customRenderers`, `DashboardCell`, `DashboardPlacementOptions`, `DebugViewDeps`,
`DebugViewResult`, `DEFAULT_ENTRANCE_DURATION`, `DEFAULT_ROUGH_STYLE`,
`DEFAULT_UPDATE_DURATION`, `defaultSpan`, `dependentParams`, `DIM_ALPHA`,
`drawAnnotationLabels`, `drawAnnotations`, `drawAxesUnderlay`, `drawDebugCanvas`,
`drawFacet`, `drawLegend`, `drawOverlay`, `drawTitle`, `drawTrendlineLabels`,
`drawTrendlines`, `DroppedChrome`, `EasingFunction`, `easings`, `elasticOut`, `ellipsize`,
`Emphasis`, `ensureSketchFont`, `EntranceContext`, `expoInOut`, `expoOut`,
`FACETABLE_TYPES`, `FacetLayout`, `FacetPanel`, `facetReport`, `fillParentStyle`,
`FillStyle`, `fitLabel`, `fontString`, `Frame`, `FrameDensity`, `FrameInput`,
`FUNCTION_NAMES`, `getDevicePixelRatio`, `HachureSegment`, `hashString`,
`HistogramBinDatum`, `HistogramModel`, `Hover`, `inheritInto`, `Inspector`,
`InspectorOptions`, `InteractionController`, `InteractionModel`, `interpolateArray`,
`interpolateNumber`, `interpolateNumberArray`, `interpolateObject`, `isBrowser`,
`isFaceted`, `isNumberFormat`, `isSlicerType`, `keyFields`, `labelBox`, `LabelLedger`,
`LabelRecord`, `LabelRole`, `labelsOverlap`, `LegendHitRegion`, `LegendItem`,
`legendSwatchWidth`, `LegendSymbol`, `line`, `linear`, `LineOptions`, `MarkOptions`,
`MAX_BACKING_STORE_AREA`, `MAX_BACKING_STORE_SIDE`, `measureContentSize`, `measureText`,
`mergeRenderEvidence`, `MIN_VIABLE_PLOT_SIZE`, `monotoneXTangents`, `mulberry32`,
`NO_PADDING`, `OverlayTextOpts`, `overlayTextToCanvasCmd`, `paintCanvasText`,
`paintLegendSwatch`, `parseNumberFormat`, `PathSink`, `placeViews`, `polygonHachureLines`,
`PositionedLegendItem`, `prefersReducedMotion`, `quadIn`, `quadInOut`, `quadOut`,
`recordCanvasLabel`, `recordDomLabels`, `recordLabel`, `relativeLuminance`, `RenderContext`,
`renderDebugView`, `repairReport`, `resolveCurve`, `resolveDashboardLayout`,
`resolveDashboardSections`, `ResolvedEntrance`, `ResolvedLayout`, `ResolvedSeries`,
`ResolvedSketch`, `resolveEmphasis`, `resolveEntrance`, `resolveFilterValues`,
`resolveInsightOptions`, `resolveSketch`, `resolveUpdate`, `Rng`, `rotatePoint`,
`RoughContext`, `RoughPen`, `RoughStyle`, `roundedRect`, `sampleArc`, `scopeViewDiagnostic`,
`SectionPlan`, `SelectConfig`, `serializeSpec`, `seriesColorDomain`, `setMeasureContext`,
`setStyle`, `SharedScales`, `sinInOut`, `SKETCH_FONT_FAMILY`, `SKETCH_FONT_NAME`,
`slicerParamName`, `SPEC_ATTR`, `specFields`, `SR_ONLY_STYLE`, `stripCellHeight`,
`stripData`, `summarizeChart`, `SuppressedLabel`, `Surface`, `TextMetricsLite`, `Tick`,
`TICK_SIZE`, `TitleInput`, `Tooltip`, `TooltipContent`, `tooltipEnabled`, `TooltipRow`,
`truncateTo`, `TYPE_ATTR`, `UpdateContext`, `WiredView`, `wireViews`, `XKind`, `XModel`,
`YModel`.

