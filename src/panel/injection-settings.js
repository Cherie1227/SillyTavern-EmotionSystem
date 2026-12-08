import { defaultGuideText, buildGuides } from '../domain/injection/guides.js';
import { validateAuthorEntries } from '../domain/author-relationship.js';
import { p } from '../domain/params/index.js';

const guideLabels = { brief: '公共说明', read_emotion: '情绪', read_desire: '欲望', read_relationship: '关系',
    read_personality: '人格', opening: '融合 · 开头', C1: '融合 · 情绪', C7: '融合 · 情绪与行动',
    C2: '融合 · 多项欲望', C3: '融合 · 欲望表现', C4: '融合 · 冲突', C5: '融合 · 关系',
    C6: '融合 · 人格', C0: '融合 · 结尾', read_author_game: '作者玩法', decision_guide: '决策指南' };
const defaults = defaultGuideText();

export function bindInjectionLimit(input, getSavedValue, save) {
    input.addEventListener('change', () => {
        const value = input.valueAsNumber;
        if (!Number.isSafeInteger(value) || value < Number(input.min)) {
            input.setCustomValidity(input.min === '0' ? '请输入非负整数。' : '请输入正整数。');
            input.reportValidity();
            input.setCustomValidity('');
            input.value = getSavedValue();
            return;
        }
        save(value);
    });
}

