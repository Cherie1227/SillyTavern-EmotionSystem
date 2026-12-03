import { getRelationshipView } from '../core/relationship.js';
import { evaluateRelationshipCondition, relationshipDecision } from '../core/relationship-decision.js';
import { observedRelationshipValue, relationshipBounds, signedRelationship } from '../core/relationship-development.js';
import { readRelationshipBindings } from '../core/relationship-sources.js';
import { byId, make } from './elements.js';

const el = (name) => byId('emotion-system-rel-' + name);
const fieldNames = { liking: '好感', trust: '信任', care: '长期牵挂', romance: '恋慕', resentment: '长期怨恨', custom: '作者自定义' };
const sources = { generic: '通用估算', external: '绑定读数', card: '角色卡', preset: '预设', profile: '角色档案', story: '正文', world: '世界书', manual: '手动资料', personality: '角色卡 · 性格设定', description: '角色卡 · 角色描述', scenario: '角色卡 · 场景设定', mes_example: '角色卡 · 对话示例', conflict: '来源冲突' };
const routes = { absolute: '明确水平', relative: '明确变化', inferred: '事件估计', weak: '日常积累', daily: '日常积累', baseline: '初始建档', external: '绑定读数', author_delta: '作者增量' };
const fmt = (value, field, signedDelta = false) => {
    if (!Number.isFinite(value)) return '未知';
    const a = Math.abs(value), rounded = Math.round(a * 100) / 100;
    // A displayed score must remain on the same side of a stage boundary.
    const safe = Math.floor(rounded) > Math.floor(a) ? Math.floor(a * 100) / 100 : rounded;
    const [minimum] = relationshipBounds(field);
    const prefix = value < 0 ? '−' : signedDelta || minimum < 0 ? '+' : '';
    return value === 0 ? '0' : prefix + (safe === 0 ? '<0.01' : String(safe));
};
const turn = (id) => {
    const floor = /^m(\d+)-/.exec(id || '');
    return floor ? '第 ' + floor[1] + ' 楼' : '';
};
const join = (items) => items.filter((v) => v !== null && v !== undefined && v !== '').join(' · ');
const note = (value) => make('p', 'emotion-system-card-note', value);

function sourceLabel(source) {
    if (typeof source !== 'string' || !source) return '';
    if (source.startsWith('world:')) return sources.world;
    if (source === 'preset:manual') return '手动关系规则';
    if (source.startsWith('preset:')) return sources.preset;
    return sources[source] || turn(source);
}

function relationshipName(value) {
    if (typeof value !== 'string') return '';
    const label = value.trim();
    return /^(?:未知|未确认|待确认|未定|无|暂无|unknown|none)$/iu.test(label) ? '' : label;
}

function currentRelationship(view, stages) {
    const identities = view.facts.filter(row => !row.scope && row.authority !== 'external'
        && relationshipIdentity(row) && relationshipName(row.value));
    if (new Set(identities.map(row => relationshipName(row.value))).size === 1) {
        const row = identities.at(-1);
        return { row, value: relationshipName(row.value), kind: 'identity' };
    }
    const available = new Map(stages.filter(row => !row.scope).flatMap(row => {
        const label = row.stageLabel || row.value;
        const value = Number.isFinite(label) ? '第 ' + label + ' 阶段' : relationshipName(label);
        return value ? [[value, row]] : [];
    }));
    if (available.size === 1) {
        const [value, row] = available.entries().next().value;
        return { row, value, kind: 'stage' };
    }
    const inferred = view.relationshipContext;
    const value = relationshipName(inferred?.value);
    return value ? { row: inferred, value, kind: 'context' } : { value: '' };
}

function sourceLine(source, turnId, owner) {
    return [...new Set([sourceLabel(source) || sourceLabel(owner), turn(turnId)].filter(Boolean))].join(' · ');
}

function setStageEvidenceExpanded(expanded) {
    el('stage-toggle').setAttribute('aria-expanded', String(expanded));
    el('stage-evidence').hidden = !expanded;
}

function renderCurrentRelationship({ value, kind, row }, samePair) {
    el('current').hidden = !value;
    el('stage').textContent = value;
    const toggle = el('stage-toggle');
    const proof = [...new Set([row?.quote, row?.basisQuote, ...(row?.activeSinceEvidence || []).map(item => item.quote)].filter(Boolean))];
    const signature = JSON.stringify([value, kind, row?.turnId, row?.activeSinceTurnId, proof]);
    if (!samePair || toggle.dataset.current !== signature || !proof.length) setStageEvidenceExpanded(false);
    toggle.dataset.current = signature;
    toggle.hidden = !proof.length;
    el('stage-evidence').replaceChildren(...proof.map(quote => make('li', '', quote)));
}

function readingFloor(view) {
    const turns = [view.cutoffTurnId, ...view.processedTurns,
        ...[...view.fields, ...view.facts, ...view.stages].map(row => row.turnId)];
    const latest = turns.reduce((max, id) => Math.max(max, Number(/^m(\d+)-s/.exec(id || '')?.[1] ?? -1)), -1);
    return latest < 0 ? '' : '第 ' + latest + ' 楼';
}

