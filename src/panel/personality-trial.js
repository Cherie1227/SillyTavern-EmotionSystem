import { currentCardSources, openingSources, trialFacets } from '../judge/personality-trial.js';
import { judgementTimeoutMs } from '../judge/run.js';
import { checkApiConfig } from '../settings.js';

const changed = '聊天、角色、来源或设置已改变，请重新查看材料。';
const fail = message => ({ error:message });
const title = '人格三维试判';
const keyFor = ({ book, record, revision, player }) => JSON.stringify([player, record, revision, book.messages]);

// Read the same snapshot again before dispatch and before showing an answer.
// Neither branch has access to a save, rejudge, roster edit or rebuild operation.
export async function trialSource({ archive, getCurrentUserId, getRoles, getContext }, id, mode) {
    const player = await getCurrentUserId();
    const ctx = getContext();
    if (!ctx.chatId || !player) return fail('请先打开聊天并选择玩家身份。');
    const view = mode === 'opening' ? await archive.open({ currentUserId:player })
        : await archive.readRoleSetup({ currentUserId:player });
    const people = getRoles();
    const role = people.find(p => p.role === 'char' && p.characterId === id && !p.paused);
    const enabled = view.roster?.moduleSwitches?.[id]?.personality ?? role?.modules?.personality?.analyze;
    if (!role || !enabled) return fail('角色不可用或其人格判定已关闭。');
    if (mode === 'card') {
        const book = currentCardSources(role, [...people, { characterId:player, name:ctx.name1 }]);
        return book ? { book, player } : fail('没有可用的角色描述或性格原文。');
    }
    if (mode !== 'opening') return fail(changed);
    const origin = await archive.expansionOrigin(view, { roleIds:[id] });
    const book = openingSources(origin?.input?.frame, id, player);
    if (!book) return fail('未找到兼容的首建原文。可以改用当前角色卡，无需重置或重判。');
    const previous = origin.input.sections?.personality?.characters?.find(r => r.characterId === id)?.anchors ?? [];
    return { book, player, record:origin.recordId, revision:view.revision, previous };
}

function line(item) {
    const direction = (item.level ?? item.direction) > 0 ? '偏高' : '偏低';
    const range = item.range?.length === 2 ? ' · ' + item.range.join('–') : '';
    const scope = item.bounds?.length ? item.bounds.join(' · ') : item.contextId || (item.scope === 'conditional' ? '仅条件' : '通用');
    return (item.level == null && !item.direction ? '未定方向' : direction) + range + ' · ' + scope;
}

