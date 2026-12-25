// Generated from the spec types by scripts/gen-schema.mjs. Do not edit: run `npm run gen:schema`.

/** Every object in a spec with its properties and their types. See ./shape.ts for the notation. */
export const SPEC_SHAPE = `AggregateTransform [AggregateOp]:aggregate! [s]:groupby
AggregateOp =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:op! s:field,as!
BinTransform s:bin! s|[s]2:as! n:maxbins,step [n]2:extent b:nice
FilterTransform @FilterPredicate:filter!
FilterPredicate. s:field,contains *:equals,ne [*]:oneOf [n|s|0]2:range n|s:gt,gte,lt,lte b:valid [@FilterPredicate]:and,or @FilterPredicate:not
FoldTransform [s]:fold! [s]2:as
TimeUnitTransform =year/quarter/month/week/day/hour/minute/second/quarterName/monthName/weekday/dayOfMonth/hourOfDay:timeUnit! s:field!,as! b:utc
CalculateTransform s:calculate!,as!
SortTransform SortKey|[SortKey]:sort!
SortKey s:field! =ascending/descending:order
LimitTransform n:limit! [s]:groupby
TopTransform n:top! s:field!,by =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:op s|=false:other [s]:groupby
WindowTransform [WindowOp]:window! [s]:groupby SortKey|[SortKey]:sort
WindowOp =cumsum/movingAverage/rank/denseRank/rowNumber/lag/lead/delta/pctChange/share:op! s:field,as! n|[n]2:frame n:offset
PivotTransform s:pivot!,value! [s]:groupby! =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:op
LookupTransform s:lookup! LookupSource:from! [s]:as
LookupSource [*]:data! s:key! [s]:fields!
ImputeTransform s:impute!,key! [s]:groupby =value/previous/linear/mean:method n|s|b|0:value
DensityTransform s:density! [s]:groupby n:bandwidth,steps [n]2:extent [s]2:as
ParseTransform *:parse!
ThemeInput. s:base,name b:dark ThemeColorsOverrides:color ThemeFontOverrides:font ThemeSpacingOverrides:spacing ThemeRadiiOverrides:radius ThemeStrokesOverrides:stroke
ThemeColorsOverrides s:background,surface,text,textMuted,axis,grid,border,accent,positive,negative [s]:palette
ThemeFontOverrides s:family ThemeFontSizesOverrides:size ThemeFontWeightsOverrides:weight
ThemeFontSizesOverrides n:tiny,small,base,large,title
ThemeFontWeightsOverrides n:normal,medium,bold
ThemeSpacingOverrides n:xs,sm,md,lg,xl
ThemeRadiiOverrides n:sm,md,lg
ThemeStrokesOverrides n:thin,base,thick
LocaleConfig s:tag *:words
Dimensions n:width,height b:autoResize
TitleConfig s:text,subtitle =left/center/right:align
LegendConfig b:show,interactive =top/right/bottom/left:position s:title,param
TooltipConfig b:show,focus
AxesConfig AxisConfig:x,y,y2
AxisConfig b:show,grid,labels s:title,format n:ticks,labelAngle [n|s]:tickValues
AnimationConfig b:enabled n:duration s:easing
Insets n:top,right,bottom,left
SketchConfig n:roughness,bowing,hachureGap,hachureAngle,strokeWidth,seed =hachure/solid/cross-hatch:fillStyle b:font
DebugConfig [=preview/spec/data/validation/report/summary]:sections n:rows
SelectionParam s:name! SelectionDef:select! @SelectionValue:value
SelectionDef =point/interval:type! =click/hover:on [s]:fields b:toggle =all/none:empty
PointSelection =point:kind! [s]:fields! [[*]]:tuples!
SetSelection =set:kind! s:field! [*]:values!
RangeSelection =range:kind! s:field! n|s:min,max b:maxExclusive
TextSelection =text:kind! s:field!,query!
HighlightConfig s:param!
FilterClause. s:param!
LiteralPredicate. s:field,contains *:equals [*]:oneOf [n|s]2:range
FieldDef s:field!,title,format =quantitative/temporal/ordinal/nominal:type =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:aggregate ScaleConfig:scale
ScaleConfig =linear/log/sqrt/pow/symlog/time/band/point:type [n]2|[s]:domain b:nice,zero,clamp,reverse n:padding,base,exponent,constant
DataLabels b:show,totals =value/percent/series/series-value:content =all/last/ends/extremes:points =auto/inside/outside:placement s:format
Annotation =line/band/zone/point:type =x/y:axis =left/right:scale n|s|d:value,from,to,x,y n:markerRadius,strokeWidth,fillOpacity s:label,color [n]:strokeDash =start/middle/end:labelPosition
InsightOptions b:max,min,outliers
TrendlineConfig =linear/polynomial/exponential/logarithmic/power/loess/movingAverage:method n:degree,span,window,forecast,strokeWidth b|n:confidence b:groupBy,label s:color [n]:strokeDash
ZoomConfig b:fitY,wheel s:param
FacetConfig s:field!,format n:columns =ascending/descending/none:sort =outer/all:axes =shared/independent:yScale
combo.encoding FieldDef:x!
ComboLayer =line/bar/area/scatter:mark! ComboLayer.encoding:encoding! =left/right:axis =linear/monotone/step/stepBefore/stepAfter/catmullRom:curve b:points,area,stack n:cornerRadius s:name,color
ComboLayer.encoding FieldDef:y!,series
histogram.encoding FieldDef:x!,series
HistogramBin n:maxbins,step [n]2:extent b:nice
PieLabels b:show =inside/outside/auto:placement =percent/value/category/category-percent/category-value:content n:minShare =slice/muted:connector
heatmap.labels s:format
ValueRef. s:field! =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:aggregate
kpi.sparkline s:field b:markers
KpiComparison s:label!,format,amountFormat @ValueRef:delta!,amount b:invert
gauge.bands n:to! s:color
TableColumn s:field!,title,format,prefix,suffix,group =quantitative/temporal/ordinal/nominal:type =left/center/right:align n:width @ConditionalFormat:conditionalFormat =sign/parens/red/parens-red:negativeStyle b:hidden,sortable,wrap =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last/false:total b|TableSparkline:sparkline
ConditionalFormat.0 =colorScale:type! s:scheme [n]2:domain n:midpoint b:diverging =background/text:target
ConditionalFormat.1 =bar:type! s:color,negativeColor [n]2:domain =zero/min:baseline b:showValue
ConditionalFormat.2 =icon:type! =arrows/triangles/dots/trafficLights:set [IconRule]:rules =left/right:position
IconRule =gt/gte/lt/lte/eq/ne/between:when! n:value!,to s:icon,color
ConditionalFormat.3 =rules:type! [ValueRule]:rules!
ValueRule =gt/gte/lt/lte/eq/ne/between:when! n|s:value! n:to s:background,color,icon =bold/normal:weight
TableSparkline =line/area/bar:type s:color =row/column:domain
table.sort s:field! =asc/desc:order
table.totals s:label
MatrixValueDef s:field!,label,format,prefix,suffix =sum/mean/avg/min/max/range/count/countDistinct/median/mode/stdev/variance/p10/p25/p75/p90/p95/p99/first/last:op! @ConditionalFormat:conditionalFormat =sign/parens/red/parens-red:negativeStyle =value/percentOfRow/percentOfColumn/percentOfTotal:showAs
MatrixSort =value/label/data:by n:valueIndex =asc/desc:order [s|n]:values
dashboard s:type!,subtitle,background [*]:data [@Transform]:transform @ThemeInput:theme s|LocaleConfig:locale s|TitleConfig:title Dimensions:dimensions [SelectionParam]:params DashboardLayout:layout [DashboardView]:views! [InteractionLink]|=auto/none:interactions b:filterBar
DashboardLayout n:cols,rowHeight,gap,maxWidth,padding [DashboardLayout.breakpoints]:breakpoints =top/inline:navigators [DashboardSection]:sections =auto/kpi-first/sidebar:preset =compact/standard/comfortable:density
DashboardLayout.breakpoints n:maxWidth!,cols!
DashboardSection s:id,title,subtitle,background [s]:views! n:cols,rowHeight b:collapsed
DashboardView s:id!,title,subtitle,background,accent *:spec! n:x,y,w,h b:frame =none/standard:padding [DashboardResponsiveSpan]:responsive =auto/none/source/target:interact
DashboardResponsiveSpan n:maxWidth!,w,h b:hidden
InteractionLink s:source! s|[s]|=*:target! =highlight/filter/none:as [s]:fields
_ s:type,description,background [*]:data [@Transform]:transform @ThemeInput:theme s|LocaleConfig:locale s|[s]|{s}:palette Dimensions:dimensions s|TitleConfig:title TooltipConfig|b:tooltip AxesConfig:axes AnimationConfig|b:animation Insets:padding b|SketchConfig:sketch b|DebugConfig:debug [SelectionParam]:params HighlightConfig|[HighlightConfig]:highlight [@FilterClause]:filter
line <_ s:type! LegendConfig|b:legend line.encoding:encoding! =linear/monotone/step/stepBefore/stepAfter/catmullRom:curve b:points,area b|DataLabels:labels [Annotation]:annotations b|InsightOptions:insights b|TrendlineConfig:trendline b|ZoomConfig:zoom FacetConfig:facet
area <_ s:type! LegendConfig|b:legend area.encoding:encoding! =linear/monotone/step/stepBefore/stepAfter/catmullRom:curve b|=normalize:stack b|DataLabels:labels [Annotation]:annotations b|InsightOptions:insights b|TrendlineConfig:trendline b|ZoomConfig:zoom FacetConfig:facet
bar <_ s:type!,scheme LegendConfig|b:legend bar.encoding:encoding! =vertical/horizontal:orientation b|=normalize:stack b:group =ascending/descending/none:sort n:midpoint,cornerRadius b|DataLabels:labels [Annotation]:annotations b|InsightOptions:insights FacetConfig:facet
scatter <_ s:type!,scheme LegendConfig|b:legend scatter.encoding:encoding! n:midpoint b|DataLabels:labels [Annotation]:annotations b|TrendlineConfig:trendline b|ZoomConfig:zoom FacetConfig:facet
combo <_ s:type! LegendConfig|b:legend combo.encoding:encoding! [ComboLayer]:layers! [Annotation]:annotations
histogram <_ s:type!,color LegendConfig|b:legend histogram.encoding:encoding! HistogramBin:bin b:density,cumulative,stack n:cornerRadius [Annotation]:annotations
pie <_ s:type! LegendConfig|b:legend pie.encoding:encoding! b|n:donut =ascending/descending/data:sort b|PieLabels:labels
heatmap <_ s:type!,scheme LegendConfig|b:legend heatmap.encoding:encoding! n:midpoint heatmap.labels|b:labels
funnel <_ s:type! LegendConfig|b:legend funnel.encoding:encoding! b:labels =first/previous:percent
kpi <_ s:type!,label,format,deltaFormat,unit,color LegendConfig|b:legend @ValueRef:value!,delta kpi.sparkline|b:sparkline [KpiComparison]:comparisons =start/center/end:align =above/below:labelPosition
treemap <_ s:type!,scheme LegendConfig|b:legend treemap.encoding:encoding! b:labels
gauge <_ s:type!,label,format,valueLabel,compareLabel,trackLabel b:legend @ValueRef:value!,target,compare n:min,max! [gauge.bands]:bands
bullet <_ s:type!,label,format LegendConfig|b:legend @ValueRef:value!,target n:min,max [n]:ranges
calendarHeatmap <_ s:type!,scheme LegendConfig|b:legend calendarHeatmap.encoding:encoding!
waterfall <_ s:type!,totalLabel,increaseColor,decreaseColor,totalColor LegendConfig|b:legend waterfall.encoding:encoding! [s]:totals b:showTotal,labels n:cornerRadius
slope <_ s:type!,format LegendConfig|b:legend slope.encoding:encoding! b:labels,colorByChange
dumbbell <_ s:type!,format LegendConfig|b:legend dumbbell.encoding:encoding! b:labels =ascending/descending/gap:sort
table <_ s:type! LegendConfig|b:legend [TableColumn]:columns table.sort:sort =comfortable/standard/compact:density table.totals|b:totals b:striped,stickyHeader =horizontal/vertical/both/none:gridlines n:frozenColumns s|[s]:selectBy
matrix <_ s:type! LegendConfig|b:legend [s]:rows!,columns [MatrixValueDef]:values! b:subtotals,grandTotals =top/bottom:subtotalPosition n:expandDepth =comfortable/standard/compact:density MatrixSort:columnSort,rowSort =horizontal/vertical/both/none:gridlines
box <_ s:type! LegendConfig|b:legend box.encoding:encoding! =tukey/minMax:whisker b:outliers [Annotation]:annotations FacetConfig:facet
violin <_ s:type! LegendConfig|b:legend violin.encoding:encoding! =box/quartiles/none:inner n:bandwidth b:points [Annotation]:annotations FacetConfig:facet
sankey <_ s:type! LegendConfig|b:legend sankey.encoding:encoding! n:nodeWidth,nodePadding b:nodeValues
network <_ s:type! LegendConfig|b:legend network.encoding:encoding! =force/circular:layout b:labels,directed =degree/value/fixed:nodeSize
choropleth <_ s:type!,featureId,scheme LegendConfig|b:legend *:geo! choropleth.encoding:encoding! =mercator/equirectangular/albers/identity:projection n:midpoint n|[n]:bins
radar <_ s:type!,format LegendConfig|b:legend radar.encoding:encoding! n:min,max,levels =polygon/circle:grid b:fill,points
gantt <_ s:type! LegendConfig|b:legend gantt.encoding:encoding! =data/start/end/duration:sort b:labels n:cornerRadius [Annotation]:annotations
sunburst <_ s:type!,format LegendConfig|b:legend [s]:levels! sunburst.encoding:encoding! n:innerRadius b:labels =value/data:sort
candlestick <_ s:type!,increaseColor,decreaseColor,format LegendConfig|b:legend candlestick.encoding:encoding! =candle/ohlc:style [n]:movingAverages b|ZoomConfig:zoom [Annotation]:annotations
bubbleMap <_ s:type!,scheme LegendConfig|b:legend bubbleMap.encoding:encoding! *:geo =mercator/equirectangular/albers/identity:projection n:maxRadius b:labels
radialBar <_ s:type!,format LegendConfig|b:legend radialBar.encoding:encoding! =radial/polar:layout n:max,sweep,innerRadius b:labels,track
dropdown <_ s:type!,field!,param,label,placeholder LegendConfig|b:legend =filter/highlight:as b:cascade,multiple
search <_ s:type!,field!,param,label,placeholder LegendConfig|b:legend =filter/highlight:as b:cascade n:debounce
list <_ s:type!,field!,param,label LegendConfig|b:legend =filter/highlight:as b:cascade,selectAll n:searchThreshold
range <_ s:type!,field!,param,label,format LegendConfig|b:legend =filter/highlight:as b:cascade n:min,max,step
dateRange <_ s:type!,field!,param,label,format LegendConfig|b:legend =filter/highlight:as b:cascade,presets
_e FieldDef:x,y,y2,yMin,yMax,color,size,series,theta,label,source,target,value,key,stage
line.encoding <_e FieldDef:x!,y!
area.encoding <_e FieldDef:x!,y!
bar.encoding <_e FieldDef:x!,y!
scatter.encoding <_e FieldDef:x!,y!
pie.encoding <_e FieldDef:theta!,color!
heatmap.encoding <_e FieldDef:x!,y!,color!
funnel.encoding <_e FieldDef:stage!,value!
treemap.encoding <_e FieldDef:category!,value!,group
calendarHeatmap.encoding <_e FieldDef:date!,color!
waterfall.encoding <_e FieldDef:stage!,value!
slope.encoding <_e FieldDef:x!,y!,series!
dumbbell.encoding <_e FieldDef:category!,value!,group!
box.encoding <_e FieldDef:x!,y!
violin.encoding <_e FieldDef:x!,y!
sankey.encoding <_e FieldDef:source!,target!,value!
network.encoding <_e FieldDef:source!,target!,group
choropleth.encoding <_e FieldDef:key!,color!
radar.encoding <_e FieldDef:category!,value!
gantt.encoding <_e FieldDef:task!,start!,end!,group,progress
sunburst.encoding <_e FieldDef:value!
candlestick.encoding <_e FieldDef:x!,open!,high!,low!,close!,volume
bubbleMap.encoding <_e FieldDef:longitude!,latitude!
radialBar.encoding <_e FieldDef:category!,value!
@Transform AggregateTransform|BinTransform|FilterTransform|FoldTransform|TimeUnitTransform|CalculateTransform|SortTransform|LimitTransform|TopTransform|WindowTransform|PivotTransform|LookupTransform|ImputeTransform|DensityTransform|ParseTransform
@FilterPredicate FilterPredicate.
@ThemeInput ThemeInput.|s
@SelectionValue PointSelection|SetSelection|RangeSelection|TextSelection
@FilterClause FilterClause.|@LiteralPredicate
@LiteralPredicate LiteralPredicate.
@ValueRef ValueRef.|n
@ConditionalFormat ConditionalFormat.0|ConditionalFormat.1|ConditionalFormat.2|ConditionalFormat.3`;