function showLabel(node, text) {
    node.textContent = text;
    node.hidden = !text;
}

function option(value, label) {
    const node = make('option', '', label);
    node.value = value;
    return node;
}

function renderPicker(picker, roster, id) {
    const options = roster.map((item) => option(item.characterId, item.characterName));
    picker.replaceChildren(...options);
    picker.value = id;
    picker.disabled = !id;
}

function portraitURL(entry, viewer) {
    const context = globalThis.SillyTavern?.getContext?.();
    if (!context || !entry) return '';
    const type = viewer ? 'persona' : 'avatar';
    let file;
    if (viewer) {
        file = context.userAvatar || context.user_avatar || '';
        if (!file && entry.key && (entry.key !== entry.name || Object.hasOwn(context.powerUserSettings?.personas || {}, entry.key))) {
            file = entry.key;
        }
    } else if (entry.characterKind !== 'npc') {
        file = context.characters?.find(card => card?.avatar === entry.characterId)?.avatar;
    }
    if (typeof file !== 'string' || !file || file === 'none' || file === '{{user}}') return '';
    return context.getThumbnailUrl?.(type, file) || '/thumbnail?type=' + type + '&file=' + encodeURIComponent(file);
}

function setPortrait(node, name, url) {
    const face = node.querySelector('.es-rel-portrait');
    const fullName = node.querySelector('strong');
    fullName.textContent = name;
    if (face.dataset.source === url && face.dataset.name === name) return;
    face.dataset.source = url;
    face.dataset.name = name;
    face.dataset.monogram = Array.from(name).slice(0, 2).join('');
    face.setAttribute('aria-hidden', 'true');
    face.textContent = name;
    node.classList.add('is-name');
    if (!url) return;
    const image = make('img');
    image.alt = '';
    image.addEventListener('load', () => {
        if (face.contains(image)) node.classList.remove('is-name');
    });
    image.addEventListener('error', () => {
        if (face.contains(image)) { face.textContent = name; node.classList.add('is-name'); }
    });
    face.replaceChildren(image);
    image.src = url;
}

function displayedRange(row) {
    if (!Number.isFinite(row.rangeMin) || !Number.isFinite(row.rangeMax)) return null;
    const a = signedRelationship(row.field, row.rangeMin, row.scale);
    const b = signedRelationship(row.field, row.rangeMax, row.scale);
    if (a === null || b === null) return { text: row.rangeMin + ' 至 ' + row.rangeMax, raw: true };
    return { text: Math.min(a, b) + ' 至 ' + Math.max(a, b), raw: false };
}

function reading(row, range = displayedRange(row)) {
    const level = observedRelationshipValue(row);
    if (level !== null) return fmt(level, row.field);
    const raw = observedRelationshipValue(row, true);
    if (raw !== null) return String(raw);
    if (range) return range.text;
    if (Number.isFinite(row.unanchoredChange)) return '累计变化 ' + fmt(row.unanchoredChange, row.field, true);
    if (row.field === 'resentment' && (row.trend || row.direction)) {
        return (row.trend || row.direction) > 0 ? '怨恨加深 · 分数未知' : '怨恨减弱 · 分数未知';
    }
    if (row.trend) return row.trend > 0 ? '趋升 · 分数未知' : '趋降 · 分数未知';
    if (row.direction) {
        if (row.evidenceSource === 'story') return row.direction > 0 ? '趋升 · 分数未知' : '趋降 · 分数未知';
        return row.direction > 0 ? '偏正 · 分数未知' : '偏负 · 分数未知';
    }
    return row.initialDefault ? '—' : '未知';
}

function bar(row, latest) {
    const [min, max] = relationshipBounds(row.field);
    const value = Math.max(min, Math.min(max, row.value));
    const position = score => 100 * (Math.max(min, Math.min(max, score)) - min) / (max - min);
    const meter = make('span', 'es-rel-meter');
    meter.dataset.scale = min === 0 ? 'strength' : 'bipolar';
    meter.setAttribute('role', 'meter');
    meter.setAttribute('aria-label', row.label || fieldNames[row.field]);
    meter.setAttribute('aria-valuemin', String(min));
    meter.setAttribute('aria-valuemax', String(max));
    meter.setAttribute('aria-valuenow', String(value));
    const style = row.field === 'resentment' ? 'is-resentment' : value < 0 ? 'is-negative' : 'is-positive';
    const fill = make('i', style);
    fill.style.width = 100 * Math.abs(value) / (max - min) + '%';
    fill.style.left = position(Math.min(value, 0)) + '%';
    meter.append(fill);
    const before = latest?.before, after = latest?.after;
    if (Number.isFinite(before) && Number.isFinite(after) && before !== after && after === row.value) {
        const delta = after - before;
        const label = fmt(delta, row.field, true);
        const sign = String(Math.sign(delta));
        const transition = make('span', 'es-rel-meter-transition');
        transition.dataset.sign = sign;
        meter.style.setProperty('--es-rel-change-start', position(Math.min(before, after)) + '%');
        meter.style.setProperty('--es-rel-change-width', Math.abs(position(after) - position(before)) + '%');
        const chip = make('span', 'es-rel-meter-delta', label);
        chip.dataset.sign = sign;
        meter.append(transition, chip);
        meter.setAttribute('aria-valuetext', reading(row) + '，变化 ' + label);
    }
    return meter;
}

