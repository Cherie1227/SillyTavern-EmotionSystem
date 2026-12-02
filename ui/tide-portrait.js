const svgNamespace = 'http://www.w3.org/2000/svg';
let nextId = 0;

function element(tag, attributes = {}) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
}

// Join neighbouring values with a vertical tangent at either end. The shore passes
// through every marker and the curve stays between the two actual measurements.
function shoreline(segment) {
    const first = segment[0], last = segment.at(-1);
    const commands = ['M', first.x, first.top, 'L', first.x, first.y];
    for (let i = 1; i < segment.length; i++) {
        const before = segment[i - 1], after = segment[i];
        const middle = (before.y + after.y) / 2;
        commands.push('C', before.x, middle, after.x, middle, after.x, after.y);
    }
    commands.push('L', last.x, last.bottom);
    const shore = commands.join(' ');
    commands.push('L', last.left, last.bottom);
    for (let i = segment.length - 1; i >= 0; i--) commands.push('L', segment[i].left, segment[i].y);
    commands.push('L', first.left, first.top, 'Z');
    return { shore, area: commands.join(' ') };
}

function makeSurface(prefix) {
    const ref = key => 'url(#' + prefix + '-' + key + ')';
    const svg = element('svg', { class: 'es-persona-tide', 'aria-hidden': 'true', focusable: 'false',
        preserveAspectRatio: 'none', width: '100%', height: '100%' });
    const defs = element('defs');
    const colors = element('linearGradient', { id: prefix + '-colors', x1: 0, y1: 0, x2: .14, y2: 1 });
    for (const [color, offset] of [['mint', 0], ['amber', .2], ['coral', .4], ['aqua', .6], ['lilac', .8], ['rose', 1]]) {
        colors.append(element('stop', { class: 'es-tide-' + color, offset }));
    }
    const depth = element('linearGradient', { id: prefix + '-depth', gradientUnits: 'userSpaceOnUse',
        class: 'es-tide-depth', y1: 0, y2: 0 });
    for (const [offset, opacity] of [[0, 0], [.15, .23], [.52, .72], [1, 1]]) {
        depth.append(element('stop', { offset, 'stop-color': 'white', 'stop-opacity': opacity }));
    }
    const fade = element('mask', { id: prefix + '-fade', maskUnits: 'userSpaceOnUse',
        x: 0, y: 0, width: '100%', height: '100%' });
    fade.append(element('rect', { width: '100%', height: '100%', fill: ref('depth') }));
    const glints = element('pattern', { id: prefix + '-glints', patternUnits: 'userSpaceOnUse', width: 181, height: 119 });
    glints.append(
        element('path', { class: 'es-tide-ripple', d: 'M16 30q9-3 15-2t13-3m43 53q5-6 13-8t13-7m24-57q3 0 8-4m5 100q7-1 15-7' }),
        element('path', { class: 'es-tide-ripple cross', d: 'M6 67q7 2 14 0m33-40q3 0 7 2m5 66q5-1 8-3m49-65q8 7 17 4' }),
        element('path', { class: 'es-tide-spark', d: 'M32 27l3-.6m68 42l3-1.8m53 34l2-1m-31-72l2.4 1' }),
    );
    const light = element('radialGradient', { id: prefix + '-light', cx: '.7', cy: '.53', r: '.49' });
    light.append(element('stop', { 'stop-color': '#c2fbf3', 'stop-opacity': '.44' }),
        element('stop', { offset: '.51', 'stop-color': '#99dedc', 'stop-opacity': '.12' }),
        element('stop', { offset: '1', 'stop-color': '#78bfc8', 'stop-opacity': '0' }));
    const clip = element('clipPath', { id: prefix + '-clip' });
    clip.append(element('path'));
    defs.append(colors, depth, fade, glints, light, clip);
    const sea = element('g', { mask: ref('fade') });
    sea.append(element('path', { class: 'es-tide-area es-tide-water', fill: ref('colors') }),
        element('path', { class: 'es-tide-area es-tide-light', fill: ref('light') }));
    const shoal = element('g', { 'clip-path': ref('clip') });
    const shimmer = element('g', { mask: ref('fade') });
    shimmer.append(element('rect', { class: 'es-tide-current', x: -12, y: -12,
        width: '110%', height: '110%', fill: ref('glints') }));
    shoal.append(shimmer, element('path', { class: 'es-tide-edge es-tide-surf' }),
        element('path', { class: 'es-tide-edge es-tide-wash' }));
    svg.append(defs, sea, shoal, element('path', { class: 'es-tide-edge es-tide-glow' }),
        element('path', { class: 'es-tide-edge es-tide-foam' }), element('path', { class: 'es-tide-edge es-tide-flecks' }));
    return svg;
}

export function createTidePortrait() {
    const prefix = 'es-persona-tide-' + ++nextId;
    let graph, svg, observer, entries = [], layout = '';

    function paint() {
        if (!graph || !svg?.isConnected) return;
        const box = graph.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const runs = [];
        let current = null;
        for (const { track, row, value } of entries) {
            if (!Number.isFinite(value)) {
                current = null;
                continue;
            }
            const line = track.getBoundingClientRect(), bounds = row.getBoundingClientRect();
            if (!current) { current = []; runs.push(current); }
            const left = line.left - box.left, y = line.top + line.height / 2 - box.top;
            current.push({ left, y, x: left + line.width * value / 100,
                top: bounds.top - box.top + 2, bottom: bounds.bottom - box.top - 2 });
        }
        const signature = JSON.stringify([box.width, box.height, runs]);
        if (signature === layout) return;
        layout = signature;
        svg.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
        const shapes = runs.map(shoreline);
        const water = shapes.map(shape => shape.area).join(' ');
        const coast = shapes.map(shape => shape.shore).join(' ');
        const line = entries[0]?.track.getBoundingClientRect();
        if (line) {
            const gradient = svg.querySelector('.es-tide-depth');
            gradient.setAttribute('x1', line.left - box.left);
            gradient.setAttribute('x2', line.left - box.left + Math.max(1, line.width * .82));
        }
        for (const path of svg.querySelectorAll('.es-tide-area')) path.setAttribute('d', water);
        svg.querySelector('clipPath path').setAttribute('d', water);
        for (const path of svg.querySelectorAll('.es-tide-edge')) path.setAttribute('d', coast);
    }

    function reset() {
        observer?.disconnect();
        window.removeEventListener('resize', paint);
        svg?.remove();
        graph = svg = observer = null;
        entries = [];
        layout = '';
    }

    function render(chart, domains) {
        if (graph && graph !== chart) reset();
        graph = chart;
        if (!svg) {
            svg = makeSurface(prefix);
            if (typeof ResizeObserver === 'function') observer = new ResizeObserver(paint);
            else window.addEventListener('resize', paint);
        }
        const buttons = [...chart.querySelectorAll('.es-persona-axis')];
        entries = buttons.map((row, i) => ({ row, track:row.querySelector('.es-persona-axis-track'), value:domains[i].current }));
        chart.prepend(svg);
        observer?.disconnect();
        observer?.observe(chart);
        for (const entry of entries) observer?.observe(entry.track);
        paint();
    }
    return { render, reset };
}
