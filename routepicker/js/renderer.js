/**
 * DOM rendering and UI update functions
 */

import { DOM_SELECTORS, POWER_STATS, DURATIONS, BEESWARM_CONFIG, LOADING_MESSAGES } from "./config.js";
import { trimName, slugify, cleanRouteName, generateElevationUrl, lerpColor, getGradientStyle, jitter, getElement, getElements, formatNumber } from "./utils.js";
import { getHistoryFactors } from "./calculations.js";

const TEAM_VELO_WEIGHTS = [
  { key: "sprint", weight: 0.103 },
  { key: "punch", weight: 0.215 },
  { key: "climb", weight: 0.131 },
  { key: "pursuit", weight: 0.2 },
  { key: "endurance", weight: 0.351 }
];

const riderSort = {
  home: { key: "zmap", direction: "desc" },
  away: { key: "zmap", direction: "desc" }
};

const VELO_SCORE_CATEGORIES = [
  { minimum: 880, name: "diamond", label: "Diamond" },
  { minimum: 800, name: "ruby", label: "Ruby" },
  { minimum: 720, name: "emerald", label: "Emerald" },
  { minimum: 640, name: "sapphire", label: "Sapphire" },
  { minimum: 580, name: "amethyst", label: "Amethyst" },
  { minimum: 520, name: "platinum", label: "Platinum" },
  { minimum: 460, name: "gold", label: "Gold" },
  { minimum: 400, name: "silver", label: "Silver" },
  { minimum: 350, name: "bronze", label: "Bronze" },
  { minimum: 0, name: "copper", label: "Copper" }
];

function calculateWeightedVelo(factors) {
  return TEAM_VELO_WEIGHTS.every(({ key }) => Number.isFinite(factors[key]))
    ? TEAM_VELO_WEIGHTS.reduce((total, { key, weight }) => total + factors[key] * weight, 0)
    : NaN;
}

function getVeloScoreCategory(score) {
  if (!Number.isFinite(score) || score < 0) return null;
  const displayedScore = Math.round(score);
  return VELO_SCORE_CATEGORIES.find(({ minimum }) => displayedScore >= minimum) || null;
}

function getZftpWkg(rider) {
  const zftp = rider.zftp;
  const weight = rider.zr?.weight;
  return Number.isFinite(zftp) && zftp !== 0 && Number.isFinite(weight) && weight > 0
    ? zftp / weight
    : NaN;
}

function getZmapWkg(rider) {
  const zmap = rider.zmapWkg;
  return Number.isFinite(zmap) && zmap !== 0 ? zmap : NaN;
}

function getSummaryMetricColor(min, max, value) {
  if (!Number.isFinite(value)) return lerpColor(min, max, "N/A");
  if (min === max) return lerpColor(0, 1, 1);
  return lerpColor(min, max, value);
}

function sortHeading(label, key, teamType, sort) {
  const active = sort.key === key;
  const direction = active ? sort.direction : "desc";
  const indicator = active ? (direction === "desc" ? " ↓" : " ↑") : "";
  return `<button class="rider-sort-button" type="button" data-team="${teamType}" data-sort-key="${key}" aria-pressed="${active}" aria-label="Sort by ${label}">${label}${indicator}</button>`;
}

function getRiderSortValue(entry, key) {
  const { rider, factors, overall } = entry;
  if (key === "name") return rider.name || "";
  if (key === "velo") return overall;
  if (key === "weight") return rider.zr?.weight;
  if (key === "phenotype") return rider.zr?.phenotype?.value;
  if (key === "zmap") return getZmapWkg(rider);
  if (key === "zftp") return getZftpWkg(rider);
  if (key.startsWith("wkg")) return rider.zr?.power?.[key]?.[0];
  return factors[key];
}

function compareRiderEntries(a, b, key, direction) {
  const aValue = getRiderSortValue(a, key);
  const bValue = getRiderSortValue(b, key);
  const aMissing = aValue == null || (typeof aValue === "number" && !Number.isFinite(aValue));
  const bMissing = bValue == null || (typeof bValue === "number" && !Number.isFinite(bValue));

  if (aMissing || bMissing) {
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    return a.rider.name.localeCompare(b.rider.name);
  }

  const comparison = typeof aValue === "string"
    ? aValue.localeCompare(bValue)
    : aValue - bValue;
  return (direction === "desc" ? -1 : 1) * comparison ||
    a.rider.name.localeCompare(b.rider.name);
}

export function toggleRiderSort(teamType, key) {
  const sort = riderSort[teamType];
  if (!sort) return;
  if (sort.key === key) {
    sort.direction = sort.direction === "desc" ? "asc" : "desc";
  } else {
    sort.key = key;
    sort.direction = key === "name" || key === "phenotype" ? "asc" : "desc";
  }
}

/**
 * Set version banner text
 */
export function renderVersionBanner(version) {
  const banner = getElement(DOM_SELECTORS.versionBanner);
  if (banner) {
    banner.textContent = `Zwift Ladder Route Picker — JS build: ${version}`;
  }
}

/**
 * Initialize all collapsible sections
 */
