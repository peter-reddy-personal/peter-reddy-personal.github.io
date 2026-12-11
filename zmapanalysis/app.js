const DATA_URL = './zMAPs101226.json';
const ZMAP_FIELD = 'zmapWkgLive';
const POWER_CHANGE_WKG = 1;
const METRICS = [
  { key: 'powerCurve.wkg15', label: '15 sec power', unit: 'W/kg', group: 'short' },
  { key: 'powerCurve.wkg30', label: '30 sec power', unit: 'W/kg', group: 'short' },
  { key: 'powerCurve.wkg60', label: '1 min power', unit: 'W/kg', group: 'middle' },
  { key: 'powerCurve.wkg120', label: '2 min power', unit: 'W/kg', group: 'middle' },
  { key: 'powerCurve.wkg600', label: '10 min power', unit: 'W/kg', group: 'long' },
  { key: 'powerCurve.wkg1200', label: '20 min power', unit: 'W/kg', group: 'long' },
  { key: 'powerCurve.wkg1800', label: '30 min power', unit: 'W/kg', group: 'long' }
];

const JUGGS_DATA_URL = './juggs_team_data_fixed.json';
const JUGGS_PERIOD = '90days';
const state = { teams: [], riders: [], modelRows: [], juggsRiders: {}, selectedJuggsRider: '', selectedMetric: null, search: '' };
const $ = (selector) => document.querySelector(selector);
const numeric = (value) => typeof value === 'number' && Number.isFinite(value);
const fmt = (value, digits = 2) => numeric(value) ? value.toFixed(digits) : '—';
const signed = (value, digits = 2) => numeric(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(digits)}` : '—';

function valueAt(object, path) {
  return path.split('.').reduce((value, part) => value == null ? undefined : value[part], object);
}

function mean(values) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : NaN;
}

function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function pearson(pairs) {
  if (pairs.length < 3) return NaN;
  const xs = pairs.map((pair) => pair[0]);
  const ys = pairs.map((pair) => pair[1]);
  const mx = mean(xs);
  const my = mean(ys);
  const numerator = pairs.reduce((sum, pair) => sum + (pair[0] - mx) * (pair[1] - my), 0);
  const xSpread = xs.reduce((sum, value) => sum + (value - mx) ** 2, 0);
  const ySpread = ys.reduce((sum, value) => sum + (value - my) ** 2, 0);
  return xSpread > 0 && ySpread > 0 ? numerator / Math.sqrt(xSpread * ySpread) : NaN;
}

function regression(pairs) {
  const xMean = mean(pairs.map((pair) => pair[0]));
  const yMean = mean(pairs.map((pair) => pair[1]));
  const xVariance = pairs.reduce((sum, pair) => sum + (pair[0] - xMean) ** 2, 0);
  const slope = xVariance > 0
    ? pairs.reduce((sum, pair) => sum + (pair[0] - xMean) * (pair[1] - yMean), 0) / xVariance
    : NaN;
  return { intercept: yMean - slope * xMean, slope };
}

function residuals(rows, metric) {
  const usable = rows.map((rider) => ({
    rider,
    power: valueAt(rider, 'powerCurve.wkg300'),
    zmap: rider[ZMAP_FIELD],
    metricValue: valueAt(rider, metric.key)
  })).filter((row) => numeric(row.power) && numeric(row.zmap) && numeric(row.metricValue));
  if (usable.length < 3) return { rows: [], partial: NaN };

  const zFit = regression(usable.map((row) => [row.power, row.zmap]));
  const metricFit = regression(usable.map((row) => [row.power, row.metricValue]));
  const adjusted = usable.map((row) => ({
    ...row,
    x: row.metricValue - (metricFit.intercept + metricFit.slope * row.power),
    y: row.zmap - (zFit.intercept + zFit.slope * row.power)
  }));
  const adjustedPairs = adjusted.map((row) => [row.x, row.y]);
  const slope = regression(adjustedPairs).slope;
  adjusted.forEach((row) => {
    row.estimatedZmap = zFit.intercept + zFit.slope * row.power + slope * row.x;
    row.zmapResidual = row.zmap - row.estimatedZmap;
  });
  return {
    rows: adjusted,
    partial: pearson(adjustedPairs),
    slope,
    estimate: slope * POWER_CHANGE_WKG
  };
}

function baselineResiduals(rows) {
  const usable = rows.map((rider) => ({
    rider,
    power: valueAt(rider, 'powerCurve.wkg300'),
    zmap: rider[ZMAP_FIELD]
  })).filter((row) => numeric(row.power) && numeric(row.zmap));
  if (usable.length < 3) return [];
  const fit = regression(usable.map((row) => [row.power, row.zmap]));
  return usable.map((row) => {
    const expected = fit.intercept + fit.slope * row.power;
    return { ...row, expected, residual: row.zmap - expected };
  });
}

function teamRiders() {
  return state.riders;
}

function filteredRiders() {
  return teamRiders().filter((rider) => numeric(rider[ZMAP_FIELD]) && rider[ZMAP_FIELD] >= 1);
}

function renderSummary(rows, allTeamRiders) {
  const eligible = rows.filter((rider) => numeric(rider[ZMAP_FIELD]) && numeric(valueAt(rider, 'powerCurve.wkg300')));
  const association = pearson(eligible.map((rider) => [valueAt(rider, 'powerCurve.wkg300'), rider[ZMAP_FIELD]]));
  $('#primaryCorrelation').textContent = Number.isFinite(association) ? association.toFixed(3) : '—';
  $('#explainedValue').textContent = Number.isFinite(association) ? `${(association ** 2 * 100).toFixed(1)}%` : '—';
  $('#riderCount').textContent = eligible.length.toLocaleString();
  const excluded = allTeamRiders.length - rows.length;
  const missingPower = rows.length - eligible.length;
  $('#riderCountNote').textContent = `${excluded} excluded: live zMAP <1 or missing · ${missingPower} missing 5-min power`;
  $('#teamCount').textContent = state.teams.length.toLocaleString();
}

function addSvg(parent, tag, attributes = {}, text = '') {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

function chartFrame(svg, { width = 620, height = 265, left = 48, right = 12, top = 14, bottom = 36, xLabel, yLabel }) {
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const plot = { left, right: width - right, top, bottom: height - bottom };
  addSvg(svg, 'text', { x: 8, y: 13, class: 'axis-title', 'text-anchor': 'start' }, yLabel);
  addSvg(svg, 'text', { x: width - right, y: height - 5, class: 'axis-title', 'text-anchor': 'end' }, xLabel);
  return { width, height, plot };
}

function drawScatter(svg, points, options) {
  const { width, height, plot } = chartFrame(svg, options);
  if (points.length < 3) {
    addSvg(svg, 'text', { x: width / 2, y: height / 2, class: 'empty-chart', 'text-anchor': 'middle' }, 'Not enough complete rider data for this view');
    return;
  }
  let xMin = Math.min(...points.map((point) => point.x));
  let xMax = Math.max(...points.map((point) => point.x));
  let yMin = Math.min(...points.map((point) => point.y));
  let yMax = Math.max(...points.map((point) => point.y));
  const xPad = (xMax - xMin || 1) * 0.07;
  const yPad = (yMax - yMin || 1) * 0.1;
  xMin -= xPad; xMax += xPad; yMin -= yPad; yMax += yPad;
  const x = (value) => plot.left + (value - xMin) / (xMax - xMin) * (plot.right - plot.left);
  const y = (value) => plot.bottom - (value - yMin) / (yMax - yMin) * (plot.bottom - plot.top);

  for (let tick = 0; tick <= 4; tick += 1) {
    const yValue = yMin + (yMax - yMin) * tick / 4;
    const xValue = xMin + (xMax - xMin) * tick / 4;
    const yPos = y(yValue);
    const xPos = x(xValue);
    addSvg(svg, 'line', { x1: plot.left, x2: plot.right, y1: yPos, y2: yPos, class: 'grid-line' });
    addSvg(svg, 'text', { x: plot.left - 7, y: yPos + 3, class: 'axis-tick', 'text-anchor': 'end' }, fmt(yValue, 1));
    addSvg(svg, 'line', { x1: xPos, x2: xPos, y1: plot.top, y2: plot.bottom, class: 'grid-line vertical' });
    addSvg(svg, 'text', { x: xPos, y: plot.bottom + 15, class: 'axis-tick', 'text-anchor': 'middle' }, fmt(xValue, 1));
  }

  const trend = regression(points.map((point) => [point.x, point.y]));
  addSvg(svg, 'line', {
    x1: x(xMin), y1: y(trend.intercept + trend.slope * xMin),
    x2: x(xMax), y2: y(trend.intercept + trend.slope * xMax),
    class: 'trend-line'
  });

  const stride = Math.max(1, Math.ceil(points.length / 900));
  const tooltip = $('#chartTooltip');
  points.filter((_, index) => index % stride === 0).forEach((point) => {
    const circle = addSvg(svg, 'circle', {
      cx: x(point.x), cy: y(point.y), r: points.length > 700 ? 2 : 2.8,
      class: point.highlight ? 'scatter-point highlighted' : 'scatter-point'
    });
    circle.addEventListener('pointerenter', (event) => {
      tooltip.textContent = point.label;
      tooltip.classList.add('visible');
      tooltip.style.left = `${event.clientX + 12}px`;
      tooltip.style.top = `${event.clientY + 12}px`;
    });
    circle.addEventListener('pointermove', (event) => {
      tooltip.style.left = `${event.clientX + 12}px`;
      tooltip.style.top = `${event.clientY + 12}px`;
    });
    circle.addEventListener('pointerleave', () => tooltip.classList.remove('visible'));
  });
}

function renderBaseline(rows) {
  const points = rows.filter((rider) => numeric(rider[ZMAP_FIELD]) && numeric(valueAt(rider, 'powerCurve.wkg300')))
    .map((rider) => ({
      x: valueAt(rider, 'powerCurve.wkg300'),
      y: rider[ZMAP_FIELD],
      label: `${rider.name} · ${fmt(valueAt(rider, 'powerCurve.wkg300'))} W/kg · live zMAP ${fmt(rider[ZMAP_FIELD])}`
    }));
  drawScatter($('#baselineChart'), points, {
    xLabel: '5-MIN POWER (W/KG)', yLabel: 'LIVE zMAP', width: 620, height: 265
  });
}

function availableMetrics(rows) {
  return METRICS.map((metric) => ({ metric, ...residuals(rows, metric) }))
    .filter((entry) => entry.rows.length >= 3)
    .filter((entry) => Number.isFinite(entry.partial));
}

function renderDurationSummary(rows) {
  const entries = availableMetrics(rows);
  [
    { group: 'short', value: '#shortAssociation', note: '#shortNote' },
    { group: 'middle', value: '#middleAssociation', note: '#middleNote' },
    { group: 'long', value: '#longAssociation', note: '#longNote' }
  ].forEach(({ group, value, note }) => {
    const groupEntries = entries.filter((entry) => entry.metric.group === group);
    const average = mean(groupEntries.map((entry) => entry.partial));
    $(value).textContent = Number.isFinite(average) ? `${average >= 0 ? '+' : ''}${average.toFixed(2)}` : '—';
    $(note).textContent = groupEntries.length
      ? `Mean adjusted r · ${groupEntries.length} durations`
      : 'Not enough complete data';
  });

  const grid = $('#modelImpactGrid');
  if (grid) {
    grid.replaceChildren();
    entries.forEach(({ metric, estimate, partial }) => {
      const card = document.createElement('article');
      card.className = 'model-impact-card';
      const change = numeric(estimate) ? `${signed(estimate, 3)} W/kg zMAP` : 'Unknown change';
      card.innerHTML = `<span>${metric.label}</span><strong class="${estimate >= 0 ? 'positive' : 'negative'}">${change}</strong><small>1 W/kg increase</small>`;
      grid.append(card);
    });
  }
}

function renderCurveChart(rows) {
  const container = $('#curveChart');
  container.replaceChildren();
  const metrics = availableMetrics(rows);
  if (!metrics.length) {
    container.textContent = 'No complete data available for these metrics in this team.';
    container.className = 'curve-chart empty-chart';
    state.selectedMetric = null;
    return;
  }
  container.className = 'curve-chart';
  const maxMagnitude = Math.max(0.1, ...metrics.map((entry) => Math.abs(entry.partial)));
  const header = document.createElement('div');
  header.className = 'curve-chart-head';
  ['DURATION', '', 'PARTIAL r', 'ΔzMAP'].forEach((label) => {
    const cell = document.createElement('span');
    cell.textContent = label;
    header.append(cell);
  });
  container.append(header);
  metrics.forEach(({ metric, partial, estimate, rows: validRows }) => {
    const item = document.createElement('div');
    item.className = `curve-row${state.selectedMetric?.key === metric.key ? ' selected' : ''}`;
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-label', `${metric.label}, partial correlation ${fmt(partial, 3)}, estimated zMAP change ${signed(estimate, 5)} W/kg for a plus 1 W/kg power increase, holding 5-minute power constant, ${validRows.length} riders`);
    const name = document.createElement('span');
    name.className = 'curve-name';
    name.textContent = metric.label;
    const track = document.createElement('span');
    track.className = 'bar-track';
    const zero = document.createElement('i');
    zero.className = 'bar-zero';
    const fill = document.createElement('i');
    fill.className = `bar-fill ${partial >= 0 ? 'positive' : 'negative'}`;
    fill.style.width = `${Math.max(1, Math.abs(partial) / maxMagnitude * 50)}%`;
    track.append(zero, fill);
    const score = document.createElement('span');
    score.className = 'curve-r';
    score.textContent = `${partial >= 0 ? '+' : ''}${fmt(partial, 2)}`;
    const change = document.createElement('span');
    change.className = `curve-effect ${estimate > 0 ? 'positive' : estimate < 0 ? 'negative' : 'neutral'}`;
    change.textContent = signed(estimate, 5);
    item.append(name, track, score, change);
    const selectMetric = () => {
      state.selectedMetric = metric;
      renderCurveChart(rows);
      renderRiders(rows);
    };
    item.addEventListener('click', selectMetric);
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectMetric();
      }
    });
    container.append(item);
  });
  if (!state.selectedMetric || !metrics.some((entry) => entry.metric.key === state.selectedMetric.key)) {
    state.selectedMetric = metrics.find((entry) => entry.metric.key === 'powerCurve.wkg600')?.metric || metrics[0].metric;
  }
  document.querySelectorAll('.curve-row').forEach((row) => {
    const isSelected = row.getAttribute('aria-label').startsWith(`${state.selectedMetric.label},`);
    row.classList.toggle('selected', isSelected);
  });
}

function renderOutlierTable(selector, entries) {
  const tbody = $(selector);
  tbody.replaceChildren();
  if (!entries.length) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.className = 'empty-row';
    cell.textContent = 'Not enough rider data.';
    return;
  }
  entries.forEach(({ rider, power, zmap, expected, residual }) => {
    const row = tbody.insertRow();
    const name = row.insertCell();
    const riderName = document.createElement('span');
    riderName.textContent = rider.name;
    const teamName = document.createElement('small');
    teamName.textContent = rider.teamName;
    name.append(riderName, teamName);
    name.title = `${rider.name} · ${rider.teamName}`;
    row.insertCell().textContent = fmt(power);
    row.insertCell().textContent = fmt(expected);
    row.insertCell().textContent = fmt(zmap);
    const residualCell = row.insertCell();
    residualCell.textContent = signed(residual, 3);
    residualCell.className = residual >= 0 ? 'residual-positive' : 'residual-negative';
  });
}

function powerCurveProfile(baseline, positiveGroup, negativeGroup, otherRiders) {
  return METRICS.map((metric) => {
    const complete = baseline.filter((row) => numeric(valueAt(row.rider, metric.key)));
    if (complete.length < 3) return null;
    const fit = regression(complete.map((row) => [row.power, valueAt(row.rider, metric.key)]));
    const deviations = complete.map((row) => ({
      rider: row.rider,
      residual: valueAt(row.rider, metric.key) - (fit.intercept + fit.slope * row.power)
    }));
    const residualSd = Math.sqrt(mean(deviations.map((row) => row.residual ** 2)));
    if (!numeric(residualSd) || residualSd === 0) return null;
    const standardizedByRider = new Map(deviations.map((row) => [row.rider, row.residual / residualSd]));
    const groupMedian = (group) => median(group
      .map((row) => standardizedByRider.get(row.rider))
      .filter(numeric));
    return {
      metric,
      positive: groupMedian(positiveGroup),
      negative: groupMedian(negativeGroup),
      others: groupMedian(otherRiders)
    };
  }).filter((entry) => entry && (numeric(entry.positive) || numeric(entry.negative) || numeric(entry.others)));
}

function drawProfileChart(profile) {
  const svg = $('#outlierCurveChart');
  const width = 720;
  const height = 265;
  const plot = { left: 52, right: width - 18, top: 20, bottom: height - 43 };
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  if (!profile.length) {
    addSvg(svg, 'text', { x: width / 2, y: height / 2, class: 'empty-chart', 'text-anchor': 'middle' }, 'Not enough data to compare power-curve profiles');
    return;
  }

  const values = profile.flatMap((entry) => [entry.positive, entry.negative, entry.others]).filter(numeric);
  let min = Math.min(-1, ...values);
  let max = Math.max(1, ...values);
  const pad = (max - min) * 0.08;
  min -= pad;
  max += pad;
  const y = (value) => plot.bottom - (value - min) / (max - min) * (plot.bottom - plot.top);
  const x = (index) => profile.length === 1
    ? (plot.left + plot.right) / 2
    : plot.left + index / (profile.length - 1) * (plot.right - plot.left);

  addSvg(svg, 'text', { x: 8, y: 12, class: 'axis-title', 'text-anchor': 'start' }, 'POWER RESIDUAL (SD)');
  addSvg(svg, 'text', { x: width - 18, y: height - 5, class: 'axis-title', 'text-anchor': 'end' }, 'DURATION');
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = min + (max - min) * tick / 4;
    const yPos = y(value);
    addSvg(svg, 'line', { x1: plot.left, x2: plot.right, y1: yPos, y2: yPos, class: 'grid-line' });
    addSvg(svg, 'text', { x: plot.left - 8, y: yPos + 3, class: 'axis-tick', 'text-anchor': 'end' }, fmt(value, 1));
  }
  addSvg(svg, 'line', {
    x1: plot.left, x2: plot.right, y1: y(0), y2: y(0), class: 'profile-zero'
  });

  profile.forEach((entry, index) => {
    addSvg(svg, 'text', {
      x: x(index), y: plot.bottom + 16, class: 'axis-tick', 'text-anchor': 'middle'
    }, entry.metric.label.replace(' power', ''));
  });

  [
    { key: 'positive', className: 'profile-positive', label: 'Highest zMAP residuals' },
    { key: 'negative', className: 'profile-negative', label: 'Lowest zMAP residuals' },
    { key: 'others', className: 'profile-others', label: 'Other riders' }
  ].forEach((series) => {
    const points = profile.map((entry, index) => ({
      x: x(index),
      y: numeric(entry[series.key]) ? y(entry[series.key]) : NaN,
      value: entry[series.key],
      duration: entry.metric.label.replace(' power', '')
    }));
    points.forEach((point, index) => {
      if (!numeric(point.value)) return;
      if (index > 0 && numeric(points[index - 1].value)) {
        addSvg(svg, 'line', {
          x1: points[index - 1].x, y1: points[index - 1].y,
          x2: point.x, y2: point.y,
          class: `profile-line ${series.className}`
        });
      }
      const circle = addSvg(svg, 'circle', {
        cx: point.x, cy: point.y, r: 3.2,
        class: `profile-point ${series.className}`
      });
      addSvg(circle, 'title', {}, `${series.label} · ${point.duration}: ${signed(point.value, 2)} SD`);
    });
  });
}

function renderOutliers(rows) {
  const sorted = baselineResiduals(rows).sort((a, b) => a.residual - b.residual);
  if (sorted.length < 6) {
    $('#outlierInsight').textContent = 'At least six riders with zMAP and 5-minute power are needed to compare the high, low, and other-rider groups.';
    $('#residualQualityNote').hidden = true;
    $('#highGroupCount').textContent = '—';
    $('#lowGroupCount').textContent = '—';
    renderOutlierTable('#highResidualRows', []);
    renderOutlierTable('#lowResidualRows', []);
    drawProfileChart([]);
    return;
  }

  const groupSize = Math.min(10, Math.floor(sorted.length / 3));
  const negativeGroup = sorted.slice(0, groupSize);
  const positiveGroup = sorted.slice(-groupSize).reverse();
  const otherRiders = sorted.slice(groupSize, sorted.length - groupSize);
  const listSize = Math.min(5, groupSize);
  renderOutlierTable('#highResidualRows', positiveGroup.slice(0, listSize));
  renderOutlierTable('#lowResidualRows', negativeGroup.slice(0, listSize));
  $('#highGroupCount').textContent = `Top ${listSize} · profile n=${positiveGroup.length}`;
  $('#lowGroupCount').textContent = `Bottom ${listSize} · profile n=${negativeGroup.length}`;

  const profile = powerCurveProfile(sorted, positiveGroup, negativeGroup, otherRiders);
  drawProfileChart(profile);
  const comparable = profile.filter((entry) => numeric(entry.positive) && numeric(entry.negative));
  const widestGap = comparable.reduce((best, entry) =>
    !best || Math.abs(entry.positive - entry.negative) > Math.abs(best.positive - best.negative) ? entry : best, null);
  const shortProfile = profile.filter((entry) => ['powerCurve.wkg15', 'powerCurve.wkg30', 'powerCurve.wkg60', 'powerCurve.wkg120'].includes(entry.metric.key));
  const longProfile = profile.filter((entry) => ['powerCurve.wkg600', 'powerCurve.wkg1200', 'powerCurve.wkg1800'].includes(entry.metric.key));
  const medianProfileValue = (entries, key) => median(entries.map((entry) => entry[key]).filter(numeric));
  const shortPositive = medianProfileValue(shortProfile, 'positive');
  const shortNegative = medianProfileValue(shortProfile, 'negative');
  const longPositive = medianProfileValue(longProfile, 'positive');
  const longNegative = medianProfileValue(longProfile, 'negative');
  $('#outlierInsight').textContent = widestGap
    ? `High-positive riders tend to have ${numeric(longPositive) ? `${signed(longPositive, 2)} SD` : 'strong'} median power after 5 minutes versus ${numeric(longNegative) ? `${signed(longNegative, 2)} SD` : 'weaker'} for high-negative riders. High-negative riders tend to have stronger short-duration power: median profile ${numeric(shortNegative) ? `${signed(shortNegative, 2)} SD` : '—'} versus ${numeric(shortPositive) ? `${signed(shortPositive, 2)} SD` : '—'} for high-positive riders.`
    : 'Not enough complete power-curve data to compare the residual groups.';

  const veryLowScores = negativeGroup.filter((row) => row.zmap <= 0.01);
  const qualityNote = $('#residualQualityNote');
  qualityNote.hidden = veryLowScores.length === 0;
  qualityNote.textContent = veryLowScores.length
    ? `Data caution: ${veryLowScores.length} of the lowest-residual riders have zMAP 0.01, far below the next-lowest scores. These values strongly influence the negative tail; the profile uses medians to reduce their influence.`
    : '';
}

function renderRiders(rows) {
  const tbody = $('#riderRows');
  tbody.replaceChildren();
  const metric = state.selectedMetric;
  const modelRows = metric ? residuals(rows, metric).rows : [];
  $('#tableNote').textContent = metric
    ? `Top 8 observed zMAP · estimate uses 5-min + ${metric.label} · residual = actual − estimate.`
    : 'No duration model is available for this scope.';
  const filtered = modelRows
    .filter((row) => row.rider.name.toLowerCase().includes(state.search) || row.rider.teamName.toLowerCase().includes(state.search))
    .sort((a, b) => b.zmap - a.zmap)
    .slice(0, 8);
  if (!filtered.length) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.className = 'empty-row';
    cell.textContent = 'No riders match this search.';
    return;
  }
  filtered.forEach(({ rider, power, zmap, estimatedZmap, zmapResidual }) => {
    const row = tbody.insertRow();
    const name = row.insertCell();
    const riderName = document.createElement('span');
    riderName.textContent = rider.name;
    const teamName = document.createElement('small');
    teamName.textContent = rider.teamName;
    name.append(riderName, teamName);
    name.title = `${rider.name} · ${rider.teamName}`;
    const fiveMinute = row.insertCell();
    fiveMinute.textContent = fmt(power);
    fiveMinute.title = 'W/kg at 300 seconds';
    const actual = row.insertCell();
    actual.textContent = fmt(zmap);
    const estimate = row.insertCell();
    estimate.textContent = fmt(estimatedZmap, 3);
    estimate.title = `Estimated from 5-minute power and ${metric.label}`;
    const residual = row.insertCell();
    residual.textContent = signed(zmapResidual, 3);
    residual.className = zmapResidual >= 0 ? 'residual-positive' : 'residual-negative';
    residual.title = 'Actual zMAP minus estimated zMAP';
  });
}

function formatDuration(seconds) {
  if (!numeric(seconds)) return 'Not reached';
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  if (seconds < 3600) {
    const minutes = seconds / 60;
    return `${minutes >= 10 ? minutes.toFixed(0) : minutes.toFixed(1)} min`;
  }
  const hours = seconds / 3600;
  return `${hours >= 10 ? hours.toFixed(0) : hours.toFixed(1)} hr`;
}

function thresholdDuration(points, threshold) {
  if (!points.length) return NaN;
  for (let index = 1; index < points.length; index += 1) {
    const lower = points[index - 1];
    const upper = points[index];
    if ((lower.y >= threshold && upper.y <= threshold) || (lower.y <= threshold && upper.y >= threshold)) {
      if (lower.y === upper.y) return lower.x;
      const fraction = (threshold - lower.y) / (upper.y - lower.y);
      const logX = Math.log(lower.x) + fraction * (Math.log(upper.x) - Math.log(lower.x));
      return Math.exp(logX);
    }
  }
  if (threshold > points[0].y) return NaN;
  if (threshold < points[points.length - 1].y) return NaN;
  return NaN;
}

function estimatedJuggsZmap(riderName, points) {
  const eligible = state.modelRows.filter((rider) =>
    numeric(rider[ZMAP_FIELD]) &&
    numeric(valueAt(rider, 'powerCurve.wkg300'))
  );
  const fit = regression(eligible.map((rider) => [valueAt(rider, 'powerCurve.wkg300'), rider[ZMAP_FIELD]]));
  const point300 = points.find((point) => point.x === 300);
  if (!point300 || !Number.isFinite(fit.intercept) || !Number.isFinite(fit.slope)) return NaN;
  return fit.intercept + fit.slope * point300.y;
}

function intervalTargetCoefficient(metricKey) {
  if (metricKey === 'powerCurve.wkg300') {
    const eligible = state.modelRows.filter((rider) =>
      numeric(rider[ZMAP_FIELD]) &&
      numeric(valueAt(rider, 'powerCurve.wkg300'))
    );
    const fit = regression(eligible.map((rider) => [valueAt(rider, 'powerCurve.wkg300'), rider[ZMAP_FIELD]]));
    return fit.slope;
  }
  const metric = METRICS.find((item) => item.key === metricKey);
  return metric ? residuals(state.modelRows, metric).estimate : NaN;
}

function updateUpgradeStatus(zmap, zftp) {
  const card = $('#upgradeStatusCard');
  const title = $('#upgradeStatusTitle');
  const detail = $('#upgradeStatusDetail');
  if (!card || !title || !detail) return;

  card.className = 'upgrade-status-card';
  if (!numeric(zmap) || !numeric(zftp)) {
    title.textContent = 'Status unavailable';
    detail.textContent = 'Both zMAP and zFTP are required to determine Cat A status.';
    card.classList.add('status-unavailable');
    return;
  }

  const zmapTarget = 5.10;
  const zftpTarget = 4.20;
  const zmapExceeded = zmap >= zmapTarget;
  const zftpExceeded = zftp >= zftpTarget;

  if (zmapExceeded || zftpExceeded) {
    const exceeded = [
      zmapExceeded ? `zMAP ${zmap.toFixed(2)} W/kg exceeds 5.10` : '',
      zftpExceeded ? `zFTP ${zftp.toFixed(2)} W/kg exceeds 4.20` : ''
    ].filter(Boolean).join('; ');
    title.textContent = 'Already Cat A';
    detail.textContent = exceeded;
    card.classList.add('status-already');
    return;
  }

  const zmapGap = zmapTarget - zmap;
  const zftpGap = zftpTarget - zftp;
  const zmapClose = zmapGap <= 0.30;
  const zftpClose = zftpGap <= 0.30;

  if (zmapClose || zftpClose) {
    const closeMetrics = [
      zmapClose ? `zMAP is ${zmapGap.toFixed(2)} W/kg away` : '',
      zftpClose ? `zFTP is ${zftpGap.toFixed(2)} W/kg away` : ''
    ].filter(Boolean).join('; ');
    title.textContent = 'Close to upgrading';
    detail.textContent = closeMetrics;
    card.classList.add('status-close');
    return;
  }

  title.textContent = 'Not at risk of upgrading';
  detail.textContent = `zMAP is ${zmapGap.toFixed(2)} W/kg away; zFTP is ${zftpGap.toFixed(2)} W/kg away.`;
  card.classList.add('status-safe');
}

function renderTargetZmapTable(riderZmap, points) {
  const target = 5.10;
  const tbody = $('#targetZmapRows');
  tbody.replaceChildren();
  $('#targetZmapCurrent').textContent = numeric(riderZmap) ? `${riderZmap.toFixed(2)} W/kg` : '—';

  if (!numeric(riderZmap)) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.className = 'empty-row';
    cell.textContent = 'Actual zMAP is unavailable for this rider.';
    return;
  }

  const intervals = [
    { key: 'powerCurve.wkg15', seconds: 15, label: '15 sec' },
    { key: 'powerCurve.wkg30', seconds: 30, label: '30 sec' },
    { key: 'powerCurve.wkg60', seconds: 60, label: '1 min' },
    { key: 'powerCurve.wkg120', seconds: 120, label: '2 min' },
    { key: 'powerCurve.wkg300', seconds: 300, label: '5 min' },
    { key: 'powerCurve.wkg600', seconds: 600, label: '10 min' },
    { key: 'powerCurve.wkg1200', seconds: 1200, label: '20 min' },
    { key: 'powerCurve.wkg1800', seconds: 1800, label: '30 min' }
  ];

  intervals.forEach((interval) => {
    const point = points.find((entry) => entry.x === interval.seconds);
    const coefficient = intervalTargetCoefficient(interval.key);
    const row = tbody.insertRow();
    row.insertCell().textContent = interval.label;
    row.insertCell().textContent = point ? `${point.y.toFixed(2)} W/kg` : '—';

    if (!point || !numeric(coefficient) || Math.abs(coefficient) < 0.00001) {
      row.insertCell().textContent = 'Unavailable';
      row.insertCell().textContent = '—';
      return;
    }

    const change = (target - riderZmap) / coefficient;
    const targetPower = point.y + change;
    const changeCell = row.insertCell();
    changeCell.textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)} W/kg`;
    changeCell.className = change >= 0 ? 'residual-positive' : 'residual-negative';
    const shorterPoints = points.filter((entry) => entry.x < interval.seconds);
    const shorterCeiling = shorterPoints.length
      ? Math.max(...shorterPoints.map((entry) => entry.y))
      : NaN;
    const longerPoints = points.filter((entry) => entry.x > interval.seconds);
    const longerFloor = longerPoints.length
      ? Math.max(...longerPoints.map((entry) => entry.y))
      : NaN;
    const fiveMinutePower = points.find((entry) => entry.x === 300)?.y;
    const belowZero = targetPower < 0;
    const exceedsShorterPower = change > 0 &&
      numeric(shorterCeiling) &&
      targetPower > shorterCeiling + 0.001;
    const exceedsFiveMinutePower = interval.seconds >= 600 &&
      numeric(fiveMinutePower) &&
      targetPower > fiveMinutePower + 0.001;
    const belowLongerPower = change < 0 &&
      numeric(longerFloor) &&
      targetPower < longerFloor - 0.001;
    const infeasible = belowZero || exceedsShorterPower || exceedsFiveMinutePower || belowLongerPower;
    if (infeasible) {
      const infeasibleCell = row.insertCell();
      infeasibleCell.innerHTML = '<strong class="target-infeasible">Not feasible</strong>';
      infeasibleCell.title = belowZero
        ? 'The target power is below 0 W/kg.'
        : exceedsShorterPower
          ? `The target would exceed power achieved at a shorter interval (${shorterCeiling.toFixed(2)} W/kg).`
          : exceedsFiveMinutePower
            ? `The target would exceed the rider’s current 5-minute power (${fiveMinutePower.toFixed(2)} W/kg).`
            : `The target is below power already achieved at a higher interval (${longerFloor.toFixed(2)} W/kg).`;
      row.className = 'target-row infeasible';
    } else {
      const targetCell = row.insertCell();
      targetCell.className = `target-power-cell ${change < 0 ? 'negative-target' : 'positive-target'}`;
      targetCell.innerHTML = `<strong>${targetPower.toFixed(2)} W/kg</strong>`;
      row.className = `target-row achievable ${change < 0 ? 'negative-target-row' : 'positive-target-row'}`;
    }
  });
}

