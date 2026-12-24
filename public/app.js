const EARLY_AD_LABELS = new Set([
  'entorhinal',
  'hippocampus',
  'parahippocampal',
  'amygdala',
  'transversetemporal',
]);

const HEMI_NAMES = {
  L: 'Left (L)',
  R: 'Right (R)',
  B: 'Bilateral (B)',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let allRegions = [];
let selectedRegionId = 33; // transversetemporal (L)
let activeChartView = 'extremes';
let activeFilter = 'all';
let searchQuery = '';
let currentSort = { colIndex: 4, type: 'number', direction: 'descending' };
const rowElementsById = new Map();

// Theme initialization
function initTheme() {
  const toggle = document.getElementById('theme-toggle');
  const root = document.documentElement;
  let stored = null;
  try {
    stored = localStorage.getItem('bge-theme');
  } catch {
    stored = null;
  }
  if (stored === 'light' || stored === 'dark') {
    root.setAttribute('data-theme', stored);
  }

  const syncPressed = () => {
    const theme = root.getAttribute('data-theme');
    const isDark =
      theme === 'dark' ||
      (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    toggle.setAttribute('aria-pressed', String(isDark));
  };
  syncPressed();

  toggle.addEventListener('click', () => {
    const theme = root.getAttribute('data-theme');
    const currentlyDark =
      theme === 'dark' ||
      (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const next = currentlyDark ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try {
      localStorage.setItem('bge-theme', next);
    } catch {
      // Ignore storage restrictions
    }
    syncPressed();
  });
}

// Coolwarm diverging color mapping matching brain_zscore.png (-3.1 to +3.1)
function lerp(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function coolwarmColor(z) {
  const maxAbs = 3.15;
  const clamped = Math.max(-maxAbs, Math.min(maxAbs, z));
  const t = (clamped + maxAbs) / (2 * maxAbs); // 0 = -3.15, 0.5 = 0, 1 = +3.15
  const stops = [
    [0.0, [59, 76, 192]],
    [0.25, [130, 162, 232]],
    [0.5, [214, 221, 230]],
    [0.75, [238, 138, 108]],
    [1.0, [180, 4, 38]],
  ];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const u = (t - t0) / (t1 - t0);
      return `rgb(${lerp(c0[0], c1[0], u)}, ${lerp(c0[1], c1[1], u)}, ${lerp(c0[2], c1[2], u)})`;
    }
  }
  return 'rgb(180, 4, 38)';
}

function formatZ(z) {
  return `${z >= 0 ? '+' : '\u2212'}${Math.abs(z).toFixed(3)}`;
}

function formatP(p) {
  if (p < 0.001) return p.toExponential(2);
  return p.toFixed(4);
}

function statusInfo(region) {
  if (region.p_corrected < 0.05) {
    return { cls: 'status-sig', label: '\u2605 FDR < 0.05', short: 'FDR sig.' };
  }
  if (region.p < 0.05) {
    return { cls: 'status-nominal', label: '\u25C6 p < 0.05 (NS FDR)', short: 'Nominal only' };
  }
  if (region.z <= -1.0) {
    return { cls: 'status-neg', label: 'Below random', short: 'Below null' };
  }
  return { cls: 'status-ns', label: 'Not significant', short: 'NS' };
}

function formatStructure(structure) {
  return structure === 'cortex' ? 'Cortex' : 'Subcortex / brainstem';
}

function regionInterpretation(region) {
  const absZ = Math.abs(region.z).toFixed(2);
  const dir = region.z >= 0 ? 'above' : 'below';
  if (region.p_corrected < 0.05) {
    return `Risk-gene expression lies ${absZ} SD ${dir} the random-gene null mean. Survives Benjamini-Hochberg FDR correction across all 83 regions (q = ${region.p_corrected.toFixed(3)}).`;
  }
  if (region.p < 0.05) {
    return `Risk-gene expression is ${absZ} SD ${dir} the null mean (nominal p = ${region.p.toFixed(4)}), but does not pass the FDR q < 0.05 threshold across 83 tests.`;
  }
  if (region.label === 'hippocampus') {
    return `A classic early Alzheimer's region, yet risk-gene activity here is only ${absZ} SD ${dir} random genes (FDR q = ${region.p_corrected.toFixed(3)}).`;
  }
  return `Risk-gene expression is ${absZ} SD ${dir} the random-gene null mean and is not significantly enriched after multiple-testing correction.`;
}

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function getChartRegions() {
  const sorted = [...allRegions].sort((a, b) => b.z - a.z);
  switch (activeChartView) {
    case 'extremes':
      return [...sorted.slice(0, 12), ...sorted.slice(-12)];
    case 'cortex':
      return sorted.filter((r) => r.structure === 'cortex');
    case 'subcortex':
      return sorted.filter((r) => r.structure !== 'cortex');
    case 'early-ad':
      return sorted.filter((r) => EARLY_AD_LABELS.has(r.label));
    default:
      return sorted;
  }
}

function showTooltip(region, clientX, clientY) {
  const tip = document.getElementById('chart-tooltip');
  const st = statusInfo(region);
  tip.innerHTML = '';
  const strong = document.createElement('strong');
  strong.textContent = `${region.label} (${region.hemisphere})`;
  const line1 = document.createElement('div');
  line1.className = 'mono';
  line1.textContent = `z = ${formatZ(region.z)}  |  rank ${region.rank}/83`;
  const line2 = document.createElement('div');
  line2.className = 'mono';
  line2.textContent = `p = ${formatP(region.p)}  |  q = ${formatP(region.p_corrected)}`;
  const line3 = document.createElement('div');
  line3.textContent = st.label;
  tip.append(strong, line1, line2, line3);
  tip.hidden = false;

  const pad = 14;
  const rect = tip.getBoundingClientRect();
  let x = clientX + pad;
  let y = clientY + pad;
  if (x + rect.width > window.innerWidth - 10) x = clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 10) y = clientY - rect.height - pad;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}

function hideTooltip() {
  document.getElementById('chart-tooltip').hidden = true;
}

function renderChart() {
  const container = document.getElementById('chart-container');
  const subtitle = document.getElementById('chart-subtitle');
  const regions = getChartRegions();

  const viewLabels = {
    extremes: `Showing top 12 & bottom 12 of ${allRegions.length} regions`,
    all: `Showing all ${allRegions.length} regions`,
    cortex: `Showing ${regions.length} cortical regions`,
    subcortex: `Showing ${regions.length} subcortical & brainstem regions`,
    'early-ad': `Showing ${regions.length} highlighted regions (early AD & FDR peak)`,
  };
  subtitle.textContent = `${viewLabels[activeChartView]} · sorted by z-score`;

  const rowH = 24;
  const marginTop = 28;
  const marginBottom = 26;
  const labelW = 190;
  const rightPad = 78;
  const plotW = 480;
  const width = labelW + plotW + rightPad;
  const hasSplit = activeChartView === 'extremes';
  const splitGap = hasSplit ? 16 : 0;
  const height = marginTop + regions.length * rowH + splitGap + marginBottom;

  const minZ = -2.6;
  const maxZ = 3.5;
  const xScale = (val) => labelW + ((val - minZ) / (maxZ - minZ)) * plotW;
  const zeroX = xScale(0);

  const svg = createSvgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Diverging bar chart of z-scores for ${regions.length} brain regions`,
  });

  // Axis ticks
  const ticks = [-2, -1, 0, 1, 2, 3];
  for (const tick of ticks) {
    const x = xScale(tick);
    svg.appendChild(
      createSvgEl('line', {
        x1: x,
        y1: marginTop - 6,
        x2: x,
        y2: height - marginBottom + 4,
        class: tick === 0 ? 'chart-zero-line' : 'chart-grid-line',
      }),
    );
    const label = createSvgEl('text', {
      x,
      y: marginTop - 11,
      'text-anchor': 'middle',
      class: 'chart-axis-text',
    });
    label.textContent = tick > 0 ? `+${tick}` : String(tick);
    svg.appendChild(label);

    const bottomLabel = createSvgEl('text', {
      x,
      y: height - 8,
      'text-anchor': 'middle',
      class: 'chart-axis-text',
    });
    bottomLabel.textContent = tick > 0 ? `+${tick}` : String(tick);
    svg.appendChild(bottomLabel);
  }

  regions.forEach((region, idx) => {
    const yOffset = hasSplit && idx >= 12 ? splitGap : 0;
    const y = marginTop + idx * rowH + yOffset;

    if (hasSplit && idx === 12) {
      const dividerText = createSvgEl('text', {
        x: labelW + plotW / 2,
        y: y - 5,
        'text-anchor': 'middle',
        class: 'chart-axis-text',
      });
      dividerText.textContent = '··· middle 59 regions omitted in this view ···';
      svg.appendChild(dividerText);
    }

    const g = createSvgEl('g', {
      class: `chart-row${region.id === selectedRegionId ? ' is-selected' : ''}`,
      tabindex: '0',
      role: 'button',
      'data-region-id': region.id,
      'aria-label': `${region.label} (${region.hemisphere}), z-score ${formatZ(region.z)}, FDR q ${formatP(region.p_corrected)}`,
    });

    g.appendChild(
      createSvgEl('rect', {
        x: 2,
        y: y + 1,
        width: width - 4,
        height: rowH - 2,
        rx: 4,
        fill: 'transparent',
        class: 'row-bg',
      }),
    );

    const nameEl = createSvgEl('text', {
      x: labelW - 10,
      y: y + rowH / 2 + 4,
      'text-anchor': 'end',
      class: 'chart-label',
    });
    nameEl.textContent = `${region.label} (${region.hemisphere})`;
    g.appendChild(nameEl);

    const barStart = Math.min(zeroX, xScale(region.z));
    const barWidth = Math.max(2, Math.abs(xScale(region.z) - zeroX));
    g.appendChild(
      createSvgEl('rect', {
        x: barStart,
        y: y + 5,
        width: barWidth,
        height: rowH - 10,
        rx: 3,
        fill: coolwarmColor(region.z),
      }),
    );

    const valText = createSvgEl('text', {
      x: labelW + plotW + 10,
      y: y + rowH / 2 + 3.5,
      class: 'chart-value',
    });
    const marker = region.p_corrected < 0.05 ? ' \u2605' : region.p < 0.05 ? ' \u25C6' : '';
    valText.textContent = `${formatZ(region.z)}${marker}`;
    g.appendChild(valText);

    g.addEventListener('click', () => selectRegion(region.id, { scrollToTable: true }));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectRegion(region.id, { scrollToTable: true });
      }
    });
    g.addEventListener('pointermove', (e) => showTooltip(region, e.clientX, e.clientY));
    g.addEventListener('pointerleave', hideTooltip);
    g.addEventListener('focus', () => selectRegion(region.id, { scrollToTable: false }));

    svg.appendChild(g);
  });

  container.setAttribute('aria-busy', 'false');
  container.innerHTML = '';
  container.appendChild(svg);
}

function selectRegion(regionId, options = { scrollToTable: false }) {
  const region = allRegions.find((r) => r.id === Number(regionId));
  if (!region) return;
  selectedRegionId = region.id;

  const st = statusInfo(region);
  document.getElementById('inspector-title').textContent = `${region.label} (${region.hemisphere})`;
  const statusWrap = document.getElementById('inspector-status');
  statusWrap.innerHTML = '';
  const badge = document.createElement('span');
  badge.className = `status-badge ${st.cls}`;
  badge.textContent = st.label;
  statusWrap.appendChild(badge);

  document.getElementById('ins-id').textContent = String(region.id);
  document.getElementById('ins-rank').textContent = `${region.rank} / ${allRegions.length}`;
  document.getElementById('ins-hemi').textContent = HEMI_NAMES[region.hemisphere] || region.hemisphere;
  document.getElementById('ins-struct').textContent = formatStructure(region.structure);
  document.getElementById('ins-z').textContent = formatZ(region.z);
  document.getElementById('ins-p').textContent = formatP(region.p);
  document.getElementById('ins-q').textContent = formatP(region.p_corrected);
  document.getElementById('ins-note').textContent = regionInterpretation(region);

  document.querySelectorAll('.chart-row').forEach((el) => {
    el.classList.toggle('is-selected', Number(el.dataset.regionId) === region.id);
  });

  rowElementsById.forEach((tr, id) => {
    tr.classList.toggle('is-selected', id === region.id);
  });

  if (options.scrollToTable) {
    const tr = rowElementsById.get(region.id);
    if (tr && !tr.hidden) {
      tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function buildTableRows() {
  const tbody = document.getElementById('regions-tbody');
  tbody.innerHTML = '';
  rowElementsById.clear();

  const sorted = [...allRegions].sort((a, b) => b.z - a.z);
  const maxAbs = 3.2;

  for (const region of sorted) {
    const tr = document.createElement('tr');
    tr.dataset.regionId = String(region.id);
    if (region.p_corrected < 0.05) tr.classList.add('is-sig');
    if (region.id === selectedRegionId) tr.classList.add('is-selected');

    const tdRank = document.createElement('td');
    tdRank.className = 'num-col mono';
    tdRank.dataset.value = String(region.rank);
    tdRank.textContent = String(region.rank);

    const thLabel = document.createElement('th');
    thLabel.setAttribute('scope', 'row');
    thLabel.dataset.value = region.label;
    thLabel.textContent = region.label;

    const tdHemi = document.createElement('td');
    tdHemi.dataset.value = region.hemisphere;
    tdHemi.textContent = region.hemisphere;

    const tdStruct = document.createElement('td');
    tdStruct.dataset.value = region.structure;
    tdStruct.textContent = region.structure === 'cortex' ? 'Cortex' : 'Subcortex';

    const tdZ = document.createElement('td');
    tdZ.className = 'num-col mono';
    tdZ.dataset.value = String(region.z);
    const zWrap = document.createElement('span');
    zWrap.className = 'z-cell';
    const spark = document.createElement('span');
    spark.className = 'z-spark';
    spark.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('span');
    fill.className = 'z-spark-fill';
    const pct = Math.min(50, (Math.abs(region.z) / maxAbs) * 50);
    fill.style.background = coolwarmColor(region.z);
    if (region.z >= 0) {
      fill.style.left = '50%';
      fill.style.width = `${pct}%`;
    } else {
      fill.style.left = `${50 - pct}%`;
      fill.style.width = `${pct}%`;
    }
    spark.appendChild(fill);
    const zTxt = document.createElement('span');
    zTxt.textContent = formatZ(region.z);
    zWrap.append(spark, zTxt);
    tdZ.appendChild(zWrap);

    const tdP = document.createElement('td');
    tdP.className = 'num-col mono';
    tdP.dataset.value = String(region.p);
    tdP.textContent = formatP(region.p);

    const tdQ = document.createElement('td');
    tdQ.className = 'num-col mono';
    tdQ.dataset.value = String(region.p_corrected);
    tdQ.textContent = formatP(region.p_corrected);

    const tdStatus = document.createElement('td');
    const st = statusInfo(region);
    const badge = document.createElement('span');
    badge.className = `status-badge ${st.cls}`;
    badge.textContent = st.short;
    tdStatus.appendChild(badge);

    tr.append(tdRank, thLabel, tdHemi, tdStruct, tdZ, tdP, tdQ, tdStatus);
    tr.addEventListener('click', () => selectRegion(region.id, { scrollToTable: false }));
    rowElementsById.set(region.id, tr);
    tbody.appendChild(tr);
  }
}

function matchesFilter(region) {
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    const hay = `${region.label} ${region.hemisphere} ${region.structure} ${region.id}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  switch (activeFilter) {
    case 'cortex':
      return region.structure === 'cortex';
    case 'subcortex':
      return region.structure !== 'cortex';
    case 'sig':
      return region.p_corrected < 0.05;
    case 'nominal':
      return region.p < 0.05;
    case 'L':
      return region.hemisphere === 'L';
    case 'R':
      return region.hemisphere === 'R';
    case 'early-ad':
      return EARLY_AD_LABELS.has(region.label);
    default:
      return true;
  }
}

function applyFilters() {
  let visibleCount = 0;
  for (const region of allRegions) {
    const tr = rowElementsById.get(region.id);
    if (!tr) continue;
    const show = matchesFilter(region);
    tr.hidden = !show;
    if (show) visibleCount += 1;
  }

  document.getElementById('table-count').textContent =
    visibleCount === 1 ? '1 region shown' : `${visibleCount} regions shown`;
  document.getElementById('table-empty').hidden = visibleCount !== 0;
  document.getElementById('table-status').textContent =
    `Showing ${visibleCount} of ${allRegions.length} brain regions.`;
}

function sortRows(rows, index, type, direction) {
  const factor = direction === 'ascending' ? 1 : -1;
  const readVal = (row) => row.cells[index].dataset.value ?? row.cells[index].textContent.trim();
  const mapped = rows.map((row) => ({ row, val: readVal(row) }));
  mapped.sort((a, b) => {
    if (type === 'number') return factor * (Number(a.val) - Number(b.val));
    return factor * collator.compare(a.val, b.val);
  });
  return mapped.map((item) => item.row);
}

function reorderRows(tbody, orderedRows) {
  if (typeof tbody.moveBefore === 'function') {
    for (const row of orderedRows) tbody.moveBefore(row, null);
  } else {
    for (const row of orderedRows) tbody.appendChild(row);
  }
}

function initTableSorting() {
  const table = document.getElementById('regions-table');
  const tbody = document.getElementById('regions-tbody');
  const status = document.getElementById('table-status');

  const sortBy = (button) => {
    const th = button.closest('th');
    const isSameCol = th.cellIndex === currentSort.colIndex;
    const direction =
      isSameCol && th.getAttribute('aria-sort') === 'ascending'
        ? 'descending'
        : isSameCol && th.getAttribute('aria-sort') === 'descending'
          ? 'ascending'
          : 'ascending';

    for (const header of table.tHead.rows[0].cells) {
      header.removeAttribute('aria-sort');
    }
    th.setAttribute('aria-sort', direction);

    currentSort = { colIndex: th.cellIndex, type: th.dataset.type || 'text', direction };
    const ordered = sortRows([...tbody.rows], th.cellIndex, currentSort.type, direction);

    if (typeof table.startViewTransition === 'function' &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      table.startViewTransition(() => reorderRows(tbody, ordered));
    } else {
      reorderRows(tbody, ordered);
    }

    const visible = ordered.filter((r) => !r.hidden).length;
    status.textContent = `Sorted by ${button.textContent.trim()}, ${direction}, ${visible} visible rows`;
  };

  table.addEventListener('command', (event) => {
    if (event.command === '--sort' && event.source) {
      sortBy(event.source);
    }
  });

  // Fallback for browsers without invoker commands
  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    for (const button of table.tHead.querySelectorAll('button[command="--sort"]')) {
      button.addEventListener('click', () => sortBy(button));
    }
  }
}