export function initCollapsibles() {
  getElements(DOM_SELECTORS.collapsible).forEach((section) => {
    const header = section.querySelector(DOM_SELECTORS.collapsibleHeader);
    const chevron = section.querySelector(DOM_SELECTORS.chevron);
    const targetId = section.dataset.target;
    const content = document.getElementById(targetId);

    if (!header || !chevron || !content) {
      console.warn("Collapsible section missing required elements:", targetId);
      return;
    }

    header.addEventListener("click", () => {
      const isOpen = content.style.display === "block";
      content.style.display = isOpen ? "none" : "block";
      chevron.textContent = isOpen ? "▼" : "▲";
    });
  });
}

/**
 * Populate team dropdown with sorted teams
 * Can be used for home, away, or opponent team selection
 */
export function populateOpponentDropdown(teams, selectorId = null) {
  const selector = selectorId || DOM_SELECTORS.homeTeamSelect;
  const select = getElement(selector);
  if (!select) {
    console.error("Team select element not found:", selector);
    return;
  }

  // Sort teams alphabetically
  const sortedTeams = [...teams]
    .sort((a, b) => a.name.localeCompare(b.name));

  sortedTeams.forEach((team) => {
    const option = document.createElement("option");
    option.value = team.number;
    option.textContent = team.name;
    select.appendChild(option);
  });

  console.log(`Team dropdown populated with ${sortedTeams.length} teams`);
}

/**
 * Render the selected team's ladder neighborhood and, when selected, the
 * ladder span toward the away team.
 */
export function renderTeamLadderSummary(teams, homeTeamNumber, awayTeamNumber) {
  const summary = document.getElementById("team-ladder-summary");
  if (!summary) {
    console.error("Team ladder summary element not found");
    return;
  }

  summary.replaceChildren();
  const homeTeam = teams.find((team) => team.number === homeTeamNumber);
  const awayTeam = teams.find((team) => team.number === awayTeamNumber);
  if (!homeTeam) {
    summary.textContent = "Select a home team to see its ladder position.";
    return;
  }

  const homeRegion = homeTeam.positions?.region;
  const awayRegion = awayTeam?.positions?.region;
  const sameRegion = Boolean(
    awayTeam && homeRegion?.name && awayRegion?.name && homeRegion.name === awayRegion.name
  );
  const rankType = awayTeam
    ? (sameRegion ? "region" : "world")
    : (homeRegion?.name ? "region" : "world");
  const positionLabel = rankType === "region" ? homeRegion.name : "World";
  const rankLabel = positionLabel;
  const getRank = (team) => {
    const rank = rankType === "region" ? team.positions?.region?.rank : team.positions?.world;
    return Number.isFinite(rank) ? rank : null;
  };
  const formatPosition = (team) => {
    const rank = getRank(team);
    return rank === null ? "Position unavailable" : `${rankLabel} #${rank}`;
  };

  const positions = document.createElement("div");
  positions.className = "team-ladder-positions";
  [
    { team: homeTeam, label: "Home", className: "team-ladder-home" },
    ...(awayTeam ? [{ team: awayTeam, label: "Away", className: "team-ladder-away" }] : [])
  ].forEach(({ team, label, className }) => {
    const item = document.createElement("p");
    item.className = className;
    const role = document.createElement("strong");
    role.textContent = `${label}: `;
    item.append(role, document.createTextNode(`${formatPosition(team)} — ${team.name}`));
    positions.appendChild(item);
  });
  summary.appendChild(positions);

  const rankedTeams = teams
    .filter((team) => {
      if (rankType === "region" && team.positions?.region?.name !== positionLabel) return false;
      return getRank(team) !== null;
    })
    .sort((a, b) => getRank(a) - getRank(b) || a.name.localeCompare(b.name));
  const homeIndex = rankedTeams.findIndex((team) => team.number === homeTeam.number);
  const awayIndex = awayTeam
    ? rankedTeams.findIndex((team) => team.number === awayTeam.number)
    : -1;
  if (homeIndex === -1 || (awayTeam && awayIndex === -1)) {
    const message = document.createElement("p");
    message.className = "team-ladder-unavailable";
    message.textContent = "Ladder comparison is unavailable for these teams.";
    summary.appendChild(message);
    return;
  }

  const visibleIndexes = new Set();
  if (awayIndex === -1) {
    const homeStart = Math.max(0, homeIndex - 5);
    const homeEnd = Math.min(rankedTeams.length - 1, homeIndex + 5);
    for (let index = homeStart; index <= homeEnd; index += 1) {
      visibleIndexes.add(index);
    }
  } else {
    const direction = awayIndex < homeIndex ? -1 : 1;
    const wrongDirection = -direction;
    for (let offset = 1; offset <= 2; offset += 1) {
      const index = homeIndex + wrongDirection * offset;
      if (index >= 0 && index < rankedTeams.length) visibleIndexes.add(index);
    }

    visibleIndexes.add(homeIndex);
    for (let offset = 1; offset <= 5; offset += 1) {
      const index = homeIndex + direction * offset;
      if ((direction < 0 && index < awayIndex) || (direction > 0 && index > awayIndex)) break;
      visibleIndexes.add(index);
    }

    visibleIndexes.add(awayIndex);
    for (let offset = 1; offset <= 2; offset += 1) {
      const index = awayIndex + direction * offset;
      if (index >= 0 && index < rankedTeams.length) visibleIndexes.add(index);
    }

    for (let offset = 6; offset < Math.abs(awayIndex - homeIndex) && visibleIndexes.size < 15; offset += 1) {
      visibleIndexes.add(homeIndex + direction * offset);
    }
  }
  const orderedIndexes = [...visibleIndexes].sort((a, b) => a - b);

  const averageFactors = [
    { key: "sprint", label: "SPR" },
    { key: "punch", label: "PUN" },
    { key: "climb", label: "CLI" },
    { key: "pursuit", label: "PUR" },
    { key: "endurance", label: "END" }
  ];
  const table = document.createElement("table");
  table.className = "results-table team-ladder-table";
  const columns = document.createElement("colgroup");
  [7, 41, ...averageFactors.map(() => 8), 12].forEach((width) => {
    const column = document.createElement("col");
    column.style.width = `${width}%`;
    columns.appendChild(column);
  });
  table.appendChild(columns);

  const head = document.createElement("thead");
  const averageRow = document.createElement("tr");
  const rankHeading = document.createElement("th");
  rankHeading.rowSpan = 2;
  rankHeading.scope = "col";
  rankHeading.textContent = "Rank";
  const teamHeading = document.createElement("th");
  teamHeading.rowSpan = 2;
  teamHeading.scope = "col";
  teamHeading.textContent = "Team";
  const averagesHeading = document.createElement("th");
  averagesHeading.colSpan = averageFactors.length + 1;
  averagesHeading.scope = "colgroup";
  averagesHeading.textContent = "Team vELO2 averages";
  averageRow.append(rankHeading, teamHeading, averagesHeading);
  head.appendChild(averageRow);

  const factorRow = document.createElement("tr");
  averageFactors.forEach((factor) => {
    const cell = document.createElement("th");
    cell.scope = "col";
    if (factor.key === "sprint") cell.className = "team-ladder-sprint-heading";
    cell.textContent = factor.label;
    factorRow.appendChild(cell);
  });
  const totalHeading = document.createElement("th");
  totalHeading.scope = "col";
  totalHeading.textContent = "Total";
  factorRow.appendChild(totalHeading);
  head.appendChild(factorRow);
  table.appendChild(head);

  const body = document.createElement("tbody");
  orderedIndexes.forEach((teamIndex, index) => {
    const previousIndex = orderedIndexes[index - 1];
    if (index > 0 && teamIndex - previousIndex > 1) {
      const omittedRow = document.createElement("tr");
      omittedRow.className = "team-ladder-omitted";
      const omittedCell = document.createElement("td");
      omittedCell.colSpan = 3 + averageFactors.length;
      omittedCell.textContent = `… ${teamIndex - previousIndex - 1} teams omitted …`;
      omittedRow.appendChild(omittedCell);
      body.appendChild(omittedRow);
    }

    const team = rankedTeams[teamIndex];
    const row = document.createElement("tr");
    if (team.number === homeTeam.number) row.classList.add("team-ladder-home");
    if (awayTeam && team.number === awayTeam.number) row.classList.add("team-ladder-away");
    const positionCell = document.createElement("td");
    positionCell.textContent = String(getRank(team));
    const teamCell = document.createElement("td");
    teamCell.textContent = team.name;
    const weightedTotal = calculateWeightedVelo(team.averages || {});
    const totalCell = document.createElement("td");
    totalCell.textContent = formatNumber(weightedTotal, 0);
    row.append(
      positionCell,
      teamCell,
      ...averageFactors.map((factor) => {
        const cell = document.createElement("td");
        cell.textContent = formatNumber(team.averages?.[factor.key], 0);
        return cell;
      }),
      totalCell
    );
    body.appendChild(row);
  });
  table.appendChild(body);
  summary.appendChild(table);
}

