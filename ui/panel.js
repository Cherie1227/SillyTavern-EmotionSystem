import { buildPanelModel } from '../core/panel.js';

function byId(id) {
    return document.getElementById(id);
}

function text(id, value) {
    const element = byId(id);
    if (element) element.textContent = String(value ?? '');
}

function make(tag, className = '', content = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== '') element.textContent = String(content);
    return element;
}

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
    onUndo,
    onReset,
    onTestApi,
    getInjectionPreview,
    onInjectionPreferencesChange,
    onCreateNpc,
}) {
    let selectedCharacterId = '';
    let showAll = false;
    let bound = false;
    let runtimeApiKey = String(getSettings().apiKey || '');

    function root() {
        return byId('emotion-system-floating-panel');
    }

    function switchTab(name) {
        const panel = root();
        if (!panel) return;
        panel.querySelectorAll('[data-emotion-tab]').forEach((button) => {
            const active = button.dataset.emotionTab === name;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-selected', String(active));
        });
        panel.querySelectorAll('[data-emotion-page]').forEach((page) => {
            page.hidden = page.dataset.emotionPage !== name;
        });
        if (name === 'injection') renderInjectionPreview();
        else render();
    }

    function renderEvents(events) {
        const container = byId('emotion-system-event-list');
        if (!container) return;
        container.replaceChildren();
        if (!events.length) {
            container.append(make('div', 'emotion-system-empty', '还没有可显示的结算记录。'));
            return;
        }
        for (const event of events) {
            const card = make('article', 'emotion-system-event');
            const timeDetails = [eventTime(event.appliedAt)];
            if (event.storyTimeAdvanceMinutes > 0) timeDetails.push(`剧情推进：${event.storyTimeAdvanceMinutes} 分钟`);
            else timeDetails.push('剧情推进：未明确');
            card.append(make('div', 'emotion-system-event-meta', timeDetails.join(' · ')));
            for (const change of event.changes) {
                const line = make('div', 'emotion-system-event-change');
                const typeLabel = change.type === 'release' ? ' · 释放处理' : change.type === 'decay' ? ' · 时间衰减' : '';
                line.append(document.createTextNode(`${change.label} ${change.before} → ${change.after}（${signed(change.delta)}）${typeLabel}`));
                if (change.cause) line.append(make('small', '', change.cause));
                card.append(line);
            }
            if (!event.changes.length && (event.emotionIds.length || event.releaseIds.length)) {
                card.append(make('div', 'emotion-system-event-change', `涉及：${[...event.emotionIds, ...event.releaseIds].join('、')}`));
            }
            if (event.stressDelta || event.fatigueDelta) {
                card.append(make('div', 'emotion-system-event-change', `压力 ${signed(event.stressDelta)} · 疲劳 ${signed(event.fatigueDelta)}`));
            }
            if (!event.changes.length && !event.emotionIds.length && !event.releaseIds.length && !event.stressDelta && !event.fatigueDelta) {
                card.append(make('div', 'emotion-system-event-change', '本轮只有即时状态变化或没有数值变化。'));
            }
            container.append(card);
        }
    }

    function render() {
        const summary = byId('emotion-system-panel-summary');
        if (!summary) return;
        const model = buildPanelModel(getChatState(), selectedCharacterId, { showAll });
        selectedCharacterId = model.selectedCharacterId;
        const npcCount = model.characters.filter((character) => character.characterKind === 'npc').length;
        text('emotion-system-panel-summary', model.characters.length
            ? `${model.characters.length} 名角色有独立状态 · 含 ${npcCount} 名 NPC · 按最近强度排列`
            : '还没有情绪记录。');

        const tabs = byId('emotion-system-character-tabs');
        tabs?.replaceChildren();
        for (const character of model.characters) {
            const button = make('button', `emotion-system-character-tab${character.characterId === selectedCharacterId ? ' is-active' : ''}`);
            button.type = 'button';
            button.setAttribute('role', 'tab');
            button.setAttribute('aria-selected', String(character.characterId === selectedCharacterId));
            button.append(make('span', '', character.characterName), make('small', '', `${character.characterKind === 'npc' ? 'NPC · ' : ''}${character.activeCount} 项`));
            if (character.pendingRelease) button.append(make('span', 'emotion-system-badge is-critical', '临界'));
            button.addEventListener('click', () => {
                selectedCharacterId = character.characterId;
                render();
            });
            tabs?.append(button);
        }

        const empty = byId('emotion-system-character-empty');
        const content = byId('emotion-system-character-content');
        if (empty) empty.hidden = Boolean(model.selected);
        if (content) content.hidden = !model.selected;
        if (!model.selected) {
            renderEvents([]);
            return;
        }
        const selected = model.selected;
        text('emotion-system-character-name', selected.characterName);
        text('emotion-system-character-kind', selected.characterKind === 'npc'
            ? `正文 NPC · ${selected.profileSource === 'manual' ? '手动档案' : '自动发现'}`
            : '角色卡');
        text('emotion-system-emotion-count', `${selected.activeEmotionCount} 项已激活`);
        const profileSection = byId('emotion-system-character-profile-section');
        if (profileSection) profileSection.hidden = selected.characterKind !== 'npc';
        text('emotion-system-character-profile', selected.profile || '尚未补充人物档案；判定时只使用正文与已激活世界书资料。');

        const badges = byId('emotion-system-character-badges');
        badges?.replaceChildren();
        const pendingCount = selected.emotions.filter((emotion) => emotion.pendingRelease).length;
        const aftershockCount = selected.emotions.filter((emotion) => emotion.aftershock).length;
        if (pendingCount) badges?.append(make('span', 'emotion-system-badge is-critical', `${pendingCount} 项待释放`));
        if (aftershockCount) badges?.append(make('span', 'emotion-system-badge is-aftershock', `${aftershockCount} 项余波`));
        if (!pendingCount && !aftershockCount) badges?.append(make('span', 'emotion-system-badge', '无临界标记'));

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

        const emotions = byId('emotion-system-emotion-list');
        emotions?.replaceChildren();
        if (!selected.emotions.length) {
            emotions?.append(make('div', 'emotion-system-empty', showAll ? '当前角色还没有情绪数据。' : '当前没有已激活情绪，可切换“全部 26 条”查看。'));
        }
        for (const emotion of selected.emotions) {
            const item = make('article', 'emotion-system-emotion-item');
            const heading = make('div', 'emotion-system-emotion-title');
            heading.append(make('strong', '', emotion.label));
            if (emotion.pendingRelease) heading.append(make('span', 'emotion-system-badge is-critical', '下一回合处理释放'));
            if (emotion.aftershock) heading.append(make('span', 'emotion-system-badge is-aftershock', '余波'));
            heading.append(make('span', 'emotion-system-emotion-weight', emotion.weight), make('span', 'emotion-system-emotion-number', `${emotion.value}/100`));
            const tone = emotion.group === '愉悦与修复' ? 'is-positive' : emotion.group === '关系与趋近' ? 'is-relation' : 'is-negative';
            item.append(heading, meter('', emotion.value, { display: '', tone }));
            if (emotion.cause) item.append(make('p', 'emotion-system-emotion-cause', `根源：${emotion.cause}`));
            if (emotion.unresolvedFloor > 0) item.append(make('p', 'emotion-system-emotion-cause', `未解决余留下限：${emotion.unresolvedFloor}`));
            emotions?.append(item);
        }
        renderEvents(selected.recentEvents);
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
            label.append(make('small', '', `${character.characterKind === 'npc' ? 'NPC' : '角色卡'}${character.hasState ? '' : ' · 尚无状态'}`));
            list?.append(label);
        }
        if (!preview.availableCharacters.length) list?.append(make('div', 'emotion-system-empty', '尚未识别到角色卡或 NPC。'));

        output.textContent = preview.text || '当前没有可注入的状态。';
        text('emotion-system-injection-count', `${preview.text.length} / ${preview.maxChars} 字符 · ${preview.includedCharacters.length} 名角色`);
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
            item.append(make('strong', '', `纳入：${character.characterName}${character.characterKind === 'npc' ? '（NPC）' : ''}`));
            item.append(make('small', '', `${character.reason}；情绪：${character.includedEmotions.map((emotion) => `${emotion.label} ${emotion.value}`).join('、') || '仅即时状态'}`));
            for (const emotion of character.excludedEmotions) {
                item.append(make('small', '', `排除情绪：${emotion.label} ${emotion.value}——${emotion.reason}`));
            }
            details?.append(item);
        }
        for (const character of preview.excludedCharacters) {
            const item = make('div', 'emotion-system-injection-detail');
            item.append(make('strong', '', `排除：${character.characterName}${character.characterKind === 'npc' ? '（NPC）' : ''}`));
            item.append(make('small', '', character.reason));
            details?.append(item);
        }
        if (!preview.includedCharacters.length && !preview.excludedCharacters.length) {
            details?.append(make('div', 'emotion-system-empty', '暂无取舍记录。'));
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
        renderInjectionPreview();
    }

    function close() {
        const panel = root();
        if (panel) panel.hidden = true;
    }

    function bind() {
        if (bound) return;
        bound = true;
        root()?.querySelectorAll('[data-emotion-tab]').forEach((button) => {
            button.addEventListener('click', () => switchTab(button.dataset.emotionTab));
        });
        document.querySelectorAll('.emotion-system-settings [data-setting]').forEach((element) => {
            const key = element.dataset.setting;
            const settings = getSettings();
            if (element.type === 'checkbox') element.checked = Boolean(settings[key]);
            else element.value = settings[key];
            element.addEventListener('change', () => {
                settings[key] = element.type === 'checkbox' ? element.checked : Number(element.value);
                if (['apiEndpoint', 'apiModel'].includes(key)) settings[key] = element.value.trim();
                saveSettings();
                if (key === 'independentApiEnabled') updateApiVisibility();
            });
        });

        const keyInput = byId('emotion-system-api-key');
        if (keyInput) {
            keyInput.value = runtimeApiKey;
            keyInput.addEventListener('input', () => {
                runtimeApiKey = keyInput.value;
                if (getSettings().rememberApiKey) {
                    getSettings().apiKey = runtimeApiKey;
                    saveSettings();
                }
            });
        }
        byId('emotion-system-remember-key')?.addEventListener('change', (event) => {
            const settings = getSettings();
            settings.apiKey = event.target.checked ? runtimeApiKey : '';
            saveSettings();
        });
        byId('emotion-system-emotion-filter')?.addEventListener('change', (event) => {
            showAll = event.target.value === 'all';
            render();
        });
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
        byId('emotion-system-open-panel')?.addEventListener('click', open);
        byId('emotion-system-panel-close')?.addEventListener('click', close);
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && root() && !root().hidden) close();
        });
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
            const button = event.currentTarget;
            const status = byId('emotion-system-api-status');
            button.disabled = true;
            if (status) {
                status.className = 'emotion-system-api-status';
                status.textContent = '正在发送最小连接测试请求……';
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
        bindDragging();
        updateApiVisibility();
        render();
        renderInjectionPreview();
    }

    return {
        bind,
        open,
        close,
        render,
        renderInjectionPreview,
        switchTab,
        getApiKey: () => runtimeApiKey,
        resetSelection: () => { selectedCharacterId = ''; },
    };
}
