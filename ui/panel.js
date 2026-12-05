import { createNotebookShell } from './notebook-shell.js';
import { createManualAnalysis } from './manual-analysis.js';
import { createTideBottle } from './tide-bottle.js';
import { buildPanelModel } from '../core/panel.js';
import { createPersonaNames } from './persona-names.js';
import { bindTidePreferences } from './tide-controls.js';
import { filterModelIds } from '../core/api.js';
import { API_MODULES, DEFAULT_API_TIMEOUT_MS, ensureApiProfiles, getActiveApiProfile, getModuleApiProfileId, syncLegacyApiSettings } from '../core/api-profiles.js';
import { DEFAULT_SETTINGS, EMOTION_BY_ID } from '../core/constants.js';
import { round } from '../core/state.js';
import { filterJudgeText, normalizePreprocessRules, validatePreprocessRules } from '../core/input-filter.js';

import { byId, make, text } from './elements.js';
import { createRelationshipPage } from './relationship.js';
import { createPersonalityPage } from './personality.js';
import { createWorldbookPage } from './worldbook.js';
import { createEmotionPage } from './emotion-page.js';
import { createDesirePage } from './desire-page.js';
import { copyPanelText, createIoPage } from './io.js';

function signed(value) {
    const number = Number(value) || 0;
    return `${number > 0 ? '+' : ''}${number}`;
}

