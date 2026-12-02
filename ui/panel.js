import { buildPanelModel } from '../core/panel.js';
import { filterModelIds } from '../core/api.js';
import { ensureApiProfiles, getActiveApiProfile, syncLegacyApiSettings } from '../core/api-profiles.js';
import { DEFAULT_SETTINGS, EMOTION_BY_ID } from '../core/constants.js';
import { round } from '../core/state.js';
import { filterJudgeText, normalizePreprocessRules, validatePreprocessRules } from '../core/input-filter.js';

import { byId, make, text } from './elements.js';
import { createPersonalityPage } from './personality.js';
import { createIoPage } from './io.js';

function signed(value) {
    const number = Number(value) || 0;
    return `${number > 0 ? '+' : ''}${number}`;
}

function meter(label, value, options = {}) {
    const wrapper = make('div', 'emotion-system-meter');
    const heading = make('div', 'emotion-system-meter-heading');
    heading.append(make('span', '', label), make('span', 'emotion-system-meter-value', options.display ?? value));
    const track = make('div', `emotion-system-meter-track${options.pad ? ' is-pad' : ''}`);
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', label);
    track.setAttribute('aria-valuemin', String(options.pad ? -1 : 0));
    track.setAttribute('aria-valuemax', String(options.pad ? 1 : 100));
    track.setAttribute('aria-valuenow', String(value));
    const fill = make('div', `emotion-system-meter-fill${options.tone ? ` ${options.tone}` : ''}`);
    if (options.pad) {
        const width = Math.min(50, Math.abs(value) * 50);
        fill.style.width = `${width}%`;
        fill.style.left = value < 0 ? `${50 - width}%` : '50%';
    } else {
        fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
    }
    track.append(fill);
    if (label || options.display) wrapper.append(heading);
    wrapper.append(track);
    return wrapper;
}