/**
 * Populate route selectors and keep the route list filtered by world.
 */
export function populateRouteSelectors(routes, world = "") {
  const worldSelect = getElement(DOM_SELECTORS.routeWorldSelect);
  const routeSelect = getElement(DOM_SELECTORS.routeSelect);
  if (!worldSelect || !routeSelect) {
    console.error("Route selector elements not found");
    return;
  }

  if (worldSelect.options.length <= 1) {
    [...new Set(routes.map((route) => route.World))]
      .sort((a, b) => a.localeCompare(b))
      .forEach((routeWorld) => {
        worldSelect.appendChild(new Option(routeWorld, routeWorld));
      });
  }

  worldSelect.value = world;
  const filteredRoutes = world
    ? routes.filter((route) => route.World === world)
    : routes;
  routeSelect.innerHTML = '<option value="">Select a route</option>';
  filteredRoutes.forEach((route) => {
    routeSelect.appendChild(new Option(`${route.World} — ${route.Route}`, String(routes.indexOf(route))));
  });
}

/**
 * Render the selected route profile and combined rider ranking.
 */
export function renderRouteRiderRankings(route, riders, homeTeamName = "Home", awayTeamName = "Away", showTeamSummary = false) {
  const info = getElement(DOM_SELECTORS.routeInfo);
  const profile = getElement(DOM_SELECTORS.routeProfile);
  const table = getElement(DOM_SELECTORS.routeRiderRankings);
  if (!info || !profile || !table) {
    console.error("Selected route result elements not found");
    return;
  }

  if (!route) {
    info.innerHTML = "<p>Select a route to see its details.</p>";
    profile.innerHTML = "<p>Select a route to see its profile and rider ranking.</p>";
    table.innerHTML = "";
    return;
  }

  info.innerHTML = `
    <div class="route-profile-details">
      <strong><a href="${route.URL}" target="_blank" class="route-link">${route.Route}</a></strong>
      <span class="route-world">${route.World}</span>
      <span class="route-type">${route.Type}</span>
      <span class="route-length">${route.Length} km</span>
      <span class="route-elevation">${route.Elevation} m elevation</span>
      <span class="route-lead-in">${route.Lead_in} km lead-in</span>
      <span class="route-weightings">
        <span><b>SPR</b><strong>${formatNumber(route.Sprint * 100, 0)}%</strong></span>
        <span><b>PUN</b><strong>${formatNumber(route.Punch * 100, 0)}%</strong></span>
        <span><b>CLI</b><strong>${formatNumber(route.Climb * 100, 0)}%</strong></span>
        <span><b>PUR</b><strong>${formatNumber(route.Pursuit * 100, 0)}%</strong></span>
        <span><b>END</b><strong>${formatNumber(route.Endurance * 100, 0)}%</strong></span>
      </span>
    </div>
  `;
  profile.innerHTML = `
    <div class="elevation-wrapper">
      <div class="elevation-scale"><img class="elevation-img" src="${generateElevationUrl(route.World, route.Route)}" alt="${route.Route} elevation profile"></div>
    </div>
  `;

  const ranked = riders
    .filter((rider) => rider.selected === true)
    .sort((a, b) => b.routeScore - a.routeScore);
  const powerHeaders = ["Weight", "Phenotype", "5s", "15s", "30s", "1m", "2m", "5m", "20m"];
  const powerKeys = ["wkg5", "wkg15", "wkg30", "wkg60", "wkg120", "wkg300", "wkg1200"];
  const powerRanges = Object.fromEntries(powerKeys.map((key) => {
    const values = ranked
      .map((rider) => rider.zr?.power?.[key]?.[0])
      .filter((value) => typeof value === "number");
    return [key, {
      min: values.length ? Math.min(...values) : NaN,
      max: values.length ? Math.max(...values) : NaN
    }];
  }));
  const renderRows = (teamRiders, includeExpectedPosition) => teamRiders.length
    ? teamRiders.map((rider, index) => {
        const zr = rider.zr || {};
        const power = zr.power || {};
        return `<tr class="${rider.team === "home" ? "route-home-row" : "route-away-row"}">
          ${includeExpectedPosition ? `<td>${index + 1}</td>` : ""}
          <td><a href="https://zwiftracing.app/riders/${rider.id}" target="_blank" class="rider-link">${trimName(rider.name)}</a>${rider.lowSampleWarning ? `<span class="low-sample-warning" title="Rider has fewer than 5 race finishes in 90 days. Data may be unreliable.">⚠️</span>` : ""}</td>
          <td>${formatNumber(rider.routeScore, 0)}</td>
          <td>${formatNumber(Math.round(zr.weight), 0)}</td>
          <td>${zr.phenotype?.value ?? "Unknown"}</td>
          ${powerKeys.map((key) => `<td style="background:${lerpColor(powerRanges[key].min, powerRanges[key].max, power[key]?.[0])};">${formatNumber(power[key]?.[0])}</td>`).join("")}
        </tr>`;
      }).join("")
    : `<tr><td colspan="${includeExpectedPosition ? 12 : 11}">No riders are selected.</td></tr>`;

  const renderTable = (title, teamRiders, includeExpectedPosition) => `
    <div class="route-rankings-team">
      <h3>${title}</h3>
      <table class="results-table route-rankings-table${includeExpectedPosition ? "" : " team-summary-table"}">
        <thead><tr>
          ${includeExpectedPosition ? "<th>Exp #</th>" : ""}
          <th>Rider</th><th>vELO</th>
          ${powerHeaders.map((header) => `<th>${header}</th>`).join("")}
        </tr></thead>
        <tbody>${renderRows(teamRiders, includeExpectedPosition)}</tbody>
      </table>
    </div>
  `;

  if (showTeamSummary) {
    table.innerHTML = `
      <div class="route-rankings-team-grid">
        ${renderTable(homeTeamName, ranked.filter((rider) => rider.team === "home"), false)}
        ${renderTable(awayTeamName, ranked.filter((rider) => rider.team === "away"), false)}
      </div>
    `;
  } else {
    table.innerHTML = renderTable("Expected finish position", ranked, true);
  }
}