function changeReading(change) {
    const hasScore = Number.isFinite(change.before) || Number.isFinite(change.after);
    if (hasScore && change.before !== change.after) return fmt(change.before, change.field) + ' → ' + fmt(change.after, change.field);
    if (change.beforeRaw !== change.afterRaw && (Number.isFinite(change.beforeRaw) || Number.isFinite(change.afterRaw))) {
        return (change.beforeRaw ?? '未知') + ' → ' + (change.afterRaw ?? '未知') + '（作者原刻度）';
    }
    if (Number.isFinite(change.unanchoredAfter) && change.unanchoredAfter !== change.unanchoredBefore) {
        const before = Number.isFinite(change.unanchoredBefore) ? fmt(change.unanchoredBefore, change.field, true) + ' → ' : '';
        return '累计变化 ' + before + fmt(change.unanchoredAfter, change.field, true);
    }
    return change.direction > 0 ? '方向趋升' : change.direction < 0 ? '方向趋降' : '方向未定';
}

function fieldIdentity(row) {
    return JSON.stringify([row.field, row.scope || '', row.binding || '', row.subjectSide === 'user' ? 'user' : 'actor']);
}

function readingSubject(row) {
    if (row.subjectSide === 'user') return 'user';
    return row.field === 'custom' && !row.subjectSide ? 'author' : 'actor';
}

function fieldCard(row, changes, open, openHistory, exclusiveLabel) {
    const card = make('details', 'es-rel-field');
    const key = fieldIdentity(row);
    const relevant = changes.filter(change => fieldIdentity(change) === key);
    card.dataset.field = row.field;
    card.dataset.identity = key;
    card.dataset.subjectSide = readingSubject(row);
    card.open = open.has(key);
    const head = make('summary');
    const labels = make('span', 'es-rel-field-label');
    labels.append(make('strong', '', row.label || fieldNames[row.field]));
    if (row.scope) labels.append(make('small', '', row.scope));
    const range = displayedRange(row);
    const level = observedRelationshipValue(row);
    const value = make('span', 'es-rel-value', reading(row, range));
    if (level !== null) value.dataset.sign = String(Math.sign(level));
    if (value.textContent === '—') value.title = '尚无已判定读数';
    head.append(labels, value);
    if (card.dataset.subjectSide === 'author') {
        head.append(make('span', 'es-rel-author-reading', exclusiveLabel));
        card.classList.toggle('is-unknown', value.textContent === '未知');
    } else if (level !== null) {
        const latest = relevant.filter(change => change.before !== change.after).at(-1);
        head.append(bar(row, latest));
    } else {
        const guide = make('span', 'es-rel-unscored');
        guide.setAttribute('aria-hidden', 'true');
        head.append(guide);
        card.classList.add(['未知', '—'].includes(value.textContent) ? 'is-unknown' : 'has-reading-text');
    }
    const state = [];
    if ((observedRelationshipValue(row, true) !== null || range?.raw) && level === null && card.dataset.subjectSide !== 'author') state.push('作者原刻度');
    if (row.stage && row.stage !== '未知') state.push(row.field === 'resentment' && level === 0 ? '无怨恨' : row.stage);
    if (row.locked) state.push('作者锁定');
    if (row.pendingCount) state.push('日常线索 ' + row.pendingCount + ' / 3');
    card.append(head);
    const contents = make('div', 'es-rel-field-detail');
    if (state.length) contents.append(make('p', 'es-rel-interpretation', join(state)));
    if (row.quote) contents.append(make('blockquote', 'es-rel-evidence', row.quote));
    else if (row.reason) contents.append(note(row.reason));
    const pending = (row.pendingEvidence || []).filter(item => item.quote && item.quote !== row.quote);
    const history = make('details', 'es-rel-field-history');
    history.open = openHistory.has(key);
    history.append(make('summary', '', '变化记录'));
    for (const e of pending) {
        const item = make('div', 'es-rel-change');
        item.append(make('small', '', join([turn(e.turnId), e.direction > 0 ? '上升线索' : '下降线索'])));
        item.append(make('blockquote', '', e.quote));
        history.append(item);
    }
    for (const c of relevant.slice().reverse()) {
        const line = make('div', 'es-rel-change');
        line.dataset.eventKey = JSON.stringify([c.turnId, c.eventId]);
        line.tabIndex = -1;
        line.append(make('strong', '', changeReading(c)), make('small', '', join([turn(c.turnId), routes[c.route]])));
        if (c.quote && c.quote !== row.quote) line.append(make('blockquote', '', c.quote));
        history.append(line);
    }
    if (relevant.length || pending.length) contents.append(history);
    if (!contents.childElementCount) contents.append(note('暂无足以判断的依据。'));
    card.append(contents);
    return card;
}