export function mountPersonalityTrial(host, deps) {
    const doc = host.ownerDocument;
    const dialog = doc.createElement('dialog');
    if (typeof dialog.showModal !== 'function') return () => {};
    const launch = doc.createElement('button');
    launch.type = 'button';
    launch.className = 'menu_button emov2-trial-launch';
    launch.textContent = title;
    launch.setAttribute('aria-haspopup', 'dialog');
    dialog.setAttribute('aria-label', title);
    dialog.className = 'emov2-dialog emov2-trial';
    dialog.innerHTML = `
        <header class="emov2-dialog-header"><h2>人格三维试判</h2>
            <button type="button" class="menu_button" data-trial="close">关闭</button></header>
        <div class="emov2-dialog-body">
            <p>只读预览 · 权力与影响、仁爱、情绪外显。不会改动人格牌、存档或写作注入。</p>
            <label>角色<select class="text_pole" data-trial="actor"></select></label>
            <label>材料<select class="text_pole" data-trial="source">
                <option value="card">当前角色卡 · 描述和性格</option>
                <option value="opening">对照首建 · 当时的卡设和可核对的本人旧楼</option>
            </select></label>
            <p data-trial="info"></p>
            <details data-trial="preview" hidden><summary>查看将发送的原文</summary><div></div></details>
            <p class="emov2-hint">点击试判才会向已配置的直连接口发送角色名和上列材料。每次 1 个请求，可能计费。请求可在输出管理中查看。</p>
            <div class="emov2-actions">
                <button type="button" class="menu_button" data-trial="start" disabled>试判一次</button>
                <button type="button" class="menu_button" data-trial="stop" hidden>取消试判</button>
            </div>
            <p role="status" data-trial="status"></p><div data-trial="result"></div>
        </div>`;
    const field = key => dialog.querySelector('[data-trial="' + key + '"]');
    const actor = field('actor'), source = field('source'), info = field('info'), preview = field('preview');
    const status = field('status'), result = field('result'), start = field('start'), stop = field('stop');
    const add = (parent, tag, value) => {
        const el = doc.createElement(tag);
        el.textContent = value;
        parent.appendChild(el);
        return el;
    };
    function display(data, previous) {
        result.replaceChildren();
        for (const [code, name] of Object.entries(trialFacets)) {
            const block = add(result, 'section', '');
            add(block, 'h3', name);
            if (previous) {
                const prior = previous.filter(item => item.code === code);
                if (!prior.length) add(block, 'p', '首建记录 · 未见该项依据');
                for (const item of prior) {
                    add(block, 'p', '首建记录 · ' + line(item));
                    if (item.quote) add(block, 'blockquote', item.quote);
                }
            }
            const rows = data.items.filter(item => item.code === code);
            if (!rows.length) add(block, 'p', '本次试判 · 暂无可用依据');
            for (const item of rows) {
                const origin = item.messageRef ? '旧楼 ' + (item.messageIndex + 1) : '卡设 ' + (item.materialIndex + 1);
                add(block, 'p', '本次试判 · ' + line(item));
                add(block, 'blockquote', origin + '　' + item.quote);
                add(block, 'p', item.why);
            }
        }
        if (data.notes.length) add(result, 'p', '已略过 ' + data.notes.length + ' 项 · ' + [...new Set(data.notes)].join('、'));
    }

    let job;
    function clear() {
        job?.controller.abort();
        job = null;
        actor.disabled = source.disabled = false;
        start.disabled = stop.hidden = true;
        info.textContent = status.textContent = '';
        result.replaceChildren();
        preview.hidden = true;
        preview.open = false;
        preview.querySelector('div').replaceChildren();
    }
    function close() {
        clear();
        actor.replaceChildren();
        if (dialog.open) dialog.close();
    }
    async function prepare() {
        clear();
        if (!dialog.open) return;
        const cfg = deps.getConfig();
        if (!cfg.enabled) { status.textContent = '请先开启情绪系统。'; return; }
        if (!actor.value) { status.textContent = '请先打开有角色卡的聊天。'; return; }
        const guard = deps.makeGuard();
        const item = job = { id:actor.value, mode:source.value, cfg, controller:new AbortController() };
        item.isValid = () => job === item && dialog.open && guard.isValid() && deps.getConfig() === cfg
            && item.id === actor.value && item.mode === source.value;
        status.textContent = '正在本机核对材料…';
        try {
            const input = await trialSource(deps, item.id, item.mode);
            if (job !== item) return;
            if (!item.isValid() || input.error) { status.textContent = input.error || changed; return; }
            item.key = keyFor(input);
            const { rows, actor:name } = input.book;
            const floors = new Set(rows.filter(r => r.source.startsWith('本人旧楼')).map(r => r.source)).size;
            const check = checkApiConfig(cfg);
            const direct = cfg.apiMode === 'direct';
            info.textContent = name + ' · ' + rows.length + ' 段 · 本人旧楼 ' + floors + ' 条' +
                (direct && check.ok ? '\n' + check.message + ' · 输出上限 ' + cfg.maxTokens : '');
            preview.querySelector('div').textContent = rows.map(r => r.id + ' · ' + r.source + '　' + r.text).join('\n');
            preview.hidden = false;
            status.textContent = !direct ? '试判仅支持直连，请在判定 API 中配置。'
                : !check.ok ? check.message : '';
            start.disabled = !direct || !check.ok;
        } catch { if (job === item) status.textContent = '无法核对该聊天的材料，请重新打开试判。'; }
    }

    async function run() {
        const item = job;
        if (!item?.key || start.disabled || item.sent) return;
        if (deps.busy()) { status.textContent = '正式判定进行中，请稍后再试。'; return; }
        item.sent = true;
        actor.disabled = source.disabled = start.disabled = true;
        stop.hidden = false;
        result.replaceChildren();
        status.textContent = '正在确认材料…';
        async function fresh() {
            if (!item.isValid()) return;
            const input = await trialSource(deps, item.id, item.mode);
            if (item.isValid() && !input.error && keyFor(input) === item.key) return input;
        }
        try {
            const snapshot = await fresh();
            if (!snapshot || deps.busy()) { if (job === item) status.textContent = changed; return; }
            status.textContent = '正在试判，等待模型回复…';
            const response = await deps.call(item.cfg, snapshot.book.messages, {
                stage:'personality-trial', trigger:'manual', signal:item.controller.signal,
                timeoutMs:judgementTimeoutMs(), maxTokens:item.cfg.maxTokens,
            });
            const confirmed = await fresh();
            if (!confirmed) { if (job === item) status.textContent = changed; return; }
            const data = confirmed.book.read(response);
            if (data.error) { status.textContent = data.error + ' 本次试判已结束。'; return; }
            display(data, confirmed.previous);
            status.textContent = '试判完成 · ' + data.items.length + ' 条依据 · 未写入存档';
        } catch (error) {
            if (job === item) status.textContent = error?.detail?.status === 451 ? '接口返回 HTTP 451，试判已停止。'
                : '未能完成试判，已停止。可在输出管理中核对请求。';
        } finally {
            if (job === item) {
                actor.disabled = source.disabled = false;
                stop.hidden = true;
                start.disabled = !item.isValid();
                start.textContent = '再试一次';
                item.sent = false;
            }
        }
    }

    launch.addEventListener('click', () => {
        if (dialog.open) return;
        actor.replaceChildren();
        for (const role of deps.getRoles().filter(r => r.role === 'char' && !r.paused))
            add(actor, 'option', role.characterName).value = role.characterId;
        source.value = 'card';
        start.textContent = '试判一次';
        dialog.showModal();
        void prepare();
    });
    actor.addEventListener('change', prepare);
    source.addEventListener('change', prepare);
    start.addEventListener('click', run);
    stop.addEventListener('click', () => {
        void prepare().then(() => {
            if (dialog.open && !job?.sent && !status.textContent) status.textContent = '已取消试判。发出的请求仍可能计费。';
        });
    });
    field('close').addEventListener('click', close);
    dialog.addEventListener('close', () => { if (!dialog.open) close(); });
    doc.body.appendChild(dialog);
    host.appendChild(launch);
    return close;
}