export function renderExpectedPoints(route, points, homeTeamName, awayTeamName) {
  const container = getElement(DOM_SELECTORS.expectedPoints);
  if (!container) {
    console.error("Expected points element not found");
    return;
  }

  if (!route) {
    container.innerHTML = "";
    return;
  }

  const homeWinner = points.home > points.away;
  const awayWinner = points.away > points.home;
  container.innerHTML = `
    <strong class="expected-result-label" title="Calculated as the average result across the selected riders. If 5 or more riders are selected, the calculation assumes a 5v5 race.">Expected result</strong>
    <div class="expected-scoreline">
      <span class="expected-team expected-home${homeWinner ? " expected-winner" : ""}">
        <span class="expected-team-name">${homeTeamName}</span>
        <span class="expected-score">${formatNumber(points.home, 0)}</span>
        <span class="expected-points-label">points</span>
      </span>
      <span class="expected-versus">v</span>
      <span class="expected-team expected-away${awayWinner ? " expected-winner" : ""}">
        <span class="expected-team-name">${awayTeamName}</span>
        <span class="expected-score">${formatNumber(points.away, 0)}</span>
        <span class="expected-points-label">points</span>
      </span>
    </div>
  `;
}

/**
 * Render unified rider table (CLS or Opponent)
 * Supports summary, vELO factors, and power metrics views
 */