function initControls() {
  document.querySelectorAll('[data-chart-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeChartView = btn.dataset.chartView;
      document.querySelectorAll('[data-chart-view]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      renderChart();
    });
  });

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      applyFilters();
    });
  });

  document.querySelectorAll('[data-region-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectRegion(Number(btn.dataset.regionId), { scrollToTable: true });
    });
  });

  const searchInput = document.getElementById('region-search');
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim();
    applyFilters();
  });
}

async function initApp() {
  initTheme();
  initControls();
  initTableSorting();

  try {
    const res = await fetch('/api/regions');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    allRegions = data.regions;

    const s = data.summary;
    document.getElementById('stat-genes').textContent = s.mappedGenes.toLocaleString();
    document.getElementById('stat-regions').textContent = String(s.totalRegions);
    document.getElementById('stat-regions-note').textContent =
      `${s.cortexCount} cortex \u00B7 ${s.subcortexCount} subcortex`;
    document.getElementById('stat-perms').textContent = s.permutations.toLocaleString();
    document.getElementById('stat-sig').textContent = `${s.significantCount} / ${s.totalRegions}`;

    buildTableRows();
    renderChart();
    selectRegion(selectedRegionId, { scrollToTable: false });
    applyFilters();
  } catch (err) {
    const container = document.getElementById('chart-container');
    container.setAttribute('aria-busy', 'false');
    container.innerHTML = '';
    const msg = document.createElement('p');
    msg.className = 'loading-text';
    msg.setAttribute('role', 'alert');
    msg.textContent = `Could not load brain expression results (${err.message}). Please refresh the page.`;
    container.appendChild(msg);
  }
}

initApp();