function contextItem(row, kind, open) {
    const value = row.value === true ? '已成立' : row.value === false ? '已失效' : row.value;
    const label = row.label || row.key || row.text;
    const box = make('div', 'es-rel-context-item');
    const meta = open ? [kind, turn(row.turnId)] : [kind, value, turn(row.turnId)];
    if (!open) box.append(make('strong', '', label));
    box.append(make('span', '', join(meta)));
    const source = open ? sourceLabel(row.source) : row.source && '出处 · ' + (sources[row.source] || row.source);
    if (source) box.append(note(source));
    if (row.scope || row.initiator || row.recipient) box.append(note(join([row.scope, row.initiator && '发起 ' + row.initiator, row.recipient && '接收 ' + row.recipient])));
    if (row.quote) box.append(make('blockquote', '', row.quote));
    if (!open) return box;
    const entry = make('details', 'es-rel-context-entry');
    entry.dataset.contextKey = JSON.stringify([kind, row.id, row.scope, row.source]);
    entry.open = open.has(entry.dataset.contextKey);
    const head = make('summary');
    head.append(make('strong', '', label), make('small', '', value === label ? '' : value));
    entry.append(head, box);
    return entry;
}

function controlIdentity(fact) {
    return JSON.stringify([fact.id, fact.key, fact.scope, fact.source, fact.turnId, fact.eventId, fact.opportunityId, fact.value, fact.quote]);
}

function relationshipIdentity(fact) {
    return [fact.key, fact.id].some(key => ['identity', 'relationship_identity', '关系身份', '双方身份', '身份'].includes(key));
}

function authorControlFacts(view, clause, people) {
    const role = name => people.actors.includes(name) ? 'actor' : people.players.includes(name) ? 'user' : name;
    const candidates = (key, facts = view.facts) => key ? facts.filter(row => row.key === key || row.id === key) : [];
    const current = new Map(), historical = new Map();
    const add = (target, row) => { if (row) target.set(controlIdentity(row), row); };
    const unique = rows => rows.length === 1 ? rows[0] : null;
    for (const test of [...(clause.conditions || []), ...(clause.exitConditions || []), ...(clause.exceptions || [])]) {
        if (test?.kind !== 'fact') continue;
        const source = test.source;
        const matched = candidates(test.key).filter(row => (row.scope || '') === (test.scope || '')
            && (!source || [row.source, row.owner, row.sourceId, row.authority, row.binding].includes(source))
            && (row.authority !== 'external' || (row.subjectSide || 'actor') === (test.subjectSide || 'actor'))
            && ['initiator', 'recipient'].every(key => !test[key] || role(test[key]) === role(row[key])));
        add(current, unique(matched));
    }
    const opening = unique(candidates(clause.opportunityKey));
    add(current, opening);
    const opportunity = opening?.opportunityId || opening?.eventId;
    const belongs = row => clause.once || Boolean(opportunity && row.opportunityId === opportunity);
    const completion = candidates(clause.fulfillmentKey).filter(belongs);
    add(current, unique(completion));
    const previous = candidates(clause.fulfillmentKey, view.events).filter(row => row.record === 'fact' && belongs(row));
    for (const row of previous) if (!current.has(controlIdentity(row))) add(historical, row);
    if (opportunity) {
        const draws = candidates(clause.drawKey).filter(row => row.authority === 'external' && row.opportunityId === opportunity);
        add(current, unique(draws));
    }
    return { current: [...current.values()], evidence: [...current.values(), ...historical.values()] };
}

function currentAuthorRows(view, definitions, actor, profile, people) {
    const active = new Map();
    const stages = view.stages.flatMap(stage => {
        const matches = definitions.filter(row => row.slot === (stage.key || stage.id)
            && (row.scope || '') === (stage.scope || '') && row.value === stage.value
            && (!stage.definitionId || row.id === stage.definitionId && row.source === stage.source));
        const original = matches.length === 1 ? matches[0]
            : stage.stageKind === 'author' && stage.authority === 'card' && stage.quote ? stage : null;
        if (!original) return [];
        active.set(original, stage);
        return [original];
    });
    const context = { actorNames: people.actors, playerNames: people.players };
    const rules = view.rules.filter(rule => {
        const tests = rule.conditions.filter(test => test?.kind === 'stage');
        if (tests.length) return tests.every(test => evaluateRelationshipCondition(test, view, context) === true);
        return stages.some(stage => rule.source === stage.source && stage.sourcePassage?.includes(rule.quote));
    });
    if (!view.stages.length && !definitions.length) {
        const options = { playerKey: profile.key, playerName: profile.name, playerAliases: profile.aliases };
        const applied = relationshipDecision(view, actor, [], options).applicableRules;
        rules.push(...view.rules.filter(rule => applied.some(row => row.id === rule.id && row.source === rule.source)));
    }
    return { rows: [...stages, ...rules], active };
}

