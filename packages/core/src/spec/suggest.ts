/**
 * Closest-match helpers behind "did you mean" suggestions and safe auto-repairs.
 * `suggestions` and `closest` compare spelling only; `suggestNames` and
 * `closestName` also know the words other charting libraries use for the same
 * option, which spelling alone would map to the wrong one (`std` is not `sum`).
 */

/** Edit distance where an insertion, deletion, substitution or swap of neighbours counts 1. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

/** Case and separators never distinguish two names: `groupBy`, `group_by` and `groupby` are one. */
const normalize = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

interface Ranked {
  value: string;
  distance: number;
}

function rank(input: string, candidates: readonly string[]): Ranked[] {
  const name = normalize(input);
  return candidates
    .map((value) => ({ value, distance: editDistance(name, normalize(value)) }))
    .sort((a, b) => a.distance - b.distance || (a.value < b.value ? -1 : 1));
}

/** Up to `limit` plausible corrections, nearest first: small typos, or one name containing the other. */
export function suggestions(input: string, candidates: readonly string[], limit = 3): string[] {
  const name = normalize(input);
  if (!name) return [];
  const contains = (value: string): boolean => {
    const other = normalize(value);
    return Math.min(name.length, other.length) >= 3 && (other.includes(name) || name.includes(other));
  };
  return rank(input, candidates)
    .filter(({ value, distance }) => distance <= Math.max(1, name.length * 0.4) || contains(value))
    .slice(0, limit)
    .map(({ value }) => value);
}

const digitsOf = (name: string): string => name.replace(/\D/g, '');

/**
 * The one correction close enough to apply without asking, or undefined. Typos
 * rarely touch the first letter and never a number, so `cost` does not become
 * `post` nor `sales2024` become `sales2023`; a tie is never broken.
 */
export function closest(input: string, candidates: readonly string[]): string | undefined {
  const name = normalize(input);
  if (!name) return undefined;
  const allowed = name.length < 3 ? 0 : name.length < 8 ? 1 : name.length < 12 ? 2 : 3;
  const [best, runnerUp] = rank(input, candidates);
  if (!best || best.distance > allowed || best.distance === runnerUp?.distance) return undefined;
  const value = normalize(best.value);
  return value[0] === name[0] && digitsOf(value) === digitsOf(name) ? best.value : undefined;
}

/**
 * Names from other libraries and everyday speech → ours, as `alias:target,target`.
 * The first target that is valid where the alias appears wins, so one entry can
 * serve several options (`date` is a field type and a time unit).
 */
const ALIASES = `stacked:stack grouped:group colour:color colours:palette colors:palette colorscheme:scheme,palette
colourscheme:scheme,palette colormap:scheme colorscale:scheme agg:aggregate,op aggregation:aggregate,op aggfunc:aggregate,op
aggregator:aggregate,op operation:op label:title header:title datalabels:labels showlabels:labels showvalues:labels
valuelabels:labels showlegend:legend numberformat:format tickformat:format valueformat:format formatter:format tickcount:ticks
nticks:ticks tickangle:labelAngle labelrotation:labelAngle linewidth:strokeWidth linedash:strokeDash dash:strokeDash
opacity:fillOpacity sortorder:order direction:order bins:maxbins nbins:maxbins bincount:maxbins binwidth:step dataset:data
backgroundcolor:background bgcolor:background language:locale lang:locale pos:position gridlines:grid showgrid:grid
asc:ascending,asc ascending:asc desc:descending,desc descending:desc h:horizontal v:vertical smooth:monotone spline:monotone
percent:normalize,number percentage:normalize,number normalized:normalize 100:normalize
curved:monotone bezier:monotone basis:monotone cardinal:catmullRom natural:monotone
number:quantitative,kpi numeric:quantitative,number numerical:quantitative,number continuous:quantitative integer:quantitative,number
int:quantitative,number float:quantitative,number quantitative:number currency:number money:number dmy:dayFirst ddmmyyyy:dayFirst
date:temporal,day datetime:temporal,date time:temporal,date timestamp:temporal,date temporal:date category:nominal categorical:nominal
string:nominal text:nominal discrete:nominal
average:mean std:stdev stddev:stdev sd:stdev standarddeviation:stdev var:variance distinct:countDistinct unique:countDistinct
nunique:countDistinct distinctcount:countDistinct total:sum cnt:count size:count med:median p50:median q1:p25 q3:p75
runningtotal:cumsum rollingaverage:movingAverage rollingmean:movingAverage previous:lag next:lead diff:delta
logarithmic:log squareroot:sqrt power:pow middle:center center:middle centre:center,middle left:start start:left right:end end:right
dayofweek:weekday dayname:weekday yearmonth:month yearmonthdate:day yearquarter:quarter yearweek:week yearmonthdatehours:hour
column:bar,field columnchart:bar barchart:bar hist:histogram donut:pie doughnut:pie card:kpi metric:kpi scorecard:kpi bignumber:kpi
stat:kpi tree:treemap map:choropleth geo:choropleth point:scatter dot:scatter points:scatter bubble:scatter scatterplot:scatter
ohlc:candlestick stock:candlestick candle:candlestick boxplot:box timeline:gantt spider:radar pivot:matrix pivottable:matrix
crosstab:matrix grid:table datatable:table flow:sankey bridge:waterfall mixed:combo composed:combo dualaxis:combo calendar:calendarHeatmap
speedometer:gauge select:dropdown slider:range datepicker:dateRange checkbox:list
type:mark kind:mark,type yaxis:axis yaxisid:axis orient:axis y2:right secondary:right y1:left primary:left
hue:series,color splitby:series,group colorby:series,color fill:area filled:area subtext:subtitle
markers:points marker:points showmarkers:points showpoints:points dots:points symbols:points
name:field key:field accessor:field accessorkey:field datakey:field dataindex:field id:field`;

/** Other names for a channel, as `channel:name,name`. */
const CHANNEL_SYNONYMS =
  'x:category,date,time,stage,value y:value,measure theta:value,angle,y,size color:category,label,name,series,value,x category:x,label,name,angle,axis,metric ' +
  'value:y,theta,size,radius,r stage:category,x,label source:from target:to series:color,category longitude:lon,lng,long,x latitude:lat,y ' +
  'date:x,day key:id,region,location task:y,category,label start:x,from end:x2,to';

/** The names a channel goes by elsewhere, likeliest first. */
export function channelSynonyms(channel: string): string[] {
  return CHANNEL_SYNONYMS.split(' ').find((entry) => entry.startsWith(`${channel}:`))?.slice(channel.length + 1).split(',') ?? [];
}

let aliasTable: Map<string, string[]> | undefined;

function aliasOf(input: string, candidates: readonly string[]): string | undefined {
  aliasTable ??= new Map(
    ALIASES.split(/\s+/).map((entry) => {
      const [alias, targets] = entry.split(':');
      return [alias, targets.split(',')];
    }),
  );
  return aliasTable.get(normalize(input))?.find((target) => candidates.includes(target));
}

/** {@link closest} for option names and values; a known alias outranks any spelling match. */
export function closestName(input: string, candidates: readonly string[]): string | undefined {
  const name = normalize(input);
  return candidates.find((value) => normalize(value) === name) ?? aliasOf(input, candidates) ?? closest(input, candidates);
}

/** {@link suggestions} for option names and values, led by the known alias. */
export function suggestNames(input: string, candidates: readonly string[], limit = 3): string[] {
  const best = closestName(input, candidates);
  const near = suggestions(input, candidates, limit);
  return best === undefined ? near : [best, ...near.filter((value) => value !== best)].slice(0, limit);
}