function drawRiderPowerCurve(riderName) {
  const svg = $('#riderPowerCurveChart');
  const rider = state.juggsRiders[riderName];
  if (!rider) {
    svg.replaceChildren();
    return;
  }

  const points = (rider.efforts[JUGGS_PERIOD] || [])
    .filter((point) => numeric(point.x) && numeric(point.y) && point.x > 0 && point.x !== 5 && point.x !== 10)
    .sort((a, b) => a.x - b.x);
  if (!points.length) {
    svg.replaceChildren();
    addSvg(svg, 'text', { x: 400, y: 150, class: 'empty-chart', 'text-anchor': 'middle' }, 'No power curve data for this rider and window');
    return;
  }

  const width = 800;
  const height = 300;
  const plot = { left: 58, right: width - 18, top: 18, bottom: height - 42 };
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');

  const zmap = numeric(rider.zmap?.w_per_kg) ? rider.zmap.w_per_kg : NaN;
  const zftp = numeric(rider.zftp?.w_per_kg) ? rider.zftp.w_per_kg : NaN;
  const yValues = points.map((point) => point.y).concat([zmap, zftp].filter(numeric));
  const yMinRaw = Math.min(...yValues);
  const yMaxRaw = Math.max(...yValues);
  const yPadding = Math.max(0.3, (yMaxRaw - yMinRaw) * 0.12);
  const yMin = Math.max(0, yMinRaw - yPadding);
  const yMax = yMaxRaw + yPadding;
  const xMin = Math.max(1, Math.min(...points.map((point) => point.x)));
  const xMax = Math.max(...points.map((point) => point.x));
  const logX = (value) => Math.log(Math.max(1, value));
  const x = (value) => plot.left + (logX(value) - logX(xMin)) / (logX(xMax) - logX(xMin)) * (plot.right - plot.left);
  const y = (value) => plot.bottom - (value - yMin) / (yMax - yMin) * (plot.bottom - plot.top);

  addSvg(svg, 'text', { x: 8, y: 12, class: 'axis-title', 'text-anchor': 'start' }, 'POWER (W/KG)');
  addSvg(svg, 'text', { x: width - 18, y: height - 5, class: 'axis-title', 'text-anchor': 'end' }, 'DURATION');

  for (let tick = 0; tick <= 5; tick += 1) {
    const yValue = yMin + (yMax - yMin) * tick / 5;
    const yPos = y(yValue);
    addSvg(svg, 'line', { x1: plot.left, x2: plot.right, y1: yPos, y2: yPos, class: 'grid-line' });
    addSvg(svg, 'text', { x: plot.left - 8, y: yPos + 3, class: 'axis-tick', 'text-anchor': 'end' }, yValue.toFixed(1));
  }

  const xTicks = [1, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200]
    .filter((value) => value >= xMin && value <= xMax);
  xTicks.forEach((tick) => {
    const xPos = x(tick);
    addSvg(svg, 'line', { x1: xPos, x2: xPos, y1: plot.top, y2: plot.bottom, class: 'grid-line vertical' });
    addSvg(svg, 'text', { x: xPos, y: plot.bottom + 16, class: 'axis-tick', 'text-anchor': 'middle' },
      tick < 60 ? `${tick}s` : tick < 3600 ? `${Math.round(tick / 60)}m` : `${Math.round(tick / 3600)}h`);
  });

  const path = points.map((point, index) => `${index ? 'L' : 'M'} ${x(point.x).toFixed(2)} ${y(point.y).toFixed(2)}`).join(' ');
  addSvg(svg, 'path', { d: path, class: 'rider-power-line', fill: 'none' });

  const tooltip = $('#chartTooltip');
  points.forEach((point) => {
    const circle = addSvg(svg, 'circle', {
      cx: x(point.x), cy: y(point.y), r: 2.2, class: 'rider-power-point'
    });
    circle.addEventListener('pointerenter', (event) => {
      tooltip.textContent = `${formatDuration(point.x)} · ${point.y.toFixed(2)} W/kg`;
      tooltip.classList.add('visible');
      tooltip.style.left = `${event.clientX + 12}px`;
      tooltip.style.top = `${event.clientY + 12}px`;
    });
    circle.addEventListener('pointermove', (event) => {
      tooltip.style.left = `${event.clientX + 12}px`;
      tooltip.style.top = `${event.clientY + 12}px`;
    });
    circle.addEventListener('pointerleave', () => tooltip.classList.remove('visible'));
  });

  const thresholds = [
    { key: 'zmap', value: zmap, className: 'threshold-zmap', label: 'zMAP' },
    { key: 'zftp', value: zftp, className: 'threshold-zftp', label: 'zFTP' }
  ];
  thresholds.forEach((threshold) => {
    if (!numeric(threshold.value)) return;
    addSvg(svg, 'line', {
      x1: plot.left, x2: plot.right, y1: y(threshold.value), y2: y(threshold.value),
      class: `threshold-line ${threshold.className}`
    });
    const duration = thresholdDuration(points, threshold.value);
    if (numeric(duration) && duration >= xMin && duration <= xMax) {
      const markerX = x(duration);
      const markerY = y(threshold.value);
      addSvg(svg, 'circle', { cx: markerX, cy: markerY, r: 4.5, class: `threshold-point ${threshold.className}` });
      addSvg(svg, 'text', {
        x: markerX + 7, y: markerY - 7, class: `threshold-label ${threshold.className}`,
        'text-anchor': 'start'
      }, `${threshold.label} · ${formatDuration(duration)}`);
    }
  });

  $('#selectedRiderZmap').textContent = numeric(zmap) ? `${zmap.toFixed(2)} W/kg` : '—';
  $('#selectedRiderZftp').textContent = numeric(zftp) ? `${zftp.toFixed(2)} W/kg` : '—';
  updateUpgradeStatus(zmap, zftp);
  const estimatedZmap = estimatedJuggsZmap(riderName, points);
  $('#selectedRiderEstimatedZmap').textContent = numeric(estimatedZmap) ? `${estimatedZmap.toFixed(2)} W/kg` : '—';
  $('#selectedRiderModel').textContent = numeric(estimatedZmap)
    ? `Baseline 5-min model · ${signed(estimatedZmap - zmap, 2)} vs actual`
    : '5-minute power unavailable';
  const zmapDuration = thresholdDuration(points, zmap);
  const zftpDuration = thresholdDuration(points, zftp);
  $('#selectedRiderZmapDuration').textContent = numeric(zmapDuration) ? `At ${formatDuration(zmapDuration)} on the curve` : 'Outside recorded curve range';
  $('#selectedRiderZftpDuration').textContent = numeric(zftpDuration) ? `At ${formatDuration(zftpDuration)} on the curve` : 'Outside recorded curve range';
  const wattsText = numeric(rider.zftp?.watts) ? ` · zFTP ${rider.zftp.watts} W` : '';
  $('#selectedRiderSource').textContent = `${riderName} · Last 90 days${wattsText}`;
  renderTargetZmapTable(zmap, points);
}