export function renderRiderTable(riders, containerId, teamType) {
  const view = document.querySelector(`${DOM_SELECTORS.riderViewOption}[aria-pressed="true"]`)?.dataset.view || "summary";
  const sort = riderSort[teamType] || riderSort.home;

  const container = document.getElementById(containerId);
  if (!container) {
    console.error(`Container not found: ${containerId}`);
    return;
  }

  container.innerHTML = "";

  // Calculate column min/max for power heatmap
  const columnMin = {};
  const columnMax = {};
  const factorKeys = ["sprint", "punch", "climb", "pursuit", "endurance"];
  const factorMin = {};
  const factorMax = {};
  const getRiderFactors = (rider) => {
    const historyFactors = getHistoryFactors(rider);
    return Object.fromEntries(
      ["sprint", "punch", "climb", "pursuit", "endurance"]
        .map((key) => [key, historyFactors[key]?.after])
    );
  };

  POWER_STATS.forEach((stat) => {
    const values = riders
      .map((r) => r.zr?.power?.[stat]?.[0])
      .filter((v) => typeof v === "number");

    columnMin[stat] = values.length ? Math.min(...values) : NaN;
    columnMax[stat] = values.length ? Math.max(...values) : NaN;
  });

  factorKeys.forEach((key) => {
    const values = riders
      .map((rider) => rider.zr?.velo?.factors?.[key])
      .filter((value) => typeof value === "number");

    factorMin[key] = values.length ? Math.min(...values) : NaN;
    factorMax[key] = values.length ? Math.max(...values) : NaN;
  });

  const zmapValues = riders.map(getZmapWkg).filter(Number.isFinite);
  const zftpValues = riders.map(getZftpWkg).filter(Number.isFinite);
  columnMin.zmap = zmapValues.length ? Math.min(...zmapValues) : NaN;
  columnMax.zmap = zmapValues.length ? Math.max(...zmapValues) : NaN;
  columnMin.zftp = zftpValues.length ? Math.min(...zftpValues) : NaN;
  columnMax.zftp = zftpValues.length ? Math.max(...zftpValues) : NaN;

  const orderedRiders = riders
    .map((rider) => {
      const factors = getRiderFactors(rider);
      return { rider, factors, overall: calculateWeightedVelo(factors) };
    })
    .sort((a, b) => compareRiderEntries(a, b, sort.key, sort.direction));

  // Headers for summary view
  const summaryHeader = document.createElement("div");
  summaryHeader.className = "input-headings summary-mode";
  const allSelected = riders.length > 0 && riders.every((rider) => rider.selected === true);
  summaryHeader.innerHTML = `
    <button class="select-all-team rider-select${allSelected ? " selected" : ""}" data-team="${teamType}" type="button" aria-label="${allSelected ? "Unselect all riders" : "Select all riders"}" title="${allSelected ? "Unselect all riders" : "Select all riders"}"></button>
    ${sortHeading("Name", "name", teamType, sort)}
    ${sortHeading("vELO", "velo", teamType, sort)}
    ${sortHeading("Weight", "weight", teamType, sort)}
    ${sortHeading("Phenotype", "phenotype", teamType, sort)}
    ${sortHeading("zMAP", "zmap", teamType, sort)}
    ${sortHeading("zFTP", "zftp", teamType, sort)}
  `;

  // Headers for factor view
  const factorHeader = document.createElement("div");
  factorHeader.className = "input-headings factors-mode";
  factorHeader.innerHTML = `
    <button class="select-all-team rider-select${allSelected ? " selected" : ""}" data-team="${teamType}" type="button" aria-label="${allSelected ? "Unselect all riders" : "Select all riders"}" title="${allSelected ? "Unselect all riders" : "Select all riders"}"></button>
    ${sortHeading("Name", "name", teamType, sort)}
    ${sortHeading("SPR", "sprint", teamType, sort)}
    ${sortHeading("PUN", "punch", teamType, sort)}
    ${sortHeading("CLI", "climb", teamType, sort)}
    ${sortHeading("PUR", "pursuit", teamType, sort)}
    ${sortHeading("END", "endurance", teamType, sort)}
  `;

  // Headers for power view
  const powerHeader = document.createElement("div");
  powerHeader.className = "input-headings power-mode";
  powerHeader.innerHTML = `
    <button class="select-all-team rider-select${allSelected ? " selected" : ""}" data-team="${teamType}" type="button" aria-label="${allSelected ? "Unselect all riders" : "Select all riders"}" title="${allSelected ? "Unselect all riders" : "Select all riders"}"></button>
    ${sortHeading("Name", "name", teamType, sort)}
    ${sortHeading("5s", "wkg5", teamType, sort)}
    ${sortHeading("15s", "wkg15", teamType, sort)}
    ${sortHeading("30s", "wkg30", teamType, sort)}
    ${sortHeading("1m", "wkg60", teamType, sort)}
    ${sortHeading("2m", "wkg120", teamType, sort)}
    ${sortHeading("5m", "wkg300", teamType, sort)}
    ${sortHeading("20m", "wkg1200", teamType, sort)}
  `;

  container.appendChild(summaryHeader);
  container.appendChild(factorHeader);
  container.appendChild(powerHeader);

  // Render each rider
  orderedRiders.forEach(({ rider, factors, overall }) => {
    const zr = rider.zr || {};
    const zmapWkg = getZmapWkg(rider);
    const zftpWkg = getZftpWkg(rider);
    const power = zr.power || {};

    // Summary row
    const summaryRow = document.createElement("div");
    summaryRow.className = `rider-row summary-mode${rider.selected === true ? "" : " rider-unselected"}`;
    summaryRow.dataset.team = teamType;
    summaryRow.dataset.id = String(rider.id);
    const veloCategory = getVeloScoreCategory(overall);
    summaryRow.innerHTML = `
      <div class="rider-selection">
        <input type="checkbox" class="rider-select" aria-label="Select ${trimName(rider.name)}" ${rider.selected === true ? "checked" : ""}>
      </div>
      <a href="https://zwiftracing.app/riders/${rider.id}" target="_blank" class="rider-link">
        ${trimName(rider.name)}
        ${rider.lowSampleWarning ? `<span class="low-sample-warning" title="Rider has fewer than 5 race finishes in 90 days. Data may be unreliable.">⚠️</span>` : ""}
      </a>
      <div class="profile-cell rider-overall${veloCategory ? ` rider-velo-${veloCategory.name}` : ""}"${veloCategory ? ` title="${veloCategory.label}"` : ""}>${formatNumber(overall, 0)}</div>
      <div class="profile-cell weight">${formatNumber(rider.zr?.weight, 0)}</div>
      <div class="profile-cell phenotype">${rider.zr?.phenotype?.value ?? "Unknown"}</div>
      <div class="profile-cell rider-zmap" style="background:${getSummaryMetricColor(columnMin.zmap, columnMax.zmap, zmapWkg)};">${formatNumber(zmapWkg, 2)}</div>
      <div class="profile-cell rider-zftp" style="background:${getSummaryMetricColor(columnMin.zftp, columnMax.zftp, zftpWkg)};">${formatNumber(zftpWkg, 2)}</div>
    `;

    // Factor row
    const factorRow = document.createElement("div");
    factorRow.className = `rider-row factors-mode${rider.selected === true ? "" : " rider-unselected"}`;
    factorRow.dataset.team = teamType;
    factorRow.dataset.id = String(rider.id);
    factorRow.innerHTML = `
      <div class="rider-selection">
        <input type="checkbox" class="rider-select" aria-label="Select ${trimName(rider.name)}" ${rider.selected === true ? "checked" : ""}>
      </div>
      <a href="https://zwiftracing.app/riders/${rider.id}" target="_blank" class="rider-link">
        ${trimName(rider.name)}
        ${rider.lowSampleWarning ? `<span class="low-sample-warning" title="Rider has fewer than 5 race finishes in 90 days. Data may be unreliable.">⚠️</span>` : ""}
      </a>
      <div class="profile-cell rider-sprint" style="background:${lerpColor(factorMin.sprint, factorMax.sprint, factors.sprint)};">${formatNumber(factors.sprint, 0)}</div>
      <div class="profile-cell rider-punch" style="background:${lerpColor(factorMin.punch, factorMax.punch, factors.punch)};">${formatNumber(factors.punch, 0)}</div>
      <div class="profile-cell rider-climb" style="background:${lerpColor(factorMin.climb, factorMax.climb, factors.climb)};">${formatNumber(factors.climb, 0)}</div>
      <div class="profile-cell rider-pursuit" style="background:${lerpColor(factorMin.pursuit, factorMax.pursuit, factors.pursuit)};">${formatNumber(factors.pursuit, 0)}</div>
      <div class="profile-cell rider-endurance" style="background:${lerpColor(factorMin.endurance, factorMax.endurance, factors.endurance)};">${formatNumber(factors.endurance, 0)}</div>
    `;

    // Power row with heatmap coloring
    const v5 = power.wkg5?.[0];
    const v15 = power.wkg15?.[0];
    const v30 = power.wkg30?.[0];
    const v60 = power.wkg60?.[0];
    const v120 = power.wkg120?.[0];
    const v300 = power.wkg300?.[0];
    const v1200 = power.wkg1200?.[0];

    const powerRow = document.createElement("div");
    powerRow.className = `rider-row power-mode${rider.selected === true ? "" : " rider-unselected"}`;
    powerRow.dataset.team = teamType;
    powerRow.dataset.id = String(rider.id);
    powerRow.innerHTML = `
      <div class="rider-selection">
        <input type="checkbox" class="rider-select" aria-label="Select ${trimName(rider.name)}" ${rider.selected === true ? "checked" : ""}>
      </div>
      <a href="https://zwiftracing.app/riders/${rider.id}" target="_blank" class="rider-link">
        ${trimName(rider.name)}
        ${rider.lowSampleWarning ? `<span class="low-sample-warning" title="Rider has fewer than 5 race finishes in 90 days. Data may be unreliable.">⚠️</span>` : ""}
      </a>
      <div class="profile-cell wkg5"   style="background:${lerpColor(columnMin.wkg5,   columnMax.wkg5,   v5)};">${formatNumber(v5)}</div>
      <div class="profile-cell wkg15"  style="background:${lerpColor(columnMin.wkg15,  columnMax.wkg15,  v15)};">${formatNumber(v15)}</div>
      <div class="profile-cell wkg30"  style="background:${lerpColor(columnMin.wkg30,  columnMax.wkg30,  v30)};">${formatNumber(v30)}</div>
      <div class="profile-cell wkg60"  style="background:${lerpColor(columnMin.wkg60,  columnMax.wkg60,  v60)};">${formatNumber(v60)}</div>
      <div class="profile-cell wkg120" style="background:${lerpColor(columnMin.wkg120, columnMax.wkg120, v120)};">${formatNumber(v120)}</div>
      <div class="profile-cell wkg300" style="background:${lerpColor(columnMin.wkg300, columnMax.wkg300, v300)};">${formatNumber(v300)}</div>
      <div class="profile-cell wkg1200" style="background:${lerpColor(columnMin.wkg1200, columnMax.wkg1200, v1200)};">${formatNumber(v1200)}</div>
    `;

    container.appendChild(summaryRow);
    container.appendChild(factorRow);
    container.appendChild(powerRow);
  });

  // Show only the selected view.
  getElements(".summary-mode").forEach((el) => {
    el.style.display = view === "summary" ? "grid" : "none";
  });
  getElements(".factors-mode").forEach((el) => {
    el.style.display = view === "factors" ? "grid" : "none";
  });
  getElements(".power-mode").forEach((el) => {
    el.style.display = view === "power" ? "grid" : "none";
  });
}