function renderAuthorRules({ rows, active }, controls) {
    const orderedSources = new Map();
    const excerpts = rows.flatMap(row => {
        const passage = row.sourcePassage || row.quote;
        if (!passage) return [];
        if (!orderedSources.has(row.source)) orderedSources.set(row.source, orderedSources.size);
        return [{ source: row.source, offset: row.sourceOffset ?? Number.MAX_SAFE_INTEGER, passage }];
    }).sort((left, right) => orderedSources.get(left.source) - orderedSources.get(right.source) || left.offset - right.offset);
    const seen = new Set();
    const passages = excerpts.filter(row => {
        const identity = JSON.stringify([row.source, row.passage]);
        if (seen.has(identity) || excerpts.some(other => other !== row && other.source === row.source
            && other.passage.length > row.passage.length && other.passage.includes(row.passage))) return false;
        seen.add(identity);
        return true;
    });
    const panel = el('rules'), list = el('rule-list');
    panel.hidden = !passages.length;
    if (!passages.length) { list.replaceChildren(); return; }

    const entry = make('div', 'es-rel-context-item');
    entry.append(...passages.map(row => make('blockquote', 'es-rel-author-source', row.passage)));
    const proofRows = rows.flatMap(row => active.get(row)?.activeSinceEvidence ?? controls.get(row)?.evidence ?? []);
    const activation = new Set([...active.values()].map(stage => stage.activeSinceTurnId || ''));
    const floor = activation.size === 1 ? activation.values().next().value : '';
    const when = /^m\d+-s\d+-/u.test(floor) ? turn(floor) : '';
    const basis = make('div', 'es-rel-author-basis');
    const heading = make('div', 'es-rel-author-basis-heading');
    const evidence = make('ol', 'es-rel-stage-evidence');
    heading.append(make('strong', '', '判定依据'));
    if (when) heading.append(make('small', 'es-rel-floor', '生效于 ' + when));
    basis.append(heading);
    const proofs = new Set();
    for (const row of proofRows) {
        const quotes = [...new Set([row.quote, row.currentQuote].filter(quote => quote
            && !passages.some(original => original.passage.includes(quote))))]
            .filter(quote => quote === row.quote || !row.quote?.includes(quote))
            .filter(quote => {
                if (proofs.has(quote)) return false;
                proofs.add(quote);
                return true;
            });
        evidence.append(...quotes.map(quote => make('li', '', quote)));
    }
    if (proofs.size) basis.append(evidence);
    if (when || proofs.size) entry.append(basis);
    list.replaceChildren(entry);
}

function bindingEditor(binding = {}, actorName, playerName) {
    const row = make('fieldset', 'es-rel-binding');
    row.append(make('legend', '', '读取来源'));
    const controls = {};
    function add(key, label, choices, initial) {
        const wrap = make('label', '', label);
        const input = make(choices ? 'select' : 'input');
        if (choices) input.append(...Object.entries(choices).map(([v, l]) => option(v, l)));
        else input.type = 'text';
        input.dataset.bindingInput = key;
        input.value = initial ?? '';
        wrap.append(input);
        row.append(wrap);
        controls[key] = input;
        return input;
    }
    const kind = add('kind', '读取位置', { local: '聊天变量', global: '全局变量', status: '正文状态栏' }, binding.kind || 'local');
    add('key', '规则引用键', null, binding.key);
    const name = add('name', '酒馆变量名', null, binding.name);
    const tag = add('tag', '状态栏标签名', null, binding.tag);
    const label = add('label', '状态栏字段名', null, binding.label);
    const field = add('field', '关系分项', { '': '仅作为决策条件', liking:'好感', trust:'信任', care:'长期牵挂', romance:'恋慕', resentment:'长期怨恨' }, binding.field);
    const subject = add('subjectSide', '读数方向', { actor: actorName + ' → ' + playerName, user: playerName + ' → ' + actorName }, binding.subjectSide || 'actor');
    const scale = add('scale', '来源刻度', {}, '');
    function showScales(previous) {
        const bipolar = field.value === 'trust' || field.value === 'liking';
        const choices = [['native', '保留作者刻度']];
        if (field.value === 'resentment') {
            choices.push(['intensity100', '怨恨强度 0 至 100'], ['negative100', '旧怨恨刻度 0 至 −100']);
            if (binding.field === 'resentment' && binding.scale === 'signed' && previous === 'signed') choices.push(['signed', '沿用已有负向绑定（0 至 −100）']);
        } else {
            choices.push(['signed', bipolar ? '−100 至 +100，中立为 0' : '0 至 100，强度递增']);
            if (bipolar) choices.push(['legacy_50_neutral', '0 至 100，50 为中立']);
        }
        scale.replaceChildren(...choices.map(([id, label]) => option(id, label)));
        scale.value = choices.some(([id]) => id === previous) ? previous : 'native';
    }
    showScales(binding.scale || 'native');
    const scope = add('scope', '适用事项（可空）', null, binding.scope);
    const advanced = make('details', 'es-rel-binding-extra');
    advanced.append(make('summary', '', '机会与参与人（可选）'));
    const additional = [['opportunity', '机会编号'], ['initiator', '发起人'], ['recipient', '接收人']];
    for (const [key, title] of additional) {
        for (const [suffix, suffixTitle] of [['Name', '变量名'], ['Label', '状态栏字段名']]) {
            const id = key + suffix;
            const input = add(id, title + suffixTitle, null, binding[id]);
            advanced.append(input.parentElement);
            if (binding[id]) advanced.open = true;
        }
    }
    row.append(advanced);
    function show() {
        for (const [key] of additional) {
            controls[key + 'Name'].parentElement.hidden = kind.value === 'status';
            controls[key + 'Label'].parentElement.hidden = kind.value !== 'status';
        }
        name.parentElement.hidden = kind.value === 'status';
        tag.parentElement.hidden = label.parentElement.hidden = kind.value !== 'status';
        scale.parentElement.hidden = scope.parentElement.hidden = subject.parentElement.hidden = !field.value;
    }
    kind.addEventListener('change', show);
    field.addEventListener('change', () => { showScales(scale.value); show(); });
    show();
    const remove = make('button', 'menu_button', '移除此来源');
    remove.type = 'button';
    remove.addEventListener('click', () => { row.remove(); el('bind-add')?.focus(); });
    row.append(remove);
    return { node: row, read(actor, playerKey) {
        const next = { ...binding, actor, playerKey };
        for (const [key, input] of Object.entries(controls)) {
            const value = input.value.trim();
            if (!input.parentElement.hidden && value) next[key] = value;
            else delete next[key];
        }
        return next;
    } };
}