function render() {
  const allTeamRiders = teamRiders();
  const rows = filteredRiders();
  state.modelRows = rows;
  renderSummary(rows, allTeamRiders);
  renderBaseline(rows);
  renderDurationSummary(rows);
  renderCurveChart(rows);
  renderOutliers(rows);
  renderRiders(rows);
}

async function start() {
  try {
    const [mainResponse, juggsResponse] = await Promise.all([
      fetch(DATA_URL),
      fetch(JUGGS_DATA_URL)
    ]);
    if (!mainResponse.ok) throw new Error(`Dataset request failed (${mainResponse.status})`);
    const teams = await mainResponse.json();
    if (!Array.isArray(teams)) throw new Error('Dataset must be a list of teams');
    if (juggsResponse.ok) {
      state.juggsRiders = await juggsResponse.json();
    } else {
      console.error(`Juggernauts dataset request failed (${juggsResponse.status})`);
      state.juggsRiders = {};
    }
    state.teams = teams.filter((team) => Array.isArray(team.riders)).map((team) => ({
      id: team.number,
      name: team.name,
      riders: team.riders
    }));
    state.riders = state.teams.flatMap((team) => team.riders.map((rider) => ({
      ...rider,
      teamId: team.id,
      teamName: team.name,
      name: typeof rider.name === 'string' ? rider.name : 'Unknown rider'
    })));
    const datasetEligible = state.riders.filter((rider) =>
      numeric(rider[ZMAP_FIELD]) &&
      rider[ZMAP_FIELD] >= 1 &&
      numeric(valueAt(rider, 'powerCurve.wkg300'))
    );
    $('#datasetRiderCount').textContent = datasetEligible.length.toLocaleString();
    render();
    const juggsNames = Object.keys(state.juggsRiders).sort((a, b) => a.localeCompare(b));
    const juggsSelect = $('#juggsRiderSelect');
    juggsSelect.replaceChildren();
    $('#juggsRiderCount').textContent = juggsNames.length.toLocaleString();
    if (!juggsNames.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Juggernauts data unavailable';
      juggsSelect.append(option);
    } else {
      juggsNames.forEach((name) => {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        juggsSelect.append(option);
      });
      state.selectedJuggsRider = juggsNames[0];
      juggsSelect.value = state.selectedJuggsRider;
      drawRiderPowerCurve(state.selectedJuggsRider);
    }
  } catch (error) {
    console.error('Unable to load zMAP data:', error);
    document.querySelector('main').innerHTML = '<section class="load-error"><h1>Dataset unavailable</h1><p>Could not load zMAPs101226.json. Open this page through a local web server so the browser can fetch the data file.</p></section>';
  }
}

$('#riderSearch').addEventListener('input', (event) => {
  state.search = event.target.value.trim().toLocaleLowerCase();
  renderRiders(filteredRiders());
});
$('#juggsRiderSelect').addEventListener('change', (event) => {
  state.selectedJuggsRider = event.target.value;
  drawRiderPowerCurve(state.selectedJuggsRider);
});
document.querySelectorAll('.section-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.section-tab').forEach((item) => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.app-section').forEach((section) => {
      section.classList.toggle('active', section.id === `${tab.dataset.section}Section`);
    });
  });
});
start();