function meter(label, value, options = {}) {
    const wrapper = make('div', 'emotion-system-meter');
    const heading = make('div', 'emotion-system-meter-heading');
    if (options.axis) heading.append(make('em', 'es-pad-axis-letter', options.axis));
    heading.append(make('span', '', label), make('span', 'emotion-system-meter-value', options.display ?? value));
    const track = make('div', `emotion-system-meter-track${options.pad ? ' is-pad' : ''}`);
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', options.axis ? `${options.axis} · ${label}` : label);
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
    getHostContext = () => globalThis.SillyTavern?.getContext?.(),
    getSettings,
    getPreprocessOptions = () => ({ excludeVariableUpdates: getSettings().excludeVariableUpdates }),
    saveSettings,
    onAnalyze, getManualAnalysisTarget, onReanalyze,
    onPersonalityAnalyze,
    onRelationshipAnalyze, getRelationshipSources, getRelationshipPrompts, onRelationshipSourcesChange,
    getIORecords,
    cancelIORequest,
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
    getWorldbookRoleCandidates,
    getWorldbookSources,
    getWorldbookRows,
    onWorldbookPreferencesChange,
    getBackups,
    onExportBackup,
    onImportBackup,
    onRestoreBackup,
}) {
    let selectedCharacterId = '';
    let relationshipPreview = null;
    const personaNames = createPersonaNames();
    const emotionPage = createEmotionPage();
    const desirePage = createDesirePage({getFloorKey: () => {
        const host = getHostContext();
        const chat = host?.chat || [];
        const last = chat[chat.length - 1];
        return JSON.stringify([host?.chatId, host?.groupId, chat.length, last?.send_date, last?.swipe_id]);
    }});
    const notebook = createNotebookShell({navigate:switchTab});
    let bound = false;
    let boundPanel;
    let currentTab = 'home';
    const manual = createManualAnalysis({getManualAnalysisTarget, onReanalyze, onAnalyze});
    const bottle = createTideBottle(() => {
        const pickerId = {personality:'emotion-system-personality-character', relationship:'emotion-system-rel-character',
            panel:'emotion-system-character-tabs', desire:'emotion-system-desire-character'}[currentTab];
        const picker = pickerId && byId(pickerId);
        const characterId = picker?.value || selectedCharacterId;
        const state = getChatState();
        const characterName = picker?.selectedOptions?.[0]?.textContent || state.characters[characterId]?.characterName || '';
        return {state, characterId, characterName, playerKey: getPersonalityPlayer?.()?.key || ''};
    });
    let returnFocus = null;
    let modalLayer = null;
    let ioSection = 'records';
    let activeProfileId = '';
    let availableModels = [];
    let modelsProfileId = '';
    let modelListGeneration = 0;
    let connectionCheck = '';
    let connectionGeneration = 0;
    let rosterNavigation = 0;
    let worldImportLoad = 0;
    let worldRoleEntries = null;
    const runtimeApiKeys = new Map();
    const personality = createPersonalityPage({
        getChatState, getRoster, getPersonalityPlayer, getHostContext, onPersonalityAnalyze,
        selectCharacter: selectNotebookCharacter,
    });
    const io = createIoPage(getIORecords,cancelIORequest);
    const relationship = createRelationshipPage({
        getChatState, getRoster, getPersonalityPlayer, onRelationshipAnalyze, getRelationshipSources,
        getRelationshipPrompts, onRelationshipSourcesChange,
        getPreview: () => relationshipPreview,
        selectCharacter: selectNotebookCharacter,
        openIo: (id) => {
            switchTab('io');
            io.openRelationship(id);
            byId('emotion-system-io-record')?.focus();
        },
    });
    const worldbook = createWorldbookPage({ getWorldbookSources, getWorldbookRows, onWorldbookPreferencesChange });

    function renderPersonality() {
        if (currentTab === 'personality' && !root()?.hidden) {
            personality.render(selectedCharacterId);
            relationship.renderPersonaStyles();
        }
    }

    function renderRelationship() {
        if (currentTab === 'relationship' && !root()?.hidden) relationship.render(selectedCharacterId);
    }

    function renderIO() {
        if (currentTab === 'injection' && ioSection === 'records' && !root()?.hidden) {
            io.render();
            relationship.renderSources();
            if (worldbook.isOpen()) worldbook.observe(getIORecords?.() || []);
        }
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
        const changedTab = name !== currentTab;
        if (name !== currentTab) { bottle.close(false); manual.close(false); desirePage.closeSecret?.(); }
        manual.refresh();
        if (currentTab === 'characters' && name !== currentTab) rosterNavigation++;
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
        notebook.showPage(panel, name);
        if (changedTab && name === 'panel') panel.querySelector('.emotion-system-floating-body')?.scrollTo({ top: 0, behavior: 'instant' });
        if (name === 'personality') renderPersonality();
        else if (name === 'relationship') renderRelationship();
        else if (name === 'injection') showIoSection(ioSection);
        else if (name === 'characters') renderRoster();
        else if (name === 'settings') {
            updateApiVisibility();
            renderModelResults();
            renderPreprocessRules();
            renderBackups();
        } else { render(); return; }
        renderNotebookCharacter();
    }

    function selectNotebookCharacter(id) {
        if (id !== selectedCharacterId) bottle.close(false);
        selectedCharacterId = id;
        renderNotebookCharacter();
    }

    function renderNotebookCharacter(model, state = getChatState()) {
        const host = getHostContext();
        const panelModel = model || buildPanelModel(state, selectedCharacterId, {showAll:true});
        const selected = panelModel.selected;
        const choices = headerCharacters(panelModel);
        const picker = {personality: 'emotion-system-personality-character', relationship: 'emotion-system-rel-character'}[currentTab];
        const choice = picker && byId(picker)?.selectedOptions?.[0];
        const id = choice?.value || selectedCharacterId;
        const character = choices.find(item => item.characterId === id) || selected || choices[0];
        const name = character?.characterName || '';
        notebook.identity(root(), character, host);
        const trigger = byId('es-notebook-character');
        if (trigger) {
            trigger.disabled = choices.length < 2;
            trigger.setAttribute('aria-label', trigger.disabled ? (name || '当前没有角色') : name + '，切换角色');
        }
        emotionPage.render(selected || null, {
            state, chat:host?.chat || [], headerActorName:name,
            playerName:getPersonalityPlayer?.()?.name || '', preprocessRules:getSettings()?.judgePreprocessRules || [],
        });
    }

    function headerCharacters(model) {
        return ['panel', 'desire'].includes(currentTab)
            ? model.characters
            : (getRoster?.()?.characters || model.characters).filter(item => item.characterKind !== 'user');
    }

    function renderEvents(events) {
        const container = byId('emotion-system-event-list');
        if (!container) return;
        container.replaceChildren();
        for (const event of events) {
            const card = make('article', 'emotion-system-event');
            card.dataset.eventKey = event.eventId || event.turnId || '';
            card.tabIndex = -1;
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
        if (!container.childElementCount) container.append(make('div', 'emotion-system-empty', '还没有可显示的结算记录。'));
    }

    function render() {
        manual.refresh();
        personaNames.update(getPersonalityPlayer?.()?.name);
        renderPersonality();
        renderRelationship();
        renderIO();
        const summary = byId('emotion-system-panel-summary');
        if (!summary) return;
        const state = getChatState();
        const model = buildPanelModel(state, selectedCharacterId, { showAll: true });
        if (['panel', 'desire'].includes(currentTab) || !selectedCharacterId) selectedCharacterId = model.selectedCharacterId;
        const emotionPicker = byId('emotion-system-character-tabs');
        if (emotionPicker) {
            emotionPicker.replaceChildren(...model.characters.map((character) => {
                const option = make('option', '', character.characterName);
                option.value = character.characterId;
                return option;
            }));
            emotionPicker.value = selectedCharacterId;
            emotionPicker.disabled = !model.selected;
        }
        bottle.refresh();
        const selectedInfo = model.characters.find((character) => character.characterId === selectedCharacterId);
        text('emotion-system-panel-summary', selectedInfo
            ? [characterKindLabel(selectedInfo.characterKind), selectedInfo.trackingEnabled ? '参与判定' : '暂停判定'].join(' · ')
            : '还没有角色记录。');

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
        renderNotebookCharacter(model, state);
        if (!model.selected) {
            renderEvents([]);
            desirePage.render(null);
            return;
        }
        const selected = model.selected;
        const padList = byId('emotion-system-pad-list');
        padList?.replaceChildren();
        for (const axis of selected.pad) {
            padList?.append(meter(axis.label, axis.value, {
                pad: true, axis: axis.axis,
                display: signed(axis.value),
                tone: axis.value < 0 ? 'is-negative' : 'is-positive',
            }));
        }
        byId('emotion-system-load-list')?.replaceChildren(
            meter('心理压力', selected.stress, { tone: 'is-relation' }),
            meter('生理疲劳', selected.fatigue, { tone: 'is-negative' }),
            meter('剩余精力', selected.energy, { tone: 'is-positive' }),
        );

        if (currentTab === 'desire') desirePage.render(selected, { state, chat: getHostContext()?.chat });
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
        const tracking = byId('emotion-system-roster-tracking')?.value || 'all';
        const filtered = roster.characters.filter((character) => {
            const origin = character.characterKind === 'npc' ? character.profileSource || 'narrative' : character.characterKind;
            return (!query || character.characterName.toLocaleLowerCase('zh-CN').includes(query))
                && (source === 'all' || origin === source)
                && (tracking === 'all' || (character.trackingEnabled !== false) === (tracking === 'on'));
        });
        const tracked = roster.characters.filter((character) => character.trackingEnabled !== false).length;
        const count = filtered.length === roster.characters.length ? `${filtered.length}` : `${filtered.length} / ${roster.characters.length}`;
        text('emotion-system-roster-summary', `${count} 名角色 · ${tracked} 名参与判定`);
        container.replaceChildren();
        for (const character of filtered) {
            const saved = state.characters[character.characterId];
            const emotions = Object.entries(saved?.emotions || {}).filter(([id, emotion]) => EMOTION_BY_ID[id] && !EMOTION_BY_ID[id].legacy && emotion.value > 0).length;
            const desires = Object.values(saved?.desires || {}).filter((desire) => desire.status === 'active').length;
            const row = make('article', 'emotion-system-roster-row');
            const identity = make('div', 'emotion-system-roster-identity');
            identity.append(make('strong', '', character.characterName));
            identity.append(make('small', '', `${characterSourceLabel(character)}${saved ? '' : ' · 待同步'}`));
            const values = make('div', 'emotion-system-roster-values', `情绪 ${emotions} · 欲望 ${desires} · 压力 ${Math.round(saved?.stress || 0)} · 疲劳 ${Math.round(saved?.fatigue || 0)}`);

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
            const actions = make('div', 'es-roster-actions');
            const destinations = [['panel', '情绪'], ['desire', '欲望']];
            if (character.characterKind !== 'user') destinations.push(['personality', '人格'], ['relationship', '关系']);
            for (const [tab, label] of destinations) {
                const view = make('button', 'menu_button', label);
                view.type = 'button';
                view.setAttribute('aria-label', `查看${character.characterName}的${label}`);
                view.addEventListener('click', async () => {
                    const navigation = ++rosterNavigation;
                    try {
                        if (!saved) await onSyncRoster?.();
                        if (navigation !== rosterNavigation) return;
                        selectedCharacterId = character.characterId;
                        switchTab(tab);
                        root()?.querySelector(`[data-emotion-tab="${tab}"]`)?.focus();
                    } catch (error) {
                        if (navigation !== rosterNavigation) return;
                        setRosterStatus(`同步失败：${error.message}`, true);
                    }
                });
                actions.append(view);
            }
            row.append(identity, values, tracking, actions);
            container.append(row);
        }
        if (!filtered.length) container.append(make('div', 'emotion-system-empty', roster.characters.length ? '当前筛选下没有角色。' : '还没有角色。点击“同步角色来源”，或在下方收录世界书人物、手动建档。'));

    }

    function worldRoleRow(entry) {
        const item = make('article', 'emotion-system-world-entry');
        const copy = make('div', 'emotion-system-world-copy');
        copy.append(make('strong', '', entry.title || '未命名条目'));
        if (entry.book) copy.append(make('small', '', entry.book));
        if (entry.matchedKeyword) copy.append(make('small', '', `匹配关键词 ${entry.matchedKeyword}`));
        if (entry.conflicting) copy.append(make('small', '', '姓名线索有歧义，请核对条目'));
        if (entry.existingName) copy.append(make('small', '', `线索匹配名单中的 ${entry.existingName}`));
        const preview = make('details');
        preview.append(make('summary', '', '查看条目内容'), make('p', '', entry.content));
        copy.append(preview);
        item.append(copy);
        if (entry.imported || !entry.canImport) {
            item.append(make('small', '', entry.imported ? '已收录' : '条目当前不可收录'));
            return item;
        }

        const controls = entry.existingName ? make('details') : copy;
        if (entry.existingName) {
            controls.append(make('summary', '', '手动指定另一角色'));
            copy.append(controls);
        }
        const nameLabel = make('label');
        const name = make('input');
        name.type = 'text';
        name.maxLength = 80;
        name.value = entry.existingName ? '' : entry.suggestedName;
        nameLabel.append(make('span', '', '角色名'), name);
        controls.append(nameLabel);
        const button = make('button', 'menu_button', '确认收录');
        button.type = 'button';
        button.disabled = !name.value.trim();
        name.addEventListener('input', () => { button.disabled = !name.value.trim(); });
        button.addEventListener('click', async () => {
            const characterName = name.value.trim();
            if (!characterName) return;
            const load = worldImportLoad;
            name.disabled = true;
            button.disabled = true;
            try {
                const book = entry.fromActiveSnapshot ? undefined : entry.book;
                const character = await onImportWorldCharacter({
                    entryId: entry.entryId, book, characterName, expectedContent: entry.content,
                });
                if (load !== worldImportLoad) return;
                entry.imported = true;
                button.textContent = '已收录';
                text('emotion-system-world-import-status', `已收录 ${character.characterName}。如需分析，可在角色名单中开启参与判定。`);
                renderRoster();
            } catch (error) {
                if (load !== worldImportLoad) return;
                text('emotion-system-world-import-status', `收录失败。 ${error.message}`);
                name.disabled = false;
                button.disabled = false;
            }
        });
        if (entry.existingName) controls.append(button);
        else item.append(button);
        return item;
    }

    function renderWorldRoleEntries() {
        const worldList = byId('emotion-system-world-list');
        if (!worldList || !worldRoleEntries) return;
        worldList.replaceChildren();
        const others = worldRoleEntries.filter(entry => !entry.suggestedName);
        for (const entry of worldRoleEntries) {
            if (entry.suggestedName) worldList.append(worldRoleRow(entry));
        }
        if (others.length) {
            if (others.length === worldRoleEntries.length) {
                worldList.append(make('p', 'emotion-system-card-note', '暂未找到明确姓名，可展开其他条目选择。'));
            }
            const list = make('details');
            list.append(make('summary', '', `其他条目（${others.length}）`));
            for (const entry of others) list.append(worldRoleRow(entry));
            worldList.append(list);
        }
        if (!worldRoleEntries.length) worldList.append(make('p', 'emotion-system-empty', '没有可查看的关联条目，可在下方手动建档。'));
    }

    async function refreshWorldRoleEntries() {
        const load = ++worldImportLoad;
        const refresh = byId('emotion-system-world-import-refresh');
        if (refresh) refresh.disabled = true;
        text('emotion-system-world-import-status', '正在读取关联世界书……');
        try {
            const { entries, failedBooks } = await getWorldbookRoleCandidates();
            if (load !== worldImportLoad) return;
            worldRoleEntries = entries;
            renderWorldRoleEntries();
            text('emotion-system-world-import-status', failedBooks.length ? `读取失败的世界书：${failedBooks.join('、')}` : '');
        } catch (error) {
            if (load === worldImportLoad) text('emotion-system-world-import-status', `读取失败。 ${error.message}`);
        } finally {
            if (load === worldImportLoad && refresh) refresh.disabled = false;
        }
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
        relationshipPreview = preview;
        if (currentTab === 'personality' && !root()?.hidden) relationship.renderPersonaStyles();
        if (currentTab === 'relationship' && !root()?.hidden) renderRelationship();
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
        const copy = byId('emotion-system-injection-copy');
        if (copy) copy.disabled = !preview.text;
        const length = Number.isFinite(preview.maxChars) ? `${preview.text.length} / ${preview.maxChars}` : preview.text.length;
        text('emotion-system-injection-count', `当前预演 · ${length} 字符 · ${preview.includedCharacters.length} 名角色`);
        const status = byId('emotion-system-injection-status');
        if (status) {
            const notes = [];
            if (!preview.enabled) notes.push('状态注入已关闭：以下仅为预览，不会发送给主模型。');
            else notes.push('按当前角色、场景和设置预演下一次注入。');
            if (preview.truncated) notes.push(`已截断：完整文本 ${preview.fullLength} 字符，实际 ${preview.text.length} 字符。`);
            status.className = `emotion-system-api-status${preview.enabled ? ' is-success' : ''}`;
            status.textContent = notes.join(' ');
        }

        for (const [id, label, record] of [
            ['registered','最近一次实际注册',preview.registered],
            ['generated','最近已归属楼层的生成记录',preview.generation],
        ]) {
            const key = 'emotion-system-injection-source-' + id;
            let row = byId(key);
            if (!row) {
                row = make('details','emotion-system-injection-detail');
                row.id = key;
                row.append(make('summary','',label), make('pre','emotion-system-prompt-preview'));
                byId('emotion-system-injection-details')?.before(row);
            }
            row.querySelector('summary').textContent = record?.turnId ? `${label} · 第 ${record.messageIndex} 楼` : label;
            row.querySelector('pre').textContent = record ? record.enabled === false || record.text === ''
                ? '本次注册为空。' : record.text : '暂无记录。';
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
            for (const row of character.includedRelationship || []) {
                item.append(make('small', '', [row.type, row.label, row.scope, row.value].filter(Boolean).join(' · ')));
            }
            for (const rule of character.includedAuthorRules || []) {
                item.append(make('small', '', [rule.type, rule.action || rule.targetGoal, rule.text].filter(Boolean).join(' · ')));
            }
            for (const desire of character.includedDesires) {
                const timing = desire.decisionWindow ? ` · ${desire.decisionWindow}` : '';
                const count = desire.fullIntensityDecision ? ' · 满分项单列' : '';
                item.append(make('small', '', `欲望：${desire.label}（执着 ${desire.strength}／当前迫切 ${round(desire.urgency)}／冲动 ${round(desire.impulse)}／受挫 ${desire.frustration}）${timing}${count}`));
            }
            for (const drive of character.includedDrives || []) {
                const target = drive.target ? `（${drive.target}）` : '';
                const values = drive.rule === 'inactive' ? Math.round(drive.value) : `当前迫切 ${round(drive.urgency)}／冲动 ${round(drive.impulse)}`;
                const timing = drive.goalRef ? ' · 并入所属目标' : drive.decisionWindow ? ' · ' + drive.decisionWindow : '';
                const count = !drive.goalRef && drive.fullIntensityDecision ? ' · 满分项单列' : '';
                item.append(make('small', '', `${drive.label}${target} · ${values}${timing}${count}`));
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
            const result = filterJudgeText(sample, { ...getPreprocessOptions(), preprocessRules: draftPreprocessRules() });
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
        if (!rules.length) container.append(make('div', 'emotion-system-empty', '当前没有自定义提取或排除规则。'));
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
        if (!globalThis.confirm('确定清空自定义提取和排除规则吗？')) return;
        savePreprocessRules(structuredClone(DEFAULT_SETTINGS.judgePreprocessRules), '已清空自定义规则。');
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
        for (const picker of root().querySelectorAll('[data-es-api-module]')) {
            const selected = getModuleApiProfileId(settings, picker.dataset.esApiModule);
            picker.replaceChildren(...Array.from(select.options, option => option.cloneNode(true)));
            if (!settings.apiProfiles.some(profile => profile.id === selected)) {
                const missing = make('option', '', '请选择可用方案');
                missing.value = '';
                missing.disabled = true;
                picker.prepend(missing);
                picker.value = '';
            } else picker.value = selected;
        }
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
            'emotion-system-api-timeout': profile.timeoutMs / 1000,
            'emotion-system-api-key': runtimeApiKeys.get(profile.id) ?? profile.apiKey,
        };
        for (const [id, value] of Object.entries(values)) {
            const input = byId(id);
            if (input) input.value = value;
        }
        const remember = byId('emotion-system-remember-key');
        if (remember) remember.checked = profile.rememberApiKey;
        if (resetModels) {
            invalidateConnectionCheck();
            resetModelList();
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
        const timeoutField = byId('emotion-system-api-timeout');
        const seconds = String(timeoutField?.value ?? '').trim();
        const timeout = seconds && Number.isFinite(Number(seconds)) && Number(seconds) >= 0 ? Number(seconds) * 1000 : profile.timeoutMs;
        Object.assign(profile, {
            name: String(byId('emotion-system-api-profile-name')?.value || '').trim() || '未命名方案',
            endpoint: String(byId('emotion-system-api-endpoint')?.value || '').trim(),
            model: String(byId('emotion-system-api-model')?.value || '').trim(),
            timeoutMs: timeout,
            rememberApiKey,
            apiKey: rememberApiKey ? runtimeKey : '',
        });
        settings.activeApiProfileId = profile.id;
        ensureApiProfiles(settings);
        const normalized = selectedApiProfile(settings);
        if (timeoutField) timeoutField.value = normalized.timeoutMs / 1000;
        syncLegacyApiSettings(settings, normalized, runtimeApiKeys.get(normalized.id));
        renderProfileOptions(settings);
        updateApiVisibility();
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
            timeoutMs: DEFAULT_API_TIMEOUT_MS,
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
        const next = settings.apiProfiles.find(item => item.id !== profile.id);
        const affected = Object.keys(API_MODULES).filter(module => getModuleApiProfileId(settings, module) === profile.id);
        const change = affected.length ? `删除后，${affected.map(module => API_MODULES[module]).join('、')}将使用“${next.name}”。` : '';
        if (!globalThis.confirm(`确定删除 API 方案“${profile.name}”吗？${change}`)) return;
        saveCurrentApiForm({ persist: false });
        for (const module of affected) settings.moduleApiProfileIds[module] = next.id;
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

    function resetModelList() {
        modelListGeneration++;
        availableModels = [];
        modelsProfileId = '';
        const search = byId('emotion-system-model-search');
        if (search) search.value = '';
        byId('emotion-system-model-results')?.replaceChildren();
        const button = byId('emotion-system-fetch-models');
        if (button) button.disabled = false;
        const status = byId('emotion-system-model-status');
        if (status) {
            status.className = 'emotion-system-api-status';
            status.textContent = '可直接填写模型名，或从此方案拉取列表。';
        }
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
                if (input && input.value !== model) {
                    input.value = model;
                    invalidateConnectionCheck();
                }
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

    function invalidateConnectionCheck() {
        connectionGeneration++;
        connectionCheck = '';
        const status = byId('emotion-system-api-status');
        if (status) {
            status.textContent = '';
            status.className = 'emotion-system-api-status';
        }
        const button = byId('emotion-system-test-api');
        if (button) button.disabled = false;
        updateApiVisibility();
    }

    function updateApiVisibility() {
        const enabled = getSettings().independentApiEnabled;
        const fields = byId('emotion-system-api-fields');
        if (fields) fields.hidden = !enabled;
        const route = byId('emotion-system-api-route');
        if (!route) return;
        const model = byId('emotion-system-api-model')?.value.trim();
        route.textContent = enabled
            ? ['独立 API', model || '未指定模型', connectionCheck || '未测试'].join(' · ')
            : '酒馆主连接';
        route.dataset.state = enabled && connectionCheck === '测试失败' ? 'error'
            : enabled && connectionCheck === '已连通' ? 'success' : '';
    }

    function bindDragging() {
        const panel = root();
        const handle = byId('emotion-system-drag-handle');
        if (!panel || !handle) return;
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || event.target.closest('button, input, select, textarea, details, summary')) return;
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

    function activeModal() {
        const selector = globalThis.CSS?.supports?.('selector(dialog:modal)') ? 'dialog:modal' : 'dialog[open]';
        return document.querySelector(selector);
    }

    function showAboveHost(panel) {
        if (modalLayer || !activeModal()) return;
        // A body-level z-index cannot rise above a native modal. Use a sibling
        // in the browser's top layer so a host removing its dialog keeps our DOM.
        const layer = document.createElement('dialog');
        if (typeof layer.showModal !== 'function') return;
        layer.id = 'emotion-system-panel-layer';
        layer.setAttribute('aria-labelledby', 'emotion-system-floating-title');
        document.body.append(layer);
        layer.append(panel);
        try {
            layer.showModal();
        } catch (error) {
            document.body.append(panel);
            layer.remove();
            throw error;
        }
        modalLayer = layer;
        layer.addEventListener('keydown', event => {
            if (event.key === 'Escape') event.stopPropagation();
        });
        layer.addEventListener('cancel', event => {
            if (event.target !== layer) return;
            event.preventDefault();
            close();
        });
        layer.addEventListener('close', () => {
            if (modalLayer === layer && !layer.open) close();
        });
    }

    function open(opener) {
        // Host layout changes may detach or clone the entire panel. The original
        // node still owns its inputs and handlers, so restore that same instance.
        if (boundPanel?.isConnected === false) {
            const replacement = root();
            if (replacement && replacement !== boundPanel) replacement.remove();
            if (modalLayer) {
                const previous = modalLayer;
                modalLayer = null;
                if (previous.open) previous.close();
                previous.remove();
            }
            document.body.append(boundPanel);
            boundPanel.hidden = true;
        }
        const panel = root();
        if (!panel) return;
        if (!panel.hidden && panel.contains(document.activeElement)) return;
        const trigger = (opener || document.activeElement)?.closest?.('#emotion-system-open-panel, #emotion-system-wand-button, #extensionsMenuButton');
        if (panel.hidden || trigger) returnFocus = trigger;
        showAboveHost(panel);
        panel.hidden = false;
        (panel.querySelector('[data-emotion-tab][aria-selected="true"]') || byId('es-notebook-home'))?.focus({ preventScroll: true });
        render();
        renderRoster();
        renderInjectionPreview();
        renderModelResults();
        renderPreprocessRules();
        renderBackups();
        void synchronizeRosterFromUi();
    }

    function close() {
        rosterNavigation++;
        if (bound) saveCurrentApiForm();
        const panel = root();
        if (!panel || panel.hidden) return;
        bottle.close(false);
        manual.close(false);
        for (const dialog of panel.querySelectorAll('dialog[open]')) dialog.close();
        desirePage.closeSecret?.();
        const reader = panel.querySelector('.es-type-picker');
        if (reader) reader.open = false;
        panel.hidden = true;
        if (modalLayer) {
            const layer = modalLayer;
            modalLayer = null;
            if (layer.open) layer.close();
            document.body.append(panel);
            layer.remove();
        }
        const entries = [returnFocus, byId('extensionsMenuButton'), byId('emotion-system-open-panel'), byId('emotion-system-wand-button')];
        returnFocus = null;
        for (const entry of entries) {
            if (!entry?.isConnected || entry.disabled || !entry.getClientRects().length
                || window.getComputedStyle(entry).visibility !== 'visible') continue;
            // Some ST versions use a plain div as their wand launcher.
            if (entry.id === 'extensionsMenuButton' && entry.tabIndex < 0 && !entry.hasAttribute('tabindex')) entry.tabIndex = -1;
            entry.focus({ preventScroll: true });
            if (document.activeElement === entry) break;
        }
    }

    function bind() {
        if (bound) return;
        boundPanel = root();
        bound = true;
        notebook.bind(root());
        bottle.bind();
        manual.bind(root());
        bindTidePreferences(root());
        personaNames.bind(root());
        personaNames.update(getPersonalityPlayer?.()?.name);
        emotionPage.bind();
        personality.bind();
        relationship.bind();
        byId('es-notebook-character')?.addEventListener('click', (event) => {
            const model = buildPanelModel(getChatState(), selectedCharacterId);
            const picker = {personality: 'emotion-system-personality-character', relationship: 'emotion-system-rel-character'}[currentTab];
            const id = (picker && byId(picker)?.value) || selectedCharacterId || model.selectedCharacterId;
            relationship.openCharacterPicker(headerCharacters(model), id, next => {
                if (next !== selectedCharacterId) bottle.close(false);
                selectedCharacterId = next;
                render();
            }, event.currentTarget);
        });
        desirePage.bind();
        io.bind();
        worldbook.bind();
        byId('emotion-system-io-tab-records')?.addEventListener('click', () => showIoSection('records'));
        byId('emotion-system-io-tab-injection')?.addEventListener('click', () => showIoSection('injection'));
        byId('emotion-system-desire-character')?.addEventListener('change', (event) => {
            selectedCharacterId = event.target.value;
            render();
        });
        const tabButtons = [...(root()?.querySelectorAll('[data-emotion-tab]') || [])];
        tabButtons.forEach((button) => {
            button.addEventListener('click', () => switchTab(button.dataset.emotionTab));
            button.addEventListener('keydown', (event) => {
                const row = tabButtons.filter(item => !item.hidden);
                const index = row.indexOf(button);
                let next = -1;
                if (event.key === 'ArrowRight') next = (index + 1) % row.length;
                if (event.key === 'ArrowLeft') next = (index - 1 + row.length) % row.length;
                if (event.key === 'Home') next = 0;
                if (event.key === 'End') next = row.length - 1;
                if (next < 0) return;
                event.preventDefault();
                switchTab(row[next].dataset.emotionTab);
                row[next].focus();
            });
        });
        byId('emotion-system-roster-refresh')?.addEventListener('click', () => void synchronizeRosterFromUi());
        byId('emotion-system-roster-search')?.addEventListener('input', renderRoster);
        byId('emotion-system-roster-source')?.addEventListener('change', renderRoster);
        byId('emotion-system-roster-tracking')?.addEventListener('change', renderRoster);
        const worldImport = byId('emotion-system-world-import');
        worldImport?.addEventListener('toggle', () => {
            if (worldImport.open && !worldRoleEntries) void refreshWorldRoleEntries();
        });
        byId('emotion-system-world-import-refresh')?.addEventListener('click', () => void refreshWorldRoleEntries());
        byId('emotion-system-injection-copy')?.addEventListener('click', () => void copyPanelText(
            byId('emotion-system-injection-text'), byId('emotion-system-injection-copy-status'),
        ));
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
                if (key === 'excludeVariableUpdates') renderPreprocessPreview();
            });
        });

        byId('emotion-system-preprocess-add')?.addEventListener('click', addPreprocessRule);
        byId('emotion-system-preprocess-reset')?.addEventListener('click', resetPreprocessRules);
        byId('emotion-system-preprocess-sample')?.addEventListener('input', renderPreprocessPreview);
        renderPreprocessRules();
        loadActiveApiForm({ resetModels: true });
        for (const id of ['api-endpoint', 'api-model', 'api-key']) {
            byId('emotion-system-' + id)?.addEventListener('input', () => {
                invalidateConnectionCheck();
                if (id !== 'api-model') resetModelList();
            });
        }
        for (const picker of root().querySelectorAll('[data-es-api-module]')) {
            picker.addEventListener('change', () => {
                const settings = prepareApiProfiles();
                if (!settings.apiProfiles.some(profile => profile.id === picker.value)) return;
                settings.moduleApiProfileIds[picker.dataset.esApiModule] = picker.value;
                saveSettings();
            });
        }
        byId('emotion-system-api-profile')?.addEventListener('change', (event) => selectApiProfile(event.target.value));
        byId('emotion-system-api-long-timeout')?.addEventListener('click', () => {
            byId('emotion-system-api-timeout').value = '0';
            const profile = saveCurrentApiForm();
            if (profile) text('emotion-system-api-status', `方案“${profile.name}”已设为持续等待，可在「输入输出」取消当前判定。`);
        });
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
        byId('emotion-system-character-tabs')?.addEventListener('change', (event) => {
            selectedCharacterId = event.target.value;
            render();
        });
        document.querySelectorAll('[data-injection-mode]').forEach((radio) => {
            radio.addEventListener('change', () => void saveInjectionSelection());
        });
        byId('emotion-system-panel-refresh')?.addEventListener('click', () => {
            render();
            renderInjectionPreview();
        });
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
            const generation = ++connectionGeneration;
            const button = event.currentTarget;
            const status = byId('emotion-system-api-status');
            button.disabled = true;
            connectionCheck = '测试中';
            updateApiVisibility();
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在测试当前连接……';
            }
            try {
                const result = await onTestApi();
                if (generation !== connectionGeneration) return;
                connectionCheck = '已连通';
                if (status) {
                    status.className = 'emotion-system-api-status is-success';
                    status.textContent = `短请求连接成功 · ${result.model || '模型已响应'}。实际判定耗时可在「输入输出」查看。`;
                }
            } catch (error) {
                if (generation !== connectionGeneration) return;
                connectionCheck = '测试失败';
                if (status) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = error.message;
                }
            } finally {
                if (generation === connectionGeneration) {
                    button.disabled = false;
                    updateApiVisibility();
                }
            }
        });
        byId('emotion-system-fetch-models')?.addEventListener('click', async (event) => {
            saveCurrentApiForm();
            const requestedProfileId = activeProfileId;
            const requestedGeneration = ++modelListGeneration;
            const button = event.currentTarget;
            const status = byId('emotion-system-model-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在从当前方案拉取模型列表……';
            }
            try {
                const models = await onFetchModels();
                if (requestedProfileId !== activeProfileId || requestedGeneration !== modelListGeneration) return;
                availableModels = models;
                modelsProfileId = requestedProfileId;
                const search = byId('emotion-system-model-search');
                if (search) search.value = '';
                renderModelResults();
            } catch (error) {
                if (status && requestedProfileId === activeProfileId && requestedGeneration === modelListGeneration) {
                    status.className = 'emotion-system-api-status is-error';
                    status.textContent = `${error.message} 仍可手动填写模型名称。`;
                }
            } finally {
                if (requestedGeneration === modelListGeneration) button.disabled = false;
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
            if (event.key !== 'Escape' || event.defaultPrevented || root()?.hidden !== false || activeModal()) return;
            event.preventDefault();
            close();
        });
    }

    return {
        bind,
        open,
        close,
        render,
        renderInjectionPreview,
        renderPersonality,
        renderRelationship,
        renderIO,
        renderBackups,
        switchTab,
        getActiveApiProfile: (profileId) => {
            const settings = prepareApiProfiles();
            const id = profileId ?? activeProfileId;
            return getActiveApiProfile(settings, runtimeApiKeys.get(id), id);
        },
        resetSelection: () => {
            bottle.close(false);
            manual.reset();
            rosterNavigation++;
            worldImportLoad++;
            worldRoleEntries = null;
            byId('emotion-system-world-list')?.replaceChildren();
            const worldImport = byId('emotion-system-world-import');
            if (worldImport) worldImport.open = false;
            const worldRefresh = byId('emotion-system-world-import-refresh');
            if (worldRefresh) worldRefresh.disabled = false;
            text('emotion-system-world-import-status', '');
            selectedCharacterId = '';
            emotionPage.reset();
            personality.reset();
            relationship.reset();
            relationshipPreview = null;
            desirePage.reset();
            io.reset();
            worldbook.reset();
            const search = byId('emotion-system-roster-search');
            if (search) search.value = '';
            for (const id of ['source', 'tracking']) {
                const select = byId('emotion-system-roster-' + id);
                if (select) select.value = 'all';
            }
            text('emotion-system-injection-copy-status', '');
            text('emotion-system-roster-status', '');
        },
    };
}