function eventTime(value) {
    if (!value) return '现实结算：较早记录';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return `现实结算：${value}`;
    return `现实结算：${date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
}

export function createEmotionPanelController({
    getChatState,
    getSettings,
    saveSettings,
    onAnalyze,
    onPersonalityAnalyze,
    getIORecords,
    getPersonalityPlayer,
    onUndo,
    onReset,
    onTestApi,
    onFetchModels,
    onExportLog,
    getInjectionPreview,
    onInjectionPreferencesChange,
    onCreateNpc,
    getRoster,
    onSyncRoster,
    onCharacterTrackingChange,
    onImportWorldCharacter,
    getBackups,
    onExportBackup,
    onImportBackup,
    onRestoreBackup,
}) {
    let selectedCharacterId = '';
    let showAll = false;
    let bound = false;
    let currentTab = 'personality';
    let ioSection = 'records';
    let activeProfileId = '';
    let availableModels = [];
    let modelsProfileId = '';
    const runtimeApiKeys = new Map();
    const personality = createPersonalityPage({
        getChatState, getRoster, getPersonalityPlayer, onPersonalityAnalyze,
        selectCharacter: (id) => { selectedCharacterId = id; },
    });
    const io = createIoPage(getIORecords);

    function renderPersonality() {
        if (currentTab === 'personality' && !root()?.hidden) personality.render(selectedCharacterId);
    }

    function renderIO() {
        if (currentTab === 'injection' && ioSection === 'records' && !root()?.hidden) io.render();
    }

    function root() {
        return byId('emotion-system-floating-panel');
    }

    function showIoSection(section) {
        ioSection = section;
        const records = section === 'records';
        byId('emotion-system-io-tab-records')?.setAttribute('aria-pressed', String(records));
        byId('emotion-system-io-tab-injection')?.setAttribute('aria-pressed', String(!records));
        const recordPage = byId('emotion-system-io-page');
        const injectionPage = byId('emotion-system-injection-config');
        if (recordPage) recordPage.hidden = !records;
        if (injectionPage) injectionPage.hidden = records;
        if (records) renderIO();
        else renderInjectionPreview();
    }

    function switchTab(name) {
        if (name === 'io') {
            ioSection = 'records';
            name = 'injection';
        }
        const panel = root();
        if (!panel || !panel.querySelector(`[data-emotion-page="${name}"]`)) return;
        if (bound && currentTab === 'settings' && name !== 'settings') saveCurrentApiForm();
        currentTab = name;
        panel.querySelectorAll('[data-emotion-tab]').forEach((button) => {
            const active = button.dataset.emotionTab === name;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
        });
        panel.querySelectorAll('[data-emotion-page]').forEach((page) => {
            page.hidden = page.dataset.emotionPage !== name;
        });
        if (name === 'personality') renderPersonality();
        else if (name === 'injection') showIoSection(ioSection);
        else if (name === 'characters') renderRoster();
        else if (name === 'settings') {
            updateApiVisibility();
            renderModelResults();
            renderPreprocessRules();
            renderBackups();
        } else render();
    }

    function renderEvents(events) {
        const container = byId('emotion-system-event-list');
        const desires = byId('emotion-system-desire-event-list');
        if (!container || !desires) return;
        container.replaceChildren();
        desires.replaceChildren();
        for (const event of events) {
            const card = make('article', 'emotion-system-event');
            const timeDetails = [eventTime(event.appliedAt)];
            if (event.storyTimeAdvanceMinutes > 0) timeDetails.push(`剧情推进：${event.storyTimeAdvanceMinutes} 分钟`);
            else timeDetails.push('剧情推进：未明确');
            card.append(make('div', 'emotion-system-event-meta', timeDetails.join(' · ')));
            for (const change of event.changes) {
                const line = make('div', 'emotion-system-event-change');
                const typeLabel = { release: '释放', decay: '时间衰减', immediate: '即时', 'immediate-decay': '即时衰减' }[change.type] || '';
                const valueChange = change.after === null ? '即时读数已结束' : `${change.after}（${signed(change.delta)}）`;
                line.append(document.createTextNode(`${change.label} ${change.before} → ${valueChange}${typeLabel ? ' · ' + typeLabel : ''}`));
                if (change.cause) line.append(make('small', '', change.cause));
                if (change.rootId && !change.rootId.startsWith('legacy:')) line.append(make('small', '', `起因标识：${change.rootId}`));
                card.append(line);
            }
            const desireCard = make('article', 'emotion-system-event');
            desireCard.append(make('div', 'emotion-system-event-meta', timeDetails.join(' · ')));
            for (const change of event.desireChanges) {
                const line = make('div', 'emotion-system-event-change is-desire');
                const delta = change.delta === null ? '' : `（${signed(change.delta)}）`;
                line.append(document.createTextNode(`欲望｜${change.label} · ${change.fieldLabel} ${change.before} → ${change.after}${delta}`));
                if (change.cause) line.append(make('small', '', change.cause));
                desireCard.append(line);
            }
            if (!event.desireChanges.length && event.desireIds.length) {
                desireCard.append(make('div', 'emotion-system-event-change', `涉及目标：${event.desireIds.join('、')}`));
            }
            if (desireCard.childElementCount > 1) desires.append(desireCard);
            if (!event.changes.length && (event.emotionIds.length || event.releaseIds.length)) {
                card.append(make('div', 'emotion-system-event-change', `涉及情绪：${[...event.emotionIds, ...event.releaseIds].join('、')}`));
            }
            if (event.stressDelta || event.fatigueDelta) {
                card.append(make('div', 'emotion-system-event-change', `压力 ${signed(event.stressDelta)} · 疲劳 ${signed(event.fatigueDelta)}`));
            }
            if (!event.changes.length && !event.desireChanges.length && !event.emotionIds.length
                && !event.releaseIds.length && !event.desireIds.length && !event.stressDelta && !event.fatigueDelta) {
                card.append(make('div', 'emotion-system-event-change', '本轮只有即时状态变化或没有数值变化。'));
            }
            if (card.childElementCount > 1) container.append(card);
        }
        for (const list of [container, desires]) {
            if (!list.childElementCount) list.append(make('div', 'emotion-system-empty', '还没有可显示的结算记录。'));
        }
    }

    function appendMotivation(item, view, storedCause) {
        if (view.rule === 'inactive') return;
        const notes = [`基础迫切 ${round(view.baseUrgency)}`];
        if (view.opportunity === 'available') notes.push('当前有机会');
        if (view.opportunity === 'blocked') notes.push('当前机会受限');
        item.append(make('p', 'emotion-system-emotion-cause', notes.join(' · ')));
        const timing = make('div', 'emotion-system-motivation');
        timing.append(make('strong', '', view.ruleLabel), make('span', '', view.ruleText));
        const feedback = { acted: '已行动', restrained: '已克制', deferred: '已暂缓', unmet: '结果未达成，可继续' }[view.response];
        if (feedback) timing.append(make('span', '', view.responseCause ? `${feedback} · ${view.responseCause}` : feedback));
        if (view.cause && view.cause !== storedCause && view.cause !== view.responseCause) timing.append(make('span', '', view.cause));
        item.append(timing);
    }

    function renderBriefStates(section, states) {
        const card = byId(`emotion-system-${section}-card`);
        const list = byId(`emotion-system-${section}-list`);
        if (!card || !list) return;
        card.hidden = states.length === 0;
        list.replaceChildren();
        for (const state of states) {
            const item = make('article', 'emotion-system-emotion-item');
            if (state.motivation && state.motivation.rule !== 'inactive') {
                item.append(make('strong', '', state.label));
                const values = make('div', 'emotion-system-desire-meters is-drive');
                values.append(
                    meter('当前迫切', round(state.motivation.urgency), { tone: 'is-relation' }),
                    meter('冲动', round(state.motivation.impulse)),
                );
                item.append(values);
                appendMotivation(item, state.motivation, state.cause);
            } else {
                item.append(meter(state.label, state.value));
            }
            if (state.goalLabel) {
                const observation = state.inferred ? '' : ` · 本条冲动读数 ${state.value}`;
                item.append(make('p', 'emotion-system-emotion-cause', `关联目标：${state.goalLabel}${observation}`));
            }
            if (state.target) {
                item.append(make('p', 'emotion-system-emotion-cause', `对象：${state.target}`));
            } else if (state.kind === 'sexualUrge') {
                item.append(make('p', 'emotion-system-emotion-cause', '未指向特定对象'));
            }
            if (state.cause && state.cause !== state.motivation?.responseCause) item.append(make('p', 'emotion-system-emotion-cause', state.cause));
            list.append(item);
        }
    }

    function renderDesires(desires, intimateDrives) {
        const container = byId('emotion-system-desire-list');
        if (!container) return;
        const showAllDesires = byId('emotion-system-desire-filter')?.value === 'all';
        const visible = desires.filter((desire) => showAllDesires || ['active', 'dormant'].includes(desire.status));
        renderBriefStates('intimacy', intimateDrives);
        const intimacyCard = byId('emotion-system-intimacy-card');
        const intimacyList = byId('emotion-system-intimacy-list');
        text('emotion-system-desire-count', `${desires.filter((desire) => desire.status === 'active').length} 条活跃 · ${desires.length} 条记录`);
        container.replaceChildren();
        if (!visible.length) {
            container.append(make('div', 'emotion-system-empty', desires.length ? '当前只有已满足或已放弃的历史目标，可切换“包含历史记录”查看。' : '尚无持续欲望。只有明确目标证据才会创建，不会从负面情绪反推。'));
            return;
        }
        for (const desire of visible) {
            const item = make('article', `emotion-system-desire-item${desire.polarity === 'destructive' ? ' is-destructive' : ''}`);
            const heading = make('div', 'emotion-system-desire-title');
            heading.append(make('strong', '', desire.label));
            const tags = make('div', 'emotion-system-badges');
            tags.append(
                make('span', `emotion-system-badge${desire.polarity === 'destructive' ? ' is-critical' : ''}`, desire.polarityLabel),
                make('span', 'emotion-system-badge', desire.directionLabel),
                make('span', 'emotion-system-badge', desire.statusLabel),
            );
            if (desire.horizonLabel) tags.append(make('span', 'emotion-system-badge', desire.horizonLabel));
            for (const domain of desire.domainLabels) tags.append(make('span', 'emotion-system-badge', domain));
            if (desire.urgencyCue === 'fading' && desire.urgency > 0) tags.append(make('span', 'emotion-system-badge', '迫切度回落中'));
            heading.append(tags);
            item.append(heading);
            const details = [desire.target && `对象：${desire.target}`, desire.rootId && `根源：${desire.rootId}`].filter(Boolean);
            if (details.length) item.append(make('p', 'emotion-system-desire-target', details.join(' · ')));
            const values = make('div', 'emotion-system-desire-meters');
            values.append(meter('执着', desire.strength));
            if (desire.motivation.rule !== 'inactive') {
                values.append(meter('当前迫切', desire.urgency, { tone: 'is-relation' }), meter('冲动', round(desire.motivation.impulse)));
            }
            values.append(meter('受挫', desire.frustration, { tone: 'is-negative' }));
            item.append(values);
            appendMotivation(item, desire.motivation, desire.cause);
            if (desire.successCriteria) item.append(make('p', 'emotion-system-emotion-cause', `满足条件：${desire.successCriteria}`));
            if (desire.lastOutcome) item.append(make('p', 'emotion-system-emotion-cause', `最近结果：${desire.lastOutcome}`));
            if (desire.cause && ![desire.lastOutcome, desire.motivation.responseCause].includes(desire.cause)) item.append(make('p', 'emotion-system-emotion-cause', `最近原因：${desire.cause}`));
            container.append(item);
            if (intimacyCard && intimacyList && desire.domains.includes('intimacy')) {
                intimacyCard.hidden = false;
                const link = make('button', 'menu_button', `查看亲密目标 · ${desire.label}`);
                link.type = 'button';
                item.tabIndex = -1;
                link.addEventListener('click', () => {
                    item.focus();
                    item.scrollIntoView?.({ block: 'nearest' });
                });
                intimacyList.append(link);
            }
        }
    }

    function render() {
        renderPersonality();
        renderIO();
        const summary = byId('emotion-system-panel-summary');
        if (!summary) return;
        const model = buildPanelModel(getChatState(), selectedCharacterId, { showAll });
        selectedCharacterId = model.selectedCharacterId;
        const npcCount = model.characters.filter((character) => character.characterKind === 'npc').length;
        const trackedCount = model.characters.filter((character) => character.trackingEnabled).length;
        text('emotion-system-panel-summary', model.characters.length
            ? `${model.characters.length} 名角色已保存 · ${trackedCount} 名参与判定 · 含 ${npcCount} 名 NPC · 当前聊天独立存储`
            : '还没有角色记录，请先在角色管理页同步来源。');

        const tabs = byId('emotion-system-character-tabs');
        tabs?.replaceChildren();
        for (const character of model.characters) {
            const button = make('button', `emotion-system-character-tab${character.characterId === selectedCharacterId ? ' is-active' : ''}`);
            button.type = 'button';
            button.setAttribute('role', 'tab');
            button.setAttribute('aria-selected', String(character.characterId === selectedCharacterId));
            const counts = [characterKindLabel(character.characterKind), `${character.activeCount} 持续情绪`, `${character.desireCount} 目标`];
            if (character.immediateCount) counts.push(`${character.immediateCount} 即时状态`);
            button.append(make('span', '', character.characterName), make('small', '', counts.join(' · ')));
            if (!character.trackingEnabled) button.append(make('span', 'emotion-system-badge', '暂停判定'));
            button.addEventListener('click', () => {
                selectedCharacterId = character.characterId;
                render();
            });
            tabs?.append(button);
        }

        const picker = byId('emotion-system-desire-character');
        if (picker) {
            picker.replaceChildren(...model.characters.map((character) => {
                const option = make('option', '', character.characterName);
                option.value = character.characterId;
                return option;
            }));
            picker.value = selectedCharacterId;
            picker.disabled = !model.selected;
        }
        const desireEmpty = byId('emotion-system-desire-empty');
        if (desireEmpty) desireEmpty.hidden = Boolean(model.selected);
        const desireContent = byId('emotion-system-desire-content');
        if (desireContent) desireContent.hidden = !model.selected;
        const empty = byId('emotion-system-character-empty');
        const content = byId('emotion-system-character-content');
        if (empty) empty.hidden = Boolean(model.selected);
        if (content) content.hidden = !model.selected;
        if (!model.selected) {
            renderEvents([]);
            renderBriefStates('immediate', []);
            renderBriefStates('impulse', []);
            renderBriefStates('legacy', []);
            renderDesires([], []);
            return;
        }
        const selected = model.selected;
        text('emotion-system-character-name', selected.characterName);
        text('emotion-system-character-kind', `${characterSourceLabel(selected)} · ${characterKindLabel(selected.characterKind)}`);
        text('emotion-system-emotion-count', `${selected.activeEmotionCount} 项已激活`);
        const profileSection = byId('emotion-system-character-profile-section');
        if (profileSection) profileSection.hidden = false;
        text('emotion-system-character-profile', selected.profile || '尚未补充人物档案；判定时只使用正文与已激活世界书资料。');

        const badges = byId('emotion-system-character-badges');
        badges?.replaceChildren();
        const atLimit = selected.emotions.filter((emotion) => emotion.value === 100).length;
        if (atLimit) badges?.append(make('span', 'emotion-system-badge', `${atLimit} 项情绪达到强度上限`));
        const aftershockCount = selected.emotions.filter((emotion) => emotion.aftershock).length;
        if (aftershockCount) badges?.append(make('span', 'emotion-system-badge is-aftershock', `${aftershockCount} 项余波`));

        const padList = byId('emotion-system-pad-list');
        padList?.replaceChildren();
        for (const axis of selected.pad) {
            padList?.append(meter(`${axis.axis} · ${axis.label}`, axis.value, {
                pad: true,
                display: signed(axis.value),
                tone: axis.value < 0 ? 'is-negative' : 'is-positive',
            }));
        }
        byId('emotion-system-load-list')?.replaceChildren(
            meter('心理压力', selected.stress, { tone: 'is-relation' }),
            meter('生理疲劳', selected.fatigue, { tone: 'is-negative' }),
            meter('剩余精力', selected.energy, { tone: 'is-positive' }),
        );

        renderBriefStates('immediate', selected.immediateEmotions);
        renderBriefStates('impulse', selected.impulses);
        renderBriefStates('legacy', [
            ...selected.legacyEmotions.flatMap((emotion) => emotion.roots.map((root) => ({ ...root, label: `${emotion.label} · 持续` }))),
            ...selected.legacyImmediateEmotions.map((emotion) => ({ ...emotion, label: `${emotion.label} · 即时` })),
        ]);
        const emotions = byId('emotion-system-emotion-list');
        emotions?.replaceChildren();
        if (!selected.emotions.length) {
            emotions?.append(make('div', 'emotion-system-empty', showAll ? '当前角色还没有情绪数据。' : '当前没有已激活情绪，可切换“全部 29 条”查看。'));
        }
        for (const emotion of selected.emotions) {
            const item = make('article', 'emotion-system-emotion-item');
            const heading = make('div', 'emotion-system-emotion-title');
            heading.append(make('strong', '', emotion.label));
            if (emotion.aftershock) heading.append(make('span', 'emotion-system-badge is-aftershock', '余波'));
            heading.append(make('span', 'emotion-system-emotion-weight', emotion.weight), make('span', 'emotion-system-emotion-number', `${emotion.value}/100`));
            const tone = { positive: 'is-positive', negative: 'is-negative', mixed: 'is-relation' }[emotion.valence];
            item.append(heading, meter('', emotion.value, { display: '', tone }));
            if (emotion.roots.length > 1) {
                const details = make('details', 'emotion-system-emotion-roots');
                details.append(make('summary', '', `查看 ${emotion.roots.length} 项起因`));
                for (const root of emotion.roots) {
                    const line = [`${root.cause || root.rootId} · ${root.value}/100`];
                    if (root.unresolvedFloor > 0) line.push(`余留下限 ${root.unresolvedFloor}`);
                    if (root.aftershock) line.push('余波');
                    details.append(make('p', 'emotion-system-emotion-cause', line.join(' · ')));
                }
                item.append(details);
            } else {
                const cause = emotion.roots[0]?.cause || emotion.cause;
                if (cause) item.append(make('p', 'emotion-system-emotion-cause', `起因：${cause}`));
                if (emotion.unresolvedFloor > 0) item.append(make('p', 'emotion-system-emotion-cause', `未解决余留下限：${emotion.unresolvedFloor}`));
            }
            emotions?.append(item);
        }
        renderDesires(selected.desires, selected.intimateDrives);
        renderEvents(selected.recentEvents);
    }

    function characterKindLabel(kind) {
        return kind === 'user' ? '用户角色' : kind === 'npc' ? 'NPC' : '角色卡';
    }

    function characterSourceLabel(character) {
        return character.sourceLabel || ({
            manual: '手动建档', world: '世界书', narrative: '正文 NPC', user: '用户人设', card: '角色卡',
        }[character.profileSource] || characterKindLabel(character.characterKind));
    }

    function setRosterStatus(message, isError = false) {
        const status = byId('emotion-system-roster-status');
        if (!status) return;
        status.className = `emotion-system-api-status${isError ? ' is-error' : ' is-success'}`;
        status.textContent = message;
    }

    function renderRoster() {
        const container = byId('emotion-system-roster-list');
        if (!container) return;
        let roster;
        try {
            roster = getRoster?.() || { characters: Object.values(getChatState().characters), worldEntries: [] };
        } catch (error) {
            setRosterStatus(`读取角色来源失败：${error.message}`, true);
            return;
        }
        const state = getChatState();
        const query = String(byId('emotion-system-roster-search')?.value || '').trim().toLocaleLowerCase('zh-CN');
        const source = byId('emotion-system-roster-source')?.value || 'all';
        const filtered = roster.characters.filter((character) => (!query || character.characterName.toLocaleLowerCase('zh-CN').includes(query))
            && (source === 'all' || character.characterKind === source));
        text('emotion-system-roster-summary', `${roster.characters.length} 名角色 · ${roster.characters.filter((character) => character.trackingEnabled !== false).length} 名参与判定 · ${roster.worldEntries.length} 条已激活世界书`);
        container.replaceChildren();
        for (const character of filtered) {
            const saved = state.characters[character.characterId];
            const emotions = Object.entries(saved?.emotions || {}).filter(([id, emotion]) => EMOTION_BY_ID[id] && !EMOTION_BY_ID[id].legacy && emotion.value > 0).length;
            const desires = Object.values(saved?.desires || {}).filter((desire) => desire.status === 'active').length;
            const row = make('article', 'emotion-system-roster-row');
            const identity = make('div', 'emotion-system-roster-identity');
            identity.append(make('strong', '', character.characterName));
            identity.append(make('small', '', `${characterSourceLabel(character)} · ${characterKindLabel(character.characterKind)}${saved ? '' : ' · 待同步'}`));
            const values = make('div', 'emotion-system-roster-values', `情绪 ${emotions} · 欲望 ${desires} · 压力 ${Math.round(saved?.stress || 0)} · 疲劳 ${Math.round(saved?.fatigue || 0)}`);
            values.title = '这里显示已保存数值摘要；点击查看完整状态。';
            const tracking = make('label', 'emotion-system-tracking-toggle');
            const checkbox = make('input');
            checkbox.type = 'checkbox';
            checkbox.checked = character.trackingEnabled !== false;
            checkbox.setAttribute('aria-label', `${character.characterName}参与后续判定`);
            checkbox.addEventListener('change', async () => {
                checkbox.disabled = true;
                try {
                    await onCharacterTrackingChange?.(character.characterId, checkbox.checked);
                    setRosterStatus(`已${checkbox.checked ? '启用' : '停用'}“${character.characterName}”的后续判定；历史数值仍保留。`);
                    renderRoster();
                } catch (error) {
                    checkbox.checked = !checkbox.checked;
                    setRosterStatus(`保存失败：${error.message}`, true);
                } finally {
                    checkbox.disabled = false;
                }
            });
            tracking.append(checkbox, make('span', '', '参与判定'));
            const view = make('button', 'menu_button', '查看状态');
            view.type = 'button';
            view.addEventListener('click', async () => {
                try {
                    await onSyncRoster?.();
                    selectedCharacterId = character.characterId;
                    switchTab('panel');
                } catch (error) {
                    setRosterStatus(`同步失败：${error.message}`, true);
                }
            });
            row.append(identity, values, tracking, view);
            container.append(row);
        }
        if (!filtered.length) container.append(make('div', 'emotion-system-empty', roster.characters.length ? '没有符合当前搜索或来源条件的角色。' : '还没有角色。点击“同步角色来源”，或在下方收录世界书人物、手动建档。'));

        const worldList = byId('emotion-system-world-list');
        worldList?.replaceChildren();
        for (const entry of roster.worldEntries) {
            const item = make('article', 'emotion-system-world-entry');
            const copy = make('div', 'emotion-system-world-copy');
            copy.append(make('strong', '', entry.name || '未命名条目'), make('small', '', `条目 ID：${entry.entryId}`));
            const preview = make('details');
            preview.append(make('summary', '', '查看条目内容'), make('p', '', entry.content));
            copy.append(preview);
            const button = make('button', 'menu_button', entry.matchedCharacterId ? '已在名单' : '收录为角色');
            button.type = 'button';
            button.disabled = Boolean(entry.matchedCharacterId);
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    const character = await onImportWorldCharacter?.(entry.entryId);
                    await onSyncRoster?.();
                    setRosterStatus(`已收录“${character?.characterName || entry.name}”，数值保存在当前聊天。`);
                    renderRoster();
                } catch (error) {
                    setRosterStatus(`收录失败：${error.message}`, true);
                    button.disabled = false;
                }
            });
            item.append(copy, button);
            worldList?.append(item);
        }
        if (!roster.worldEntries.length) worldList?.append(make('div', 'emotion-system-empty', '当前没有已激活的世界书条目。条目激活后，点击“同步角色来源”刷新这里。'));
    }

    async function synchronizeRosterFromUi() {
        setRosterStatus('正在同步当前聊天的角色卡、用户人设与已激活世界书……');
        try {
            await onSyncRoster?.();
            renderRoster();
            render();
            renderInjectionPreview();
            setRosterStatus('角色来源已同步。所有角色使用当前聊天的独立状态；用户角色仍默认不参与判定。');
        } catch (error) {
            setRosterStatus(`同步失败：${error.message}`, true);
        }
    }

    function setBackupStatus(message, isError = false) {
        const status = byId('emotion-system-backup-status');
        if (!status) return;
        status.className = `emotion-system-api-status${isError ? ' is-error' : ' is-success'}`;
        status.textContent = message;
    }

    function renderBackups() {
        const container = byId('emotion-system-backup-list');
        if (!container) return;
        const backups = getBackups?.() || [];
        container.replaceChildren();
        const reasonLabels = {
            'before-save': '保存前', 'before-reset': '重置前', 'before-import': '导入前', 'before-restore': '恢复前',
        };
        for (const backup of backups) {
            const row = make('article', 'emotion-system-backup-row');
            const copy = make('div', 'emotion-system-backup-copy');
            const date = new Date(backup.createdAt);
            const time = Number.isNaN(date.getTime()) ? backup.createdAt || '未知时间' : date.toLocaleString('zh-CN');
            copy.append(make('strong', '', `${backup.characterCount} 名角色 · 修订 ${backup.revision}`));
            copy.append(make('small', '', `${time} · ${reasonLabels[backup.reason] || backup.reason}${backup.extensionVersion ? ` · v${backup.extensionVersion}` : ''}`));
            const restore = make('button', 'menu_button', '恢复此备份');
            restore.type = 'button';
            restore.addEventListener('click', async () => {
                restore.disabled = true;
                try {
                    const result = await onRestoreBackup?.(backup.id);
                    if (result?.cancelled) return;
                    setBackupStatus(`已恢复所选备份，共 ${result?.characterCount ?? backup.characterCount} 名角色；恢复前状态已保留。`);
                    renderBackups();
                    render();
                    renderInjectionPreview();
                } catch (error) {
                    setBackupStatus(`恢复失败：${error.message}`, true);
                } finally {
                    restore.disabled = false;
                }
            });
            row.append(copy, restore);
            container.append(row);
        }
        if (!backups.length) container.append(make('div', 'emotion-system-empty', '当前聊天还没有自动备份。已有内容的状态第一次被覆盖前，会在这里留下记录。'));
    }

    function currentInjectionSelection() {
        const characterIds = [...document.querySelectorAll('[data-injection-character]:checked')]
            .map((input) => input.value);
        const mode = document.querySelector('[data-injection-mode]:checked')?.value === 'custom' ? 'custom' : 'auto';
        return { mode, characterIds };
    }

    async function saveInjectionSelection() {
        const status = byId('emotion-system-injection-status');
        if (status) status.textContent = '正在保存当前聊天的注入范围……';
        try {
            await onInjectionPreferencesChange?.(currentInjectionSelection());
        } catch (error) {
            if (status) {
                status.className = 'emotion-system-api-status is-error';
                status.textContent = `保存失败：${error.message}`;
            }
        }
    }

    function renderInjectionPreview(preview = getInjectionPreview?.()) {
        const output = byId('emotion-system-injection-text');
        if (!output || !preview) return;
        for (const radio of document.querySelectorAll('[data-injection-mode]')) {
            radio.checked = radio.value === preview.mode;
        }
        const requested = new Set(preview.requestedCharacterIds);
        const includedIds = new Set(preview.includedCharacters.map((character) => character.characterId));
        const list = byId('emotion-system-injection-characters');
        list?.replaceChildren();
        for (const character of preview.availableCharacters) {
            const label = make('label', 'emotion-system-injection-character');
            const checkbox = make('input');
            checkbox.type = 'checkbox';
            checkbox.value = character.characterId;
            checkbox.dataset.injectionCharacter = '';
            checkbox.checked = preview.mode === 'custom' ? requested.has(character.characterId) : includedIds.has(character.characterId);
            checkbox.disabled = preview.mode !== 'custom';
            checkbox.addEventListener('change', () => void saveInjectionSelection());
            label.append(checkbox, make('span', '', character.characterName));
            label.append(make('small', '', `${characterKindLabel(character.characterKind)}${character.hasState ? '' : ' · 尚无状态'}`));
            list?.append(label);
        }
        if (!preview.availableCharacters.length) list?.append(make('div', 'emotion-system-empty', '尚未识别到角色卡或 NPC。'));

        output.textContent = preview.text || '当前没有可注入的状态。';
        const length = Number.isFinite(preview.maxChars) ? `${preview.text.length} / ${preview.maxChars}` : preview.text.length;
        text('emotion-system-injection-count', `${length} 字符 · ${preview.includedCharacters.length} 名角色`);
        const status = byId('emotion-system-injection-status');
        if (status) {
            const notes = [];
            if (!preview.enabled) notes.push('状态注入已关闭：以下仅为预览，不会发送给主模型。');
            else notes.push('此处就是当前注册到酒馆的最终提示文本。');
            if (preview.truncated) notes.push(`已截断：完整文本 ${preview.fullLength} 字符，实际 ${preview.text.length} 字符。`);
            status.className = `emotion-system-api-status${preview.enabled ? ' is-success' : ''}`;
            status.textContent = notes.join(' ');
        }

        const details = byId('emotion-system-injection-details');
        details?.replaceChildren();
        for (const character of preview.includedCharacters) {
            const item = make('div', 'emotion-system-injection-detail');
            item.append(make('strong', '', `纳入：${character.characterName}（${characterKindLabel(character.characterKind)}）`));
            item.append(make('small', '', character.reason));
            item.append(make('small', '', `情绪：${character.includedEmotions.map((emotion) => `${emotion.label} ${emotion.value}`).join('、') || '无'}`));
            for (const reaction of character.includedImmediateEmotions || []) {
                item.append(make('small', '', `即时情绪：${EMOTION_BY_ID[reaction.emotionId]?.label || reaction.emotionId} ${Math.round(reaction.value)}`));
            }
            item.append(make('small', '', `欲望：${character.includedDesires.map((desire) => `${desire.label}（执着 ${desire.strength}／当前迫切 ${round(desire.urgency)}／冲动 ${round(desire.impulse)}／受挫 ${desire.frustration}）`).join('、') || '无'}`));
            for (const drive of character.includedDrives || []) {
                const target = drive.target ? `（${drive.target}）` : '';
                const values = drive.rule === 'inactive' ? Math.round(drive.value) : `当前迫切 ${round(drive.urgency)}／冲动 ${round(drive.impulse)}`;
                item.append(make('small', '', `${drive.label}${target} · ${values}${drive.ruleLabel && drive.rule !== 'inactive' ? ' · ' + drive.ruleLabel : ''}`));
            }
            for (const emotion of character.excludedEmotions) {
                item.append(make('small', '', `排除情绪：${emotion.label} ${emotion.value}——${emotion.reason}`));
            }
            for (const desire of character.excludedDesires) {
                item.append(make('small', '', `排除欲望：${desire.label}——${desire.reason}`));
            }
            details?.append(item);
        }
        for (const character of preview.excludedCharacters) {
            const item = make('div', 'emotion-system-injection-detail');
            item.append(make('strong', '', `排除：${character.characterName}（${characterKindLabel(character.characterKind)}）`));
            item.append(make('small', '', character.reason));
            details?.append(item);
        }
        if (!preview.includedCharacters.length && !preview.excludedCharacters.length) {
            details?.append(make('div', 'emotion-system-empty', '暂无取舍记录。'));
        }
    }

    function setPreprocessStatus(message, isError = false) {
        const status = byId('emotion-system-preprocess-status');
        if (!status) return;
        status.className = `emotion-system-api-status${isError ? ' is-error' : ' is-success'}`;
        status.textContent = message;
    }

    function draftPreprocessRules() {
        const saved = normalizePreprocessRules(getSettings().judgePreprocessRules);
        const rows = [...(byId('emotion-system-preprocess-rules')?.querySelectorAll('.emotion-system-preprocess-rule') || [])];
        return rows.map((row, index) => ({
            id: saved[index]?.id || row.dataset.preprocessRule || `rule-${index + 1}`,
            enabled: row.querySelector('.emotion-system-preprocess-enabled')?.checked === true,
            mode: row.querySelector('.emotion-system-preprocess-mode')?.value === 'extract' ? 'extract' : 'exclude',
            format: row.querySelector('.emotion-system-preprocess-format')?.value === 'tag' ? 'tag' : 'regex',
            pattern: row.querySelector('.emotion-system-preprocess-pattern')?.value || '',
        }));
    }

    function renderPreprocessPreview() {
        const sample = byId('emotion-system-preprocess-sample')?.value || '';
        const output = byId('emotion-system-preprocess-output');
        const status = byId('emotion-system-preprocess-preview-status');
        if (!output || !status) return;
        status.className = 'emotion-system-api-status';
        if (!sample.trim()) {
            output.textContent = '粘贴正文后，这里会立即显示过滤结果。';
            status.textContent = '仅在本地预览，不调用模型、不保存试过滤正文，也不修改聊天原文。';
            return;
        }
        try {
            const result = filterJudgeText(sample, { preprocessRules: draftPreprocessRules() });
            output.textContent = result.text || '[过滤后为空]';
            const enabled = result.report.rules.filter((rule) => rule.enabled);
            const matches = enabled.reduce((sum, rule) => sum + rule.matchCount, 0);
            const notes = [`本地结果：${result.report.originalLength} → ${result.report.filteredLength} 字符；启用 ${enabled.length} 条规则，命中 ${matches} 次。`];
            if (result.report.fallback) notes.push('提取未命中，本次回退到排除后的当前文本。');
            if (!result.text) notes.push('正式判定遇到空正文会取消，请调整规则。');
            status.classList.toggle('is-success', Boolean(result.text));
            status.classList.toggle('is-error', !result.text);
            status.textContent = notes.join(' ');
        } catch (error) {
            output.textContent = '[规则无效，尚未生成预览]';
            status.className = 'emotion-system-api-status is-error';
            status.textContent = `预览错误：${error.message}`;
        }
    }

    function savePreprocessRules(rules, successMessage = '预处理规则已保存，将在下一次判定时生效。') {
        try {
            const normalized = validatePreprocessRules(rules);
            getSettings().judgePreprocessRules = normalized;
            saveSettings();
            renderPreprocessRules();
            setPreprocessStatus(successMessage);
            return true;
        } catch (error) {
            // Keep the invalid draft visible so the user can correct it instead of losing input.
            renderPreprocessPreview();
            setPreprocessStatus(`保存失败：${error.message}`, true);
            return false;
        }
    }

    function renderPreprocessRules() {
        const container = byId('emotion-system-preprocess-rules');
        if (!container) return;
        const rules = normalizePreprocessRules(getSettings().judgePreprocessRules);
        container.replaceChildren();
        rules.forEach((rule, index) => {
            const row = make('div', `emotion-system-preprocess-rule${rule.enabled ? '' : ' is-disabled'}`);
            row.dataset.preprocessRule = rule.id;

            const enabled = make('input', 'emotion-system-preprocess-enabled');
            enabled.type = 'checkbox';
            enabled.checked = rule.enabled;
            enabled.title = '启用或停用此规则';
            enabled.setAttribute('aria-label', `启用第 ${index + 1} 条规则`);
            enabled.addEventListener('change', () => {
                const next = draftPreprocessRules();
                next[index].enabled = enabled.checked;
                savePreprocessRules(next);
            });

            const mode = make('select', 'emotion-system-preprocess-mode');
            mode.setAttribute('aria-label', `第 ${index + 1} 条规则类型`);
            for (const [value, label] of [['extract', '提取'], ['exclude', '排除']]) {
                const option = make('option', '', label);
                option.value = value;
                option.selected = rule.mode === value;
                mode.append(option);
            }
            mode.addEventListener('change', () => {
                const next = draftPreprocessRules();
                next[index].mode = mode.value;
                savePreprocessRules(next);
            });

            const format = make('select', 'emotion-system-preprocess-format');
            format.setAttribute('aria-label', `第 ${index + 1} 条规则输入方式`);
            for (const [value, label] of [['tag', '标签名'], ['regex', '正则']]) {
                const option = make('option', '', label);
                option.value = value;
                option.selected = rule.format === value;
                format.append(option);
            }
            format.addEventListener('change', () => {
                const next = draftPreprocessRules();
                next[index].format = format.value;
                savePreprocessRules(next, '输入方式已保存，请检查规则内容和下方试过滤结果。');
            });

            const pattern = make('input', 'emotion-system-preprocess-pattern');
            pattern.type = 'text';
            pattern.value = rule.pattern;
            pattern.placeholder = rule.format === 'tag' ? 'content，可逗号分隔多个标签' : '/<content>(.*?)<\\/content>/gs';
            pattern.spellcheck = false;
            pattern.setAttribute('aria-label', `第 ${index + 1} 条规则${rule.format === 'tag' ? '标签名' : '正则'}`);
            pattern.addEventListener('input', renderPreprocessPreview);
            pattern.addEventListener('change', () => {
                const next = draftPreprocessRules();
                next[index].pattern = pattern.value;
                savePreprocessRules(next);
            });

            const actions = make('div', 'emotion-system-preprocess-actions');
            const move = (direction) => {
                const next = draftPreprocessRules();
                const target = index + direction;
                if (target < 0 || target >= next.length) return;
                [next[index], next[target]] = [next[target], next[index]];
                savePreprocessRules(next, '规则顺序已保存；判定会按新顺序执行。');
            };
            const up = make('button', '', '↑');
            up.type = 'button';
            up.title = '上移规则';
            up.disabled = index === 0;
            up.addEventListener('click', () => move(-1));
            const down = make('button', '', '↓');
            down.type = 'button';
            down.title = '下移规则';
            down.disabled = index === rules.length - 1;
            down.addEventListener('click', () => move(1));
            const remove = make('button', '', '×');
            remove.type = 'button';
            remove.title = '删除规则';
            remove.setAttribute('aria-label', `删除第 ${index + 1} 条规则`);
            remove.addEventListener('click', () => {
                if (!globalThis.confirm(`确定删除第 ${index + 1} 条预处理规则吗？`)) return;
                const next = draftPreprocessRules();
                next.splice(index, 1);
                savePreprocessRules(next, '规则已删除并保存。');
            });
            actions.append(up, down, remove);
            row.append(enabled, mode, format, pattern, actions);
            container.append(row);
        });
        if (!rules.length) container.append(make('div', 'emotion-system-empty', '当前没有预处理规则；仅移除 HTML 注释、脚本、样式和标签。'));
        renderPreprocessPreview();
    }

    function addPreprocessRule() {
        const rules = draftPreprocessRules();
        rules.push({
            id: `rule-${Date.now().toString(36)}`,
            mode: 'exclude',
            format: 'tag',
            pattern: '',
            enabled: false,
        });
        if (!savePreprocessRules(rules, '已添加停用的标签名规则；例如 secrets，填写后再启用。')) return;
        const rows = byId('emotion-system-preprocess-rules')?.querySelectorAll('.emotion-system-preprocess-pattern');
        rows?.item(rows.length - 1)?.focus();
    }

    function resetPreprocessRules() {
        if (!globalThis.confirm('确定恢复默认的提取正文、排除秘密／状态栏／摘要规则吗？自定义规则会被替换。')) return;
        savePreprocessRules(structuredClone(DEFAULT_SETTINGS.judgePreprocessRules), '已恢复默认标签名规则。');
    }

    function prepareApiProfiles() {
        const settings = ensureApiProfiles(getSettings());
        for (const profile of settings.apiProfiles) {
            if (!runtimeApiKeys.has(profile.id)) runtimeApiKeys.set(profile.id, String(profile.apiKey || ''));
        }
        if (!settings.apiProfiles.some((profile) => profile.id === activeProfileId)) {
            activeProfileId = settings.activeApiProfileId;
        }
        settings.activeApiProfileId = activeProfileId;
        return settings;
    }

    function selectedApiProfile(settings = prepareApiProfiles()) {
        return settings.apiProfiles.find((profile) => profile.id === activeProfileId) || settings.apiProfiles[0];
    }

    function renderProfileOptions(settings) {
        const select = byId('emotion-system-api-profile');
        if (!select) return;
        select.replaceChildren();
        for (const profile of settings.apiProfiles) {
            const option = make('option', '', profile.name);
            option.value = profile.id;
            select.append(option);
        }
        select.value = activeProfileId;
    }

    function loadActiveApiForm({ resetModels = false } = {}) {
        const settings = prepareApiProfiles();
        const profile = selectedApiProfile(settings);
        if (!profile) return;
        renderProfileOptions(settings);
        const values = {
            'emotion-system-api-profile-name': profile.name,
            'emotion-system-api-endpoint': profile.endpoint,
            'emotion-system-api-model': profile.model,
            'emotion-system-api-timeout': profile.timeoutMs,
            'emotion-system-api-key': runtimeApiKeys.get(profile.id) ?? profile.apiKey,
        };
        for (const [id, value] of Object.entries(values)) {
            const input = byId(id);
            if (input) input.value = value;
        }
        const remember = byId('emotion-system-remember-key');
        if (remember) remember.checked = profile.rememberApiKey;
        if (resetModels) {
            availableModels = [];
            modelsProfileId = '';
            const search = byId('emotion-system-model-search');
            if (search) search.value = '';
            text('emotion-system-model-status', '模型列表按首字母及自然数字顺序排列；拉取失败不影响手填。');
            byId('emotion-system-model-results')?.replaceChildren();
        }
    }

    function saveCurrentApiForm({ persist = true } = {}) {
        if (!byId('emotion-system-api-profile-name')) return null;
        const settings = prepareApiProfiles();
        const profile = selectedApiProfile(settings);
        if (!profile) return null;
        const runtimeKey = String(byId('emotion-system-api-key')?.value || '');
        const rememberApiKey = Boolean(byId('emotion-system-remember-key')?.checked);
        runtimeApiKeys.set(profile.id, runtimeKey);
        Object.assign(profile, {
            name: String(byId('emotion-system-api-profile-name')?.value || '').trim() || '未命名方案',
            endpoint: String(byId('emotion-system-api-endpoint')?.value || '').trim(),
            model: String(byId('emotion-system-api-model')?.value || '').trim(),
            timeoutMs: Number(byId('emotion-system-api-timeout')?.value) || 60000,
            rememberApiKey,
            apiKey: rememberApiKey ? runtimeKey : '',
        });
        settings.activeApiProfileId = profile.id;
        ensureApiProfiles(settings);
        const normalized = selectedApiProfile(settings);
        syncLegacyApiSettings(settings, normalized, runtimeApiKeys.get(normalized.id));
        renderProfileOptions(settings);
        if (persist) saveSettings();
        return getActiveApiProfile(settings, runtimeApiKeys.get(normalized.id));
    }

    function selectApiProfile(profileId) {
        saveCurrentApiForm();
        const settings = prepareApiProfiles();
        if (!settings.apiProfiles.some((profile) => profile.id === profileId)) return;
        activeProfileId = profileId;
        settings.activeApiProfileId = profileId;
        const profile = selectedApiProfile(settings);
        syncLegacyApiSettings(settings, profile, runtimeApiKeys.get(profile.id));
        saveSettings();
        loadActiveApiForm({ resetModels: true });
    }

    function createApiProfile() {
        saveCurrentApiForm();
        const settings = prepareApiProfiles();
        const baseId = `profile-${Date.now().toString(36)}`;
        let id = baseId;
        let suffix = 2;
        while (settings.apiProfiles.some((profile) => profile.id === id)) id = `${baseId}-${suffix++}`;
        settings.apiProfiles.push({
            id,
            name: `方案 ${settings.apiProfiles.length + 1}`,
            endpoint: '',
            model: '',
            apiKey: '',
            rememberApiKey: false,
            timeoutMs: 60000,
        });
        activeProfileId = id;
        settings.activeApiProfileId = id;
        runtimeApiKeys.set(id, '');
        ensureApiProfiles(settings);
        syncLegacyApiSettings(settings, selectedApiProfile(settings), '');
        saveSettings();
        loadActiveApiForm({ resetModels: true });
        text('emotion-system-api-status', '已新建空白方案，请填写地址和模型后保存。');
    }

    function deleteApiProfile() {
        const settings = prepareApiProfiles();
        if (settings.apiProfiles.length <= 1) {
            text('emotion-system-api-status', '至少需要保留一套 API 方案。');
            return;
        }
        const profile = selectedApiProfile(settings);
        if (!globalThis.confirm(`确定删除 API 方案“${profile.name}”吗？此操作不会影响其他方案。`)) return;
        saveCurrentApiForm({ persist: false });
        settings.apiProfiles = settings.apiProfiles.filter((item) => item.id !== profile.id);
        runtimeApiKeys.delete(profile.id);
        activeProfileId = settings.apiProfiles[0].id;
        settings.activeApiProfileId = activeProfileId;
        ensureApiProfiles(settings);
        syncLegacyApiSettings(settings, selectedApiProfile(settings), runtimeApiKeys.get(activeProfileId));
        saveSettings();
        loadActiveApiForm({ resetModels: true });
        text('emotion-system-api-status', '方案已删除。');
    }

    function renderModelResults() {
        const container = byId('emotion-system-model-results');
        if (!container) return;
        container.replaceChildren();
        if (!availableModels.length) return;
        const query = byId('emotion-system-model-search')?.value || '';
        const filtered = filterModelIds(availableModels, query);
        for (const model of filtered.slice(0, 100)) {
            const button = make('button', 'emotion-system-model-option', model);
            button.type = 'button';
            button.title = `使用模型 ${model}`;
            button.addEventListener('click', () => {
                const input = byId('emotion-system-api-model');
                if (input) input.value = model;
                saveCurrentApiForm();
                text('emotion-system-model-status', `已选择模型：${model}`);
            });
            container.append(button);
        }
        if (!filtered.length) container.append(make('div', 'emotion-system-empty', '没有匹配模型，可修改搜索或继续手填模型名称。'));
        const profileName = prepareApiProfiles().apiProfiles.find((profile) => profile.id === modelsProfileId)?.name || '当前方案';
        const status = byId('emotion-system-model-status');
        if (status) {
            status.className = 'emotion-system-api-status is-success';
            status.textContent = `“${profileName}”共 ${availableModels.length} 个模型，匹配 ${filtered.length} 个${filtered.length > 100 ? '；仅显示前 100 个，请继续搜索' : ''}。`;
        }
    }

    function updateApiVisibility() {
        const fields = byId('emotion-system-api-fields');
        if (fields) fields.hidden = !getSettings().independentApiEnabled;
    }

    function bindDragging() {
        const panel = root();
        const handle = byId('emotion-system-drag-handle');
        if (!panel || !handle) return;
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || event.target.closest('button, input, select, textarea')) return;
            const rect = panel.getBoundingClientRect();
            const offsetX = event.clientX - rect.left;
            const offsetY = event.clientY - rect.top;
            panel.style.left = `${rect.left}px`;
            panel.style.top = `${rect.top}px`;
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            handle.setPointerCapture(event.pointerId);
            const move = (moveEvent) => {
                const left = Math.max(0, Math.min(window.innerWidth - 80, moveEvent.clientX - offsetX));
                const top = Math.max(0, Math.min(window.innerHeight - 50, moveEvent.clientY - offsetY));
                panel.style.left = `${left}px`;
                panel.style.top = `${top}px`;
            };
            const up = () => {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
            event.preventDefault();
        });
    }

    function open() {
        const panel = root();
        if (!panel) return;
        panel.hidden = false;
        render();
        renderRoster();
        renderInjectionPreview();
        renderModelResults();
        renderPreprocessRules();
        renderBackups();
        void synchronizeRosterFromUi();
    }

    function close() {
        if (bound) saveCurrentApiForm();
        const panel = root();
        if (panel) panel.hidden = true;
    }

    function bind() {
        if (bound) return;
        bound = true;
        personality.bind();
        io.bind();
        byId('emotion-system-io-tab-records')?.addEventListener('click', () => showIoSection('records'));
        byId('emotion-system-io-tab-injection')?.addEventListener('click', () => showIoSection('injection'));
        byId('emotion-system-desire-character')?.addEventListener('change', (event) => {
            selectedCharacterId = event.target.value;
            render();
        });
        byId('emotion-system-desire-analyze')?.addEventListener('click', onAnalyze);
        const tabButtons = [...(root()?.querySelectorAll('[data-emotion-tab]') || [])];
        tabButtons.forEach((button, index) => {
            button.addEventListener('click', () => switchTab(button.dataset.emotionTab));
            button.addEventListener('keydown', (event) => {
                let next = -1;
                if (event.key === 'ArrowRight') next = (index + 1) % tabButtons.length;
                if (event.key === 'ArrowLeft') next = (index - 1 + tabButtons.length) % tabButtons.length;
                if (event.key === 'Home') next = 0;
                if (event.key === 'End') next = tabButtons.length - 1;
                if (next < 0) return;
                event.preventDefault();
                switchTab(tabButtons[next].dataset.emotionTab);
                tabButtons[next].focus();
            });
        });
        byId('emotion-system-roster-refresh')?.addEventListener('click', () => void synchronizeRosterFromUi());
        byId('emotion-system-roster-search')?.addEventListener('input', renderRoster);
        byId('emotion-system-roster-source')?.addEventListener('change', renderRoster);
        root()?.querySelectorAll('[data-setting]').forEach((element) => {
            const key = element.dataset.setting;
            const settings = getSettings();
            if (element.type === 'checkbox') element.checked = Boolean(settings[key]);
            else element.value = settings[key];
            element.addEventListener('change', () => {
                settings[key] = element.type === 'checkbox'
                    ? element.checked
                    : element.type === 'number' ? Number(element.value) : element.value;
                saveSettings();
                if (key === 'independentApiEnabled') updateApiVisibility();
            });
        });

        byId('emotion-system-preprocess-add')?.addEventListener('click', addPreprocessRule);
        byId('emotion-system-preprocess-reset')?.addEventListener('click', resetPreprocessRules);
        byId('emotion-system-preprocess-sample')?.addEventListener('input', renderPreprocessPreview);
        renderPreprocessRules();
        loadActiveApiForm({ resetModels: true });
        byId('emotion-system-api-profile')?.addEventListener('change', (event) => selectApiProfile(event.target.value));
        byId('emotion-system-api-profile-new')?.addEventListener('click', createApiProfile);
        byId('emotion-system-api-profile-delete')?.addEventListener('click', deleteApiProfile);
        byId('emotion-system-api-profile-save')?.addEventListener('click', () => {
            const profile = saveCurrentApiForm();
            if (!profile) return;
            loadActiveApiForm();
            text('emotion-system-api-status', `方案“${profile.name}”已保存。`);
        });
        for (const id of [
            'emotion-system-api-profile-name', 'emotion-system-api-endpoint',
            'emotion-system-api-model', 'emotion-system-api-timeout',
        ]) {
            byId(id)?.addEventListener('change', () => saveCurrentApiForm());
        }
        const keyInput = byId('emotion-system-api-key');
        keyInput?.addEventListener('input', () => {
            if (activeProfileId) runtimeApiKeys.set(activeProfileId, keyInput.value);
        });
        keyInput?.addEventListener('change', () => saveCurrentApiForm());
        byId('emotion-system-remember-key')?.addEventListener('change', () => saveCurrentApiForm());
        byId('emotion-system-model-search')?.addEventListener('input', renderModelResults);
        byId('emotion-system-emotion-filter')?.addEventListener('change', (event) => {
            showAll = event.target.value === 'all';
            render();
        });
        byId('emotion-system-desire-filter')?.addEventListener('change', () => render());
        document.querySelectorAll('[data-injection-mode]').forEach((radio) => {
            radio.addEventListener('change', () => void saveInjectionSelection());
        });
        byId('emotion-system-panel-refresh')?.addEventListener('click', () => {
            render();
            renderInjectionPreview();
        });
        byId('emotion-system-panel-analyze')?.addEventListener('click', onAnalyze);
        byId('emotion-system-analyze')?.addEventListener('click', onAnalyze);
        byId('emotion-system-undo')?.addEventListener('click', onUndo);
        byId('emotion-system-reset')?.addEventListener('click', onReset);
        byId('emotion-system-panel-close')?.addEventListener('click', close);
        byId('emotion-system-npc-save')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            const status = byId('emotion-system-npc-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在保存当前聊天档案……';
            }
            try {
                await onCreateNpc?.({
                    name: byId('emotion-system-npc-name')?.value,
                    profile: byId('emotion-system-npc-profile')?.value,
                });
                if (status) {
                    status.className = 'emotion-system-api-status is-success';
                    status.textContent = 'NPC 档案已保存，可参与持续结算与手动注入。';
                }
                render();
                renderRoster();
                renderInjectionPreview();
            } catch (error) {
                if (status) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = error.message;
                }
            } finally {
                button.disabled = false;
            }
        });
        byId('emotion-system-view')?.addEventListener('click', () => {
            const viewer = byId('emotion-system-state');
            if (!viewer) return;
            viewer.hidden = !viewer.hidden;
            if (!viewer.hidden) viewer.textContent = JSON.stringify(getChatState(), null, 2);
        });
        byId('emotion-system-test-api')?.addEventListener('click', async (event) => {
            saveCurrentApiForm();
            const button = event.currentTarget;
            const status = byId('emotion-system-api-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在使用当前方案发送最小连接测试请求……';
            }
            try {
                const result = await onTestApi();
                if (status) {
                    status.className = 'emotion-system-api-status is-success';
                    status.textContent = `连接成功：${result.model || '模型已响应'}${result.content ? ` · 返回 ${result.content.slice(0, 30)}` : ''}`;
                }
            } catch (error) {
                if (status) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = error.message;
                }
            } finally {
                button.disabled = false;
            }
        });
        byId('emotion-system-fetch-models')?.addEventListener('click', async (event) => {
            saveCurrentApiForm();
            const requestedProfileId = activeProfileId;
            const button = event.currentTarget;
            const status = byId('emotion-system-model-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在从当前方案拉取模型列表……';
            }
            try {
                const models = await onFetchModels();
                if (requestedProfileId !== activeProfileId) return;
                availableModels = models;
                modelsProfileId = requestedProfileId;
                const search = byId('emotion-system-model-search');
                if (search) search.value = '';
                renderModelResults();
            } catch (error) {
                if (status) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = `${error.message} 仍可手动填写模型名称。`;
                }
            } finally {
                button.disabled = false;
            }
        });
        byId('emotion-system-backup-export')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            setBackupStatus('正在生成当前聊天的完整状态备份……');
            let downloadUrl = '';
            try {
                const result = await onExportBackup?.();
                if (!result) throw new Error('备份功能尚未连接。');
                const blob = new Blob([result.content], { type: result.mimeType });
                downloadUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = downloadUrl;
                link.download = result.filename;
                link.hidden = true;
                document.body.append(link);
                link.click();
                link.remove();
                setBackupStatus(`已导出 ${result.characterCount} 名角色的状态。文件不包含 API Key，请妥善保存。`);
            } catch (error) {
                setBackupStatus(`导出失败：${error.message}`, true);
            } finally {
                if (downloadUrl) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
                button.disabled = false;
            }
        });
        const backupFile = byId('emotion-system-backup-file');
        byId('emotion-system-backup-import')?.addEventListener('click', () => backupFile?.click());
        backupFile?.addEventListener('change', async () => {
            const file = backupFile.files?.[0];
            if (!file) return;
            const button = byId('emotion-system-backup-import');
            if (button) button.disabled = true;
            setBackupStatus(`正在校验并导入“${file.name}”……`);
            try {
                if (file.size > 25 * 1024 * 1024) throw new Error('备份文件超过 25 MB。');
                const result = await onImportBackup?.(file);
                if (result?.cancelled) {
                    setBackupStatus('已取消导入，当前状态未修改。');
                    return;
                }
                setBackupStatus(`导入完成，共 ${result?.characterCount ?? 0} 名角色；导入前状态已保留。`);
                renderBackups();
                renderRoster();
                render();
                renderInjectionPreview();
            } catch (error) {
                setBackupStatus(`导入失败：${error.message} 请核对当前状态与自动备份后重试。`, true);
            } finally {
                backupFile.value = '';
                if (button) button.disabled = false;
            }
        });
        byId('emotion-system-export-log')?.addEventListener('click', async (event) => {
            saveCurrentApiForm();
            const button = event.currentTarget;
            const status = byId('emotion-system-log-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在整理最近楼层与结算记录……';
            }
            let downloadUrl = '';
            try {
                const result = await onExportLog(
                    Number(byId('emotion-system-log-count')?.value || 10),
                    byId('emotion-system-log-format')?.value || 'txt',
                );
                const blob = new Blob([result.content], { type: result.mimeType });
                downloadUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = downloadUrl;
                link.download = result.filename;
                link.hidden = true;
                document.body.append(link);
                link.click();
                link.remove();
                if (status) {
                    status.className = 'emotion-system-api-status is-success';
                    status.textContent = `已生成 ${result.filename}；文件不包含 API Key。`;
                }
            } catch (error) {
                if (status) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = `导出失败：${error.message}`;
                }
            } finally {
                if (downloadUrl) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
                button.disabled = false;
            }
        });
        bindDragging();
        updateApiVisibility();
        render();
        renderInjectionPreview();
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && root()?.hidden === false) close();
        });
    }

    return {
        bind,
        open,
        close,
        render,
        renderInjectionPreview,
        renderPersonality,
        renderIO,
        renderBackups,
        switchTab,
        getActiveApiProfile: () => {
            const settings = prepareApiProfiles();
            const profile = selectedApiProfile(settings);
            return getActiveApiProfile(settings, runtimeApiKeys.get(profile.id));
        },
        resetSelection: () => {
            selectedCharacterId = '';
            personality.reset();
            io.reset();
        },
    };
}