export function bindInjectionSettings(root, { getConfig, patchConfig, getParticipants, getCurrentUserId }) {
    const doc = root.ownerDocument;
    const el = key => root.querySelector('[data-inj="' + key + '"]');
    if (!el('guide-key')) return;
    const option = (value, label) => {
        const item = doc.createElement('option');
        item.value = value; item.textContent = label;
        return item;
    };
    const status = (type, message) => { el(type + '-status').textContent = message; };
    const guideKey = el('guide-key');
    guideKey.replaceChildren(...Object.entries(guideLabels).map(([key, label]) => option(key, label)));
    function showGuide() {
        const cfg = getConfig();
        el('guide-text').value = cfg.readingGuide?.[guideKey.value] ?? defaults[guideKey.value];
    }
    guideKey.addEventListener('change', showGuide);
    root.querySelector('#emov2_guide_settings').addEventListener('toggle', e => { if (e.target.open) showGuide(); });
    el('save-guide').addEventListener('click', () => {
        try {
            const cfg = getConfig();
            const guide = { ...cfg.readingGuide, [guideKey.value]: el('guide-text').value };
            buildGuides({ ...cfg, readingGuide: guide }, true);
            patchConfig({ readingGuide: guide });
            status('guide', '已保存。');
        } catch (error) { status('guide', error.message); }
    });
    el('reset-guide').addEventListener('click', () => {
        patchConfig({ readingGuide: {} }); showGuide(); status('guide', '已恢复全部默认读法。');
    });
    function recording() {
        const cfg = getConfig();
        el('record').checked = cfg.authorLedgerEnabled === true;
        const injection = root.querySelector('#emov2_inject_author');
        if (injection) injection.disabled = !el('record').checked;
    }
    el('record').addEventListener('change', () => {
        try {
            if (!el('record').checked && getConfig().authorGameInject) throw new Error('请先关闭作者玩法注入，再停止记账。');
            patchConfig({ authorLedgerEnabled: el('record').checked });
            status('mapping', '已保存。');
        } catch (error) { status('mapping', error.message); }
        recording();
    });
    const author = root.querySelector('#emov2_author_settings');
    let targetId;
    let generation = 0;
    const entries = () => getConfig().authorLedgerEntries ?? [];
    const matches = row => row.characterId === el('actor').value && row.targetId === targetId;
    const loadNumbers = (low, high, range) => {
        el(low).value = range?.[0] ?? ''; el(high).value = range?.[1] ?? '';
    };
    function addStage(stage = {}, band = null) {
        const container = el('stages');
        if (container.children.length >= p('P-LED-03')) { status('mapping', '已达作者阶段数上限。'); return; }
        const group = doc.createElement('fieldset');
        const legend = doc.createElement('legend');
        legend.textContent = '作者阶段';
        group.append(legend);
        for (const [key, label, type, value] of [
            ['name', '阶段名', 'text', stage.name], ['from', '含下界', 'number', stage.from],
            ['to', '含上界', 'number', stage.to], ['band', '对应心理档（可选，0–4）', 'number', band],
            ['behavior', '作者行为原文（可选）', 'text', stage.behavior],
        ]) {
            const wrap = doc.createElement('label');
            wrap.textContent = label;
            const field = doc.createElement('input');
            field.className = 'text_pole'; field.type = type; field.dataset.stage = key; field.value = value ?? '';
            if (type === 'number') field.step = key === 'band' ? '1' : 'any';
            if (key === 'band') { field.min = '0'; field.max = '4'; }
            wrap.append(field); group.append(wrap);
        }
        const remove = doc.createElement('button');
        remove.className = 'menu_button'; remove.type = 'button'; remove.textContent = '移除此阶段';
        remove.addEventListener('click', () => group.remove());
        group.append(remove); container.append(group);
    }
    function loadEntry() {
        const row = entries().find(item => matches(item) && item.key === el('existing').value);
        el('delete-mapping').disabled = !row;
        el('key').value = row?.key ?? ''; el('kind').value = row?.kind ?? 'number'; el('field').value = row?.mapsTo ?? '';
        el('inverted').checked = row?.inverted === true;
        el('frozen-at').value = row?.frozenAt ?? '';
        el('stage-floor').value = row?.stageFloorAfter ?? '';
        loadNumbers('min', 'max', row?.range);
        loadNumbers('step-min', 'step-max', row?.stepRule && [row.stepRule.min, row.stepRule.max]);
        el('numeric').hidden = el('kind').value === 'stage';
        el('stages').replaceChildren();
        for (const stage of row?.stages ?? []) addStage(stage, row.stageMap?.[stage.name]);
    }
    function loadKeys(selected = '') {
        const cardId = el('actor').value;
        el('card-hint-controls').hidden = !getParticipants().some(person => person.kind === 'char' && person.key === cardId);
        el('card-hint').value = getConfig().authorHintsByCard?.[cardId] ?? '';
        el('existing').replaceChildren(option('', '新增条目'), ...entries().filter(matches).map(row => option(row.key, row.key)));
        el('existing').value = selected; loadEntry();
    }
    async function refreshAuthor() {
        const run = ++generation;
        const previousActor = el('actor').value;
        const previousTarget = targetId, previousKey = el('existing').value;
        targetId = null;
        el('save-mapping').disabled = true;
        el('existing').disabled = true;
        el('delete-mapping').disabled = true;
        try {
            const id = await getCurrentUserId();
            if (run !== generation) return;
            targetId = id;
            const people = getParticipants().filter(person => ['char', 'npc'].includes(person.kind) && person.key !== id);
            el('actor').replaceChildren(...people.map(person => option(person.key, person.name ?? person.key)));
            if (people.some(person => person.key === previousActor)) el('actor').value = previousActor;
            const stillSelected = previousTarget === id && el('actor').value === previousActor
                && entries().some(item => matches(item) && item.key === previousKey);
            loadKeys(stillSelected ? previousKey : '');
            el('existing').disabled = !id || !people.length;
            el('save-mapping').disabled = !id || !people.length;
            status('mapping', !id ? '请先选择当前玩家身份。' : !people.length ? '当前聊天没有可配置的角色。' : '');
        } catch (error) { if (run === generation) status('mapping', error.message); }
        recording();
    }
    author.addEventListener('toggle', () => { if (author.open) void refreshAuthor(); });
    el('actor').addEventListener('change', () => loadKeys());
    el('save-hint').addEventListener('click', () => {
        try {
            const cardId = el('actor').value;
            if (!targetId || !getParticipants().some(person => person.kind === 'char' && person.key === cardId)) {
                throw new Error('请先选择当前聊天的角色卡。');
            }
            const hints = { ...getConfig().authorHintsByCard }, hint = el('card-hint').value;
            if (hint.trim()) hints[cardId] = hint;
            else delete hints[cardId];
            patchConfig({ authorHintsByCard: hints });
            status('mapping', /\p{Decimal_Number}/u.test(hint) || [...hint].length > p('P-LED-04')
                ? '已保存。行为清单含数字或超过八十字，本轮注入会略过整条清单。' : '已保存行为清单。');
        } catch (error) { status('mapping', error.message); }
    });
    el('existing').addEventListener('change', loadEntry);
    el('kind').addEventListener('change', () => { el('numeric').hidden = el('kind').value === 'stage'; });
    el('add-stage').addEventListener('click', () => addStage());
    function pair(low, high) {
        if (low.validity.badInput || high.validity.badInput) throw new Error('范围须填写有效数字。');
        if (low.value === '' && high.value === '') return;
        if (!Number.isFinite(low.valueAsNumber) || !Number.isFinite(high.valueAsNumber) || low.valueAsNumber > high.valueAsNumber) {
            throw new Error('范围须同时填写有效的最小值和最大值。');
        }
        return [low.valueAsNumber, high.valueAsNumber];
    }
    function readEntry() {
        const kind = el('kind').value;
        const key = el('key').value.trim();
        if (!key) throw new Error('请填写作者原文中的键名。');
        const stages = [], pairs = [];
        for (const group of el('stages').children) {
            const field = key => group.querySelector('[data-stage="' + key + '"]');
            const name = field('name').value.trim();
            if (!name) throw new Error('每个阶段需填写名称。');
            const range = kind === 'number' ? pair(field('from'), field('to')) : null;
            if (kind === 'number' && !range) throw new Error('数值账本的每个阶段需填写范围。');
            const behavior = field('behavior').value;
            stages.push({ name, ...(range && { from: range[0], to: range[1] }), ...(behavior && { behavior }) });
            const band = field('band');
            if (band.value !== '' || band.validity.badInput) {
                if (!Number.isInteger(band.valueAsNumber) || !band.validity.valid) throw new Error('心理档须为 0–4 的整数。');
                pairs.push([name, band.valueAsNumber]);
            }
        }
        if (kind === 'stage' && !stages.length) throw new Error('阶段名账本至少需要一个已登记阶段。');
        if (new Set(stages.map(s => s.name)).size !== stages.length) throw new Error('阶段名不能重复。');
        const range = kind === 'number' ? pair(el('min'), el('max')) : null;
        const step = kind === 'number' ? pair(el('step-min'), el('step-max')) : null;
        const freeze = el('frozen-at');
        if (kind === 'number' && (freeze.validity.badInput || (freeze.value !== '' && !Number.isFinite(freeze.valueAsNumber)))) {
            throw new Error('冻结值须为有效数字。');
        }
        const stageFloorAfter = el('stage-floor').value.trim();
        const field = el('field').value;
        return { key, kind, characterId: el('actor').value, targetId, stages,
            ...(stageFloorAfter && { stageFloorAfter }), ...(kind === 'number' && freeze.value !== '' && { frozenAt: freeze.valueAsNumber }),
            ...(field && { mapsTo: field }), ...(range && { range }), ...(step && { stepRule: { min: step[0], max: step[1] } }),
            ...(kind === 'number' && el('inverted').checked && { inverted: true }), ...(pairs.length && { stageMap: Object.fromEntries(pairs) }) };
    }
    async function change(remove) {
        const savedTarget = targetId, actor = el('actor').value, old = el('existing').value, run = generation;
        try {
            if (!savedTarget || savedTarget !== await getCurrentUserId() || run !== generation || savedTarget !== targetId
                || el('actor').value !== actor || el('existing').value !== old || !getParticipants().some(p => p.key === actor)) {
                throw new Error('聊天或玩家已切换，请重新打开账本。');
            }
            const row = remove ? null : readEntry();
            let next = [...entries()];
            const index = old ? next.findIndex(item => matches(item) && item.key === old) : -1;
            if (old && index < 0) throw new Error('条目已变更，请重新打开核对。');
            if (remove && index >= 0) next.splice(index, 1);
            else if (row && index >= 0) next[index] = row;
            else if (row) next.push(row);
            validateAuthorEntries(next);
            patchConfig({ authorLedgerEntries: next }); loadKeys(row?.key);
            status('mapping', remove ? '已移除条目。' : '已保存条目。');
        } catch (error) { status('mapping', error.message); }
    }
    el('save-mapping').addEventListener('click', () => void change(false));
    el('delete-mapping').addEventListener('click', () => void change(true));
    showGuide(); recording();
    return { refresh() { showGuide(); recording(); if (author.open) void refreshAuthor(); } };
}