/**
 * Show loading message in a container
 */
export function showLoadingMessage(containerId, message) {
  const container = document.getElementById(containerId);
  if (container) {
    container.innerHTML = `<div class="loading-msg">${message}</div>`;
  }
}

/**
 * Render team average vELO scores with gradient differences
 */
export function renderAverages(riders) {
  const hasUsableFactorScores = (rider) =>
    TEAM_VELO_WEIGHTS.every(({ key }) => {
      const value = rider[key];
      return Number.isFinite(value) && value !== 0;
    });
  const homeRiders = riders.filter(
    (r) => r.team === "home" && r.selected === true && hasUsableFactorScores(r)
  );
  const awayRiders = riders.filter(
    (r) => r.team === "away" && r.selected === true && hasUsableFactorScores(r)
  );

  function avg(team, key) {
    if (team.length === 0) return 0;
    const total = team.reduce((sum, r) => sum + (r[key] || 0), 0);
    return total / team.length;
  }

  const homeAvg = {
    sprint: avg(homeRiders, "sprint"),
    punch: avg(homeRiders, "punch"),
    climb: avg(homeRiders, "climb"),
    pursuit: avg(homeRiders, "pursuit"),
    endurance: avg(homeRiders, "endurance")
  };

  const awayAvg = {
    sprint: avg(awayRiders, "sprint"),
    punch: avg(awayRiders, "punch"),
    climb: avg(awayRiders, "climb"),
    pursuit: avg(awayRiders, "pursuit"),
    endurance: avg(awayRiders, "endurance")
  };

  const diff = {
    sprint: homeAvg.sprint - awayAvg.sprint,
    punch: homeAvg.punch - awayAvg.punch,
    climb: homeAvg.climb - awayAvg.climb,
    pursuit: homeAvg.pursuit - awayAvg.pursuit,
    endurance: homeAvg.endurance - awayAvg.endurance
  };

  const tbody = getElement(DOM_SELECTORS.teamAverages);
  if (!tbody) {
    console.error("Team averages element not found");
    return;
  }

  tbody.innerHTML = `
    <tr>
      <td>Home</td>
      <td>${formatNumber(homeAvg.sprint, 0)}</td>
      <td>${formatNumber(homeAvg.punch, 0)}</td>
      <td>${formatNumber(homeAvg.climb, 0)}</td>
      <td>${formatNumber(homeAvg.pursuit, 0)}</td>
      <td>${formatNumber(homeAvg.endurance, 0)}</td>
    </tr>
    <tr>
      <td>Away</td>
      <td>${formatNumber(awayAvg.sprint, 0)}</td>
      <td>${formatNumber(awayAvg.punch, 0)}</td>
      <td>${formatNumber(awayAvg.climb, 0)}</td>
      <td>${formatNumber(awayAvg.pursuit, 0)}</td>
      <td>${formatNumber(awayAvg.endurance, 0)}</td>
    </tr>
    <tr>
      <td>Difference</td>
      <td class="diff-cell" style="${getGradientStyle(diff.sprint)}">${formatNumber(diff.sprint, 0)}</td>
      <td class="diff-cell" style="${getGradientStyle(diff.punch)}">${formatNumber(diff.punch, 0)}</td>
      <td class="diff-cell" style="${getGradientStyle(diff.climb)}">${formatNumber(diff.climb, 0)}</td>
      <td class="diff-cell" style="${getGradientStyle(diff.pursuit)}">${formatNumber(diff.pursuit, 0)}</td>
      <td class="diff-cell" style="${getGradientStyle(diff.endurance)}">${formatNumber(diff.endurance, 0)}</td>
    </tr>
  `;
}

