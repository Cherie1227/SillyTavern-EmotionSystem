import { normalizePreprocessRules, validatePreprocessRules } from '../input/filter.js';
import { buildJudgeInput, latestJudgeTargetIndex } from '../input/window.js';
import { readHostVariableMacro } from '../input/host-macros.js';

export function bindInputPanel(root, { getConfig, getContext, saveRules }) {
    const doc = root.ownerDocument;
    const list = root.querySelector('#emov2_input_rules');
    const status = root.querySelector('#emov2_input_status');
    const body = root.querySelector('#emov2_input_body');
    const rules = normalizePreprocessRules(getConfig().preprocessRules);

    function makeButton(label, onClick) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = label;
        button.addEventListener('click', onClick);
        return button;
    }

    function selector(options, value, label, onChange) {
        const select = doc.createElement('select');
        select.className = 'text_pole';
        select.setAttribute('aria-label', label);
        for (const [key, title] of options) {
            const option = doc.createElement('option');
            option.value = key;
            option.textContent = title;
            select.append(option);
        }
        select.value = value;
        select.addEventListener('change', () => onChange(select.value));
        return select;
    }

    function draw() {
        list.replaceChildren();
        for (const [index, rule] of rules.entries()) {
            const row = doc.createElement('div');
            row.className = 'emov2-row';
            const enabled = doc.createElement('input');
            enabled.type = 'checkbox';
            enabled.checked = rule.enabled;
            enabled.setAttribute('aria-label', `启用第 ${index + 1} 条规则`);
            enabled.addEventListener('change', () => { rule.enabled = enabled.checked; });
            const mode = selector([['extract', '提取'], ['exclude', '排除']], rule.mode, '规则操作', value => { rule.mode = value; });
            const format = selector([['tag', '标签名'], ['regex', '正则']], rule.format, '规则类型', value => { rule.format = value; });
            const pattern = doc.createElement('input');
            pattern.type = 'text';
            pattern.className = 'text_pole';
            pattern.value = rule.pattern;
            pattern.setAttribute('aria-label', `第 ${index + 1} 条规则的内容`);
            pattern.addEventListener('input', () => { rule.pattern = pattern.value; });
            const move = offset => {
                [rules[index], rules[index + offset]] = [rules[index + offset], rules[index]];
                draw();
            };
            const up = makeButton('上移', () => move(-1));
            const down = makeButton('下移', () => move(1));
            up.disabled = index === 0;
            down.disabled = index + 1 === rules.length;
            const remove = makeButton('删除', () => {
                rules.splice(index, 1);
                draw();
            });
            row.append(enabled, mode, format, pattern, up, down, remove);
            list.append(row);
        }
    }

    function clearPreview() {
        status.textContent = '';
        body.hidden = true;
        body.textContent = '';
    }

    root.querySelector('#emov2_input_rule_add').addEventListener('click', () => {
        let next = 1;
        while (rules.some(rule => rule.id === `rule-${next}`)) next++;
        rules.push({ id: `rule-${next}`, mode: 'exclude', format: 'tag', pattern: '', enabled: false });
        draw();
    });
    root.querySelector('#emov2_input_rules_save').addEventListener('click', () => {
        try {
            const valid = validatePreprocessRules(rules);
            saveRules(valid);
            status.textContent = '正文规则已保存。';
        } catch (error) {
            status.textContent = error.message;
        }
    });
    root.querySelector('#emov2_input_preview').addEventListener('click', () => {
        clearPreview();
        const context = getContext();
        const chat = context?.chat;
        const index = latestJudgeTargetIndex(chat);
        if (index === -1) {
            status.textContent = '当前聊天没有可试读的角色正文。';
            return;
        }
        try {
            const input = buildJudgeInput({
                chat,
                targetMessageIndex: index,
                contextWindow: getConfig().contextWindow,
                preprocessRules: rules,
                excludeVariableUpdates: getConfig().excludeVariableUpdates,
                expandReadMacro: expression => readHostVariableMacro(context, expression),
            });
            const report = input.filterReport;
            status.textContent = [
                `楼位 ${index}`,
                `语境 ${input.contextMessages.length} 条`,
                `时间点 ${report.absoluteTimePoints}`,
                `未展开读宏 ${(report.unresolvedReadMacros ?? 0) + (report.unresolvedContextMacros ?? 0)}`,
                input.hasMinimumBody ? '' : '正文不足 20 字',
            ].filter(Boolean).join(' · ');
            body.textContent = input.targetMessage.text || '（过滤后为空）';
            body.hidden = false;
        } catch (error) {
            status.textContent = `试读失败。 ${error.message}`;
        }
    });
    draw();
    return { clearPreview };
}