export function createRelationshipPage({ getChatState, getRoster, getPersonalityPlayer, onRelationshipAnalyze,
    getRelationshipSources, getRelationshipPrompts, onRelationshipSourcesChange, getPreview, selectCharacter, openIo }) {
    let actor = '';
    let pair = '';
    let sourcePair = '';
    let version = 0;
    const pending = new Set();
    const notices = new Map();
    let editors = [];
    const roster = () => (getRoster?.()?.characters || Object.values(getChatState().characters)).filter((r) => r.characterKind !== 'user');
    const player = () => getPersonalityPlayer?.() || {};
    const identity = (id) => JSON.stringify([id, player().key || '']);

    function showPortraits(item, profile, list) {
        const pairNode = el('pair');
        if (!pairNode) return;
        pairNode.hidden = !item;
        const dialog = el('picker');
        if (!item) {
            if (dialog.open) dialog.close();
            return;
        }
        const choose = el('choose');
        const name = profile.name || '当前人设';
        choose.disabled = list.length < 2;
        choose.setAttribute('aria-label', item.characterName + (choose.disabled ? '' : '，切换角色'));
        choose.querySelector('small').textContent = choose.disabled ? (item.characterKind === 'npc' ? 'NPC' : '当前角色') : '切换角色 ⌄';
        setPortrait(choose, item.characterName, portraitURL(item, false));
        setPortrait(el('persona'), name, portraitURL(profile, true));
    }

    function openCharacterPicker(list, selected, pick, trigger) {
        const dialog = el('picker');
        if (!dialog || dialog.open || list.length < 2) return;
        const box = el('choices');
        box.replaceChildren(...list.map(item => {
            const button = make('button', 'es-rel-choice');
            button.type = 'button';
            button.dataset.actor = item.characterId;
            button.setAttribute('aria-pressed', String(item.characterId === selected));
            button.append(make('span', 'es-rel-portrait'), make('strong'), make('small', '', item.characterKind === 'npc' ? 'NPC' : '角色卡'));
            setPortrait(button, item.characterName, portraitURL(item, false));
            button.addEventListener('click', () => {
                dialog.close();
                pick(item.characterId);
                trigger.focus({ preventScroll: true });
            });
            return button;
        }));
        dialog.showModal();
        (box.querySelector('[aria-pressed="true"]') || box.firstElementChild)?.focus();
    }

    const diagnostics = (id) => getPreview?.()?.includedCharacters?.find((c) => c.characterId === id)?.relationshipDiagnostics || [];
    function renderPersonaStyles() {
        const box = el('persona-styles');
        if (!box) return;
        const id = byId('emotion-system-personality-character')?.value;
        const userView = byId('emotion-system-personality-user')?.getAttribute('aria-pressed') === 'true';
        const active = userView && id ? diagnostics(id).filter((r) => r.kind === 'style' && r.status === 'active') : [];
        const rules = active.length ? getRelationshipView(getChatState().characters[id]?.relationship, player().key).rules : [];
        const styles = rules.filter((r) => active.some((d) => d.ruleId === r.id && d.source === r.source));
        box.hidden = !styles.length;
        el('persona-list').replaceChildren(...styles.map((r) => contextItem({ ...r, label:r.text || r.action }, '对' + (player().name || '当前人设') + '的阶段表现')));
    }
    function render(preferred) {
        const picker = el('character');
        if (!picker) return;
        const list = roster();
        const item = list.find((c) => c.characterId === preferred) || list.find((c) => c.characterId === actor) || list[0];
        actor = item?.characterId || '';
        renderPicker(picker, list, actor);
        const key = identity(actor);
        const same = key === pair;
        pair = key;
        if (!same) {
            el('unknown').checked = false;
            el('rules').open = false;
        }
        const profile = player();
        showPortraits(item, profile, list);
        const playerName = profile.name || '当前人设';
        const readingDirection = actor ? item.characterName + ' → ' + playerName : '';
        const reverseDirection = actor ? playerName + ' → ' + item.characterName : '';
        el('body').hidden = !actor;
        el('analyze').disabled = !actor || !onRelationshipAnalyze || pending.has(key);
        el('analyze-label').textContent = pending.has(key) ? '分析中…' : '分析关系';
        const status = el('status');
        status.classList.toggle('is-error', Boolean(notices.get(key)?.error));
        status.textContent = actor ? notices.get(key)?.text || '' : '当前聊天没有角色。可在角色管理页同步来源。';
        if (!actor) {
            el('current').hidden = true;
            showLabel(el('floor'), '');
            return;
        }
        const view = getRelationshipView(getChatState().characters[actor]?.relationship, player().key);
        const relationshipStages = view.stages.filter(row => row.stageKind === 'relationship');
        const current = currentRelationship(view, relationshipStages);
        renderCurrentRelationship(current, same);
        showLabel(el('floor'), readingFloor(view));
        const fields = el('fields');
        const open = new Set(same ? [...fields.querySelectorAll('.es-rel-field[open]')].map(n => n.dataset.identity) : []);
        const openHistory = new Set(same ? [...fields.querySelectorAll('.es-rel-field-history[open]')]
            .map(n => n.closest('.es-rel-field').dataset.identity) : []);
        const focus = same && fields.contains(document.activeElement) ? document.activeElement.closest('details')?.dataset.identity : '';
        const shown = el('unknown').checked ? view.fields : view.fields.filter(row => Number.isFinite(row.value)
            || Number.isFinite(row.rawValue) || Number.isFinite(row.unanchoredChange)
            || displayedRange(row) || row.direction || row.trend || row.pendingCount || row.quote);
        const exclusiveLabel = (item.characterName || '该角色') + '专属';
        const nodes = shown.map(row => fieldCard(row, view.changes, open, openHistory, exclusiveLabel));
        const primary = nodes.filter(node => node.dataset.subjectSide === 'actor');
        const reverse = nodes.filter(node => node.dataset.subjectSide === 'user');
        const authored = nodes.filter(node => node.dataset.subjectSide === 'author');
        showLabel(el('target'), primary.length ? readingDirection : '');
        fields.replaceChildren(...(nodes.length ? primary : [note('暂无可用读数。')]));
        if (reverse.length) {
            const group = make('section', 'es-rel-direction-group');
            group.setAttribute('aria-label', reverseDirection);
            group.append(make('h5', 'es-rel-reading-direction es-rel-direction-heading', reverseDirection), ...reverse);
            fields.append(group);
        }
        if (authored.length) {
            const group = make('section', 'es-rel-direction-group');
            group.setAttribute('aria-label', exclusiveLabel);
            group.append(...authored);
            fields.append(group);
        }
        if (focus) nodes.find((n) => n.dataset.identity === focus)?.querySelector('summary')?.focus({ preventScroll: true });
        const context = el('context-list');
        const expanded = new Set(same ? [...context.querySelectorAll('details[open]')].map(node => node.dataset.contextKey) : []);
        const stageSources = new Set(view.stages.map(row => JSON.stringify([row.id, row.scope, row.source, row.turnId, row.value, row.quote])));
        const definitions = view.stageDefinitions || [];
        const people = { actors: [actor, item.characterName, 'actor'].filter(Boolean),
            players: [profile.key, profile.name, ...(profile.aliases || []), '{{user}}', 'user'].filter(Boolean) };
        const controls = new Map([...definitions, ...view.rules].map(clause => [clause, authorControlFacts(view, clause, people)]));
        const controlKeys = new Set([...controls.values()].flatMap(control => control.current.map(controlIdentity)));
        const facts = view.facts.filter(row => relationshipIdentity(row) || (!controlKeys.has(controlIdentity(row))
            && !stageSources.has(JSON.stringify([row.id, row.scope, row.source, row.turnId, row.value, row.quote]))));
        const entries = [...facts.filter(row => !(current.kind === 'identity' && !row.scope && relationshipIdentity(row)
            && relationshipName(row.value) === current.value)).map(row => contextItem(row, '关系事实', expanded)),
            ...relationshipStages.filter(row => row !== current.row && relationshipName(row.stageLabel || row.value) !== current.value)
                .map(row => contextItem(row, '当前关系阶段', expanded))];
        el('context').hidden = !entries.length;
        context.replaceChildren(...entries);
        renderAuthorRules(currentAuthorRows(view, definitions, item, profile, people), controls);
    }

    function addBinding(binding) {
        const id = el('bind-character').value || actor;
        const name = roster().find(entry => entry.characterId === id)?.characterName || '当前角色';
        const editor = bindingEditor(binding, name, player().name || '当前人设');
        editors.push(editor);
        el('bindings').append(editor.node);
        return editor.node;
    }

    function renderSources(preferred, force = false) {
        const box = el('sources');
        if (!box?.open) return;
        const list = roster();
        const picker = el('bind-character');
        const id = [preferred, picker.value, actor].find((key) => list.some((r) => r.characterId === key)) || list[0]?.characterId || '';
        renderPicker(picker, list, id);
        const key = identity(id);
        if (sourcePair === key && !force) return;
        sourcePair = key;
        const config = (id && getRelationshipSources?.(id)) || {};
        el('bind-target').textContent = id ? '此聊天 · 对 ' + (player().name || '当前人设') : '本聊天暂无可配置角色。';
        el('rule-text').value = config.relationshipRuleText || '';
        el('auto').checked = config.relationshipAutoRules !== false;
        const ids = new Set(config.relationshipPromptIds || []);
        const prompts = getRelationshipPrompts?.() || [];
        const entries = [...prompts];
        for (const uid of ids) if (!entries.some((p) => p.id === uid)) entries.push({id: uid, name: uid, active: false});
        const checks = entries.map((p) => {
            const wrap = make('label', 'es-rel-toggle');
            const check = make('input');
            check.type = 'checkbox';
            check.value = p.id;
            check.checked = ids.has(p.id);
            check.disabled = !p.active && !check.checked;
            wrap.append(check, document.createTextNode((p.name || p.id) + (p.active ? '' : '（未启用）')));
            return wrap;
        });
        el('prompts').replaceChildren(...(checks.length ? checks : [note('当前没有可选的预设条目。')]));
        editors = [];
        el('bindings').replaceChildren();
        for (const binding of config.relationshipBindings || []) addBinding(binding);
        el('bind-status').textContent = '';
        el('bind-status').classList.remove('is-error');
        el('bind-save').disabled = !id || !onRelationshipSourcesChange;
        el('bind-add').disabled = !id;
    }

    async function save() {
        const id = el('bind-character').value;
        if (!id || !onRelationshipSourcesChange) return;
        const key = sourcePair;
        const token = version;
        if (key !== identity(id)) { renderSources(id, true); return; }
        const status = el('bind-status');
        const saveButton = el('bind-save');
        saveButton.disabled = true;
        try {
            const rows = editors.filter((e) => el('bindings').contains(e.node)).map((e) => e.read(id, player().key));
            const next = { relationshipBindings: readRelationshipBindings(rows), relationshipRuleText: el('rule-text').value.trim(),
                relationshipAutoRules: el('auto').checked, relationshipPromptIds: [...el('prompts').querySelectorAll('input:checked')].map((input) => input.value) };
            await onRelationshipSourcesChange(id, next);
            if (key !== sourcePair || token !== version) return;
            status.classList.remove('is-error');
            status.textContent = '已保存当前角色对' + (player().name || '当前人设') + '的关系来源。';
        } catch (error) {
            if (key !== sourcePair || token !== version) return;
            status.classList.add('is-error');
            status.textContent = '保存失败：' + error.message;
        } finally {
            if (key === sourcePair && token === version) saveButton.disabled = false;
        }
    }

    async function analyze() {
        const key = pair, id = actor, token = version;
        if (!id || !onRelationshipAnalyze || pending.has(key)) return;
        pending.add(key);
        notices.delete(key);
        render();
        try {
            const result = await onRelationshipAnalyze(id);
            const message = [result?.baseline && '已更新关系基线', result?.observed && '已分析正文'].filter(Boolean).join('，');
            if (token === version) notices.set(key, {text:message || '当前没有新的关系依据需要分析。'});
        } catch (error) {
            if (token === version) notices.set(key, {error:true, text:'分析失败：' + error.message});
        } finally {
            if (token === version) {
                pending.delete(key);
                if (key === pair) render();
            }
        }
    }

    function bind() {
        const dialog = el('picker');
        el('choose')?.addEventListener('click', (event) => {
            openCharacterPicker(roster(), actor, id => {
                const picker = el('character');
                picker.value = id;
                picker.dispatchEvent(new Event('change', { bubbles: true }));
            }, event.currentTarget);
        });
        el('dismiss')?.addEventListener('click', () => dialog.close());
        dialog?.addEventListener('click', e => {
            if (e.target !== dialog) return;
            const r = dialog.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
        });
        byId('emotion-system-personality-character')?.addEventListener('change', renderPersonaStyles);
        byId('emotion-system-personality-lenses')?.addEventListener('click', renderPersonaStyles);
        el('character')?.addEventListener('change', (e) => { selectCharacter(e.target.value); render(e.target.value); });
        el('stage-toggle')?.addEventListener('click', e => setStageEvidenceExpanded(e.currentTarget.getAttribute('aria-expanded') === 'false'));
        el('unknown')?.addEventListener('change', () => render());
        el('analyze')?.addEventListener('click', analyze);
        el('io')?.addEventListener('click', () => openIo(actor));
        el('config')?.addEventListener('click', () => {
            openIo(actor);
            el('sources').open = true;
            renderSources(actor);
            el('bind-character').focus();
        });
        el('sources')?.addEventListener('toggle', () => renderSources());
        el('bind-character')?.addEventListener('change', (e) => renderSources(e.target.value));
        el('bind-add')?.addEventListener('click', () => addBinding().querySelector('select').focus());
        el('bind-save')?.addEventListener('click', save);
    }
    function reset() {
        version++;
        actor = pair = sourcePair = '';
        pending.clear();
        notices.clear();
        editors = [];
        if (el('picker')?.open) el('picker').close();
        if (el('sources')) el('sources').open = false;
    }
    return { bind, render, renderSources, renderPersonaStyles, reset, openCharacterPicker };
}