/**
 * Render beeswarm chart showing power distribution across durations
 */
export function renderBeeswarm(homeRiders, awayRiders) {
  const homeData = DURATIONS.map((d) => ({
    label: d.label,
    values: homeRiders
      .map((r) => ({
        name: r.name,
        value: r.zr?.power?.[d.key]?.[0]
      }))
      .filter((v) => typeof v.value === "number")
  }));

  const awayData = DURATIONS.map((d) => ({
    label: d.label,
    values: awayRiders
      .map((r) => ({
        name: r.name,
        value: r.zr?.power?.[d.key]?.[0]
      }))
      .filter((v) => typeof v.value === "number")
  }));

  // Build scatter datasets
  function buildDataset(teamData, config) {
    const points = [];
    teamData.forEach((d, i) => {
      d.values.forEach((v) => {
        points.push({
          x: i + config.offset + jitter(BEESWARM_CONFIG.jitterRange),
          y: v.value,
          rider: v.name
        });
      });
    });
    return {
      label: config.label,
      data: points,
      backgroundColor: config.bg,
      borderColor: config.border,
      pointRadius: 6,
      pointHoverRadius: 8
    };
  }

  const datasets = [
    buildDataset(homeData, BEESWARM_CONFIG.cls),
    buildDataset(awayData, BEESWARM_CONFIG.opp)
  ];

  const canvas = getElement(DOM_SELECTORS.powerBeeswarm);
  if (!canvas) {
    console.error("Power beeswarm canvas not found");
    return;
  }

  const ctx = canvas.getContext("2d");

  // Destroy existing chart if present
  if (window.beeswarmChart) {
    window.beeswarmChart.destroy();
  }

  window.beeswarmChart = new Chart(ctx, {
    type: "scatter",
    data: { datasets },
    options: {
      plugins: {
        tooltip: {
          callbacks: {
            label: (context) =>
              `${context.raw.rider}: ${context.raw.y.toFixed(1)} w/kg`
          }
        },
        legend: { display: false }
      },
      scales: {
        x: {
          min: -0.5,
          max: DURATIONS.length - 0.5,
          ticks: {
            callback: (i) => DURATIONS[i]?.label ?? ""
          },
          title: { display: false }
        },
        y: {
          title: { display: true, text: "w/kg" },
          beginAtZero: false
        }
      }
    }
  });
}

/**
 * Render route comparison results (best for home, best for away)
 */
export function renderResults(routes) {
  const homeBody = getElement(DOM_SELECTORS.bestRoutes);
  const awayBody = getElement(DOM_SELECTORS.worstRoutes);

  if (!homeBody || !awayBody) {
    console.error("Route results elements not found");
    return;
  }

  homeBody.innerHTML = "";
  awayBody.innerHTML = "";

  // Best home routes
  routes.bestCLS.slice(0, 20).forEach((route) => {
    const diffClass = route.diff >= 0 ? "diff-positive" : "diff-negative";

    homeBody.innerHTML += `
      <tr class="route-row" data-route="${route.Route}" data-world="${route.World}">
        <td><a href="${route.URL}" target="_blank" class="route-link">${route.Route}</a></td>
        <td>${route.Type}</td>
        <td>${route.Length} km</td>
        <td>${route.Elevation} m</td>
        <td>${route.Lead_in} km</td>
        <td>${formatNumber(route.avgHome, 0)}</td>
        <td>${formatNumber(route.avgAway, 0)}</td>
        <td class="${diffClass}">${formatNumber(route.diff, 0)}</td>
      </tr>
      <tr class="collapse-row" style="display:none;">
        <td colspan="8">
          <div class="elevation-wrapper">
            <div class="elevation-scale">
              <img class="elevation-img">
            </div>
          </div>
        </td>
      </tr>
    `;
  });

  // Best away routes
  routes.bestOpp.slice(0, 20).forEach((route) => {
    const diffClass = route.diff >= 0 ? "diff-positive" : "diff-negative";

    awayBody.innerHTML += `
      <tr class="route-row" data-route="${route.Route}" data-world="${route.World}">
        <td><a href="${route.URL}" target="_blank" class="route-link">${route.Route}</a></td>
        <td>${route.Type}</td>
        <td>${route.Length} km</td>
        <td>${route.Elevation} m</td>
        <td>${route.Lead_in} km</td>
        <td>${formatNumber(route.avgHome, 0)}</td>
        <td>${formatNumber(route.avgAway, 0)}</td>
        <td class="${diffClass}">${formatNumber(route.diff, 0)}</td>
      </tr>
      <tr class="collapse-row" style="display:none;">
        <td colspan="8">
          <div class="elevation-wrapper">
            <div class="elevation-scale">
              <img class="elevation-img">
            </div>
          </div>
        </td>
      </tr>
    `;
  });
}

/**
 * Get elevation chart image for a route (called when expanding route row)
 */
export function loadRouteElevation(worldName, routeName, imgElement) {
  const url = generateElevationUrl(worldName, routeName);
  console.log("Loading elevation image:", url);
  imgElement.src = url;
}
